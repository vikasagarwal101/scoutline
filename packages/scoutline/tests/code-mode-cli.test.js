import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

import { TIMEOUT_MS_MAX } from "../dist/lib/timeout.js";
import { fileURLToPath, pathToFileURL } from "node:url";

const cli = process.env.SCOUTLINE_CODE_MODE_TEST_BIN
  ?? fileURLToPath(new URL("../bin/scoutline.js", import.meta.url));
const preload = fileURLToPath(new URL("./fixtures/code-mode-preload.mjs", import.meta.url));
const stdioFixture = fileURLToPath(new URL("./fixtures/code-mode-stdio.mjs", import.meta.url));

function childIsAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (error) {
    if (error.code !== "ESRCH") throw error;
    return false;
  }
}

async function runCode(t, args, { script, stdio, natural = false, nextPage = false, moduleCode, fault, requestTimeout, expectedCode = 0 } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "scoutline-code-mode-"));
  const ledger = join(dir, "mcp.log");
  const stdioLedger = join(dir, "stdio.log");
  await writeFile(ledger, "");
  if (stdio) {
    await writeFile(stdioLedger, "");
    t.after(async () => {
      const events = await readFile(stdioLedger, "utf8").catch(() => "");
      for (const [, rawPid] of events.matchAll(/^(?:pid|descendant) (\d+)$/gm)) {
        const pid = Number(rawPid);
        if (pid > 0 && childIsAlive(pid)) process.kill(pid, "SIGKILL");
      }
    });
  }
  t.after(() => rm(dir, { force: true, recursive: true }));
  if (script !== undefined) await writeFile(join(dir, args[0] === "run" ? args[1] : "chain.js"), script);
  const mainArgs = moduleCode
    ? ["--input-type=module", "--eval", moduleCode(pathToFileURL(join(dirname(await realpath(cli)), "../dist/lib/code-mode.js")).href)]
    : [cli, "--isolated", "code", ...args];
  const child = spawn(process.execPath, ["--import", preload, ...mainArgs], {
    cwd: dir,
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      HOME: dir,
      USERPROFILE: dir,
      XDG_CONFIG_HOME: dir,
      XDG_CACHE_HOME: dir,
      SCOUTLINE_CONFIG_DIR: join(dir, "config"),
      SCOUTLINE_CACHE_DIR: join(dir, "cache"),
      SCOUTLINE_ARTIFACTS_DIR: join(dir, "artifacts"),
      CODE_MODE_TEST_LEDGER: ledger,
      Z_AI_API_KEY: "fixture-api-key",
      Z_AI_VISION_MCP: stdio ? "1" : "0",
      ...(stdio ? {
        Z_AI_VISION_MCP_COMMAND: process.execPath,
        Z_AI_VISION_MCP_ARGS: JSON.stringify([stdioFixture, stdioLedger, stdio]),
        Z_AI_VISION_MCP_CWD: dir,
      } : {}),
      CODE_MODE_TEST_NATURAL_EXIT: natural ? "1" : "0",
      CODE_MODE_TEST_NEXT_PAGE: nextPage ? "1" : "0",
      CODE_MODE_TEST_FAULT: fault,
      Z_AI_TIMEOUT: requestTimeout,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk; });
  child.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
  const watchdog = setTimeout(() => child.kill("SIGKILL"), 10000);
  const [code, signal] = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (...args) => resolve(args));
  }).finally(() => clearTimeout(watchdog));
  assert.equal(signal, null, `CLI did not exit under its own power. stdout=${stdout}, stderr=${stderr}`);
  assert.equal(code, expectedCode, stderr);
  return {
    result: JSON.parse(expectedCode === 0 ? stdout : stderr.trim().split("\n").at(-1)),
    stdout, stderr,
    ledger: await readFile(ledger, "utf8"),
    stdio: stdio ? await readFile(stdioLedger, "utf8") : "",
  };
}

test("code eval emits one result and exits after real MCP registration", async t => {
  const { result, ledger } = await runCode(t, ["eval", "return 42;", "--logs", "--timeout", "1000"]);
  assert.deepEqual(result, { result: 42, logs: [] });
  assert.match(ledger, /tools\/list \/api\/mcp\/web_search_prime\/mcp/);
});

