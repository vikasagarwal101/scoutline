/**
 * GitHub #408 — plain `investigate` fan-out arm-drop notices redact the
 * invocation's configured literal secrets, in parity with `search`.
 *
 * Every row drives the compiled `main()` dispatcher (`dist/`) with
 * synthetic providers and the REAL Node invocation adapter, so the
 * asserted bytes are the ones the production adapter writes to
 * process.stderr. Captured with a process.stderr.write patch (the
 * controls-conformance precedent); stdout is collected through the same
 * adapter's writeStdout so the pack can be read without hijacking the
 * test runner's stream.
 *
 * Fixture: one configured literal (`EXA_API_KEY`, synthetic, not a live
 * key), one arm that fails with a typed `ApiError` whose message echoes
 * that literal alongside non-secret diagnostics, and one arm that
 * succeeds. `search` and `investigate` run the same fixture, and their
 * notices must be byte-identical once redaction has run.
 *
 * This is a fixture-proven redaction gap: the injected error is the
 * transport surface, so it says nothing about which URLs a shipped
 * provider adapter puts in its own messages (#391 owns production
 * capture coverage).
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { main } from "../dist/index.js";
import { createNodeCommandInvocationAdapter } from "../dist/node-command-invocation-adapter.js";
import { ApiError } from "../dist/lib/errors.js";
import { createFakeReaderDescriptor, createFakeSearchDescriptor } from "./helpers/fake-adapter.js";
import { hermeticMainDeps } from "./helpers/hermetic-main.js";
import { withTempDir } from "./helpers/temp-dir.js";

/** Synthetic literal — shape-inert (no scheme/prefix rule matches it). */
const SECRET = "synth408literal7f3c9a2e";
const DIAGNOSTIC = `exa upstream 503 for key ${SECRET} (trace q-77)`;
const REDACTED_DIAGNOSTIC = "exa upstream 503 for key [REDACTED] (trace q-77)";
const PLAIN_DIAGNOSTIC = "exa upstream 503 (trace q-77)";

const URL_S1 = "https://e/s1";
const ROW = [{ title: "s1 page", url: URL_S1, summary: "s1" }];
const PAGE = {
  schemaVersion: 1,
  url: URL_S1,
  finalUrl: URL_S1,
  title: "Page s1",
  content: "Alpha reactors process data cleanly. Filler without terms.",
  contentFormat: "markdown",
};

const SEARCH_ARGV = (ids) => ["--provider", ids.join(","), "search", "alpha", "--no-cache", "--no-journal"];
const INVESTIGATE_ARGV = (ids) => ["--provider", ids.join(","), "investigate", "alpha", "--no-cache", "--no-journal"];

/**
 * One compiled-dispatcher run over the synthetic fixture. `message` is the
 * failing Exa arm's error message; `env` carries the invocation's
 * configured literal (absent for the no-secret control). Returns the exit
 * status, both real streams, and the parsed stdout value.
 */
async function dispatch(t, { argv, message, secret = SECRET }) {
  return withTempDir(t, async (dir) => {
    const stdout = [];
    const stderr = [];
    const descriptors = [
      createFakeSearchDescriptor({ id: "tavily", capabilityOptions: { search: { result: ROW } } }).descriptor,
      createFakeSearchDescriptor({
        id: "exa",
        capabilityOptions: { search: { error: new ApiError(message, 503) } },
      }).descriptor,
      createFakeReaderDescriptor({ id: "zai", capabilityOptions: { fetch: { result: PAGE } } }).descriptor,
    ];
    // The production adapter owns process.stderr; only stdout is
    // redirected (the test runner shares the process stdout stream).
    const adapter = {
      ...createNodeCommandInvocationAdapter(),
      environmentOutputMode: "data",
      writeStdout: (value) => stdout.push(value),
    };
    const realWrite = process.stderr.write.bind(process.stderr);
    process.stderr.write = (chunk) => {
      stderr.push(String(chunk));
      return true;
    };
    try {
      const status = await main(
        argv,
        hermeticMainDeps({
          invocation: adapter,
          env: {
            SCOUTLINE_ARTIFACTS_DIR: dir,
            ...(secret === undefined ? {} : { EXA_API_KEY: secret }),
          },
          providerDescriptors: descriptors,
          now: () => 1_700_000_000_000,
        }),
      );
      const text = stdout.join("");
      return {
        status,
        stderr: stderr.join(""),
        text,
        data: text.length === 0 ? undefined : JSON.parse(text),
      };
    } finally {
      process.stderr.write = realWrite;
    }
  });
}

/** The arm-drop line(s) a run wrote to stderr, without the trailing newline. */
function dropLines(run) {
  return run.stderr
    .split("\n")
    .filter((line) => line.includes("arm exa dropped"));
}

