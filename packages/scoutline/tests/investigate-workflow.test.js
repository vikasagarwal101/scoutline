/**
 * Public CLI guards for `investigate --workflow <file|->` (v3 consumer
 * public integration, EXPERIMENTAL) through the REAL main() dispatcher.
 *
 * Hermetic: runtimes are injected through the MainDependencies.
 * requirementsRuntime seam with fake-fetch HTTP and fake judges; zero
 * network, zero ambient credentials. The audit kind reads the pinned
 * local Git checkout itself (read-only object reads, no fetch).
 *
 * Covers: cold help (documentation, never input parsing), strict envelope
 * and mode-conflict validation with ZERO runtime construction, the five
 * kind dispatches through their reviewed lane callables, exit-code
 * mapping (0 complete / 1 honest partial / 2 monitor late commit / 130
 * interrupted), the one-basis redaction contract (display digests bind
 * the delivered bytes; no credential leakage), and plain-mode help
 * compatibility.
 */
import test, { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { promisify } from "node:util";

import { main } from "../dist/index.js";
import { INVESTIGATE_WORKFLOW_HELP } from "../dist/commands/investigate-workflow.js";
import { expandComparison } from "../dist/commands/investigate-comparison.js";
import { createTavilyDescriptor } from "../dist/providers/tavily/adapter.js";
import { hermeticMainDeps } from "./helpers/hermetic-main.js";

const execFileP = promisify(execFile);
const sha256 = (v) => createHash("sha256").update(v, "utf8").digest("hex");
const ENV = { TAVILY_API_KEY: "guard-synthetic-key", TAVILY_TIMEOUT: "2000" };
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

function makeAdapter({ stdin = "" } = {}) {
  const stdout = [];
  const stderr = [];
  return {
    adapter: {
      stdoutIsTTY: false,
      stdinIsTTY: false,
      readStdin: async () => stdin,
      writeStdout: (v) => stdout.push(v),
      writeStderr: (v) => stderr.push(v),
      runQuietly: async (op) => op(),
      setExitCode: () => {},
    },
    stdout,
    stderr,
  };
}

/** Fake world over the tavily descriptor shape: search returns every doc,
 *  reads serve doc content by URL. Judges are per-test. */
function makeWorkflowRuntime(docs, { judge, candidateJudge, extract } = {}) {
  const transport = {
    fetch: async (url, init) => {
      const path = new URL(String(url)).pathname;
      const body = JSON.parse(String(init.body ?? "{}"));
      if (path === "/search") {
        return Response.json({ results: docs.map((d) => ({ url: d.url, title: d.title, content: d.content.slice(0, 40) })) });
      }
      const target = String(body.urls?.[0] ?? "");
      const doc = docs.find((d) => d.url === target);
      if (doc === undefined) return Response.json({ results: [] });
      return Response.json({ results: [{ url: target, title: doc.title, raw_content: doc.content }] });
    },
    env: ENV,
  };
  const pickExtract = async (request) => {
    const text = request.sourceText ?? "";
    const payload = {};
    for (const field of request.fields) {
      for (const needle of field.needles ?? []) void needle;
    }
    // generic: each field id maps to a needle via request.fields[].id
    const NEEDLES = { version: "2.4.0", license: "MIT", csv: "supports CSV export" };
    for (const field of request.fields) {
      const needle = NEEDLES[field.id];
      if (needle === undefined) continue;
      const i = text.indexOf(needle);
      if (i >= 0) payload[field.id] = { value: needle, quote: needle, charRange: [i, i + needle.length] };
    }
    return { finishReason: "stop", rawOutput: JSON.stringify(payload), usage: { inputTokens: 10, outputTokens: 10 }, observedCost: null, elapsedMs: 1, requestSha256: "workflow-fake-extract", attempts: 1 };
  };
  const defaultCandidateJudge = async (input) => {
    const answers = {};
    input.candidates.forEach((c, i) => {
      const supported = input.source.content.includes(c.quote);
      answers[`q${i}s`] = { type: "noul", noul: supported ? 0.97 : 0.05 };
      answers[`q${i}c`] = { type: "noul", noul: 0.03 };
    });
    return { model: "workflow-fake-judge", answers, usage: { inputTokens: 20, outputTokens: 5 }, requestSha256: "workflow-fake-judge", elapsedMs: 1, attempts: 1 };
  };
  const calls = { runtime: 0 };
  return {
    calls,
    factory: (context) => {
      calls.runtime += 1;
      return {
        acquisitionOptions: {
          transports: { tavily: transport },
          descriptorFactory: (_id, t) => createTavilyDescriptor({ transport: t }),
          searchDescriptor: createTavilyDescriptor({ transport }),
          readerDescriptor: createTavilyDescriptor({ transport }),
          env: ENV,
          cache: { get: async () => null, set: async () => {} },
          sleep: async () => {},
          random: () => 0,
          retryPolicy: { maxRetries: 0, baseDelayMs: 0, maxDelayMs: 0, jitterMs: 0 },
          reservePhysicalAttempt: context?.reserveAttempt ?? (() => {}),
        },
        engineDeps: {
          judge: judge ?? null,
          extract: extract ?? pickExtract,
          candidateJudge: candidateJudge ?? defaultCandidateJudge,
          extractorRevision: "workflow-fake",
          now: () => 0,
        },
        secrets: [],
        judgeAdmission: "shared",
      };
    },
  };
}

async function runMain(argv, { runtime, env = { ...ENV }, stdin = "", file, now } = {}) {
  const { adapter, stdout, stderr } = makeAdapter({ stdin });
  const deps = hermeticMainDeps({ invocation: adapter, env, ...(now === undefined ? {} : { now }) });
  if (runtime !== undefined) deps.requirementsRuntime = runtime;
  const argvFinal = file !== undefined ? [...argv, file] : argv;
  const code = await main(argvFinal, deps);
  const text = stdout.join("");
  let parsed = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = null;
  }
  return { code, stdout: text, stderr: stderr.join(""), parsed };
}