test("code run admits erasable TypeScript annotations in .ts files", async t => {
  const { result, ledger, stderr } = await runCode(t, ["run", "chain.ts", "--timeout", "1800"], {
    script: 'const answer: number = 42; return { answer, value: scoutline_zai.search_synthetic_echo({ message: "typed" }) };', natural: true,
  });
  assert.deepEqual(result, { answer: 42, value: "echo:typed" });
  assert.match(ledger, /^tools\/call /m);
  assert.doesNotMatch(stderr, /ExperimentalWarning/);
});

test("invalid and non-erasable TypeScript files fail safely", async t => {
  for (const script of ["const secret: = 'fixture-api-key';", "enum Colour { Red }; return Colour.Red;"]) {
    const failure = await runCode(t, ["run", "chain.ts", "--logs", "--timeout", "1800"], { script, expectedCode: 1, natural: true });
    assert.equal(failure.stdout, "");
    assert.equal(failure.result.code, "CODE_EXECUTION_ERROR");
    assert.match(failure.result.error, /Code execution failed:/);
    assert.doesNotMatch(failure.stderr, /fixture-api-key|ExperimentalWarning/);
    assert.match(failure.ledger, /tools\/list/);
    assert.doesNotMatch(failure.ledger, /^tools\/call /m);
  }
});

test("code run preserves JavaScript rejected by the TypeScript parser", async t => {
  const { result, ledger } = await runCode(t, ["run", "chain.ts", "--timeout", "1800"], {
    script: "with ({ x: 010 }) { return x; }", natural: true,
  });
  assert.equal(result, 8);
  assert.match(ledger, /tools\/list/);
});

test("code run preserves JavaScript comparison semantics in a .ts file", async t => {
  const { result } = await runCode(t, ["run", "chain.ts", "--timeout", "1800"], {
    script: "const a = 1, b = 2; return a < b > (0);", natural: true,
  });
  assert.equal(result, true);
});

test("TypeScript and execution share the chain timeout", async t => {
  const failure = await runCode(t, ["run", "chain.ts", "--timeout", "700"], {
    script: "const answer: number = 42; while (true) {}", expectedCode: 1, natural: true,
  });
  assert.equal(failure.result.code, "CODE_EXECUTION_ERROR");
  assert.match(failure.result.error, /Script execution timeout after 700ms/);
});

test("TypeScript mixed with syntax rejected by the type stripper fails safely", async t => {
  const failure = await runCode(t, ["run", "chain.ts", "--timeout", "1800"], {
    script: "const answer: number = 42; with ({ x: 010 }) { return x + answer; }", expectedCode: 1, natural: true,
  });
  assert.equal(failure.result.code, "CODE_EXECUTION_ERROR");
  assert.match(failure.result.error, /Invalid or unsupported TypeScript syntax/);
  assert.doesNotMatch(failure.ledger, /^tools\/call /m);
});

test("code run preserves synchronous tools and awaited tools in the same chain", async t => {
  const { result, ledger, stdio } = await runCode(t, ["run", "chain.js", "--logs", "--timeout", "1800"], {
    script: `
      const first = await scoutline_zai.search_synthetic_echo({ message: "abc" });
      const next = scoutline_zai.vision_fixture_echo({ message: first.slice(5).toUpperCase() });
      return next.text;
    `,
    stdio: "cooperative",
  });
  assert.deepEqual(result, { result: "stdio:ABC", logs: [] });
  assert.equal(ledger.match(/^tools\/call /gm)?.length, 1);
  assert.match(stdio, /^call \d+ ABC$/m);
});

test("code interfaces and the guest expose the same registered definitions", async t => {
  const listed = await runCode(t, ["interfaces"]);
  assert.match(listed.result, /Access as: scoutline_zai\.search_synthetic_echo\(args\)/);
  assert.doesNotMatch(listed.ledger, /^tools\/call /m);
  const { result } = await runCode(t, ["eval", `return {
    interfaces: __interfaces,
    tool: __getToolInterface("scoutline_zai.search.synthetic-echo"),
    missing: __getToolInterface("missing"),
    globals: [typeof process, typeof fetch, typeof require],
  };`]);
  assert.equal(result.interfaces, listed.result);
  assert.match(result.tool, /message: string/);
  assert.equal(result.missing, null);
  assert.deepEqual(result.globals, ["undefined", "undefined", "undefined"]);
});

