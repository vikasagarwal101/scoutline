/**
 * A user interrupt AFTER input admission on the two paths #550 observed,
 * through the compiled `main()` dispatcher: a caller `start` while the
 * awaited quota-snapshot read is pending, and `investigate --requirements`
 * once an acquisition dispatch has been entered.
 *
 * Both are cancellations, not input defects: exit 130, empty stdout,
 * `USER_CANCELLED` with no `statusCode`, and each interrupt registration
 * released exactly once. The error keeps saying whether provider work had
 * started. A caller `continue` reports the same cancellation at that read
 * without advancing the retained revision. An ordinary failure surfaces as
 * itself, and the comparison keeps delivering its partial result at 130.
 *
 * Hermetic: the interrupt is injected through the registrar, stdin through the
 * invocation adapter, the quota read through `readRequirementsQuotaSnapshot`
 * and acquisition through a synthetic Tavily transport on the real bridge.
 * Config and stores come from hermeticMainDeps. No network, no ambient
 * credentials.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { main } from "../dist/index.js";
import { createTavilyDescriptor } from "../dist/providers/tavily/adapter.js";
import { hermeticMainDeps } from "./helpers/hermetic-main.js";

const ENV = { TAVILY_API_KEY: "synthetic-tavily-key" };
const REQUIREMENTS = {
  schemaVersion: 1,
  question: "Which exact release is documented?",
  scope: { entity: "ExampleApp", release: "2.4.0" },
  requirements: { version: { question: "Which exact release is documented?", schema: { type: "string" } } },
};
const CALLER_START = {
  schemaVersion: 1, operation: "start", dataScope: "synthetic", requirements: REQUIREMENTS,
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

/**
 * Synthetic Tavily transport behind the real acquisition bridge. By default
 * the first dispatch reports the entered-dispatch barrier and stays pending
 * until the run signal aborts; it then acknowledges the abort. `fail` rejects
 * that dispatch without any interrupt; `empty` answers every dispatch at once.
 */
function syntheticTransport(onDispatch, behavior = "block") {
  const state = { dispatches: 0, aborted: false };
  const transport = {
    env: ENV,
    fetch: async (_url, init) => {
      state.dispatches += 1;
      if (state.dispatches > 1 || behavior === "empty") return Response.json({ results: [] });
      if (behavior === "fail") throw new Error("synthetic transport failure");
      onDispatch();
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => {
          state.aborted = true;
          reject(Object.assign(new Error("synthetic transport aborted"), { name: "AbortError" }));
        }, { once: true });
      });
    },
  };
  return { state, transport };
}

/** The runtime under test: the real bridge over the synthetic transport (the
 *  descriptor is built from the bridge-wrapped copy), no judge. */
function runtimeOver(transport) {
  return (context) => ({
    acquisitionOptions: {
      transports: { tavily: transport },
      descriptorFactory: (_id, copy) => createTavilyDescriptor({ transport: copy }),
      searchDescriptor: createTavilyDescriptor({ transport }),
      readerDescriptor: createTavilyDescriptor({ transport }),
      env: ENV,
      cache: { get: async () => null, set: async () => {} },
      sleep: async () => {},
      random: () => 0,
      retryPolicy: { maxRetries: 0, baseDelayMs: 0, maxDelayMs: 0, jitterMs: 0 },
      reservePhysicalAttempt: context.reserveAttempt,
    },
    engineDeps: { judge: null, candidateJudge: null, now: () => 0 },
  });
}

/**
 * One hermetic run. `entered.snapshot` / `entered.dispatch` resolve the moment
 * the run awaits that stage — the barrier an interrupt row waits for, so the
 * interrupt lands in the stage under test and not earlier. Registrations are
 * recorded in order, each with its own release count; `interrupt(i)` delivers
 * the interrupt to one.
 */
