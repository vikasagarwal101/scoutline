import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { main } from "../dist/index.js";
import { hermeticMainDeps } from "./helpers/hermetic-main.js";

const NOTICE = "semantic judging disabled; enable with SCOUTLINE_JUDGE_TRANSMIT=1 or run `scoutline init`";
const scope = { entity: "ExampleApp", release: "2.4.0" };
const question = "Does ExampleApp 2.4.0 support CSV export?";
const classification = { question, schema: { enum: ["supported", "refuted", "disputed"] } };
const contract = {
  schemaVersion: 1, scope, question, requirements: { csv: classification, export: classification },
  limits: { maxSearchAttempts: 3, maxUniqueReads: 2 },
};
const source = "https://example.test/release";
const content = "ExampleApp 2.4.0 supports CSV export.";
const manifest = {
  manifestText: "Version: 2.4.0\nLicense: MIT\n",
  admission: { materialClass: "synthetic", claimedUrl: source, title: "Release manifest" },
};
const judgeProfile = { transmitConsent: true, apiKey: "fixture-judge-credential" };

async function run(t, mode, input, { transmit, stored = false, failJudge = false, interrupt = false, root } = {}) {
  const stdout = [], stderr = [], requests = [];
  let cancel;
  const fetchMock = t.mock.method(globalThis, "fetch", async (url) => {
    const target = String(url);
    requests.push(target);
    if (interrupt) cancel?.();
    switch (target) {
      case "https://api.tavily.com/search":
        return Response.json({ results: [{ url: source, title: "Release notes", content }] });
      case "https://api.tavily.com/extract":
        return Response.json({ results: [{ url: source, raw_content: content }], failed_results: [] });
      case "https://api.typesafe.ai/v1/systemone":
        // A non-retryable offline failure still proves that consent admitted dispatch.
        assert.ok(failJudge, "judge dispatch in a disabled run");
        return Response.json({}, { status: 401 });
      default:
        assert.fail(`unexpected fixture route ${target}`);
    }
  });
  const payload = JSON.stringify(input);
  const flags = mode === "workflow" ? ["--workflow", "-"] : [mode, payload];
  try {
    const code = await main(["investigate", ...flags, "--no-cache"], hermeticMainDeps({
      env: {
        SCOUTLINE_PROVIDER: "tavily",
        TAVILY_API_KEY: "fixture-acquisition-credential",
        SCOUTLINE_JUDGE: "typesafe",
        ...(transmit === undefined ? {} : { SCOUTLINE_JUDGE_TRANSMIT: transmit }),
        ...(root === undefined ? {} : { SCOUTLINE_INVESTIGATIONS_DIR: root }),
      },
      loadScoutlineConfig: async () => ({
        version: 1, providers: {},
        judge: { typesafe: { ...judgeProfile, transmitConsent: stored } },
      }),
      now: () => 1_700_000_000_000,
      requirementsUserInterrupt: (listener) => { cancel = listener; return () => {}; },
      invocation: {
        stdoutIsTTY: false, stdinIsTTY: false, environmentOutputMode: "data",
        readStdin: async () => payload,
        writeStdout: (text) => stdout.push(text),
        writeStderr: (text) => stderr.push(text),
        runQuietly: (work) => work(),
        setExitCode: () => {},
      },
    }));
    return { code, data: stdout.length ? JSON.parse(stdout.join("")) : null, stdout: stdout.join(""), stderr: stderr.join(""), requests };
  } finally {
    fetchMock.mock.restore();
  }
}

function expectNotice(result, count) {
  assert.equal(result.stderr.split("\n").filter((line) => line === NOTICE).length, count, result.stderr);
}

test("requirements notice uses effective consent and the settled reason", async (t) => {
  const off = await run(t, "--requirements-json", contract, { stored: true, transmit: "0" });
  assert.equal(off.code, 1, off.stderr);
  assert.equal(off.data.requirements.csv.reason, "no_semantic_judge");
  assert.equal(off.data.requirements.export.reason, "no_semantic_judge");
  assert.equal(off.requests.some((url) => url.includes("typesafe")), false);
  expectNotice(off, 1);

  const enabled = await run(t, "--requirements-json", contract, { transmit: "1", failJudge: true });
  assert.equal(enabled.code, 1, enabled.stderr);
  assert.equal(enabled.data.requirements.csv.reason, "judge_unavailable");
  assert.ok(enabled.requests.some((url) => url.includes("typesafe")));
  expectNotice(enabled, 0);

  const valueOnly = { ...contract, requirements: { version: { question, schema: { type: "string" } } } };
  const missingExtractor = await run(t, "--requirements-json", valueOnly);
  assert.equal(missingExtractor.code, 1, missingExtractor.stderr);
  assert.equal(missingExtractor.data.requirements.version.reason, "no_semantic_judge");
  expectNotice(missingExtractor, 0);

  const cancelled = await run(t, "--requirements-json", contract, { interrupt: true });
  assert.equal(cancelled.code, 130, cancelled.stderr);
  expectNotice(cancelled, 0);
});