test("deadline interrupts a running script and a held tool", async t => {
  const cpu = await runCode(t, ["eval", "while (true) {}", "--logs", "--timeout", "700"], { natural: true, expectedCode: 1 });
  assert.equal(cpu.result.code, "CODE_EXECUTION_ERROR");
  assert.match(cpu.result.error, /timeout after 700ms/);
  const held = await runCode(t, ["eval", `
    console.warn("started");
    return scoutline_zai.search_synthetic_echo({ message: "hold" });
  `, "--logs", "--timeout", "1400"], { natural: true, expectedCode: 1 });
  assert.equal(held.result.code, "CODE_EXECUTION_ERROR");
  assert.match(held.result.error, /timeout after 1400ms/);
  assert.equal(held.ledger.match(/^tools\/call /gm)?.length, 1);
  assert.match(held.ledger, /held request aborted[\s\S]*would force exit/);
});

test("stdio timeout cancels and reaps a child that ignores EOF and SIGTERM", {
  skip: process.platform === "win32" ? "requires POSIX signal handling" : false,
}, async t => {
  const { result, stdio } = await runCode(t, ["eval", `
    return scoutline_zai.vision_fixture_echo({ message: "hold" });
  `, "--logs", "--timeout", "1400"], { stdio: "stubborn", expectedCode: 1 });
  assert.equal(result.code, "CODE_EXECUTION_ERROR");
  assert.match(result.error, /timeout after 1400ms/);
  const pid = Number(stdio.match(/^pid (\d+)$/m)?.[1]);
  assert.ok(pid > 0);
  const calls = [...stdio.matchAll(/^call (\d+) hold$/gm)];
  assert.equal(calls.length, 1);
  assert.ok(stdio.includes(`cancelled ${calls[0][1]}\n`));
  assert.match(stdio, /stdin closed[\s\S]*SIGTERM ignored/);
  assert.equal(childIsAlive(pid), false, "CLI exited before reaping the stdio child");
});

test("file and eval failures are structured in standard and logs modes", async t => {
  for (const mode of ["eval", "run"]) {
    for (const logs of [false, true]) {
      for (const code of ["return )", 'throw new Error("fixture failure fixture-api-key")']) {
        await t.test(`${mode} ${logs ? "logs" : "standard"} ${code.startsWith("throw") ? "runtime" : "syntax"}`, async t => {
          const args = [mode, mode === "eval" ? code : "chain.js", "--timeout", "1800", ...(logs ? ["--logs"] : [])];
          const failure = await runCode(t, args, { script: code, expectedCode: 1 });
          assert.equal(failure.stdout, "");
          assert.equal(failure.result.success, false);
          assert.equal(failure.result.code, "CODE_EXECUTION_ERROR");
          assert.match(failure.result.error, /Code execution failed:/);
          assert.doesNotMatch(failure.stderr, /fixture-api-key/);
          if (code.startsWith("throw")) {
            assert.match(failure.result.error, /fixture failure/);
            assert.match(failure.result.error, /REDACTED/i);
          }
          assert.match(failure.ledger, /tools\/list/);
        });
      }
    }
  }
});

test("oversized failure diagnostics do not expose a truncated secret", async t => {
  const code = 'throw new Error("x".repeat(4090) + "fixture-api-key")';
  const failure = await runCode(t, ["eval", code, "--logs", "--timeout", "1800"], { expectedCode: 1 });
  assert.equal(failure.result.code, "CODE_EXECUTION_ERROR");
  assert.match(failure.result.error, /diagnostic limit/);
  assert.doesNotMatch(failure.stderr, /fixture-api/);
});

test("null, undefined and console.error remain successful in both modes", async t => {
  for (const mode of ["eval", "run"]) {
    for (const logs of [false, true]) {
      for (const code of ["return null;", "return undefined;", 'console.error("user log"); return null;']) {
        const args = [mode, mode === "eval" ? code : "chain.js", "--timeout", "1800", ...(logs ? ["--logs"] : [])];
        const { result } = await runCode(t, args, { script: code });
        assert.deepEqual(result, logs ? { result: null, logs: code.startsWith("console") ? ["[ERROR] user log"] : [] } : null);
      }
    }
  }
});

