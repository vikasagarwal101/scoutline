/**
 * Issue #346 — fetch `--timeout` must reject delays above Node's native
 * timer ceiling (2,147,483,647 ms) BEFORE any transport is constructed.
 *
 * Node's `setTimeout` treats a delay above the 32-bit signed maximum as an
 * immediate ~1 ms timer, so an accepted oversized budget aborted an
 * otherwise-healthy fetch while the reported timeout still claimed the
 * oversized value. These rows drive the COMPILED CLI (`bin/scoutline.js`)
 * against a synthetic loopback transport: the server counts every request
 * it receives, which is how "no transport on rejection" is observed rather
 * than assumed from the error code.
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import * as http from "node:http";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

import { executeFetch, parseFetchArgs, FETCH_HELP } from "../dist/commands/fetch.js";
import { TIMEOUT_MS_MAX } from "../dist/lib/timeout.js";

// Anchor the binary to THIS test file, not the caller's cwd: the suite must
// behave the same when run from the package directory (glob/offline gates)
// and from the repository root.
const CLI = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "bin",
  "scoutline.js",
);
/** The delayed synthetic response is far shorter than any legal timeout. */
const SYNTHETIC_DELAY_MS = 30;
/**
 * Bound the spawned CLI's wall clock. The exact-ceiling row hands the child
 * a ~25-day fetch timeout, so a regression that stalls the request or output
 * must fail this suite instead of hanging it.
 */
const CLI_DEADLINE_MS = 20000;

function runCli(args, env) {
  return new Promise((resolve, reject) => {
    // execFile-style async spawn: a synchronous child would block this
    // process's event loop and freeze the loopback server (MEMORY trap).
    const child = spawn(process.execPath, [CLI, ...args], { env });
    let stdout = "";
    let stderr = "";
    let settled = false;
    let deadline;
    const finish = (settle, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      settle(value);
    };
    deadline = setTimeout(() => {
      child.kill("SIGKILL");
      finish(
        reject,
        new Error(
          `compiled CLI did not finish within ${CLI_DEADLINE_MS} ms (args: ${args.join(" ")}); ` +
            `stdout: ${stdout.slice(0, 2000)} stderr: ${stderr.slice(0, 2000)}`,
        ),
      );
    }, CLI_DEADLINE_MS);
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", (err) => finish(reject, err));
    child.on("close", (code, signal) => finish(resolve, { code, signal, stdout, stderr }));
  });
}

describe("fetch --timeout native timer ceiling (#346)", () => {
  let root;
  let server;
  let baseUrl;
  let requestCount;

  before(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "scoutline-fetch-timeout-ceiling-"));
    requestCount = 0;
    server = http.createServer((req, res) => {
      requestCount++;
      setTimeout(() => {
        res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("synthetic-ok");
      }, SYNTHETIC_DELAY_MS);
    });
    await new Promise((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        resolve();
      });
    });
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  });

  function isolatedEnv() {
    return {
      PATH: process.env.PATH,
      HOME: root,
      TMPDIR: root,
      SCOUTLINE_CONFIG_DIR: path.join(root, "config"),
      SCOUTLINE_CACHE_DIR: path.join(root, "cache"),
      SCOUTLINE_HISTORY_DIR: path.join(root, "history"),
      SCOUTLINE_ARTIFACTS_DIR: path.join(root, "artifacts"),
      SCOUTLINE_WATCH_DIR: path.join(root, "watch"),
      SCOUTLINE_NO_AGENT_CHECK: "1",
    };
  }

  function resetRequests() {
    requestCount = 0;
  }

  it("accepts the exact native ceiling and completes the synthetic transport", async () => {
    resetRequests();
    const { code, signal, stdout, stderr } = await runCli(
      ["fetch", `${baseUrl}/delayed`, "--timeout", String(TIMEOUT_MS_MAX)],
      isolatedEnv(),
    );
    assert.equal(signal, null);
    assert.equal(code, 0, `stderr: ${stderr}`);
    const data = JSON.parse(stdout);
    assert.equal(data.status, 200);
    assert.equal(data.content, "synthetic-ok");
    assert.equal(requestCount, 1, "the ceiling timeout must reach the transport");
  });

  it("rejects one millisecond above the ceiling with VALIDATION_ERROR and no transport", async () => {
    resetRequests();
    const aboveMax = TIMEOUT_MS_MAX + 1;
    const { code, signal, stdout, stderr } = await runCli(
      ["fetch", `${baseUrl}/delayed`, "--timeout", String(aboveMax)],
      isolatedEnv(),
    );
    assert.equal(signal, null);
    assert.equal(code, 1);
    assert.match(stderr, /VALIDATION_ERROR/);
    assert.match(stderr, new RegExp(String(TIMEOUT_MS_MAX)));
    assert.doesNotMatch(stdout, /synthetic-ok/);
    assert.equal(requestCount, 0, "an above-ceiling timeout must be rejected before transport");
  });

  it("keeps ordinary positive timeouts and the default timeout reaching the transport", async () => {
    resetRequests();
    const explicit = await runCli(
      ["fetch", `${baseUrl}/delayed`, "--timeout", "1000"],
      isolatedEnv(),
    );
    assert.equal(explicit.code, 0, `stderr: ${explicit.stderr}`);
    const explicitData = JSON.parse(explicit.stdout);
    assert.equal(explicitData.status, 200);
    assert.equal(explicitData.content, "synthetic-ok");

    const defaulted = await runCli(["fetch", `${baseUrl}/delayed`], isolatedEnv());
    assert.equal(defaulted.code, 0, `stderr: ${defaulted.stderr}`);
    const defaultData = JSON.parse(defaulted.stdout);
    assert.equal(defaultData.status, 200);
    assert.equal(defaultData.content, "synthetic-ok");
    assert.equal(requestCount, 2);
  });

  it("rejects programmatic above-ceiling timeouts in executeFetch before transport", async () => {
    resetRequests();
    await assert.rejects(
      () => executeFetch(`${baseUrl}/delayed`, { timeout: TIMEOUT_MS_MAX + 1 }),
      (err) =>
        err.name === "ValidationError" &&
        /2147483647/.test(`${err.message} ${err.help ?? ""}`),
    );
    assert.equal(requestCount, 0, "executeFetch must reject before issuing the request");
  });

  it("accepts the exact ceiling and ordinary positive values in parseFetchArgs", () => {
    assert.equal(
      parseFetchArgs(["https://example.com", "--timeout", String(TIMEOUT_MS_MAX)]).options.timeout,
      TIMEOUT_MS_MAX,
    );
    assert.equal(parseFetchArgs(["https://example.com", "--timeout", "30000"]).options.timeout, 30000);
    assert.equal(parseFetchArgs(["https://example.com"]).options.timeout, undefined);
  });

  it("rejects above-ceiling and unsafe-integer parse values with VALIDATION_ERROR", () => {
    for (const value of [String(TIMEOUT_MS_MAX + 1), "99999999999999999999"]) {
      assert.throws(
        () => parseFetchArgs(["https://example.com", "--timeout", value]),
        (err) => err.name === "ValidationError" && /2147483647|safe integer/.test(`${err.message} ${err.help ?? ""}`),
        value,
      );
    }
  });

  it("documents the maximum in fetch help", () => {
    assert.match(FETCH_HELP, /--timeout <ms>/);
    assert.match(FETCH_HELP, /2147483647/);
  });
});