test("caller mutation reports once per round and reading the retained result is quiet", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "judge-notice-caller-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const start = await run(t, "--caller-request-json", {
    schemaVersion: 1, operation: "start", dataScope: "synthetic", requirements: contract,
  }, { root });
  assert.equal(start.code, 1, start.stderr);
  assert.equal(start.data.stopReason, "no-judge-evidence-retained");
  expectNotice(start, 1);

  const { investigationRef, revision } = start.data;
  const inspect = await run(t, "--caller-request-json", {
    schemaVersion: 1, operation: "inspect", investigationRef, revision,
  }, { root });
  assert.equal(inspect.code, 0, inspect.stderr);
  expectNotice(inspect, 0);
  const continued = await run(t, "--caller-request-json", {
    schemaVersion: 1, operation: "continue", dataScope: "synthetic", investigationRef, expectedRevision: revision,
  }, { root });
  assert.equal(continued.code, 1, continued.stderr);
  assert.equal(continued.data.revision, revision + 1);
  expectNotice(continued, 1);

  const enabled = await run(t, "--caller-request-json", {
    schemaVersion: 1, operation: "continue", dataScope: "synthetic", investigationRef, expectedRevision: continued.data.revision,
  }, { root, stored: true, failJudge: true });
  assert.equal(enabled.code, 1, enabled.stderr);
  assert.equal(enabled.data.revision, continued.data.revision + 1);
  assert.ok(enabled.requests.some((url) => url.includes("typesafe")));
  expectNotice(enabled, 0);

  const redefined = await run(t, "--caller-request-json", {
    schemaVersion: 1, operation: "continue", dataScope: "synthetic", investigationRef,
    expectedRevision: enabled.data.revision,
    requirements: { ...contract, requirements: { csv: { question, schema: { type: "string" } } } },
  }, { root });
  assert.equal(redefined.code, 1, redefined.stderr);
  assert.equal(redefined.data.revision, enabled.data.revision + 1);
  assert.notEqual(redefined.data.definitionViewId, start.data.definitionViewId);
  expectNotice(redefined, 0);

  const historical = await run(t, "--caller-request-json", {
    schemaVersion: 1, operation: "inspect", investigationRef, revision, collection: "changes",
  }, { root });
  assert.equal(historical.code, 0, historical.stderr);
  assert.equal(historical.data.revision, revision);
  const [definition] = JSON.parse(historical.data.content);
  assert.deepEqual(definition.contract.requirements.csv.schema, classification.schema);
  expectNotice(historical, 0);
});

test("workflow comparison, monitor, extraction and resolution report only disabled judging", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "judge-notice-monitor-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const requests = {
    comparison: { schemaVersion: 1, question, entities: ["2.4.0"], dimensions: { csv: { question: "Does {entity} support CSV export?" } } },
    monitor: { monitorId: "csv", stateRoot: root, definition: contract },
    extraction: manifest,
    resolution: { schemaVersion: 1, domain: "software-release-license", scope, alternatives: [
      { id: "original", value: "GPL", scope, source: { url: source } },
      { id: "correction", value: "MIT", scope, source: { url: "https://example.test/correction" }, correctionOf: "original" },
    ] },
  };
  for (const [kind, request] of Object.entries(requests)) {
    await t.test(kind, async (sub) => {
      const envelope = { schemaVersion: 1, kind, request };
      const off = await run(sub, "workflow", envelope);
      assert.equal(off.code, 1, off.stderr);
      assert.ok(off.data);
      expectNotice(off, 1);

      const enabled = await run(sub, "workflow", envelope, { stored: true, failJudge: true });
      assert.equal(enabled.code, 1, enabled.stderr);
      assert.ok(enabled.requests.some((url) => url.includes("typesafe")));
      expectNotice(enabled, 0);
    });
  }
});

test("manifest with no extracted values is quiet", async (t) => {
  const empty = await run(t, "workflow", {
    schemaVersion: 1, kind: "extraction", request: { ...manifest, manifestText: "Release notes without any declared fields." },
  });
  assert.equal(empty.code, 1, empty.stderr);
  assert.ok(empty.data.parse.fields.every((field) => field.status === "missing"));
  expectNotice(empty, 0);
});
