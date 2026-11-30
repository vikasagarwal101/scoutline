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

/**
 * The synthetic literal the fixture configures as `EXA_API_KEY`. Shape-inert
 * (no scheme/prefix rule matches it) so the built-in credential-shaped rules
 * cannot account for a replacement: only the configured-literal list can.
 * Not a credential — a test fixture value, never a live key.
 */
const CONFIGURED_LITERAL = "synth408literal7f3c9a2e";
/** A literal the invocation does NOT configure — the control's payload. */
const UNCONFIGURED_LITERAL = "synth408other9c1d4b";
const DIAGNOSTIC = `exa upstream 503 for key ${CONFIGURED_LITERAL} (trace q-77)`;
const REDACTED_DIAGNOSTIC = "exa upstream 503 for key [REDACTED] (trace q-77)";
const PLAIN_DIAGNOSTIC = `exa upstream 503 for key ${UNCONFIGURED_LITERAL} (trace q-77)`;
/**
 * Sentinel for "this run configures NO literal". `null`, not `undefined`:
 * a destructuring default fires on an explicitly-undefined property, so
 * `{ secret: undefined }` would silently re-configure the literal.
 */
const NO_CONFIGURED_LITERAL = null;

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
 * failing Exa arm's error message; `secret` is the literal this invocation
 * configures (`NO_CONFIGURED_LITERAL` omits the env entry entirely).
 * Returns the exit status, both real streams, and the parsed stdout value.
 */
async function dispatch(t, { argv, message, secret = CONFIGURED_LITERAL }) {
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
            ...(secret === NO_CONFIGURED_LITERAL ? {} : { EXA_API_KEY: secret }),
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
        // The RESOLVED fixture input. A destructuring default silently
        // re-configures the literal when a call passes `undefined`, so the
        // control asserts on this value — not on its own call site.
        configuredSecret: secret,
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
      assert.ok(!run.stderr.includes(CONFIGURED_LITERAL), `${name}: literal absent from stderr`);
      assert.ok(!run.text.includes(CONFIGURED_LITERAL), `${name}: literal absent from stdout`);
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

  it("with NO configured literal, a notice carrying an unconfigured value is preserved verbatim — redaction follows the list, not a pattern", async (t) => {
    // `NO_CONFIGURED_LITERAL` (not `undefined`) omits the env entry: a
    // destructuring default would otherwise re-configure the literal and
    // silently turn this control into a second redaction case.
    const search = await dispatch(t, {
      argv: SEARCH_ARGV(["tavily", "exa"]),
      message: PLAIN_DIAGNOSTIC,
      secret: NO_CONFIGURED_LITERAL,
    });
    const investigate = await dispatch(t, {
      argv: INVESTIGATE_ARGV(["tavily", "exa"]),
      message: PLAIN_DIAGNOSTIC,
      secret: NO_CONFIGURED_LITERAL,
    });

    assert.strictEqual(search.status, 0, `search stderr=${search.stderr}`);
    assert.strictEqual(investigate.status, 0, `investigate stderr=${investigate.stderr}`);
    // Teeth: the fixture really configured NO literal. Passing `undefined`
    // here would resolve to the default and fail this line.
    assert.strictEqual(search.configuredSecret, NO_CONFIGURED_LITERAL, "search control configures no literal");
    assert.strictEqual(
      investigate.configuredSecret,
      NO_CONFIGURED_LITERAL,
      "investigate control configures no literal",
    );
    const expected = `arm exa dropped: API_ERROR: ${PLAIN_DIAGNOSTIC}`;
    assert.deepStrictEqual(dropLines(investigate), [expected], `investigate stderr=${investigate.stderr}`);
    assert.deepStrictEqual(dropLines(investigate), dropLines(search));
    // The control's own unconfigured value survives verbatim: no
    // configured literal appears in the message, so no replacement fires.
    assert.ok(investigate.stderr.includes(UNCONFIGURED_LITERAL), "unconfigured value preserved");
    assert.ok(!investigate.stderr.includes("[REDACTED]"), "nothing to redact, nothing redacted");
    const [healthyArm, droppedArm] = investigate.data.coverage.arms;
    assert.deepStrictEqual(droppedArm, { provider: "exa", status: "dropped", reason: "API_ERROR" });
    assert.strictEqual(healthyArm.results, investigate.data.coverage.subQueries);
    assert.strictEqual(healthyArm.status, "ok");
  });
});