test("typed Code Mode discovery preserves the existing first-page contract", async t => {
  const { result, ledger } = await runCode(t, ["interfaces"], { nextPage: true });
  assert.match(result, /Access as: scoutline_zai\.search_synthetic_echo\(args\)/);
  assert.doesNotMatch(ledger, /unexpected next page/);
});

test("a Code Mode client can rediscover tools after a chain deadline", async t => {
  const { result, ledger } = await runCode(t, [], { moduleCode: url => `
    import { ZaiCodeModeClient } from ${JSON.stringify(url)};
    const client = new ZaiCodeModeClient();
    try {
      const first = await client.callToolChain(
        'console.warn("started"); return scoutline_zai.search_synthetic_echo({ message: "hold" });', 1000
      );
      const interfaces = await client.getAllInterfaces();
      const second = await client.callToolChain(
        'return scoutline_zai.search_synthetic_echo({ message: "again" });', 1500
      );
      console.log(JSON.stringify({ first, interfaces, second }));
    } finally {
      await client.close();
    }
  ` });
  assert.equal(result.first.logs[0], "[WARN] started");
  assert.match(result.first.logs[1], /timeout after 1000ms/);
  assert.match(result.first.error, /timeout after 1000ms/);
  assert.match(result.interfaces, /Access as: scoutline_zai\.search_synthetic_echo\(args\)/);
  assert.deepEqual(result.second, { result: "echo:again", logs: [] });
  assert.equal(ledger.match(/^tools\/call /gm)?.length, 2);
  assert.equal(ledger.match(/^initialize \/api\/mcp\/web_search_prime\/mcp$/gm)?.length, 2);
});

test("a descendant retaining MCP stdout cannot keep the CLI alive", {
  skip: process.platform === "win32" ? "requires POSIX subprocess semantics" : false,
}, async t => {
  const { result, stdio } = await runCode(t, ["eval", "return 42;", "--logs", "--timeout", "1800"], {
    stdio: "inherited-pipe",
  });
  assert.deepEqual(result, { result: 42, logs: [] });
  const descendant = Number(stdio.match(/^descendant (\d+)$/m)?.[1]);
  assert.ok(descendant > 0);
  assert.equal(childIsAlive(descendant), true, "fixture descendant must still be holding stdout");
  assert.match(stdio, /^stdin closed$/m);
  const pid = Number(stdio.match(/^pid (\d+)$/m)?.[1]);
  assert.ok(pid > 0);
  assert.equal(childIsAlive(pid), false, "the launched stdio process should already be gone");
});

test("incomplete stdio cleanup preserves the registration failure auth probe", {
  skip: process.platform === "win32" ? "requires POSIX subprocess semantics" : false,
}, async t => {
  const { result, stdio } = await runCode(t, [], {
    stdio: "inherited-pipe-failure",
    moduleCode: url => `
      import { ZaiCodeModeClient } from ${JSON.stringify(url)};
      const client = new ZaiCodeModeClient();
      try {
        await client.getAllInterfaces();
        console.log(JSON.stringify({ code: "unexpected success" }));
      } catch (error) {
        console.log(JSON.stringify({ code: error.code, message: error.message }));
      } finally {
        await client.close();
        // As in the CLI, provider handles may outlive the completed command.
        process.exit(0);
      }
    `,
  });
  assert.equal(result.code, "AUTH_ERROR");
  assert.doesNotMatch(result.message, /fixture registration failure|stdio close event/);
  // The registration failed with a retryable connection error, but the
  // inherited pipe prevents confirming eviction. Do not start another child.
  assert.equal(stdio.match(/^pid \d+$/gm)?.length, 1);
  assert.match(stdio, /^descendant \d+$/m);
});

function searchRequests(ledger) {
  return ledger.split("\n").filter(line => line.endsWith(" /api/mcp/web_search_prime/mcp"))
    .map(line => line.split(" ")[0])
    .filter(method => method !== "notifications/initialized" && method !== "notifications/cancelled");
}