function harness({ stdin = async () => "", snapshot = async () => undefined, transport, env = {} } = {}) {
  const stdout = [], stderr = [];
  const counts = { runtimes: 0, fetches: 0 };
  const listeners = [], releases = [];
  let markSnapshot, markDispatch;
  const entered = {
    snapshot: new Promise((resolve) => { markSnapshot = resolve; }),
    dispatch: new Promise((resolve) => { markDispatch = resolve; }),
  };
  const deps = hermeticMainDeps({
    env,
    loadScoutlineConfig: async () => ({ version: 1, providers: {} }),
    invocation: {
      stdoutIsTTY: false, stdinIsTTY: false,
      readStdin: () => stdin(),
      writeStdout: (value) => stdout.push(value),
      writeStderr: (value) => stderr.push(value),
      runQuietly: async (op) => op(),
      setExitCode: () => {},
    },
    requirementsRuntime: transport === undefined
      ? () => { counts.runtimes += 1; throw new Error("the stage under test must compose no runtime"); }
      : (context) => { counts.runtimes += 1; return runtimeOver(transport)(context); },
    readRequirementsQuotaSnapshot: () => { markSnapshot(); return snapshot(); },
    requirementsUserInterrupt: (onInterrupt) => {
      listeners.push(onInterrupt);
      const index = releases.length;
      releases.push(0);
      return () => { releases[index] += 1; };
    },
  });
  return {
    counts, releases, listeners, entered, enteredDispatch: markDispatch,
    interrupt: (index = 0) => listeners[index](),
    start: async (argv) => {
      const realFetch = globalThis.fetch;
      globalThis.fetch = () => { counts.fetches += 1; throw new Error("network attempted"); };
      try { return await main(["investigate", ...argv], deps); } finally { globalThis.fetch = realFetch; }
    },
    output: () => ({ stdout: stdout.join(""), stderr: stderr.join("") }),
  };
}

/** Entry barrier: `entered` once the run awaits the given stage; a run that
 *  settles first is a routing regression, not a pass. The row keeps its own
 *  `pending` reference — this returns the state, never the run. */
function entryState(entered, pending) {
  return Promise.race([entered.then(() => "entered"), pending.then((code) => `settled(${code})`)]);
}

/** The settled cancellation: the run's output, the exit code and the exact
 *  error text (and help, when the stage carries one). */
function assertCancelled(run, code, error, help) {
  const { stdout, stderr } = run.output();
  assert.equal(code, 130, stderr);
  assert.equal(stdout, "");
  const envelope = JSON.parse(stderr.trim());
  assert.equal(envelope.success, false);
  assert.equal(envelope.code, "USER_CANCELLED", stderr);
  assert.equal("statusCode" in envelope, false, "a user interrupt carries no HTTP status");
  assert.equal(envelope.error, error);
  assert.equal(envelope.help, help);
  assert.deepEqual(run.releases, run.listeners.map(() => 1), "each interrupt registration is released exactly once");
}

