/**
 * GitHub #454 — a partial science fan-out redacts the invocation's
 * configured literals from the per-arm stderr notice, in parity with the
 * search arm notice (the #408 policy).
 *
 * Every row drives the compiled `main()` dispatcher (`dist/`) with the
 * REAL Node invocation adapter, so the asserted bytes are the ones the
 * production adapter writes to process.stderr (the #408 precedent).
 * stdout is collected through the same adapter's writeStdout.
 *
 * Fixture: synthetic science descriptors, one failing arm whose typed
 * `ApiError` message echoes a configured literal beside non-secret
 * diagnostics, and one healthy arm. The literal is shape-inert (no
 * scheme/prefix rule matches it), so only the configured-literal pass can
 * account for a replacement. No live supplier, credential, or network
 * call is involved.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { main } from "../dist/index.js";
import { createNodeCommandInvocationAdapter } from "../dist/node-command-invocation-adapter.js";
import { ApiError } from "../dist/lib/errors.js";
import { hermeticMainDeps } from "./helpers/hermetic-main.js";
import { withTempDir } from "./helpers/temp-dir.js";

/**
 * Synthetic fixture value configured as `OPENALEX_API_KEY`. Shape-inert
 * (no scheme/prefix rule and no credential-shaped substring) so the
 * built-in rules cannot explain a replacement — only the configured
 * literal list can. Not a credential; never a live key.
 */
const CONFIGURED_LITERAL = "synth454literal6a2f9d";
/** A literal the invocation does NOT configure — the control's payload. */
const UNCONFIGURED_LITERAL = "synth454other8b3e1c";
const DIAGNOSTIC = `openalex upstream 503 for key ${CONFIGURED_LITERAL} (trace q-454)`;
const REDACTED_DIAGNOSTIC = "openalex upstream 503 for key [REDACTED] (trace q-454)";
const PLAIN_DIAGNOSTIC = `openalex upstream 503 for key ${UNCONFIGURED_LITERAL} (trace q-454)`;

const HEALTHY_URL = "https://example.org/arxiv-work";
const FAILED_ARM = "openalex";
const HEALTHY_ARM = "arxiv";

/**
 * Minimal science supplier double: `requiresEnv` gates the arm on the
 * exact credential slot a real descriptor reads, so the stored-config row
 * proves the key was actually resolved into the science env.
 */
function makeScienceDescriptor(id, { message, status = 503, requiresEnv } = {}) {
  return {
    id,
    credentialEnvVars: id === FAILED_ARM ? ["OPENALEX_API_KEY"] : [],
    isConfigured: (env) =>
      requiresEnv === undefined ||
      (typeof env[requiresEnv] === "string" && env[requiresEnv].length > 0),
    capabilities: () => new Set(["science.search"]),
    create: () => ({
      id,
      science: {
        search: {
          validate() {},
          cacheIdentity: () => ({ supplier: id, capability: "science.search", request: {} }),
          async invoke() {
            if (message !== undefined) throw new ApiError(message, status);
            return [{ title: `${id} work`, url: HEALTHY_URL }];
          },
        },
      },
    }),
  };
}

/**
 * One compiled-dispatcher run over the synthetic fan-out. `env` supplies
 * ambient literals; `config` supplies stored ones. The failed arm is
 * gated on `OPENALEX_API_KEY`, which is present in either source for the
 * redaction rows and absent for the control.
 */
async function dispatch(t, { message, status = 503, env = {}, config, requiresEnv } = {}) {
  return withTempDir(t, async (dir) => {
    const stdout = [];
    const stderr = [];
    const descriptors = [
      makeScienceDescriptor(FAILED_ARM, { message, status, requiresEnv }),
      makeScienceDescriptor(HEALTHY_ARM, { requiresEnv }),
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
      const exitStatus = await main(
        ["science", "search", "q", "--no-cache", "--no-journal"],
        hermeticMainDeps({
          invocation: adapter,
          env: {
            SCOUTLINE_ARTIFACTS_DIR: dir,
            SCOUTLINE_CONFIG_DIR: dir,
            SCOUTLINE_CACHE_DIR: dir,
            ...env,
          },
          ...(config === undefined ? {} : { loadScoutlineConfig: async () => config }),
          providerDescriptors: descriptors,
          now: () => 1_700_000_000_000,
        }),
      );
      const text = stdout.join("");
      return {
        status: exitStatus,
        stderr: stderr.join(""),
        text,
        data: text.length === 0 ? undefined : JSON.parse(text),
      };
    } finally {
      process.stderr.write = realWrite;
    }
  });
}

/** The arm-failure line(s) a run wrote to stderr, without the trailing newline. */
function failureLines(run) {
  return run.stderr.split("\n").filter((line) => line.includes("arm failed"));
}