test("Code Mode preserves the locked MCP client's one transient redial", async t => {
  const args = ["eval", 'return scoutline_zai.search_synthetic_echo({ message: "retry" });', "--logs", "--timeout", "1800"];
  for (const [fault, attempts] of [
    [undefined, ["initialize", "tools/list", "tools/call"]],
    ["list-disconnect", ["initialize", "tools/list", "initialize", "tools/list", "tools/call"]],
    ["call-disconnect", ["initialize", "tools/list", "tools/call", "initialize", "tools/call"]],
    ["call-disconnect-twice", ["initialize", "tools/list", "tools/call", "initialize", "tools/call"]],
  ]) {
    await t.test(fault ?? "healthy", async t => {
      const failed = fault === "call-disconnect-twice";
      const { result, ledger } = await runCode(t, args, { fault, expectedCode: failed ? 1 : 0 });
      assert.deepEqual(searchRequests(ledger), attempts);
      assert.deepEqual(result, failed
        ? { success: false, error: "Code execution failed: MCP tool call failed", code: "CODE_EXECUTION_ERROR" }
        : { result: "echo:retry", logs: [] });
    });
  }
});

test("Code Mode does not redial on auth, application errors, or an MCP request timeout", async t => {
  for (const fault of ["call-auth", "call-application-error", "call-timeout"]) {
    await t.test(fault, async t => {
      const message = fault === "call-timeout" ? "hold" : "nonretry";
      const { result, ledger } = await runCode(t, [
        "eval", `return scoutline_zai.search_synthetic_echo({ message: "${message}" });`,
        "--logs", "--timeout", "2800",
      ], { fault, requestTimeout: "1000", natural: true, expectedCode: 1 });
      assert.deepEqual(searchRequests(ledger), ["initialize", "tools/list", "tools/call"]);
      assert.deepEqual(result, { success: false, error: "Code execution failed: MCP tool call failed", code: "CODE_EXECUTION_ERROR" });
      if (fault === "call-timeout") assert.match(ledger, /held request aborted[\s\S]*would force exit/);
    });
  }
});

test("a Code Mode deadline aborts an in-flight reconnect before replay", async t => {
  const { result, ledger } = await runCode(t, [
    "eval", 'return scoutline_zai.search_synthetic_echo({ message: "retry" });',
    "--logs", "--timeout", "1400",
  ], { fault: "abort-redial", natural: true, expectedCode: 1 });
  assert.deepEqual(searchRequests(ledger), ["initialize", "tools/list", "tools/call", "initialize"]);
  assert.match(ledger, /reconnect request aborted[\s\S]*would force exit/);
  assert.deepEqual(result, { success: false, error: "Code execution failed: Script execution timeout after 1400ms", code: "CODE_EXECUTION_ERROR" });
});

// ---------------------------------------------------------------------------
// Issue #345 — validate `code run` / `code eval --timeout` at the compiled
// command boundary, BEFORE any MCP registration or executor startup.
//
// The synthetic preload records every MCP request in `ledger`. An empty
// ledger is the evidence that a rejected flag never registered a tool,
// and a populated one proves the accepted input reached the real
// execution path. Rejections must carry the flag-specific
// VALIDATION_ERROR envelope — never #330's CODE_EXECUTION_ERROR, which
// only appears after registration and execution.
// ---------------------------------------------------------------------------

function timeoutRejection(message) {
  // Pin the flag-specific rejection message, not just any envelope that
  // happens to mention --timeout (PR #434 review).
  return /^(?:Missing|Invalid) --timeout value/.test(message.trim());
}

