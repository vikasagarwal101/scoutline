/**
 * A user interrupt at the INPUT boundary of `investigate --workflow -` and
 * `investigate --requirements -` (#467), through the compiled `main()`
 * dispatcher.
 *
 * An interrupt that cancels the input read is a cancellation, not an input
 * defect: exit 130, empty stdout, `USER_CANCELLED` with no `statusCode`, the
 * interrupt registration released once, and no runtime composed. A real
 * input error keeps `VALIDATION_ERROR`.
 *
 * Hermetic: the interrupt is injected through the registrar, stdin through
 * the invocation adapter, config and stores through hermeticMainDeps. No
 * network, no ambient credentials.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { main } from "../dist/index.js";
import { hermeticMainDeps } from "./helpers/hermetic-main.js";

const MODES = ["--workflow", "--requirements"];

/** A stdin read that stays pending until the owned signal aborts. */
function blockedStdin(signal) {
  return new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () =>
      reject(Object.assign(new Error("stdin aborted"), { name: "AbortError" })));
  });
}

/** One hermetic run. `readStdin` is the adapter's reader; each run counts
 *  registrar releases and runtime compositions. `atRegistration` delivers
 *  the interrupt the moment the run registers it. */
function harness(readStdin, { atRegistration = false } = {}) {
  const stdout = [], stderr = [];
  const counts = { releases: 0, runtimes: 0 };
  let interrupt, entered;
  const entry = new Promise((resolve) => { entered = resolve; });
  const deps = hermeticMainDeps({
    env: {},
    invocation: {
      stdoutIsTTY: false, stdinIsTTY: false,
      readStdin: (_max, signal) => { entered(); return readStdin(signal); },
      writeStdout: (value) => stdout.push(value),
      writeStderr: (value) => stderr.push(value),
      runQuietly: async (op) => op(),
      setExitCode: () => {},
    },
    requirementsRuntime: () => { counts.runtimes += 1; throw new Error("the input stage must compose no runtime"); },
    requirementsUserInterrupt: (onInterrupt) => {
      if (atRegistration) onInterrupt();
      else interrupt = onInterrupt;
      return () => { counts.releases += 1; };
    },
  });
  return {
    counts,
    entry,
    interrupt: () => interrupt(),
    start: (argv) => main(["investigate", ...argv], deps),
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
  assert.equal(envelope.code, "USER_CANCELLED");
  assert.equal("statusCode" in envelope, false, "a user interrupt carries no HTTP status");
  assert.match(envelope.error, /interrupted by user/);
  assert.equal(run.counts.releases, 1, "the interrupt registration is released exactly once");
  assert.equal(run.counts.runtimes, 0, "nothing is composed or dispatched");
}

for (const mode of MODES) {
  test(`investigate ${mode} - (#467) an interrupt during a blocked stdin read is USER_CANCELLED/130`, { timeout: 2000 }, async () => {
    const run = harness(blockedStdin);
    const pending = run.start([mode, "-"]);
    // Entry barrier: the interrupt fires only once the read is pending.
    const state = await Promise.race([run.entry.then(() => "entered"), pending.then((code) => `settled(${code})`)]);
    assert.equal(state, "entered");
    run.interrupt();
    assertCancelled(run, await pending);
  });

  test(`investigate ${mode} - (#467) an interrupt landing with the arriving input is USER_CANCELLED/130`, { timeout: 2000 }, async () => {
    let deliver;
    const run = harness(() => {
      const input = new Promise((resolve) => { deliver = resolve; });
      // Queued after the handler awaited `input`, so it fires from the
      // microtask that follows the read's settlement: after the race
      // resolved with the text, before the handler resumes.
      queueMicrotask(() => input.then(() => run.interrupt()));
      return input;
    });
    const pending = run.start([mode, "-"]);
    await run.entry;
    deliver("{}");
    assertCancelled(run, await pending);
  });

  test(`investigate ${mode} - (#467 control) a malformed stdin document without an interrupt stays VALIDATION_ERROR`, async () => {
    const run = harness(async () => "{not-json");
    const code = await run.start([mode, "-"]);
    const { stdout, stderr } = run.output();
    assert.equal(code, 1, stderr);
    assert.equal(stdout, "");
    const envelope = JSON.parse(stderr.trim());
    assert.equal(envelope.code, "VALIDATION_ERROR");
    assert.equal(envelope.statusCode, 400);
    assert.equal(run.counts.releases, 1);
    assert.equal(run.counts.runtimes, 0);
  });
}

for (const mode of MODES) {
  test(`investigate ${mode} - (#467) an interrupt delivered before the read is USER_CANCELLED/130`, { timeout: 2000 }, async () => {
    let reads = 0;
    const run = harness((signal) => { reads += 1; return blockedStdin(signal); }, { atRegistration: true });
    assertCancelled(run, await run.start([mode, "-"]));
    assert.equal(reads, 0, "the interrupt settles before the input read starts");
  });
}