async function withWorkflowFile(document, run) {
  const dir = await mkdtemp(join(tmpdir(), "scoutline-workflow-"));
  const file = join(dir, "workflow.json");
  await writeFile(file, typeof document === "string" ? document : `${JSON.stringify(document)}\n`);
  try {
    return await run(file);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// Cold help
// ---------------------------------------------------------------------------

test("investigate --workflow --help renders the workflow help cold (no config, input or runtime)", async () => {
  const touched = [];
  const { adapter } = makeAdapter();
  const stdout = [], stderr = [];
  const code = await main(["investigate", "--workflow", "--help"], {
    env: { SCOUTLINE_PROVIDER: "not-a-provider", SCOUTLINE_JUDGE: "not-a-route" },
    loadScoutlineConfig: async () => { touched.push("config"); throw new Error("help must not load config"); },
    agentRegistrationCheck: async () => { touched.push("registration"); return { refreshed: false }; },
    requirementsUserInterrupt: () => { touched.push("interrupt"); return () => {}; },
    requirementsRuntime: () => { touched.push("runtime"); throw new Error("help must not create a runtime"); },
    invocation: {
      stdoutIsTTY: false, stdinIsTTY: false, readStdin: async () => { touched.push("stdin"); throw new Error("help must not read input"); },
      writeStdout: (v) => stdout.push(v), writeStderr: (v) => stderr.push(v),
      runQuietly: (fn) => fn(), setExitCode: () => {},
    },
  });
  assert.equal(code, 0, stderr.join(""));
  const help = stdout.join("");
  assert.match(help, /at most 3 cells/);
  const example = JSON.parse(help.match(/^\s*(\{"schemaVersion":1,"kind":"comparison".*\})$/m)?.[1]);
  assert.equal(Object.keys(expandComparison(example.request, []).cells).length, 2);
  const atLimit = { ...example.request, entities: [...example.request.entities, "Venus"] };
  assert.equal(Object.keys(expandComparison(atLimit, []).cells).length, 3);
  assert.throws(() => expandComparison({ ...example.request, dimensions: {
    ...example.request.dimensions, other: { question: "Is {entity} small?" },
  } }, []), /4 cells/);
  assert.match(help, /Workflow Mode/);
  for (const kind of ["comparison", "monitor", "extraction", "audit", "resolution"]) {
    assert.match(help, new RegExp(`\\b${kind}\\b`));
  }
  assert.deepEqual(touched, []);
});

test("plain investigate --help keeps its own help (workflow section only joins with a lane flag)", async () => {
  const { code, stdout } = await runMain(["investigate", "--help"]);
  assert.equal(code, 0);
  assert.doesNotMatch(stdout, /Workflow Mode/);
  assert.match(stdout, /Investigation orchestrator|Investigate Command/);
});

// ---------------------------------------------------------------------------
// Envelope + mode validation with ZERO runtime construction
// ---------------------------------------------------------------------------

const BAD_DOCS = [
  ["not json", "{not-json"],
  ["wrong schemaVersion", { schemaVersion: 2, kind: "monitor", request: {} }],
  ["unknown kind", { schemaVersion: 1, kind: "mutation", request: {} }],
  ["extra top-level key", { schemaVersion: 1, kind: "monitor", request: {}, aliases: [] }],
  ["missing request", { schemaVersion: 1, kind: "monitor" }],
  ["request not object", { schemaVersion: 1, kind: "monitor", request: [] }],
];

for (const [label, doc] of BAD_DOCS) {
  test(`workflow validation rejects up front (${label}) with no runtime`, async () => {
    const runtime = makeWorkflowRuntime([]);
    await withWorkflowFile(doc, async (file) => {
      const { code, stderr, parsed } = await runMain(["investigate", "--workflow", file], { runtime: runtime.factory });
      assert.notEqual(code, 0);
      assert.match(stderr, /VALIDATION_ERROR/);
      // The ENVELOPE contract rejects (not some later per-kind check):
      // a discriminating message for the envelope-shaped cases.
      if (label === "extra top-level key") assert.match(stderr, /unsupported keys/);
      if (label === "unknown kind") assert.match(stderr, /kind must be one of/);
      assert.equal(parsed, null, "no success payload for a rejected envelope");
      assert.equal(runtime.calls.runtime, 0, "invalid input must construct no runtime");
    });
  });
}

test("workflow conflicts reject before reading stdin", async () => {
  const runtime = makeWorkflowRuntime([]);
  const { adapter, stderr } = makeAdapter();
  let reads = 0;
  const deps = hermeticMainDeps({
    invocation: { ...adapter, readStdin: async () => { reads += 1; return "{}"; } },
    env: { ...ENV },
  });
  deps.requirementsRuntime = runtime.factory;
  for (const [flags, diagnostic] of [
    [["--requirements", "-"], /mutually exclusive/],
    [["--caller-request", "-"], /--workflow and --caller-request.*mutually exclusive/],
    [["--verify"], /cannot combine with --workflow/],
    [["a positional question"], /does not accept a positional question/],
  ]) {
    stderr.length = 0;
    const code = await main(["investigate", "--workflow", "-", ...flags], deps);
    assert.equal(code, 1);
    assert.match(stderr.join(""), /VALIDATION_ERROR/);
    assert.match(stderr.join(""), diagnostic);
    assert.equal(reads, 0);
  }
  assert.equal(runtime.calls.runtime, 0);
});

test("workflow accepts stdin only as the source immediately after the flag", async () => {
  const { adapter, stdout, stderr } = makeAdapter();
  const document = JSON.stringify(extractionDocument());
  let reads = 0;
  const deps = hermeticMainDeps({
    env: {},
    invocation: { ...adapter, readStdin: async () => { reads += 1; return document; } },
  });
  for (const flags of [["--workflow", "--no-cache", "-"], ["-", "--workflow"]]) {
    stderr.length = 0;
    assert.equal(await main(["investigate", ...flags], deps), 1);
    assert.match(stderr.join(""), /does not accept a positional question/);
    assert.equal(reads, 0);
  }
  for (const flags of [["--workflow", "-", "--no-cache"], ["--workflow=-"]]) {
    stdout.length = 0;
    assert.equal(await main(["investigate", ...flags], deps), 1);
    assert.equal(JSON.parse(stdout.join("")).kind, "manifest-extraction");
  }
  assert.equal(reads, 2);
});

test("monitor without a stateRoot and extraction with a caller judge reject with no runtime", async () => {
  const runtime = makeWorkflowRuntime([]);
  await withWorkflowFile({ schemaVersion: 1, kind: "monitor", request: { monitorId: "csv", definition: {} } }, async (f1) => {
    await withWorkflowFile(
      { schemaVersion: 1, kind: "extraction", request: { manifestText: "x", admission: { materialClass: "public", claimedUrl: "https://x/", title: "t" }, judgeTransmission: { capability: "offline-test-seam", dispatch: async () => {} } } },
      async (f2) => {
        for (const file of [f1, f2]) {
          const { code, stderr } = await runMain(["investigate", "--workflow", file], { runtime: runtime.factory });
          assert.notEqual(code, 0);
          assert.match(stderr, /VALIDATION_ERROR/);
        }
        assert.equal(runtime.calls.runtime, 0);
      },
    );
  });
});

// ---------------------------------------------------------------------------
// Comparison kind
// ---------------------------------------------------------------------------

const COMPARISON_REQUEST = {
  schemaVersion: 1,
  question: "Compare CSV export support across one ExampleApp release.",
  entities: ["2.4.0"],
  dimensions: {
    csv_export: {
      question: "Does ExampleApp Community {entity} for Linux explicitly support CSV export?",
      criteria: ["Same edition, release and platform as the requested scope."],
    },
  },
  frame: { entity: "ExampleApp", edition: "Community", platform: "Linux" },
};

test("comparison kind: complete matrix through the public dispatcher", async () => {
  const docs = [{ url: "https://offline.test/exampleapp-2.4.0", title: "ExampleApp 2.4.0 notes", content: "ExampleApp Community 2.4.0 on Linux supports CSV export." }];
  const judge = async (input) => ({
    documents: input.documents.map((d) => ({
      evidenceId: d.evidenceId,
      relevant: d.content.includes("2.4.0"),
      supportsClaim: d.content.includes("supports CSV export"),
      refutesClaim: d.content.includes("does not support"),
    })),
  });
  const runtime = makeWorkflowRuntime(docs, { judge });
  await withWorkflowFile({ schemaVersion: 1, kind: "comparison", request: COMPARISON_REQUEST }, async (file) => {
    const { code, parsed, stderr } = await runMain(["investigate", "--workflow", file], { runtime: runtime.factory });
    assert.equal(code, 0, stderr);
    assert.equal(parsed.kind, "evidence-comparison");
    assert.equal(parsed.status, "complete");
    assert.match(parsed.resultSha256, /^[0-9a-f]{64}$/);
    const cellKey = Object.keys(parsed.cells)[0];
    assert.equal(parsed.cells[cellKey].value, "supported");
    // Hash binds the exact delivered envelope (resultSha256 appended last).
    const { resultSha256, ...envelope } = parsed;
    assert.equal(resultSha256, sha256(JSON.stringify(envelope)));
  });
});

// ---------------------------------------------------------------------------
// Monitor kind
// ---------------------------------------------------------------------------

const MONITOR_DEFINITION = {
  schemaVersion: 1,
  question: "Monitor CSV export support for the specified release.",
  scope: { entity: "ExampleApp", release: "2.4.0", edition: "Community", platform: "Linux" },
  requirements: {
    csv: {
      question: "Does ExampleApp Community 2.4.0 for Linux explicitly support CSV export?",
      schema: { enum: ["supported", "refuted", "disputed"] },
      required: true,
    },
  },
};

test("monitor kind: one explicit tick commits against a caller-owned state root", async () => {
  const docs = [{ url: "https://offline.test/exampleapp-2.4.0", title: "notes", content: "ExampleApp Community 2.4.0 on Linux supports CSV export." }];
  const judge = async (input) => ({
    documents: input.documents.map((d) => ({
      evidenceId: d.evidenceId,
      relevant: true,
      supportsClaim: d.content.includes("supports CSV export"),
      refutesClaim: false,
    })),
  });
  const runtime = makeWorkflowRuntime(docs, { judge });
  const stateRoot = await mkdtemp(join(tmpdir(), "scoutline-monitor-state-"));
  const now = new Date("2025-01-02T03:04:05.000Z");
  try {
    await withWorkflowFile(
      { schemaVersion: 1, kind: "monitor", request: { monitorId: "csv-monitor", stateRoot, definition: MONITOR_DEFINITION } },
      async (file) => {
        const { code, parsed, stderr } = await runMain(["investigate", "--workflow", file], {
          runtime: runtime.factory,
          now: () => now.getTime(),
        });
        assert.equal(code, 0, stderr);
        assert.equal(parsed.kind, "fact-monitor-tick");
        assert.equal(parsed.report.monitorId, "csv-monitor");
        const at = now.toISOString();
        assert.ok(parsed.report.events.length > 0);
        assert.ok(parsed.report.events.every((event) => event.at === at));
        const tickDir = join(stateRoot, "csv-monitor", "ticks");
        const [fileName] = await readdir(tickDir);
        const record = JSON.parse(await readFile(join(tickDir, fileName), "utf8"));
        assert.equal(record.at, at);
        assert.equal(parsed.report.rejection, undefined);
        assert.match(parsed.resultSha256, /^[0-9a-f]{64}$/);
      },
    );
  } finally {
    await rm(stateRoot, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Extraction kind
// ---------------------------------------------------------------------------

const MANIFEST_TEXT = "Version: 2.4.0\nLicense: MIT\n";

test("extraction kind without judge consent is an honest partial (no fake success)", async () => {
  await withWorkflowFile(
    { schemaVersion: 1, kind: "extraction", request: { manifestText: MANIFEST_TEXT, admission: { materialClass: "synthetic", claimedUrl: "https://offline.test/manifest", title: "Release manifest" } } },
    async (file) => {
      // No injected runtime and no judge consent: no runtime composition,
      // no judge — the closed set still parses and proposes nothing accepted.
      const { code, parsed, stderr } = await runMain(["investigate", "--workflow", file], { env: { ...ENV } });
      assert.equal(code, 1, stderr);
      assert.equal(parsed.kind, "manifest-extraction");
      assert.equal(parsed.result.requirements.version.status, "unresolved");
      assert.equal(parsed.claimedUrlVerification, "unverified");
      assert.match(parsed.resultSha256, /^[0-9a-f]{64}$/);
    },
  );
});

test("extraction kind with the authorized runtime judge accepts the closed set", async () => {
  const runtime = makeWorkflowRuntime([]);
  await withWorkflowFile(
    { schemaVersion: 1, kind: "extraction", request: { manifestText: MANIFEST_TEXT, admission: { materialClass: "synthetic", claimedUrl: "https://offline.test/manifest", title: "Release manifest" } } },
    async (file) => {
      const { code, parsed, stderr } = await runMain(["investigate", "--workflow", file], { runtime: runtime.factory });
      assert.equal(code, 0, stderr);
      assert.equal(parsed.kind, "manifest-extraction");
      assert.equal(parsed.result.status, "complete");
      assert.equal(parsed.result.data.version, "2.4.0");
      assert.equal(parsed.result.data.license, "MIT");
      // Display facts bind the delivered bytes (single-basis projector).
      for (const row of parsed.evidence) {
        assert.equal(row.displayContentSha256, sha256(row.content));
        assert.equal(row.displayByteLength, Buffer.byteLength(row.content, "utf8"));
        assert.equal(row.contentSha256, sha256(MANIFEST_TEXT), "original digest binds the admitted bytes");
      }
      // Usable reference joins: redaction preserves the identity keys the
      // outcome rows cite.
      const delivered = new Set(parsed.evidence.map((row) => row.evidenceId));
      for (const row of Object.values(parsed.result.requirements)) {
        for (const id of row.evidenceIds ?? []) assert.ok(delivered.has(id), `evidence reference ${id} must join a delivered row`);
      }
    },
  );
});

test("extraction kind never leaks credential-shaped manifest content", async () => {
  const runtime = makeWorkflowRuntime([]);
  const leaky = "Version: 2.4.0\nLicense: MIT\nNote: Token Abcdef12345 end\n";
  await withWorkflowFile(
    { schemaVersion: 1, kind: "extraction", request: { manifestText: leaky, admission: { materialClass: "synthetic", claimedUrl: "https://offline.test/manifest", title: "Release manifest" } } },
    async (file) => {
      const { stdout, parsed } = await runMain(["investigate", "--workflow", file], { runtime: runtime.factory });
      assert.ok(!stdout.includes("Abcdef12345"), "the raw credential-shaped token must not appear in stdout");
      const row = parsed.evidence[0];
      assert.equal(row.displayRedacted, true);
      assert.equal(row.displayContentSha256, sha256(row.content), "display digest binds the delivered redacted bytes");
    },
  );
});

// ---------------------------------------------------------------------------
// Audit kind (pinned local Git reads; no runtime, no fetch)
// ---------------------------------------------------------------------------

async function headRevision() {
  const { stdout } = await execFileP("git", ["-C", REPO_ROOT, "rev-parse", "HEAD"]);
  return stdout.trim();
}

test("audit kind: literal claim over the pinned local checkout accepts", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "scoutline-local-audit-save-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const revision = await headRevision();
  const runtime = makeWorkflowRuntime([]);
  await withWorkflowFile(
    {
      schemaVersion: 1,
      kind: "audit",
      request: {
        repository: "scoutline",
        revision,
        localRepositoryPath: REPO_ROOT,
        claims: [
          {
            id: "errors-exported",
            text: "The errors module exports the ValidationError class.",
            proofClass: "literal",
            checks: [{ path: "packages/scoutline/src/lib/errors.ts", allOf: ["ValidationError"] }],
          },
        ],
      },
    },
    async (file) => {
      const { code, parsed, stderr } = await runMain(["investigate", "--workflow", file, "--save", join(dir, "audit.json")], {
        runtime: runtime.factory,
        env: { ...ENV, SCOUTLINE_ARTIFACTS_DIR: dir },
      });
      assert.equal(code, 0, stderr);
      assert.equal(parsed.kind, "implementation-audit");
      assert.equal(parsed.report.claims[0].status, "supported");
      assert.equal(parsed.report.revision, revision);
      assert.doesNotMatch(stderr, /semantic judging disabled/);
      assert.ok(parsed.report.coverageNotes.some((note) => note.includes("exact pinned local Git commit")));
      assert.equal(runtime.calls.runtime, 0, "audit never constructs a provider runtime");
      const log = JSON.parse(await readFile(join(dir, "index.json"), "utf8"));
      assert.deepEqual(log.entries[0].provider, { mode: "single", effective: "local" });
    },
  );
});

test("an interrupt at audit settlement saves earned claims with local provenance", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "scoutline-audit-interrupt-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const target = join(dir, "audit.json");
  const artifacts = join(dir, "artifacts");
  const request = {
    repository: "scoutline",
    localRepositoryPath: REPO_ROOT,
    revision: await headRevision(),
    claims: [{
      id: "package", text: "Package name", proofClass: "literal",
      checks: [{ path: "packages/scoutline/package.json", allOf: ["scoutline"] }],
    }],
  };
  const { adapter, stdout, stderr } = makeAdapter({
    stdin: JSON.stringify({ schemaVersion: 1, kind: "audit", request }),
  });
  const deps = hermeticMainDeps({
    invocation: adapter,
    env: { ...ENV, SCOUTLINE_ARTIFACTS_DIR: artifacts },
  });
  let interrupt;
  let settled = false;
  deps.requirementsUserInterrupt = (cancel) => { interrupt = cancel; return () => {}; };
  // The real engine removes its external abort listener after assembling
  // the report, before the workflow can project the earned claims.
  const remove = AbortSignal.prototype.removeEventListener;
  const observe = t.mock.method(AbortSignal.prototype, "removeEventListener", function (type, listener, options) {
    remove.call(this, type, listener, options);
    if (type === "abort" && listener?.name === "onExternalAbort" && !settled) {
      settled = true;
      interrupt();
    }
  });
  try {
    const code = await main(["investigate", "--workflow", "-", "--save", target], deps);
    assert.equal(settled, true);
    assert.equal(code, 130, stderr.join(""));
    const payload = JSON.parse(stdout.join(""));
    assert.equal(payload.cancelled, true);
    assert.equal(payload.stopReason, "cancelled");
    assert.equal(payload.report.claims[0].status, "supported");
    assert.deepEqual(JSON.parse(await readFile(target, "utf8")).result, payload);
    const log = JSON.parse(await readFile(join(artifacts, "index.json"), "utf8"));
    assert.equal(log.entries.length, 1);
    assert.deepEqual(log.entries[0].provider, { mode: "single", effective: "local" });
  } finally {
    observe.mock.restore();
  }
  const history = await runMain(["history", "list"], { env: { SCOUTLINE_ARTIFACTS_DIR: artifacts } });
  assert.equal(history.code, 0, history.stderr);
  assert.equal(history.parsed.entries[0].provider.effective, "local");
});

test("audit kind: absent path leaves only its own claim unresolved; nonexistent commits refuse", async () => {
  const revision = await headRevision();
  const runtime = makeWorkflowRuntime([]);
  await withWorkflowFile(
    {
      schemaVersion: 1,
      kind: "audit",
      request: {
        repository: "scoutline",
        revision,
        localRepositoryPath: REPO_ROOT,
        claims: [
          { id: "absent", text: "Missing file claim.", proofClass: "literal", checks: [{ path: "no/such/file.ts", allOf: ["x"] }] },
          { id: "present", text: "Known local package.", proofClass: "literal", checks: [{ path: "packages/scoutline/package.json", allOf: ["scoutline"] }] },
        ],
      },
    },
    async (file) => {
      const { code, parsed, stderr } = await runMain(["investigate", "--workflow", file], { runtime: runtime.factory });
      assert.equal(code, 1, stderr);
      assert.equal(parsed.report.claims.find((row) => row.id === "absent").status, "unresolved");
      assert.equal(parsed.report.claims.find((row) => row.id === "present").status, "supported");
      assert.equal(runtime.calls.runtime, 0);
    },
  );
  await withWorkflowFile(
    { schemaVersion: 1, kind: "audit", request: { repository: "scoutline", revision: "0".repeat(40), localRepositoryPath: REPO_ROOT, claims: [{ id: "x", text: "t", proofClass: "literal", checks: [{ path: "package.json", allOf: ["x"] }] }] } },
    async (file) => {
      const { code, stderr } = await runMain(["investigate", "--workflow", file], { runtime: runtime.factory });
      assert.notEqual(code, 0);
      assert.match(stderr, /not present as a commit/);
    },
  );
});

// ---------------------------------------------------------------------------
// Resolution kind (request version 2): competing claims on any subject
// ---------------------------------------------------------------------------

const MARATHON_STANDARD = "https://example.org/standards/marathon";
const LICENSE_PACKAGING = "https://example.org/releases/packaging";
/** Which claim each synthetic page supports or refutes. */
const SIDES = {
  [MARATHON_STANDARD]: { standard: "supports", rounded: "refutes" },
  [LICENSE_PACKAGING]: { mit: "supports", gpl: "refutes" },
};
const RESOLUTION_DOCS = [
  { url: MARATHON_STANDARD, title: "Marathon standard", content: "The official marathon distance is exactly 42.195 km." },
  { url: LICENSE_PACKAGING, title: "ExampleApp packaging", content: "License: MIT applies to ExampleApp 2.4.0." },
];
const MARATHON_REQUEST = {
  schemaVersion: 2, question: "What is the exact standard marathon distance?", scope: { measurement: "standard race distance" },
  evidence: { criteria: ["Prefer the reference that defines the standard over rounded summaries."] },
  alternatives: [
    { id: "standard", claim: "The standard distance is exactly 42.195 km.", source: { url: MARATHON_STANDARD, title: "Marathon standard" } },
    { id: "rounded", claim: "The standard distance is exactly 42 km." },
  ],
};
const LICENSE_REQUEST = {
  schemaVersion: 2, question: "Which license applies to ExampleApp 2.4.0?", scope: { project: "ExampleApp", version: "2.4.0" },
  alternatives: [
    { id: "mit", claim: "ExampleApp 2.4.0 is licensed under MIT." },
    { id: "gpl", claim: "ExampleApp 2.4.0 is licensed under GPL-3.0." },
  ],
};
const resolutionEnvelope = (request) => ({ schemaVersion: 1, kind: "resolution", request });
/** An alternative as delivered: its id, its claim and, when declared, its source. */
const delivered = ({ id, claim, source }) => (source === undefined ? { id, claim } : { id, claim, source });

/** Engine-shaped judge over `SIDES`; a page outside the table is irrelevant. */
const resolutionJudge = async (input) => ({
  documents: input.documents.map((doc) => {
    const side = SIDES[doc.url]?.[input.fieldId];
    return { evidenceId: doc.evidenceId, relevant: side !== undefined, supportsClaim: side === "supports", refutesClaim: side === "refutes" };
  }),
  attempts: 1,
});

test("resolution kind: a version 2 request selects the supported claim through the shared runtime (file and stdin)", async () => {
  const runtime = makeWorkflowRuntime(RESOLUTION_DOCS, { judge: resolutionJudge });
  for (const [request, winner, fromFile] of [[MARATHON_REQUEST, "standard", true], [LICENSE_REQUEST, "mit", false]]) {
    const { code, parsed, stderr } = fromFile
      ? await withWorkflowFile(resolutionEnvelope(request), (file) => runMain(["investigate", "--workflow", file], { runtime: runtime.factory }))
      : await runMain(["investigate", "--workflow", "-"], { runtime: runtime.factory, stdin: JSON.stringify(resolutionEnvelope(request)) });
    assert.equal(code, 0, stderr);
    assert.equal(parsed.kind, "conflict-resolution");
    assert.equal(parsed.resolution.schemaVersion, 2);
    assert.equal(parsed.resolution.status, "resolved");
    assert.equal(parsed.resolution.selectedId, winner);
    assert.deepEqual(parsed.resolution.alternatives.map(delivered), request.alternatives);
    // Every cited evidence id dereferences to a delivered evidence row.
    const deliveredIds = new Set(parsed.evidence.map((row) => row.evidenceId));
    for (const alternative of parsed.resolution.alternatives) {
      for (const evidenceId of [...alternative.evidence.supporting, ...alternative.evidence.refuting]) {
        assert.ok(deliveredIds.has(evidenceId), `${alternative.id} cites ${evidenceId}`);
      }
    }
    for (const row of parsed.evidence) assert.equal(row.displayContentSha256, sha256(row.content));
    const { resultSha256, ...envelope } = parsed;
    assert.equal(resultSha256, sha256(JSON.stringify(envelope)));
  }
});

test("resolution report is redacted on the same basis as evidence, and the hash binds the redacted object", async () => {
  const runtime = makeWorkflowRuntime(RESOLUTION_DOCS, { judge: resolutionJudge });
  const request = {
    ...MARATHON_REQUEST,
    alternatives: [
      { id: "standard", claim: "The key guard-synthetic-key sets exactly 42.195 km." },
      MARATHON_REQUEST.alternatives[1],
    ],
  };
  const { code, parsed, stderr } = await runMain(["investigate", "--workflow", "-"], {
    runtime: runtime.factory, stdin: JSON.stringify(resolutionEnvelope(request)),
  });
  assert.equal(code, 0, stderr);
  assert.equal(parsed.resolution.selectedId, "standard");
  assert.doesNotMatch(JSON.stringify(parsed), /guard-synthetic-key/);
  assert.match(parsed.resolution.alternatives[0].claim, /REDACTED/);
  const { resultSha256, ...envelope } = parsed;
  assert.equal(resultSha256, sha256(JSON.stringify(envelope)));
});

describe("resolution kind (request version 2) through the compiled command", () => {
  let directory;
  let preload;

  before(async () => {
    directory = await mkdtemp(join(tmpdir(), "scoutline-workflow-resolution-"));
    preload = join(directory, "traffic.mjs");
    await writeFile(preload, [
      'import { appendFileSync } from "node:fs";',
      'const log = (stage) => appendFileSync(process.env.TEST_WORKFLOW_TRAFFIC, stage + "\\n");',
      `const docs = ${JSON.stringify(RESOLUTION_DOCS)};`,
      // Claim phrases keyed by page: which claim a page supports or refutes.
      `const sides = ${JSON.stringify({
        [MARATHON_STANDARD]: { "42.195 km.": "supports", "exactly 42 km.": "refutes" },
        [LICENSE_PACKAGING]: { "under MIT.": "supports", "GPL-3.0.": "refutes" },
      })};`,
      'globalThis.fetch = async (raw, init) => {',
      '  const target = String(raw);',
      '  if (target === "https://api.tavily.com/usage") { log("quota"); throw Error("synthetic quota refusal"); }',
      '  if (target === "https://api.tavily.com/search") {',
      '    log("search");',
      '    return Response.json({ results: docs.map(({ url, title, content }) => ({ url, title, content: content.slice(0, 40) })) });',
      '  }',
      '  if (target === "https://api.tavily.com/extract") {',
      '    log("read");',
      '    const urls = JSON.parse(init.body).urls ?? [];',
      '    return Response.json({ results: docs.filter((doc) => urls.includes(doc.url)).map(({ url, title, content }) => ({ url, title, raw_content: content })) });',
      '  }',
      '  if (target === "https://api.typesafe.ai/v1/systemone") {',
      '    log("judge");',
      // Interruption control: the signal arrives once the declared source is
      // read and retained, during the first judgment.
      '    if (process.env.TEST_WORKFLOW_ABORT === "1") process.emit("SIGINT");',
      '    const { state } = JSON.parse(init.body);',
      '    const answers = {};',
      '    state.sources.forEach((source, i) => {',
      '      const side = Object.entries(sides[source.url] ?? {}).find(([phrase]) => state.requirement.includes(phrase))?.[1];',
      // Under-evidenced control: a page still supports its claim but no
      // page refutes the competitor.
      '      const refutes = side === "refutes" && process.env.TEST_WORKFLOW_UNDER_EVIDENCED !== "1";',
      '      answers[`q${i}r`] = { type: "noul", noul: side === undefined ? 0.02 : 0.98 };',
      '      answers[`q${i}s`] = { type: "noul", noul: side === "supports" ? 0.98 : 0.02 };',
      '      answers[`q${i}f`] = { type: "noul", noul: refutes ? 0.98 : 0.02 };',
      '    });',
      '    return Response.json({ model: "jev-1.13.0", usage: { input_tokens: 1, output_tokens: 1 }, answers });',
      '  }',
      '  log("unexpected"); throw Error("unexpected synthetic transport");',
      '};',
    ].join("\n"));
  });

  after(() => rm(directory, { recursive: true, force: true }));

  /** One compiled-CLI run over the synthetic transport: the exit code, stdout,
   *  the stderr error envelope (its last line; env credentials print a
   *  one-time hint first) and every provider stage that was dispatched. */
  async function dispatch(document, { consent = "1", abort = false, underEvidenced = false, unconfigured = false } = {}) {
    const home = await mkdtemp(join(directory, "run-"));
    const log = join(home, "traffic.log");
    const file = join(home, "workflow.json");
    await writeFile(log, "");
    await writeFile(file, typeof document === "string" ? document : JSON.stringify(document));
    const env = {
      PATH: process.env.PATH, HOME: home, TMPDIR: home,
      SCOUTLINE_CONFIG_DIR: join(home, "config"), SCOUTLINE_CACHE_DIR: join(home, "cache"),
      SCOUTLINE_ARTIFACTS_DIR: join(home, "artifacts"),
      SCOUTLINE_PROVIDER: "tavily", TAVILY_API_KEY: "test-resolution-tavily",
      SCOUTLINE_JUDGE: "typesafe", TYPESAFE_API_KEY: "test-resolution-typesafe", SCOUTLINE_JUDGE_TRANSMIT: consent,
      TEST_WORKFLOW_TRAFFIC: log, TEST_WORKFLOW_ABORT: abort ? "1" : "0", TEST_WORKFLOW_UNDER_EVIDENCED: underEvidenced ? "1" : "0",
    };
    if (unconfigured) {
      for (const key of ["SCOUTLINE_PROVIDER", "TAVILY_API_KEY", "SCOUTLINE_JUDGE", "TYPESAFE_API_KEY", "SCOUTLINE_JUDGE_TRANSMIT"]) delete env[key];
    }
    const result = await execFileP(process.execPath, [
      "--import", preload, join(REPO_ROOT, "packages/scoutline/bin/scoutline.js"), "investigate", "--workflow", file,
    ], { env }).then(
      ({ stdout, stderr }) => ({ code: 0, stdout, stderr }),
      (error) => ({ code: error.code, stdout: error.stdout, stderr: error.stderr }),
    );
    const calls = (await readFile(log, "utf8")).trim().split("\n").filter(Boolean);
    assert.ok(!calls.includes("unexpected"), "every request hit the synthetic transport");
    return { ...result, calls };
  }

  /** A preflight refusal: exit 1, nothing dispatched, no result on stdout, a
   *  VALIDATION_ERROR envelope on stderr. */
  async function refused(document, message, options) {
    const run = await dispatch(document, options);
    assert.equal(run.code, 1);
    assert.deepEqual(run.calls, [], "nothing was searched, read or judged");
    assert.equal(run.stdout, "", "no workflow result is delivered");
    const envelope = JSON.parse(run.stderr.trim().split("\n").at(-1));
    assert.equal(envelope.code, "VALIDATION_ERROR");
    assert.match(envelope.error, message);
    return { run, envelope };
  }

  function assertResolved(run, request, winner, proofUrl) {
    assert.equal(run.code, 0);
    for (const stage of ["search", "read", "judge"]) assert.ok(run.calls.includes(stage), `${stage} reached the workflow`);
    // Each claim is judged at least once (a claim is re-judged when the
    // retained evidence grows, so the count can exceed the claim count).
    assert.ok(run.calls.filter((stage) => stage === "judge").length >= 2, "each claim was judged");
    const parsed = JSON.parse(run.stdout);
    assert.equal(parsed.kind, "conflict-resolution");
    assert.equal(parsed.cancelled, undefined);
    assert.equal(parsed.resolution.schemaVersion, 2);
    assert.equal(parsed.resolution.status, "resolved");
    assert.equal(parsed.resolution.selectedId, winner);
    assert.deepEqual(parsed.resolution.alternatives.map(delivered), request.alternatives);
    // Every cited evidence id dereferences to the delivered page that proved it.
    for (const alternative of parsed.resolution.alternatives) {
      const cited = alternative.id === winner ? alternative.evidence.supporting : alternative.evidence.refuting;
      assert.deepEqual(cited.length, 1);
      assert.equal(parsed.evidence.find((row) => row.evidenceId === cited[0])?.url, proofUrl);
    }
    for (const row of parsed.evidence) assert.equal(row.displayContentSha256, sha256(row.content));
    const { resultSha256, ...envelope } = parsed;
    assert.equal(resultSha256, sha256(JSON.stringify(envelope)));
  }

  /** The issue's version 1 request (#568): two measured distances with the
   *  research question left implicit. */
  const V1_MARATHON = {
    schemaVersion: 1, scope: { entity: "marathon", release: "standard" },
    alternatives: [
      { id: "standard", value: "42.195 km", source: { url: "https://worldathletics.org/disciplines/road-running/marathon" }, scope: { entity: "marathon", release: "standard" } },
      { id: "rounded", value: "42 km", source: { url: "https://www.olympics.com/en/sports/athletics/" }, scope: { entity: "marathon", release: "standard" } },
    ],
  };

  it("resolves the documented example with real search, read and judge dispatches", async () => {
    const example = JSON.parse(INVESTIGATE_WORKFLOW_HELP.match(/^\s*(\{"schemaVersion":1,"kind":"resolution".*\})$/m)?.[1]);
    assert.equal(example.request.schemaVersion, 2);
    const readme = await readFile(join(REPO_ROOT, "packages/scoutline/README.md"), "utf8");
    assert.deepEqual(JSON.parse(readme.match(/^(\{"schemaVersion":1,"kind":"resolution".*\})$/m)?.[1]), example, "the README shows the same request");
    assertResolved(await dispatch(example), example.request, "standard", MARATHON_STANDARD);
  });

  it("resolves a license request through the same command", async () => {
    assertResolved(await dispatch(resolutionEnvelope(LICENSE_REQUEST)), LICENSE_REQUEST, "mit", LICENSE_PACKAGING);
  });

  it("returns an honest partial when no evidence refutes the competitor", async () => {
    for (const [request, supported, blocked] of [[MARATHON_REQUEST, "standard", "rounded"], [LICENSE_REQUEST, "mit", "gpl"]]) {
      const run = await dispatch(resolutionEnvelope(request), { underEvidenced: true });
      assert.equal(run.code, 1);
      assert.ok(run.calls.includes("judge"), "the partial follows a real judgment, not a missing judge");
      const { resolution } = JSON.parse(run.stdout);
      assert.equal(resolution.status, "unresolved");
      assert.equal(resolution.selectedId, undefined);
      assert.deepEqual(resolution.alternatives.map(({ id, verdict, reason }) => [id, verdict, reason]), [
        [supported, "supported", undefined], [blocked, "unresolved", "exhausted"],
      ]);
      assert.deepEqual(resolution.gaps, [
        { requirement: `claim:${blocked}`, reason: "exhausted" },
        { requirement: "selection", reason: `${blocked} is unresolved, not refuted` },
      ]);
    }
  });

  it("refuses version 1 requests with migration help before any search, read or judge", async () => {
    // The third carrier names a claim after the configured key: version 1
    // detection precedes the redaction-basis identifier screen.
    const [standard, rounded] = V1_MARATHON.alternatives;
    for (const request of [V1_MARATHON, { ...V1_MARATHON, domain: "software-release-license" }, { ...V1_MARATHON, alternatives: [{ ...standard, id: "test-resolution-tavily" }, rounded] }]) {
      const { envelope, run } = await refused(resolutionEnvelope(request), /schemaVersion must be the number 2/);
      for (const step of [/version 2/, /question/, /claim/, /evidence\.criteria/, /correction/, /2 or 3/]) assert.match(envelope.help, step);
      assert.doesNotMatch(run.stderr, /identifier cannot be represented/);
    }
    // A malformed request takes precedence over an unset provider.
    await refused(resolutionEnvelope(V1_MARATHON), /schemaVersion must be the number 2/, { unconfigured: true });
  });

  it("refuses version 2 requests that still carry version 1 fields before any dispatch", async () => {
    const [standard, rounded] = MARATHON_REQUEST.alternatives;
    for (const carrier of [
      { ...MARATHON_REQUEST, domain: "software-release-license" },
      { ...MARATHON_REQUEST, alternatives: [{ id: "standard", value: "42.195 km" }, rounded] },
      { ...MARATHON_REQUEST, alternatives: [{ id: "standard", claim: standard.claim, correctionOf: "rounded" }, rounded] },
      { ...MARATHON_REQUEST, alternatives: [{ id: "standard", claim: standard.claim, mirrors: [] }, rounded] },
    ]) {
      await refused(resolutionEnvelope(carrier), /unsupported/);
    }
  });

  it("refuses invalid version 2 shapes before any dispatch", async () => {
    const [standard, rounded] = MARATHON_REQUEST.alternatives;
    for (const [carrier, message] of [
      [{ ...MARATHON_REQUEST, question: undefined }, /question must be a non-empty string/],
      [{ ...MARATHON_REQUEST, alternatives: [standard] }, /2 to 3 claims/],
      [{ ...MARATHON_REQUEST, alternatives: [standard, rounded, { id: "miles", claim: "A mile claim." }, { id: "fourth", claim: "A fourth claim." }] }, /2 to 3 claims/],
      [{ ...MARATHON_REQUEST, alternatives: [standard, { ...rounded, id: "standard" }] }, /unique/],
      [{ ...MARATHON_REQUEST, alternatives: [{ id: "standard", claim: standard.claim, source: { url: "http://192.168.1.4/notice" } }, rounded] }, /URL admission/],
      [{ ...MARATHON_REQUEST, alternatives: [{ id: "standard", claim: standard.claim, source: { url: "https://user:secret-token@example.org/notice" } }, rounded] }, /URL admission/],
      [{ ...MARATHON_REQUEST, limits: { maxSearchAttempts: 8 } }, /engine ceiling/],
    ]) {
      const { run } = await refused(resolutionEnvelope(carrier), message);
      assert.doesNotMatch(run.stderr, /secret-token/, "no credential material echoed");
    }
  });

  it("without judge consent reports an honest partial and dispatches no judge", async () => {
    const run = await dispatch(resolutionEnvelope(MARATHON_REQUEST), { consent: "0" });
    assert.equal(run.code, 1);
    assert.ok(run.calls.includes("search") && run.calls.includes("read"));
    assert.ok(!run.calls.includes("judge"));
    const { resolution } = JSON.parse(run.stdout);
    assert.equal(resolution.status, "unresolved");
    assert.equal(resolution.selectedId, undefined);
    assert.deepEqual(resolution.alternatives.map(({ id, verdict, reason }) => [id, verdict, reason]), [
      ["standard", "unresolved", "no_semantic_judge"], ["rounded", "unresolved", "no_semantic_judge"],
    ]);
    const notice = "semantic judging disabled; enable with SCOUTLINE_JUDGE_TRANSMIT=1 or run `scoutline init`";
    assert.equal(run.stderr.split("\n").filter((line) => line === notice).length, 1, run.stderr);
  });

  it("returns 130 on interruption with retained evidence, measured usage and no selection", async () => {
    const run = await dispatch(resolutionEnvelope(MARATHON_REQUEST), { abort: true });
    assert.equal(run.code, 130);
    const parsed = JSON.parse(run.stdout);
    assert.equal(parsed.kind, "conflict-resolution");
    assert.equal(parsed.cancelled, true);
    assert.equal(parsed.resolution, null, "a cancelled run projects no resolution");
    assert.equal(parsed.evidence.length, 1, "evidence read before the interrupt is retained");
    assert.ok(parsed.measurement.physical.stages.acquisition >= 1);
    const { resultSha256, ...envelope } = parsed;
    assert.equal(resultSha256, sha256(JSON.stringify(envelope)));
  });
});

// ---------------------------------------------------------------------------
// Cancellation (blocked stdin settles 130)
// ---------------------------------------------------------------------------

test("blocked stdin with a user interrupt settles exit 130", async () => {
  const stdout = [], stderr = [];
  let fire;
  const invocation = {
    stdoutIsTTY: false,
    stdinIsTTY: false,
    readStdin: (_max, signal) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(Object.assign(new Error("stdin aborted"), { name: "AbortError" })));
      }),
    writeStdout: (v) => stdout.push(v),
    writeStderr: (v) => stderr.push(v),
    runQuietly: async (op) => op(),
    setExitCode: () => {},
  };
  const deps = hermeticMainDeps({
    invocation,
    env: { ...ENV },
    requirementsUserInterrupt: (onInterrupt) => {
      fire = onInterrupt;
      return () => {};
    },
  });
  const pending = main(["investigate", "--workflow", "-"], deps);
  await new Promise((resolve) => setImmediate(resolve));
  fire();
  const code = await pending;
  assert.equal(code, 130, stderr.join(""));
});

test("local audit cannot inherit a repository from GIT_DIR", async () => {
  const revision = await headRevision();
  const { stdout } = await execFileP("git", ["-C", REPO_ROOT, "rev-parse", "--absolute-git-dir"]);
  const directory = await mkdtemp(join(tmpdir(), "scoutline-audit-nonrepo-"));
  try {
    await withWorkflowFile({
      schemaVersion: 1, kind: "audit",
      request: {
        repository: "local", revision, localRepositoryPath: directory,
        claims: [{
          id: "literal", text: "The package names Scoutline.", proofClass: "literal",
          checks: [{ path: "packages/scoutline/package.json", allOf: ["scoutline"] }],
        }],
      },
    }, async (file) => {
      await assert.rejects(execFileP(process.execPath, [
        join(REPO_ROOT, "packages/scoutline/bin/scoutline.js"), "investigate", "--workflow", file,
      ], {
        env: { PATH: process.env.PATH, HOME: directory, TMPDIR: directory,
          SCOUTLINE_CONFIG_DIR: join(directory, "config"), GIT_DIR: stdout.trim(),
          NODE_OPTIONS: process.env.NODE_OPTIONS },
      }), (error) => error.code === 1 && /VALIDATION_ERROR/.test(error.stderr));
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("workflow stdout digests bind the final redacted evidence", async () => {
  const document = {
    schemaVersion: 1, kind: "extraction",
    request: {
      manifestText: MANIFEST_TEXT + "Note: REDACTED\n",
      admission: { materialClass: "synthetic", claimedUrl: "https://offline.test/manifest", title: "Manifest" },
    },
  };
  const result = await runMain(["investigate", "--workflow", "-"], {
    env: { Z_AI_API_KEY: "REDACTED" },
    stdin: JSON.stringify(document),
  });
  assert.equal(result.code, 1, result.stderr);
  const { resultSha256, ...body } = result.parsed;
  assert.equal(resultSha256, sha256(JSON.stringify(body)));
  for (const evidence of body.evidence) {
    assert.equal(evidence.displayContentSha256, sha256(evidence.content));
    assert.equal(evidence.displayByteLength, Buffer.byteLength(evidence.content, "utf8"));
  }
});

test("workflow interrupt callback settles even a blocked stdin adapter", { timeout: 2000 }, async () => {
  const { adapter, stderr } = makeAdapter();
  let interrupt;
  const deps = hermeticMainDeps({ invocation: {
    ...adapter,
    readStdin: () => {
      queueMicrotask(() => interrupt());
      return new Promise(() => {});
    },
  }, env: {} });
  deps.requirementsUserInterrupt = (cancel) => {
    interrupt = cancel;
    return () => {};
  };
  const watchdog = AbortSignal.timeout(500);
  const result = await Promise.race([
    main(["investigate", "--workflow", "-"], deps),
    new Promise((resolve) => watchdog.addEventListener("abort", () => resolve("blocked"), { once: true })),
  ]);
  assert.equal(result, 130, stderr.join(""));
});

test("monitor rejects credential-named field identities before runtime or publication", async () => {
  const stateRoot = await mkdtemp(join(tmpdir(), "scoutline-monitor-identity-"));
  try {
    const runtime = makeWorkflowRuntime([]);
    const { code, stderr } = await runMain(["investigate", "--workflow", "-"], {
      runtime: runtime.factory,
      stdin: JSON.stringify({
        schemaVersion: 1, kind: "monitor",
        request: {
          monitorId: "my-monitor", stateRoot,
          definition: { ...MONITOR_DEFINITION, requirements: { token: MONITOR_DEFINITION.requirements.csv } },
        },
      }),
    });
    assert.equal(code, 1);
    assert.match(stderr, /VALIDATION_ERROR/);
    assert.equal(runtime.calls.runtime, 0);
  } finally {
    await rm(stateRoot, { recursive: true, force: true });
  }
});

test("workflow saves the same hash-bound redacted data it emits", async () => {
  const directory = await mkdtemp(join(tmpdir(), "scoutline-workflow-save-"));
  try {
    const target = join(directory, "saved.json");
    const { code, parsed, stderr } = await runMain(
      ["investigate", "--workflow", "-", "--save", target], {
        env: { Z_AI_API_KEY: "REDACTED", SCOUTLINE_ARTIFACTS_DIR: join(directory, "artifacts") },
        stdin: JSON.stringify({
          schemaVersion: 1, kind: "extraction",
          request: { manifestText: MANIFEST_TEXT + "Note: REDACTED\n",
            admission: { materialClass: "public", claimedUrl: "https://offline.test/note", title: "Release note" } },
        }),
      },
    );
    assert.equal(code, 1, stderr);
    const saved = JSON.parse(await readFile(target, "utf8")).result;
    assert.deepEqual(saved, parsed);
    const { resultSha256, ...body } = saved;
    assert.equal(resultSha256, sha256(JSON.stringify(body)));
    assert.equal(body.evidence[0].displayContentSha256, sha256(body.evidence[0].content));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("bad runtime telemetry refuses a monitor tick before publication", async () => {
  const stateRoot = await mkdtemp(join(tmpdir(), "scoutline-monitor-accounting-"));
  try {
    const runtime = makeWorkflowRuntime(
      [{ url: "https://offline.test/release", title: "Release", content: "ExampleApp 2.4.0 supports CSV export." }],
      { judge: async (input) => ({
        documents: input.documents.map((doc) => ({
          evidenceId: doc.evidenceId, relevant: true, supportsClaim: true, refutesClaim: false,
        })),
        attempts: "malformed",
      }) },
    );
    const { code, parsed, stderr } = await runMain(["investigate", "--workflow", "-"], {
      runtime: runtime.factory,
      stdin: JSON.stringify({
        schemaVersion: 1, kind: "monitor",
        request: { monitorId: "my-monitor", stateRoot, definition: MONITOR_DEFINITION },
      }),
    });
    assert.equal(code, 1);
    assert.equal(parsed, null);
    assert.match(stderr, /physical|attempt/i);
    assert.deepEqual(await readdir(stateRoot), []);
  } finally {
    await rm(stateRoot, { recursive: true, force: true });
  }
});

test("request preflight rejects before the runtime factory", async () => {
  const runtime = makeWorkflowRuntime([]);
  const rejects = [
    ["monitor", { monitorId: "valid", stateRoot: "/unused", definition: {} }],
    // Resolution: the published version 1 license shape, a version 2 request
    // still carrying the license domain, and a version 2 request with one claim.
    ["resolution", { schemaVersion: 1, scope: { entity: "ExampleApp", release: "2.4.0" }, alternatives: [
      { id: "notice", value: "GPL-3.0", source: { url: "https://releases.example.test/exampleapp/2.4.0/notice" }, scope: { entity: "ExampleApp", release: "2.4.0" } }] }],
    ["resolution", { ...LICENSE_REQUEST, domain: "software-release-license" }],
    ["resolution", { ...LICENSE_REQUEST, alternatives: [LICENSE_REQUEST.alternatives[0]] }],
    ["extraction", { manifestText: "x".repeat(16_385),
      admission: { materialClass: "synthetic", claimedUrl: "https://offline.test/note", title: "Release note" } }],
  ];
  for (const [kind, request] of rejects) {
    const { code, stderr } = await runMain(["investigate", "--workflow", "-"], {
      runtime: runtime.factory, stdin: JSON.stringify({ schemaVersion: 1, kind, request }),
    });
    assert.equal(code, 1);
    assert.match(stderr, /VALIDATION_ERROR/);
  }
  assert.equal(runtime.calls.runtime, 0);
});

test("invalid and local-only workflows do not refresh provider quotas", async () => {
  const directory = await mkdtemp(join(tmpdir(), "scoutline workflow local only "));
  try {
    const log = join(directory, "traffic.log");
    const preload = join(directory, "observe-traffic.mjs");
    await writeFile(log, "");
    await writeFile(preload, [
      'import { appendFileSync } from "node:fs";',
      'globalThis.fetch = () => {',
      '  appendFileSync(process.env.SCOUTLINE_TEST_TRAFFIC, "fetch\\n");',
      '  throw new Error("Synthetic test refused a provider request");',
      '};',
    ].join("\n"));
    const env = {
      PATH: process.env.PATH,
      HOME: directory,
      TMPDIR: directory,
      SCOUTLINE_CONFIG_DIR: join(directory, "config"),
      SCOUTLINE_TEST_TRAFFIC: log,
      JINA_API_KEY: "synthetic-jina-quota-key",
    };
    const bin = join(REPO_ROOT, "packages/scoutline/bin/scoutline.js");
    const run = (file) => execFileP(process.execPath, ["--import", preload, bin, "investigate", "--workflow", file], { env });
    await withWorkflowFile("{invalid", async (file) => {
      await assert.rejects(run(file), (error) => error.code === 1 && /VALIDATION_ERROR/.test(error.stderr));
    });
    await withWorkflowFile({
      schemaVersion: 1, kind: "extraction",
      request: { manifestText: MANIFEST_TEXT,
        admission: { materialClass: "synthetic", claimedUrl: "https://offline.test/manifest", title: "Manifest" } },
    }, async (file) => {
      await assert.rejects(run(file), (error) =>
        error.code === 1 && JSON.parse(error.stdout).result.status === "partial");
    });
    assert.equal(await readFile(log, "utf8"), "");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("local Git audit reports a deadline cutoff and preserves completed claims", {
  skip: process.platform === "win32",
  timeout: 8000,
}, async (t) => {
  const revision = await headRevision();
  const { stdout } = await execFileP("which", ["git"]);
  const git = stdout.trim();
  const directory = await mkdtemp(join(tmpdir(), "scoutline-audit-deadline-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const firstPath = "packages/scoutline/package.json";
  const secondPath = "packages/scoutline/src/lib/errors.ts";
  const envelope = {
    schemaVersion: 1,
    kind: "audit",
    request: {
      repository: "scoutline", revision, localRepositoryPath: REPO_ROOT,
      claims: [
        { id: "package", text: "Package name", proofClass: "literal", checks: [{ path: firstPath, allOf: ["scoutline"] }] },
        { id: "errors", text: "Error declaration", proofClass: "literal", checks: [{ path: secondPath, allOf: ["ValidationError"] }] },
      ],
    },
  };
  const run = () => runMain(["investigate", "--workflow", "-"], { stdin: JSON.stringify(envelope) });
  const control = await run();
  assert.equal(control.code, 0, control.stderr);

  const entered = join(directory, "entered");
  const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
  await writeFile(join(directory, "git"), [
    "#!/bin/sh",
    'for arg; do',
    `  if [ "$arg" = ${quote(secondPath)} ]; then`,
    `    : > ${quote(entered)}`,
    "    exec sleep 30",
    "  fi",
    "done",
    `exec ${quote(git)} "$@"`,
  ].join("\n") + "\n", { mode: 0o700 });
  const oldPath = process.env.PATH;
  const deadline = new AbortController();
  const actualTimeout = AbortSignal.timeout;
  const timeout = t.mock.method(AbortSignal, "timeout", (ms) => ms === 10000 ? deadline.signal : actualTimeout(ms));
  const bound = setTimeout(() => deadline.abort(), 3500);
  let task;
  try {
    process.env.PATH = directory + ":" + oldPath;
    task = run();
    for (;;) {
      const reached = await stat(entered).then(() => true, () => false);
      if (reached) break;
      assert.equal(deadline.signal.aborted, false, "Git must enter the second path before the synthetic timeout");
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    deadline.abort(new DOMException("Synthetic audit deadline", "TimeoutError"));
    const { code, parsed, stderr } = await task;
    assert.equal(code, 1, stderr);
    assert.deepEqual(parsed.report.claims.map(({ status }) => status), ["supported", "unresolved"]);
    const cutoff = parsed.report.coverageNotes.find((note) => /reached its read deadline/.test(note));
    assert.ok(cutoff.includes(secondPath));
    assert.ok(!cutoff.includes(firstPath));
  } finally {
    clearTimeout(bound);
    deadline.abort();
    if (task !== undefined) await task.catch(() => undefined);
    process.env.PATH = oldPath;
    timeout.mock.restore();
  }
});

test("compiled workflow quota cadence requires successful provider acquisition", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "scoutline-workflow-quota-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const preload = join(directory, "quota-fixture.mjs");
  await writeFile(preload, [
    'import { appendFileSync } from "node:fs";',
    'const log = (stage) => appendFileSync(process.env.TEST_WORKFLOW_TRAFFIC, stage + "\\n");',
    'const url = "https://fixture.example.com/releases/2.4.0";',
    'const text = "ExampleApp Community 2.4.0 on Linux supports CSV export.";',
    'globalThis.fetch = async (raw, init) => {',
    '  const target = String(raw);',
    '  if (target === "https://api.tavily.com/usage") { log("quota"); throw Error("synthetic quota refusal"); }',
    '  if (target === "https://api.tavily.com/search") {',
    '    log("search"); return Response.json({ results: [{ url, title: "Notes", content: text }] });',
    '  }',
    '  if (target === "https://api.tavily.com/extract") {',
    '    log("read");',
    '    if (process.env.TEST_WORKFLOW_ABORT === "1") process.emit("SIGINT");',
    '    return Response.json({ results: [{ url, title: "Notes", raw_content: text }] });',
    '  }',
    '  if (target === "https://api.typesafe.ai/v1/systemone") {',
    '    log("judge");',
    '    const ids = Object.keys(JSON.parse(init.body).questions);',
    '    return Response.json({ model: "jev-1.13.0", usage: { input_tokens: 1, output_tokens: 1 },',
    '      answers: Object.fromEntries(ids.map((id) => [id, { type: "noul", noul: /[cf]$/.test(id) ? 0.02 : 0.98 }])) });',
    '  }',
    '  log("unexpected"); throw Error("unexpected synthetic transport");',
    '};',
  ].join("\n"));

  const revision = await headRevision();
  const comparison = { schemaVersion: 1, kind: "comparison", request: COMPARISON_REQUEST };
  const run = async (name, profile, request, { consent = "1", exit = 0, abort = false } = {}) => {
    const log = join(directory, name + ".log");
    const envelope = join(directory, name + ".json");
    const home = join(directory, profile);
    await writeFile(log, "");
    await writeFile(envelope, JSON.stringify(request));
    const env = {
      PATH: process.env.PATH, HOME: home, TMPDIR: directory,
      SCOUTLINE_CONFIG_DIR: join(home, "config"),
      SCOUTLINE_CACHE_DIR: join(home, "cache"),
      SCOUTLINE_ARTIFACTS_DIR: join(home, "artifacts"),
      SCOUTLINE_PROVIDER: "tavily", TAVILY_API_KEY: "test-workflow-tavily",
      SCOUTLINE_JUDGE: "typesafe", TYPESAFE_API_KEY: "test-workflow-typesafe",
      SCOUTLINE_JUDGE_TRANSMIT: consent, TEST_WORKFLOW_TRAFFIC: log, TEST_WORKFLOW_ABORT: abort ? "1" : "0",
    };
    const code = await execFileP(process.execPath, [
      "--import", preload, join(REPO_ROOT, "packages/scoutline/bin/scoutline.js"),
      "investigate", "--workflow", envelope, "--save", join(directory, name + ".saved.json"),
    ], { env }).then(() => 0, (error) => error.code);
    assert.equal(code, exit, name);
    const calls = (await readFile(log, "utf8")).trim().split("\n").filter(Boolean);
    assert.ok(!calls.includes("unexpected"), name);
    return calls;
  };

  const provider = await run("with-acquisition", "cache", comparison);
  assert.ok(provider.includes("search") && provider.includes("read") && provider.includes("judge"));
  assert.equal(provider.filter((call) => call === "quota").length, 1);
  const providerLog = JSON.parse(await readFile(join(directory, "cache", "artifacts", "index.json"), "utf8"));
  assert.equal(providerLog.entries[0].provider.effective, "tavily");
  const cached = await run("cache-only", "cache", comparison);
  assert.ok(cached.includes("judge"));
  assert.ok(cached.every((call) => call === "judge"));
  const partial = await run("partial-acquisition", "partial", comparison, { consent: "0", exit: 1 });
  assert.ok(partial.includes("search") && partial.includes("read"));
  assert.ok(!partial.includes("quota"));
  const interrupted = await run("interrupted", "interrupted", comparison, { abort: true, exit: 130 });
  assert.ok(interrupted.includes("read"));
  assert.ok(!interrupted.includes("quota"));
  const judgeOnly = await run("judge-only", "extraction", extractionDocument());
  assert.deepEqual(judgeOnly, ["judge", "judge"]);
  const audit = await run("local-audit", "audit", {
    schemaVersion: 1, kind: "audit", request: {
      repository: "scoutline", revision, localRepositoryPath: REPO_ROOT,
      claims: [{ id: "package", text: "The manifest names Scoutline", proofClass: "literal",
        checks: [{ path: "packages/scoutline/package.json", allOf: ["scoutline"] }] }],
    },
  });
  assert.deepEqual(audit, []);
});

test("interrupting an entered extraction judge returns 130 and stops new dispatches", async () => {
  let interrupt;
  const signals = [];
  const runtime = makeWorkflowRuntime([], {
    candidateJudge: async (input, options) => {
      signals.push(options.signal);
      interrupt();
      return {
        model: "workflow-fake-judge", attempts: 1, elapsedMs: 1,
        usage: { inputTokens: 2, outputTokens: 2 },
        requestSha256: "interrupted-workflow-fixture",
        answers: Object.fromEntries(input.candidates.flatMap((_candidate, i) => [
          [`q${i}s`, { type: "noul", noul: 0.97 }],
          [`q${i}c`, { type: "noul", noul: 0.03 }],
        ])),
      };
    },
  });
  const { adapter, stdout, stderr } = makeAdapter({ stdin: JSON.stringify({
    schemaVersion: 1, kind: "extraction",
    request: {
      manifestText: MANIFEST_TEXT,
      admission: { materialClass: "synthetic", claimedUrl: "https://offline.test/manifest", title: "Manifest" },
    },
  }) });
  const deps = hermeticMainDeps({ invocation: adapter, env: { ...ENV } });
  deps.requirementsRuntime = runtime.factory;
  deps.requirementsUserInterrupt = (cancel) => {
    interrupt = cancel;
    return () => {};
  };
  assert.equal(await main(["investigate", "--workflow", "-"], deps), 130, stderr.join(""));
  assert.equal(signals.length, 1);
  assert.equal(signals[0].aborted, true);
  const { measurement, evidence } = JSON.parse(stdout.join(""));
  assert.equal(measurement.physical.stages.judge, 1);
  assert.equal(evidence.length, 1);
});

test("resolution refuses IDs that would collapse to the same redaction marker", async () => {
  const runtime = makeWorkflowRuntime([]);
  const { code, stderr, parsed } = await runMain(["investigate", "--workflow", "-"], {
    env: { ...ENV, Z_AI_API_KEY: "first-synthetic-id", EXA_API_KEY: "second-synthetic-id" },
    runtime: runtime.factory,
    stdin: JSON.stringify(resolutionEnvelope({
      schemaVersion: 2, question: MARATHON_REQUEST.question, alternatives: [
        { id: "first-synthetic-id", claim: "The distance is exactly 42.195 km." },
        { id: "second-synthetic-id", claim: "The distance is exactly 42 km.", source: { url: MARATHON_STANDARD } },
      ],
    })),
  });
  assert.equal(code, 1);
  assert.match(stderr, /VALIDATION_ERROR/);
  assert.doesNotMatch(stderr, /first-synthetic-id|second-synthetic-id/);
  assert.equal(parsed, null);
  assert.equal(runtime.calls.runtime, 0);
});

test("workflow forwards --no-cache and rejects missing or duplicate sources", async () => {
  const runtime = makeWorkflowRuntime([]);
  const noCache = [];
  const factory = (context) => {
    noCache.push(context.noCache);
    return runtime.factory(context);
  };
  const stdin = JSON.stringify({ schemaVersion: 1, kind: "comparison", request: COMPARISON_REQUEST });
  const { parsed, stderr } = await runMain(["investigate", "--workflow", "-", "--no-cache"], { stdin, runtime: factory });
  assert.equal(parsed?.kind, "evidence-comparison", stderr);
  assert.deepEqual(noCache, [true]);

  for (const [flags, message] of [
    [["--workflow"], /requires a file path/],
    [["--workflow", "first.json", "--workflow", "second.json"], /exactly one --workflow/],
    [["--workflow", "-", "--cache", "--no-cache"], /Unsupported workflow flag/],
  ]) {
    const result = await runMain(["investigate", ...flags], { stdin, runtime: factory });
    assert.equal(result.code, 1);
    assert.match(result.stderr, message);
  }
  assert.deepEqual(noCache, [true]);
});

test("production extraction accounts for actual native judge attempts", async () => {
  const directory = await mkdtemp(join(tmpdir(), "scoutline-workflow-native-count-"));
  try {
    const log = join(directory, "judge.log");
    const preload = join(directory, "judge.mjs");
    await writeFile(log, "");
    await writeFile(preload, [
      'import { appendFileSync } from "node:fs";',
      'globalThis.fetch = async (url, init) => {',
      '  if (String(url) !== "https://api.typesafe.ai/v1/systemone" || init.method !== "POST") throw new Error("Unexpected traffic");',
      '  appendFileSync(process.env.TEST_NATIVE_COUNT, "judge\\n");',
      '  const questions = JSON.parse(init.body).questions;',
      '  return Response.json({ model: "jev-1.13.0", usage: { input_tokens: 1, output_tokens: 1 },',
      '    answers: Object.fromEntries(Object.keys(questions).map((id) => [id, { type: "noul", noul: id.endsWith("c") ? 0.02 : 0.98 }])) });',
      '};',
    ].join("\n"));
    await withWorkflowFile({
      schemaVersion: 1, kind: "extraction",
      request: { manifestText: MANIFEST_TEXT,
        admission: { materialClass: "synthetic", claimedUrl: "https://offline.test/manifest", title: "Manifest" } },
    }, async (file) => {
      const { stdout } = await execFileP(process.execPath, [
        "--import", preload, join(REPO_ROOT, "packages/scoutline/bin/scoutline.js"),
        "investigate", "--workflow", file,
      ], {
        env: { PATH: process.env.PATH, HOME: directory, TMPDIR: directory,
          SCOUTLINE_CONFIG_DIR: join(directory, "config"), TEST_NATIVE_COUNT: log,
          SCOUTLINE_JUDGE: "typesafe", SCOUTLINE_JUDGE_TRANSMIT: "1", TYPESAFE_API_KEY: "synthetic-judge-key" },
      });
      const { measurement, result } = JSON.parse(stdout);
      const dispatched = (await readFile(log, "utf8")).trim().split("\n").length;
      assert.equal(dispatched, 2);
      assert.equal(result.status, "complete");
      assert.deepEqual(measurement.physical.stages, { acquisition: 0, judge: dispatched, producer: 0 });
      assert.equal(measurement.physical.total, dispatched);
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Typed cancellation settlement (USER_CANCELLED, exit 130, no HTTP status)
// through the REAL main() dispatcher. The legacy owned.settle() classified
// extraction interrupts as ValidationError/400 with exit 130 and replaced
// the manifest seam's typed cancellation in the catch; these pins hold the
// typed settlement, the measurement-fault precedence, and the earned
// partial-data path.
// ---------------------------------------------------------------------------

function parseStderrEnvelope(stderrText) {
  const line = stderrText.trim().split("\n").filter(Boolean).pop();
  return line === undefined ? null : JSON.parse(line);
}

function extractionDocument() {
  return {
    schemaVersion: 1, kind: "extraction",
    request: {
      manifestText: MANIFEST_TEXT,
      admission: { materialClass: "synthetic", claimedUrl: "https://offline.test/manifest", title: "Manifest" },
    },
  };
}

test("interrupt during asynchronous composition settles USER_CANCELLED/130 with no HTTP status", async () => {
  let interrupt;
  let composedEntered = false;
  const runtime = {
    factory: () => {
      composedEntered = true;
      interrupt();
      // Composition resolves normally; the typed checkpoint AFTER
      // composition is what must observe the interrupt.
      return makeWorkflowRuntime([]).factory();
    },
  };
  const { adapter, stderr } = makeAdapter({ stdin: JSON.stringify(extractionDocument()) });
  const deps = hermeticMainDeps({ invocation: adapter, env: { ...ENV } });
  deps.requirementsRuntime = runtime.factory;
  deps.requirementsUserInterrupt = (cancel) => { interrupt = cancel; return () => {}; };
  const code = await main(["investigate", "--workflow", "-"], deps);
  assert.equal(code, 130, stderr.join(""));
  assert.ok(composedEntered, "composition must have begun (post-kind checkpoint under test)");
  const envelope = parseStderrEnvelope(stderr.join(""));
  assert.ok(envelope, "an error envelope must be serialized to stderr");
  assert.equal(envelope.success, false);
  assert.equal(envelope.code, "USER_CANCELLED");
  assert.equal("statusCode" in envelope, false, "a user interrupt carries no HTTP status");
  assert.match(envelope.error, /interrupted by user/);
});

// Direct typed manifest throw, public reachability (analysis, no seam
// created for coverage): between the post-composition checkpoint and
// investigateReleaseManifest's synchronous abort checks there is NO
// await, so no event-loop turn can interleave an interrupt there — the
// callable's CancellationError is not publicly reachable through main()
// without a new async seam. The catch's preservation branch is
// defense-in-depth; its observable siblings (typed checkpoint, fault
// precedence, interrupt settlement) are all proven through main below,
// and the callable's typed throw is pinned in document-manifest.test.js.

test("interrupt during the awaited quota-snapshot composition settles typed 130, no dispatch, drained late settlement", { timeout: 4000 }, async () => {
  let interrupt;
  let unregisterCount = 0;
  let releaseSnapshot;
  let handedOffSnapshot = false;
  // Late REJECTION is the stronger drain witness: the race-lost snapshot
  // work must be OBSERVED by raceWithInterrupt (void work.catch) so its
  // eventual rejection never escapes as an unhandled rejection.
  const snapshotGate = new Promise((_resolve, reject) => {
    releaseSnapshot = () => reject(new Error("snapshot settled late after the interrupt"));
  });
  let markEntered;
  const snapshotEntered = new Promise((resolve) => { markEntered = resolve; });
  const runtime = makeWorkflowRuntime([]);
  let factoryEntered = 0;
  const { adapter, stderr } = makeAdapter({ stdin: JSON.stringify(extractionDocument()) });
  const deps = hermeticMainDeps({ invocation: adapter, env: { ...ENV } });
  deps.requirementsRuntime = () => { factoryEntered += 1; return runtime.factory(); };
  // No already-populated quotaState: composition MUST await the injected
  // snapshot read. The read itself marks the ENTRY — resolved the moment
  // the await is entered, no timer guessing.
  deps.readRequirementsQuotaSnapshot = () => {
    handedOffSnapshot = true;
    markEntered();
    return snapshotGate;
  };
  deps.requirementsUserInterrupt = (cancel) => {
    interrupt = cancel;
    return () => { unregisterCount += 1; };
  };
  const pending = main(["investigate", "--workflow", "-"], deps);
  try {
    // Bounded entry: if main settles before composition ever entered the
    // snapshot await, that is a routing regression — fail loudly.
    const entryRace = await Promise.race([
      snapshotEntered.then(() => "entered"),
      pending.then((code) => `main-settled-before-entry(${code})`),
    ]);
    assert.equal(entryRace, "entered");
    // Fire the owned interrupt while the snapshot await is pending.
    interrupt();
    // Bounded post-interrupt settlement (test-level timeout above).
    const code = await pending;
    assert.equal(code, 130, stderr.join(""));
    assert.equal(factoryEntered, 0, "no runtime factory may run after the interrupt (cleanup without dispatch)");
    const envelope = parseStderrEnvelope(stderr.join(""));
    assert.ok(envelope, "an error envelope must be serialized to stderr");
    assert.equal(envelope.success, false);
    assert.equal(envelope.code, "USER_CANCELLED");
    assert.equal("statusCode" in envelope, false, "a user interrupt carries no HTTP status");
    assert.match(envelope.error, /interrupted by user/);
    assert.equal(unregisterCount, 1, "the external interrupt unregister ran exactly once");
  } finally {
    // Drain in finally: a regression that fails an assertion above must
    // not hang or leak the gated snapshot — release it and let the
    // observed-late-settlement path complete.
    if (handedOffSnapshot) releaseSnapshot();
    await new Promise((resolve) => setImmediate(() => setImmediate(resolve)));
  }
});

for (const [interruptAt, expectedStatus] of [[1, "partial"], [2, "complete"]]) {
  test(`extraction interrupt on judgment ${interruptAt} saves ${expectedStatus} data at 130`, async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "scoutline-extraction-interrupt-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const saved = join(dir, "saved.json");
    let interrupt;
    const seen = [];
    let dispatches = 0;
    const world = makeWorkflowRuntime([]);
    const runtime = {
      factory: () => ({
        ...world.factory(),
        engineDeps: {
          ...world.factory().engineDeps,
          candidateJudge: async (input, options) => {
            dispatches += 1;
            if (dispatches === interruptAt) interrupt();
            seen.push(options?.signal?.aborted === true);
            return world.factory().engineDeps.candidateJudge(input);
          },
        },
      }),
    };
    const { adapter, stdout, stderr } = makeAdapter({ stdin: JSON.stringify(extractionDocument()) });
    const deps = hermeticMainDeps({ invocation: adapter, env: { ...ENV, SCOUTLINE_ARTIFACTS_DIR: join(dir, "artifacts") } });
    deps.requirementsRuntime = runtime.factory;
    deps.requirementsUserInterrupt = (cancel) => { interrupt = cancel; return () => {}; };
    const code = await main(["investigate", "--workflow", "-", "--save", saved], deps);
    assert.equal(code, 130, stderr.join(""));
    assert.equal(seen.length, interruptAt);
    assert.deepEqual(seen, interruptAt === 1 ? [true] : [false, true],
      "the selected dispatch observed the aborted owned signal");
    const body = JSON.parse(stdout.join(""));
    assert.equal(body.kind, "manifest-extraction");
    assert.equal(body.cancelled, true);
    assert.equal(body.stopReason, "cancelled");
    assert.equal(body.result.status, expectedStatus);
    if (expectedStatus === "complete") {
      assert.deepEqual(body.result.data, { version: "2.4.0", license: "MIT" });
    }
    assert.deepEqual(JSON.parse(await readFile(saved, "utf8")).result, body);
    assert.ok(body.evidence.length >= 1, "earned evidence is preserved");
    assert.ok(body.measurement !== undefined, "earned measurement is preserved");
    // Earned audit rows as exposed by the projection: the dispatched judge
    // is accounted in the composed physical observation.
    assert.equal(body.measurement.physical.stages.judge, interruptAt,
      "the dispatched judge work is accounted");
    assert.ok(Array.isArray(body.measurement.physical.attempts), "attempt audit rows are exposed");
  });
}

test("genuine extraction validation failures keep VALIDATION_ERROR/400/exit 1", async () => {
  const bad = {
    schemaVersion: 1, kind: "extraction",
    request: { admission: { materialClass: "synthetic", claimedUrl: "https://offline.test/m", title: "m" } },
  };
  const { adapter, stderr } = makeAdapter({ stdin: JSON.stringify(bad) });
  const deps = hermeticMainDeps({ invocation: adapter, env: { ...ENV } });
  const code = await main(["investigate", "--workflow", "-"], deps);
  assert.equal(code, 1);
  const envelope = parseStderrEnvelope(stderr.join(""));
  assert.equal(envelope.code, "VALIDATION_ERROR");
  assert.equal(envelope.statusCode, 400);
});

test("a measurement fault outranks the simultaneous interrupt", async () => {
  let interrupt;
  // The composed countingSeam records a measurement fault when the judge's
  // declared attempt count is malformed (attempts: 1.5 is not a safe
  // integer). The judge ALSO fires the user interrupt on the same
  // dispatch: the run completes with the judge error audited, then
  // workflowMeasurement -> composed.finalCheck() throws the recorded
  // fault — visible as VALIDATION_ERROR/exit 1, never reclassified as
  // USER_CANCELLED, and never masked by the interrupt's 130 settlement.
  const world = makeWorkflowRuntime([]);
  const runtime = {
    factory: (context) => {
      const built = world.factory(context);
      return {
        ...built,
        engineDeps: {
          ...built.engineDeps,
          candidateJudge: async (input, options) => {
            interrupt();
            void options;
            const answers = {};
            input.candidates.forEach((_c, i) => {
              answers[`q${i}s`] = { type: "noul", noul: 0.97 };
              answers[`q${i}c`] = { type: "noul", noul: 0.03 };
            });
            return {
              model: "workflow-fake-judge",
              answers,
              usage: { inputTokens: 20, outputTokens: 5 },
              requestSha256: "malformed-telemetry-judge",
              elapsedMs: 1,
              attempts: 1.5,
            };
          },
        },
      };
    },
  };
  const { adapter, stderr } = makeAdapter({ stdin: JSON.stringify(extractionDocument()) });
  const deps = hermeticMainDeps({ invocation: adapter, env: { ...ENV } });
  deps.requirementsRuntime = runtime.factory;
  deps.requirementsUserInterrupt = (cancel) => { interrupt = cancel; return () => {}; };
  const code = await main(["investigate", "--workflow", "-"], deps);
  assert.equal(code, 1, "a measurement fault settles exit 1 even while interrupted");
  const envelope = parseStderrEnvelope(stderr.join(""));
  assert.equal(envelope.code, "VALIDATION_ERROR");
  assert.match(envelope.error, /measurement/i);
  assert.equal(envelope.code === "USER_CANCELLED", false, "the fault must not be reclassified as cancellation");
});
