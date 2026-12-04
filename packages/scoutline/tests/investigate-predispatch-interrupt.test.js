/**
 * A user interrupt BEFORE DISPATCH on the three paths #520 observed, through
 * the compiled `main()` dispatcher: the caller-mode input read, and the
 * awaited quota-snapshot read that precedes runtime composition in
 * `investigate --requirements` and in the workflow comparison kind.
 *
 * Nothing is composed, dispatched or earned on these paths, so the interrupt
 * is a cancellation, not an input defect: exit 130, empty stdout,
 * `USER_CANCELLED` with no `statusCode`, settlement while the pending stage
 * never settles, and each registration released exactly once. Real input
 * errors keep `VALIDATION_ERROR`. The comparison is interrupted through each
 * of its two registrations, because either can be the one a registrar tells.
 *
 * Hermetic: the interrupt is injected through the registrar, stdin through
 * the invocation adapter, the quota read through `readRequirementsQuotaSnapshot`,
 * config and stores through hermeticMainDeps. No network, no ambient credentials.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { main } from "../dist/index.js";
import { hermeticMainDeps } from "./helpers/hermetic-main.js";

const REQUIREMENTS = {
  schemaVersion: 1,
  question: "Which exact release is documented?",
  scope: { entity: "ExampleApp", release: "2.4.0" },
  requirements: { version: { question: "Which exact release is documented?", schema: { type: "string" } } },
};

const COMPARISON = {
  schemaVersion: 1, kind: "comparison",
  request: {
    schemaVersion: 1, question: "Compare CSV export support across one ExampleApp release.",
    entities: ["2.4.0"],
    dimensions: { csv_export: { question: "Does ExampleApp Community {entity} for Linux explicitly support CSV export?", criteria: ["Same edition, release and platform as the requested scope."] } },
    frame: { entity: "ExampleApp", edition: "Community", platform: "Linux" },
  },
};

/** A stdin read that stays pending until the owned signal aborts. */
function blockedStdin(signal) {
  return new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () =>
      reject(Object.assign(new Error("stdin aborted"), { name: "AbortError" })));
  });
}

/**
 * One hermetic run. `entered.stdin` / `entered.snapshot` resolve the moment
 * the run awaits that stage — the barrier an interrupt row waits for, so the
 * interrupt lands in the stage under test and not earlier. Registrations are
 * recorded in order, each with its own release count; `interrupt(i)` delivers
 * the interrupt to one.
 */
function harness({ stdin = async () => "", snapshot = async () => undefined, env = {} } = {}) {
  const stdout = [], stderr = [];
  const counts = { runtimes: 0, configs: 0, fetches: 0 };
  const listeners = [], releases = [];
  let markStdin, markSnapshot;
  const entered = {
    stdin: new Promise((resolve) => { markStdin = resolve; }),
    snapshot: new Promise((resolve) => { markSnapshot = resolve; }),
  };
  const deps = hermeticMainDeps({
    env,
    loadScoutlineConfig: async () => { counts.configs += 1; return { version: 1, providers: {} }; },
    invocation: {
      stdoutIsTTY: false, stdinIsTTY: false,
      readStdin: (_max, signal) => { markStdin(); return stdin(signal); },
      writeStdout: (value) => stdout.push(value),
      writeStderr: (value) => stderr.push(value),
      runQuietly: async (op) => op(),
      setExitCode: () => {},
    },
    requirementsRuntime: () => { counts.runtimes += 1; throw new Error("the stage under test must compose no runtime"); },
    readRequirementsQuotaSnapshot: () => { markSnapshot(); return snapshot(); },
    requirementsUserInterrupt: (onInterrupt) => {
      listeners.push(onInterrupt);
      const index = releases.length;
      releases.push(0);
      return () => { releases[index] += 1; };
    },
  });
  return {
    counts, releases, listeners, entered,
    interrupt: (index = listeners.length - 1) => listeners[index](),
    start: async (argv) => {
      const realFetch = globalThis.fetch;
      globalThis.fetch = () => { counts.fetches += 1; throw new Error("network attempted"); };
      try { return await main(["investigate", ...argv], deps); } finally { globalThis.fetch = realFetch; }
    },
    output: () => ({ stdout: stdout.join(""), stderr: stderr.join("") }),
  };
}

/** The settled cancellation: the run's output plus the exit code. */
function assertCancelled(run, code) {
  const { stdout, stderr } = run.output();
  assert.equal(code, 130, stderr);
  assert.equal(stdout, "");
  const envelope = JSON.parse(stderr.trim());
  assert.equal(envelope.success, false);
  assert.equal(envelope.code, "USER_CANCELLED", stderr);
  assert.equal("statusCode" in envelope, false, "a user interrupt carries no HTTP status");
  assert.match(envelope.error, /interrupted/);
  assert.equal(run.counts.runtimes, 0, "nothing is composed or dispatched");
  assert.equal(run.counts.fetches, 0, "no acquisition");
  assert.deepEqual(run.releases, run.listeners.map(() => 1), "each interrupt registration is released exactly once");
}

/** Entry barrier: `entered` once the run awaits the given stage; a run that
 *  settles first is a routing regression, not a pass. The row keeps its own
 *  `pending` reference — this returns the state, never the run. */
function entryState(entered, pending) {
  return Promise.race([entered.then(() => "entered"), pending.then((code) => `settled(${code})`)]);
}