describe("science: fan-out arm-failure notices redact the invocation's literals (#454)", () => {
  it("env-configured literal: the notice is redacted, the arm label and diagnostics stay, and the healthy arm still serves", async (t) => {
    const run = await dispatch(t, {
      message: DIAGNOSTIC,
      env: { OPENALEX_API_KEY: CONFIGURED_LITERAL },
      requiresEnv: "OPENALEX_API_KEY",
    });

    assert.strictEqual(run.status, 0, `partial success stays green: ${run.stderr}`);
    const expected = `scoutline: ${FAILED_ARM} arm failed (${REDACTED_DIAGNOSTIC}) — dropped from this fan-out.`;
    assert.deepStrictEqual(failureLines(run), [expected], `stderr=${run.stderr}`);

    // Redaction is real on both streams, and the non-secret diagnostics
    // and arm label survive verbatim.
    assert.ok(!run.stderr.includes(CONFIGURED_LITERAL), "literal absent from stderr");
    assert.ok(!run.text.includes(CONFIGURED_LITERAL), "literal absent from stdout");
    assert.ok(run.stderr.includes("[REDACTED]"), "redaction marker on stderr");
    assert.ok(run.stderr.includes("503"), "upstream status preserved");
    assert.ok(run.stderr.includes("(trace q-454)"), "error context preserved");
    assert.ok(run.stderr.includes(`${FAILED_ARM} arm failed`), "failed arm label preserved");

    // Partial-success behavior: the healthy arm's work is the delivered
    // data, merged from the surviving arm only.
    assert.deepStrictEqual(
      run.data.map((work) => work.url),
      [HEALTHY_URL],
      `healthy arm still serves: ${JSON.stringify(run.data)}`,
    );
  });

  it("stored-config literal: the resolved key is redacted from the notice (no env credential)", async (t) => {
    const run = await dispatch(t, {
      message: DIAGNOSTIC,
      config: {
        version: 1,
        providers: { [FAILED_ARM]: { apiKey: CONFIGURED_LITERAL } },
      },
      requiresEnv: "OPENALEX_API_KEY",
    });

    assert.strictEqual(run.status, 0, `partial success stays green: ${run.stderr}`);
    assert.deepStrictEqual(
      failureLines(run),
      [`scoutline: ${FAILED_ARM} arm failed (${REDACTED_DIAGNOSTIC}) — dropped from this fan-out.`],
      `stored literal must be resolved and redacted: ${run.stderr}`,
    );
    assert.ok(!run.stderr.includes(CONFIGURED_LITERAL), "stored literal absent from stderr");
    assert.ok(!run.text.includes(CONFIGURED_LITERAL), "stored literal absent from stdout");
    assert.ok(run.stderr.includes("[REDACTED]"), "redaction marker on stderr");
    assert.deepStrictEqual(
      run.data.map((work) => work.url),
      [HEALTHY_URL],
      "healthy arm still serves",
    );
  });

  it("with NO configured literal, an unconfigured value is preserved verbatim — redaction follows the list, not a pattern", async (t) => {
    const run = await dispatch(t, { message: PLAIN_DIAGNOSTIC });

    assert.strictEqual(run.status, 0, `partial success stays green: ${run.stderr}`);
    assert.deepStrictEqual(
      failureLines(run),
      [`scoutline: ${FAILED_ARM} arm failed (${PLAIN_DIAGNOSTIC}) — dropped from this fan-out.`],
      `control notice: ${run.stderr}`,
    );
    assert.ok(run.stderr.includes(UNCONFIGURED_LITERAL), "unconfigured value preserved");
    assert.ok(!run.stderr.includes("[REDACTED]"), "nothing configured, nothing redacted");
    assert.deepStrictEqual(run.data.map((work) => work.url), [HEALTHY_URL]);
  });

  it("abort-classed arm failures still emit no notice, and no literal leaks", async (t) => {
    const run = await dispatch(t, {
      message: DIAGNOSTIC,
      status: 499,
      env: { OPENALEX_API_KEY: CONFIGURED_LITERAL },
      requiresEnv: "OPENALEX_API_KEY",
    });

    // The isAbortClassed skip is the pre-existing cancellation contract;
    // the redaction change must not start disclosing or emitting it.
    assert.strictEqual(run.status, 0, `partial success stays green: ${run.stderr}`);
    assert.deepStrictEqual(failureLines(run), [], `abort-classed failure stays silent: ${run.stderr}`);
    assert.ok(!run.stderr.includes(CONFIGURED_LITERAL), "literal absent from stderr");
    assert.ok(!run.text.includes(CONFIGURED_LITERAL), "literal absent from stdout");
    assert.deepStrictEqual(run.data.map((work) => work.url), [HEALTHY_URL]);
  });
});
