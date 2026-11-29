#!/usr/bin/env node

// Provider sockets can keep the event loop alive after a command finishes.
// Drain output before retaining the executable's deliberate hard exit.
const outputErrors = new Set();
for (const stream of [process.stdout, process.stderr]) {
  stream.on("error", () => outputErrors.add(stream));
}

async function exitAfterOutput(status) {
  // A failed write can already have left the queue before its error event.
  await new Promise((resolve) => setImmediate(resolve));
  const streams = [process.stdout, process.stderr];
  const completed = (await Promise.all(streams.map((stream) => new Promise((resolve) => {
      if (outputErrors.has(stream) || stream.destroyed) return resolve(false);
      if (stream.writableLength === 0) return resolve(true);
      const finish = (ok) => {
        stream.removeListener("error", failed);
        stream.removeListener("close", failed);
        resolve(ok);
      };
      const failed = () => finish(false);
      stream.once("error", failed);
      stream.once("close", failed);
      try {
        // The callback runs after all earlier writes to this stream complete.
        stream.write("", (error) => finish(!error && !outputErrors.has(stream)));
      } catch {
        finish(false);
      }
    })))).every(Boolean);
  // Exit 1 is a successful change-detected result for `watch run`; a failed
  // delivery must instead signal an error, even if the command returned 1.
  process.exit(completed ? status : (status > 1 ? status : 2));
}

import("../dist/index.js")
  .then(async ({ main }) => {
    const { createNodeCommandInvocationAdapter } =
      await import("../dist/node-command-invocation-adapter.js");
    const adapter = createNodeCommandInvocationAdapter();
    const status = await main(process.argv.slice(2), {
      invocation: adapter,
      env: process.env,
    });
    adapter.setExitCode(status);
    await exitAfterOutput(status);
  })
  .catch(async (err) => {
    try {
      const { formatLoadFailure } = await import("../dist/node-command-invocation-adapter.js");
      console.error(formatLoadFailure(err));
    } catch {
      // If the dist module is unavailable for any reason, fall back to a
      // best-effort envelope. We do not let a missing helper hide the
      // original load error from the user.
      console.error(
        JSON.stringify(
          {
            success: false,
            error: err && err.message ? err.message : String(err),
            code: "LOAD_ERROR",
            help: 'Make sure to run "npm run build" before running scoutline',
          },
          null,
          2,
        ),
      );
    }
    await exitAfterOutput(1);
  });