async function callerStore(t) {
  const dir = await mkdtemp(join(tmpdir(), "scoutline-520-caller-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return join(dir, "investigations");
}

// --- caller-mode input ----------------------------------------------------

test("investigate --caller-request - (#520) an interrupt during a blocked stdin read is USER_CANCELLED/130 and creates no record", { timeout: 2000 }, async (t) => {
  const root = await callerStore(t);
  const run = harness({ stdin: blockedStdin, env: { SCOUTLINE_INVESTIGATIONS_DIR: root } });
  const pending = run.start(["--caller-request", "-"]);
  assert.equal(await entryState(run.entered.stdin, pending), "entered");
  run.interrupt();
  assertCancelled(run, await pending);
  assert.equal(run.counts.configs, 0, "no credential or config work precedes the input");
  await assert.rejects(access(root), { code: "ENOENT" }, "no record is created");
});

test("investigate --caller-request - (#520 control) a malformed request without an interrupt stays VALIDATION_ERROR", async (t) => {
  const run = harness({ stdin: async () => "{not-json", env: { SCOUTLINE_INVESTIGATIONS_DIR: await callerStore(t) } });
  const code = await run.start(["--caller-request", "-"]);
  const { stdout, stderr } = run.output();
  assert.equal(code, 1, stderr);
  assert.equal(stdout, "");
  const envelope = JSON.parse(stderr.trim());
  assert.equal(envelope.code, "VALIDATION_ERROR");
  assert.equal(envelope.statusCode, 400);
  assert.deepEqual(run.releases, [1]);
  assert.equal(run.counts.runtimes, 0);
});

test("investigate --caller-request - (#520 control) a real input error selected before a later interrupt stays VALIDATION_ERROR", { timeout: 2000 }, async (t) => {
  let deliver;
  const input = new Promise((resolve) => { deliver = resolve; });
  const run = harness({
    env: { SCOUTLINE_INVESTIGATIONS_DIR: await callerStore(t) },
    stdin: () => {
      // Queued after the handler awaited `input`, so it fires from the
      // microtask that follows the read's settlement: after the read
      // resolved with the text, before the request is parsed.
      queueMicrotask(() => input.then(() => run.interrupt()));
      return input;
    },
  });
  const pending = run.start(["--caller-request", "-"]);
  assert.equal(await entryState(run.entered.stdin, pending), "entered");
  deliver("{not-json");
  const code = await pending;
  const { stdout, stderr } = run.output();
  assert.equal(code, 1, stderr);
  assert.equal(stdout, "");
  const envelope = JSON.parse(stderr.trim());
  assert.equal(envelope.code, "VALIDATION_ERROR");
  assert.equal(envelope.statusCode, 400);
  assert.match(envelope.error, /not valid JSON/);
  assert.deepEqual(run.releases, [1]);
  assert.equal(run.counts.runtimes, 0);
});

// --- requirements: quota-snapshot read before dispatch ---------------------

test("investigate --requirements - (#520) an interrupt during the awaited quota-snapshot read is USER_CANCELLED/130", { timeout: 2000 }, async () => {
  // The stalled read never settles: the run can only exit through the interrupt.
  const run = harness({ stdin: async () => JSON.stringify(REQUIREMENTS), snapshot: () => new Promise(() => {}) });
  const pending = run.start(["--requirements", "-"]);
  assert.equal(await entryState(run.entered.snapshot, pending), "entered");
  run.interrupt();
  assertCancelled(run, await pending);
});

test("investigate --requirements - (#520 control) an uninterrupted quota read composes the runtime once", async () => {
  const run = harness({ stdin: async () => JSON.stringify(REQUIREMENTS) });
  await run.start(["--requirements", "-"]);
  assert.equal(run.counts.runtimes, 1, "the barrier sits on the real path to composition");
  assert.deepEqual(run.releases, [1]);
});

// --- workflow comparison: quota-snapshot read before dispatch --------------

test("investigate --workflow - (#520) a comparison interrupt delivered to the composition's registration during the awaited quota-snapshot read is USER_CANCELLED/130", { timeout: 2000 }, async () => {
  const run = harness({ stdin: async () => JSON.stringify(COMPARISON), snapshot: () => new Promise(() => {}) });
  const pending = run.start(["--workflow", "-"]);
  assert.equal(await entryState(run.entered.snapshot, pending), "entered");
  assert.equal(run.listeners.length, 2, "the handler and the composition each registered");
  // Only the composition's own registration is told.
  run.interrupt(1);
  assertCancelled(run, await pending);
});

test("investigate --workflow - (#520) a comparison interrupt that only aborts the signal during the awaited quota-snapshot read is USER_CANCELLED/130", { timeout: 2000 }, async () => {
  // Only the handler's own registration is told; the composition's learns
  // of the interrupt through the signal it was handed.
  const run = harness({ stdin: async () => JSON.stringify(COMPARISON), snapshot: () => new Promise(() => {}) });
  const pending = run.start(["--workflow", "-"]);
  assert.equal(await entryState(run.entered.snapshot, pending), "entered");
  assert.equal(run.listeners.length, 2, "the handler and the composition each registered");
  run.interrupt(0);
  assertCancelled(run, await pending);
});

test("investigate --workflow - (#520 control) an uninterrupted comparison quota read composes the runtime once", async () => {
  const run = harness({ stdin: async () => JSON.stringify(COMPARISON) });
  await run.start(["--workflow", "-"]);
  assert.equal(run.counts.runtimes, 1, "the barrier sits on the real path to composition");
  assert.deepEqual(run.releases, [1, 1]);
});