describe("investigate: fan-out arm-drop notices redact the invocation's literals (#408)", () => {
  it("search and investigate emit the SAME redacted notice; the literal never reaches either stream", async (t) => {
    const search = await dispatch(t, { argv: SEARCH_ARGV(["tavily", "exa"]), message: DIAGNOSTIC });
    const investigate = await dispatch(t, { argv: INVESTIGATE_ARGV(["tavily", "exa"]), message: DIAGNOSTIC });

    // Partial success holds for both: one healthy arm is enough (exit 0).
    assert.strictEqual(search.status, 0, `search stderr=${search.stderr}`);
    assert.strictEqual(investigate.status, 0, `investigate stderr=${investigate.stderr}`);

    const expected = `arm exa dropped: API_ERROR: ${REDACTED_DIAGNOSTIC}`;
    assert.deepStrictEqual(dropLines(search), [expected], `search stderr=${search.stderr}`);
    assert.deepStrictEqual(dropLines(investigate), [expected], `investigate stderr=${investigate.stderr}`);
    // Parity is the assertion, not two independently-reasonable lines.
    assert.deepStrictEqual(dropLines(investigate), dropLines(search));

    // The redaction is real: the literal is gone from BOTH streams of BOTH
    // commands, and the marker is present where it was.
    for (const [name, run] of [["search", search], ["investigate", investigate]]) {
      assert.ok(!run.stderr.includes(SECRET), `${name}: literal absent from stderr`);
      assert.ok(!run.text.includes(SECRET), `${name}: literal absent from stdout`);
      assert.ok(run.stderr.includes("[REDACTED]"), `${name}: redaction marker on stderr`);
    }
    // Nonsecret diagnostics survive verbatim on both sides (the exact
    // expected line above already proves nothing else was replaced).
    for (const [name, run] of [["search", search], ["investigate", investigate]]) {
      assert.ok(run.stderr.includes("503"), `${name}: status text preserved`);
      assert.ok(run.stderr.includes("(trace q-77)"), `${name}: context text preserved`);
    }

    // The surviving arm's evidence is still delivered by both commands.
    assert.ok(
      search.data.some((row) => row.url === URL_S1),
      `search still returns the healthy arm's row: ${JSON.stringify(search.data)}`,
    );
    const pack = investigate.data;
    assert.strictEqual(pack.schemaVersion, 1);
    assert.deepStrictEqual(
      pack.sources.map((source) => source.url),
      [URL_S1],
      "investigate still reads the healthy arm's source",
    );
    // The dropped-arm structure (#354) is untouched by the notice fix: the
    // healthy arm reports the rows it returned (one per planned sub-query),
    // the failed arm keeps its closed reason, and `armsUsed` stays planned.
    const [healthyArm, droppedArm] = pack.coverage.arms;
    assert.deepStrictEqual(droppedArm, { provider: "exa", status: "dropped", reason: "API_ERROR" });
    assert.strictEqual(healthyArm.provider, "tavily");
    assert.strictEqual(healthyArm.status, "ok");
    assert.strictEqual(healthyArm.results, pack.coverage.subQueries, "one row per planned sub-query");
    assert.strictEqual(pack.coverage.armsUsed, 2);
  });

  it("a notice carrying no configured literal is preserved verbatim — redaction is not a blanket scrub", async (t) => {
    const search = await dispatch(t, { argv: SEARCH_ARGV(["tavily", "exa"]), message: PLAIN_DIAGNOSTIC, secret: undefined });
    const investigate = await dispatch(t, {
      argv: INVESTIGATE_ARGV(["tavily", "exa"]),
      message: PLAIN_DIAGNOSTIC,
      secret: undefined,
    });

    assert.strictEqual(search.status, 0, `search stderr=${search.stderr}`);
    assert.strictEqual(investigate.status, 0, `investigate stderr=${investigate.stderr}`);
    const expected = `arm exa dropped: API_ERROR: ${PLAIN_DIAGNOSTIC}`;
    assert.deepStrictEqual(dropLines(investigate), [expected], `investigate stderr=${investigate.stderr}`);
    assert.deepStrictEqual(dropLines(investigate), dropLines(search));
    assert.ok(!investigate.stderr.includes("[REDACTED]"), "nothing to redact, nothing redacted");
    const [healthyArm, droppedArm] = investigate.data.coverage.arms;
    assert.deepStrictEqual(droppedArm, { provider: "exa", status: "dropped", reason: "API_ERROR" });
    assert.strictEqual(healthyArm.results, investigate.data.coverage.subQueries);
    assert.strictEqual(healthyArm.status, "ok");
  });
});
