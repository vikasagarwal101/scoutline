// Owned synthetic child for the runProcess outcome rows (#456). It loads
// through NODE_OPTIONS ahead of bin/scoutline.js, decides how the process
// ends, and never lets the CLI run.
const outcome = process.env.RUN_PROCESS_TEST_OUTCOME;
process.stdout.write("synthetic stdout\n");
process.stderr.write("synthetic stderr\n");
if (outcome === "hang") {
  // Blocks the main thread, so only the helper's timeout kill can end it.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
}
if (outcome === "signal") process.kill(process.pid, "SIGTERM");
process.exit(outcome === "exit-code" ? 7 : 0);