async function callerStore(t) {
  const dir = await mkdtemp(join(tmpdir(), "scoutline-550-caller-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return join(dir, "investigations");
}

// --- caller start: quota-snapshot read after input admission ---------------

test("investigate --caller-request-json (#550) an interrupt during the awaited quota-snapshot read of a start is USER_CANCELLED/130", { timeout: 2000 }, async (t) => {
  const root = await callerStore(t);
  // The stalled read never settles: the run can only exit through the interrupt.
  const run = harness({ snapshot: () => new Promise(() => {}), env: { SCOUTLINE_INVESTIGATIONS_DIR: root } });
  const pending = run.start(["--caller-request-json", JSON.stringify(CALLER_START)]);
  assert.equal(await entryState(run.entered.snapshot, pending), "entered");
  run.interrupt();
  assertCancelled(run, await pending,
    "Caller operation interrupted by user (SIGINT) before anything was dispatched.",
    "The run was cancelled before all planned evidence was gathered; re-run to complete.");
  assert.equal(run.counts.runtimes, 0, "nothing is composed or dispatched");
  assert.equal(run.counts.fetches, 0, "no acquisition");
  await assert.rejects(access(root), { code: "ENOENT" }, "no record is created, so there is no ownership to release");
});

test("investigate --caller-request-json (#550 control) a failing quota read without an interrupt surfaces as itself", async (t) => {
  const run = harness({ snapshot: async () => { throw new Error("synthetic quota read failure"); }, env: { SCOUTLINE_INVESTIGATIONS_DIR: await callerStore(t) } });
  const code = await run.start(["--caller-request-json", JSON.stringify(CALLER_START)]);
  const { stdout, stderr } = run.output();
  assert.equal(code, 1, stderr);
  assert.equal(stdout, "");
  const envelope = JSON.parse(stderr.trim());
  assert.equal(envelope.code, "UNKNOWN_ERROR");
  assert.match(envelope.error, /synthetic quota read failure/);
  assert.equal(run.counts.runtimes, 0);
  assert.deepEqual(run.releases, [1]);
});

test("investigate --caller-request-json (#584) a continue interrupted during the awaited quota-snapshot read is USER_CANCELLED/130", { timeout: 2000 }, async (t) => {
  const root = await callerStore(t);
  const seed = harness({ transport: syntheticTransport(() => {}, "empty").transport, env: { SCOUTLINE_INVESTIGATIONS_DIR: root } });
  await seed.start(["--caller-request-json", JSON.stringify(CALLER_START)]);
  const record = JSON.parse(seed.output().stdout.trim());
  assert.equal(record.revision, 1, "the seed start committed one revision");
  const run = harness({ snapshot: () => new Promise(() => {}), env: { SCOUTLINE_INVESTIGATIONS_DIR: root } });
  const pending = run.start(["--caller-request-json", JSON.stringify({
    schemaVersion: 1, operation: "continue", investigationRef: record.investigationRef,
    expectedRevision: record.revision, dataScope: "synthetic",
  })]);
  assert.equal(await entryState(run.entered.snapshot, pending), "entered");
  run.interrupt();
  assertCancelled(run, await pending,
    "Caller operation interrupted by user (SIGINT) before anything was dispatched.",
    "The run was cancelled before all planned evidence was gathered; re-run to complete.");
  assert.equal(run.counts.runtimes, 0, "nothing is composed or dispatched");
  assert.equal(run.counts.fetches, 0, "no acquisition");
  assert.deepEqual(run.releases, [1]);

  const inspect = harness({ env: { SCOUTLINE_INVESTIGATIONS_DIR: root } });
  assert.equal(await inspect.start(["--caller-request-json", JSON.stringify({
    schemaVersion: 1, operation: "inspect", investigationRef: record.investigationRef,
  })]), 0, inspect.output().stderr);
  const retained = JSON.parse(inspect.output().stdout.trim());
  assert.equal(retained.investigationRef, record.investigationRef);
  assert.equal(retained.revision, record.revision, "the interrupt did not advance the retained revision");
});

// --- requirements: engine stage ------------------------------------------------

test("investigate --requirements - (#550) an interrupt after the first acquisition dispatch is entered is USER_CANCELLED/130", { timeout: 2000 }, async () => {
  let run;
  const world = syntheticTransport(() => run.enteredDispatch());
  run = harness({ stdin: async () => JSON.stringify(REQUIREMENTS), transport: world.transport });
  const pending = run.start(["--requirements", "-"]);
  assert.equal(await entryState(run.entered.dispatch, pending), "entered");
  assert.equal(world.state.dispatches, 1, "one dispatch was entered before the interrupt");
  run.interrupt();
  assertCancelled(run, await pending,
    "requirements investigation interrupted by user (SIGINT): in-flight work was cancelled; remote completion state is unknown.",
    "The run was cancelled before all planned evidence was gathered; re-run to complete.");
  assert.equal(run.counts.runtimes, 1, "the runtime was composed once");
  assert.equal(world.state.dispatches, 1, "no further dispatch follows the interrupt");
  assert.equal(world.state.aborted, true, "the transport acknowledged the abort");
});

test("investigate --requirements - (#550 control) an interrupt during the awaited quota-snapshot read still says nothing was dispatched", { timeout: 2000 }, async () => {
  const run = harness({ stdin: async () => JSON.stringify(REQUIREMENTS), snapshot: () => new Promise(() => {}) });
  const pending = run.start(["--requirements", "-"]);
  assert.equal(await entryState(run.entered.snapshot, pending), "entered");
  run.interrupt();
  assertCancelled(run, await pending,
    "requirements investigation interrupted by user (SIGINT) before anything was dispatched.", undefined);
  assert.equal(run.counts.runtimes, 0, "nothing is composed or dispatched");
  assert.equal(run.counts.fetches, 0, "no acquisition");
});

test("investigate --requirements - (#550 control) a failing dispatch without an interrupt keeps its own outcome", async () => {
  const world = syntheticTransport(() => {}, "fail");
  const run = harness({ stdin: async () => JSON.stringify(REQUIREMENTS), transport: world.transport });
  const code = await run.start(["--requirements", "-"]);
  const { stdout, stderr } = run.output();
  assert.equal(code, 1, stderr);
  const result = JSON.parse(stdout.trim());
  assert.equal(result.kind, "requirements-investigation");
  assert.equal(result.status, "partial");
  assert.deepEqual(run.releases, [1]);
});

// --- workflow comparison: entered dispatch delivers its partial result ------

test("investigate --workflow - (#550 control) a comparison interrupted after the first dispatch delivers its partial result at 130", { timeout: 2000 }, async () => {
  let run;
  const world = syntheticTransport(() => run.enteredDispatch());
  run = harness({ stdin: async () => JSON.stringify(COMPARISON), transport: world.transport });
  const pending = run.start(["--workflow", "-"]);
  assert.equal(await entryState(run.entered.dispatch, pending), "entered");
  run.interrupt();
  const code = await pending;
  const { stdout, stderr } = run.output();
  assert.equal(code, 130, stderr);
  const result = JSON.parse(stdout.trim());
  assert.equal(result.kind, "evidence-comparison");
  assert.equal(result.status, "partial");
  assert.equal(world.state.aborted, true, "the transport acknowledged the abort");
  assert.deepEqual(run.releases, [1, 1]);
});