test("code run and code eval reject malformed --timeout before any MCP traffic", async t => {
  const cases = [
    { label: "trailing missing value", args: ["--timeout"] },
    { label: "missing value hidden by another option", args: ["--timeout", "--logs"] },
    { label: "empty equals form", args: ["--timeout="] },
    { label: "junk suffix", args: ["--timeout", "1000ms"] },
    // ECMAScript `$` without `m` is strict end-of-input, so these pin
    // the full-string check against a switch to `m` or a Python/PCRE
    // "final line terminator" rule (#434 review).
    { label: "trailing line terminator", args: ["--timeout", "1000\n"] },
    { label: "trailing CRLF", args: ["--timeout", "1000\r\n"] },
    { label: "fraction", args: ["--timeout", "1.5"] },
    { label: "text", args: ["--timeout", "bogus"] },
    { label: "zero", args: ["--timeout", "0"] },
    { label: "negative-shaped token", args: ["--timeout", "-5"] },
    { label: "one above the native ceiling", args: ["--timeout", String(TIMEOUT_MS_MAX + 1)] },
    { label: "equals form above the native ceiling", args: [`--timeout=${TIMEOUT_MS_MAX + 1}`] },
    { label: "unsafe digit string", args: ["--timeout", "99999999999999999999"] },
  ];
  for (const row of cases) {
    await t.test(row.label, async t => {
      const failure = await runCode(t, ["eval", "return 42;", ...row.args], { expectedCode: 1 });
      assert.equal(failure.stdout, "", "a rejected flag must not print a result envelope");
      assert.equal(failure.result.success, false);
      assert.equal(failure.result.code, "VALIDATION_ERROR");
      assert.notEqual(failure.result.code, "CODE_EXECUTION_ERROR");
      assert.ok(timeoutRejection(`${failure.result.error ?? ""} ${failure.result.help ?? ""}`),
        `error must name --timeout: ${failure.stderr}`);
      assert.equal(failure.ledger, "", "rejection must not register or call any MCP tool");
    });
  }
});

test("code run rejects a malformed --timeout before reading the script", async t => {
  const failure = await runCode(t, ["run", "chain.js", "--timeout", "1000ms"], { expectedCode: 1 });
  assert.equal(failure.stdout, "");
  assert.equal(failure.result.code, "VALIDATION_ERROR");
  assert.ok(timeoutRejection(`${failure.result.error ?? ""} ${failure.result.help ?? ""}`));
  assert.equal(failure.ledger, "", "rejection must not register or call any MCP tool");
});

test("code run and code eval keep omitted, ordinary, ceiling and equals-form timeouts", async t => {
  const cases = [
    { label: "eval omitted default", args: ["eval", "return 42;", "--logs"] },
    { label: "eval ordinary value", args: ["eval", "return 42;", "--logs", "--timeout", "1000"] },
    { label: "eval exact native ceiling", args: ["eval", "return 42;", "--logs", "--timeout", String(TIMEOUT_MS_MAX)] },
    { label: "eval equals form", args: ["eval", "return 42;", "--logs", "--timeout=1000"] },
    { label: "eval last valid occurrence wins", args: ["eval", "return 42;", "--logs", "--timeout", "bogus", "--timeout", "1000"] },
    { label: "eval equals-form last valid occurrence wins", args: ["eval", "return 42;", "--logs", "--timeout=bogus", "--timeout=1000"] },
    { label: "run omitted default", args: ["run", "chain.js", "--logs"], script: "return 7;", expected: 7 },
    { label: "run ordinary value", args: ["run", "chain.js", "--logs", "--timeout", "1800"], script: "return 7;", expected: 7 },
  ];
  for (const row of cases) {
    await t.test(row.label, async t => {
      const { result, ledger } = await runCode(t, row.args, row.script === undefined ? {} : { script: row.script });
      assert.deepEqual(result, { result: row.expected ?? 42, logs: [] });
      assert.match(ledger, /^initialize \/api\/mcp\/web_search_prime\/mcp$/m,
        "an accepted timeout must reach the executor after real registration");
    });
  }
});

test("a later malformed --timeout occurrence overrides an earlier valid one", async t => {
  for (const args of [
    ["--timeout", "1000", "--timeout", "bogus"],
    ["--timeout=1000", "--timeout=bogus"],
    ["--timeout", "1000", "--timeout"],
    ["--timeout=bogus", "--timeout="],
  ]) {
    await t.test(args.join(" "), async t => {
      const failure = await runCode(t, ["eval", "return 42;", ...args], { expectedCode: 1 });
      assert.equal(failure.stdout, "");
      assert.equal(failure.result.code, "VALIDATION_ERROR");
      assert.equal(failure.ledger, "", "the last occurrence must reject before any MCP traffic");
    });
  }
});
