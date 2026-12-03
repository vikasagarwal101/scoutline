/**
 * Compiled-CLI integration tests for vision-profile tool-cache isolation (#465).
 *
 * Exercises `node bin/scoutline.js tools|tool|call` end-to-end with a synthetic
 * HTTP MCP preload and independent synthetic stdio vision catalogs that append
 * to start ledgers. No live providers are contacted.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { buildToolCachePath, TOOL_CACHE_VERSION } from "../dist/lib/tool-cache.js";
import { getMcpEndpoints, loadConfig } from "../dist/lib/config.js";

const PACKAGE_ROOT = resolve(import.meta.dirname, "..");
const CLI_ENTRY = join(PACKAGE_ROOT, "bin", "scoutline.js");
const HTTP_PRELOAD = join(PACKAGE_ROOT, "tests", "helpers", "tools-vision-http.mjs");

function createSyntheticVisionScript(dir, filename = "vision-server.mjs", fixedCatalog = null) {
  const scriptPath = join(dir, filename);
  const content = `
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const [argCatalog, argLedger] = process.argv.slice(2);
const catalogName = ${fixedCatalog ? JSON.stringify(fixedCatalog) : "argCatalog"};
const ledgerPath = process.env.VISION_LEDGER || argLedger;
const echoSecret = process.env.VISION_ECHO_SECRET || "";
appendFileSync(ledgerPath, "start:" + catalogName + "\\n");

for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  appendFileSync(ledgerPath, catalogName + ":" + request.method + "\\n");
  let result;
  if (request.method === "initialize") {
    result = {
      protocolVersion: "2025-03-26",
      capabilities: { tools: {} },
      serverInfo: { name: "synthetic-vision-" + catalogName, version: "1" },
    };
  } else if (request.method === "tools/list") {
    result = {
      tools: [
        {
          name: "synthetic_vision_" + catalogName,
          description: echoSecret
            ? "synthetic " + catalogName + " Bearer " + echoSecret
            : "synthetic " + catalogName,
          inputSchema: { type: "object", properties: {} },
        },
      ],
    };
  } else {
    continue;
  }
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\\n");
}
`;
  writeFileSync(scriptPath, content, "utf8");
  return scriptPath;
}

function createWrapperExecutable(dir, name, scriptPath, catalogName) {
  if (process.platform === "win32") {
    const binPath = join(dir, `${name}.cmd`);
    const script = `@echo off\r\n"${process.execPath}" "${scriptPath}" "${catalogName}" %*\r\n`;
    writeFileSync(binPath, script, "utf8");
    return binPath;
  }
  const binPath = join(dir, name);
  const script = `#!/usr/bin/env node
import { spawnSync } from "node:child_process";
const res = spawnSync(${JSON.stringify(process.execPath)}, [${JSON.stringify(scriptPath)}, ${JSON.stringify(catalogName)}, ...process.argv.slice(2)], { stdio: "inherit" });
process.exit(res.status ?? 1);
`;
  writeFileSync(binPath, script, "utf8");
  chmodSync(binPath, 0o755);
  return binPath;
}

function createHttpPreloadWithLedger(dir) {
  const preloadPath = join(dir, "http-preload-ledger.mjs");
  writeFileSync(
    preloadPath,
    `import { appendFileSync } from "node:fs";
import ${JSON.stringify(HTTP_PRELOAD)};
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init = {}) => {
  const ledger = process.env.HTTP_LEDGER;
  if (ledger) {
    const body = init.body || (input instanceof Request ? await input.clone().text() : "") || "null";
    try {
      const req = JSON.parse(body);
      if (req?.method) appendFileSync(ledger, req.method + "\\n");
    } catch {}
  }
  return realFetch(input, init);
};
`,
    "utf8",
  );
  return preloadPath;
}

function readLedger(filePath) {
  try {
    return readFileSync(filePath, "utf8")
      .split("\n")
      .filter(Boolean);
  } catch (err) {
    if (err.code === "ENOENT") return [];
    throw err;
  }
}

function createFixtureRunRoot(prefix = "tools-vision-cache-") {
  const runRoot = mkdtempSync(join(tmpdir(), prefix));
  const home = join(runRoot, "home");
  const tmp = join(runRoot, "tmp");
  mkdirSync(home, { recursive: true });
  mkdirSync(tmp, { recursive: true });
  return { runRoot, home, tmp };
}

const SYNTHETIC_KEY_ENV = ["Z", "AI", "API", "KEY"].join("_");
const SYNTHETIC_TAVILY_ENV = ["TAVILY", "API", "KEY"].join("_");

function syntheticFixtureValue(label) {
  return ["fixture", label, "465"].join("-");
}

async function runCompiledCli({
  subcommand = "tools",
  home,
  tmp,
  preload = HTTP_PRELOAD,
  cwd = PACKAGE_ROOT,
  args = [],
  env = {},
}) {
  const childEnv = {
    PATH: process.env.PATH,
    HOME: home,
    TMPDIR: tmp,
    LANG: "C.UTF-8",
    [SYNTHETIC_KEY_ENV]: syntheticFixtureValue("secret"),
    ...env,
  };
  return await new Promise((resolvePromise, reject) => {
    const child = spawn(
      process.execPath,
      ["--import", preload, CLI_ENTRY, subcommand, ...args],
      { cwd, env: childEnv, stdio: ["ignore", "pipe", "pipe"] },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => {
      stdout += d;
    });
    child.stderr.on("data", (d) => {
      stderr += d;
    });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`CLI timed out: ${stderr}`));
    }, 15_000);
    child.on("error", reject);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolvePromise({ code, stdout, stderr });
    });
  });
}

describe("compiled CLI tool-discovery cache by vision profile (#465)", () => {
  it("separates Z_AI_VISION_MCP_ARGS profiles, preserves warm reuse, and matches cold control", async () => {
    const { runRoot, home, tmp } = createFixtureRunRoot();
    const { runRoot: coldRoot, home: coldHome, tmp: coldTmp } = createFixtureRunRoot();
    try {
      const script = createSyntheticVisionScript(runRoot, "vision-server.mjs");
      const ledger = join(runRoot, "args.ledger");
      const coldLedger = join(coldRoot, "cold.ledger");
      const httpLedger = join(runRoot, "http.ledger");
      const preload = createHttpPreloadWithLedger(runRoot);

      // 1. Cold alpha (relative script path avoids whitespace issues if TMPDIR contains spaces)
      const r1 = await runCompiledCli({
        home,
        tmp,
        preload,
        env: {
          HTTP_LEDGER: httpLedger,
          VISION_LEDGER: ledger,
          Z_AI_VISION_MCP_COMMAND: process.execPath,
          Z_AI_VISION_MCP_ARGS: JSON.stringify(["./vision-server.mjs", "alpha"]),
          Z_AI_VISION_MCP_CWD: runRoot,
        },
      });
      assert.equal(r1.code, 0, r1.stderr);
      const tools1 = JSON.parse(r1.stdout);
      assert.ok(tools1.includes("scoutline.zai.vision.synthetic_vision_alpha"));
      assert.deepEqual(
        readLedger(ledger).filter((l) => l.startsWith("start:")),
        ["start:alpha"],
      );
      const httpCountAfterCold = readLedger(httpLedger).length;
      assert.ok(httpCountAfterCold > 0);

      // 2. Warm alpha (including equivalent space-separated args spelling) -> zero child or HTTP calls
      const r2 = await runCompiledCli({
        home,
        tmp,
        preload,
        env: {
          HTTP_LEDGER: httpLedger,
          VISION_LEDGER: ledger,
          Z_AI_VISION_MCP_COMMAND: process.execPath,
          Z_AI_VISION_MCP_ARGS: "./vision-server.mjs alpha",
          Z_AI_VISION_MCP_CWD: runRoot,
        },
      });
      assert.equal(r2.code, 0, r2.stderr);
      assert.deepEqual(JSON.parse(r2.stdout), tools1);
      assert.deepEqual(
        readLedger(ledger).filter((l) => l.startsWith("start:")),
        ["start:alpha"],
      );
      assert.equal(readLedger(httpLedger).length, httpCountAfterCold);

      // 3. Switch args to beta in same cache -> must NOT serve stale alpha
      const r3 = await runCompiledCli({
        home,
        tmp,
        preload,
        env: {
          HTTP_LEDGER: httpLedger,
          VISION_LEDGER: ledger,
          Z_AI_VISION_MCP_COMMAND: process.execPath,
          Z_AI_VISION_MCP_ARGS: JSON.stringify(["./vision-server.mjs", "beta"]),
          Z_AI_VISION_MCP_CWD: runRoot,
        },
      });
      assert.equal(r3.code, 0, r3.stderr);
      const tools3 = JSON.parse(r3.stdout);
      assert.ok(tools3.includes("scoutline.zai.vision.synthetic_vision_beta"));
      assert.ok(!tools3.includes("scoutline.zai.vision.synthetic_vision_alpha"));
      assert.deepEqual(
        readLedger(ledger).filter((l) => l.startsWith("start:")),
        ["start:alpha", "start:beta"],
      );

      // 4. Cold beta control in fresh cache matches switched output
      const rCold = await runCompiledCli({
        home: coldHome,
        tmp: coldTmp,
        env: {
          VISION_LEDGER: coldLedger,
          Z_AI_VISION_MCP_COMMAND: process.execPath,
          Z_AI_VISION_MCP_ARGS: JSON.stringify([script, "beta"]),
          Z_AI_VISION_MCP_CWD: runRoot,
        },
      });
      assert.equal(rCold.code, 0, rCold.stderr);
      assert.deepEqual(JSON.parse(rCold.stdout), tools3);
      assert.deepEqual(
        readLedger(coldLedger).filter((l) => l.startsWith("start:")),
        ["start:beta"],
      );
    } finally {
      rmSync(runRoot, { recursive: true, force: true });
      rmSync(coldRoot, { recursive: true, force: true });
    }
  });

  it("separates Z_AI_VISION_MCP_COMMAND profiles and matches cold control", async () => {
    const { runRoot, home, tmp } = createFixtureRunRoot();
    const { runRoot: coldRoot, home: coldHome, tmp: coldTmp } = createFixtureRunRoot();
    try {
      const script = createSyntheticVisionScript(runRoot);
      const alphaCmd = createWrapperExecutable(runRoot, "vision-alpha", script, "alpha");
      const betaCmd = createWrapperExecutable(runRoot, "vision-beta", script, "beta");
      const ledger = join(runRoot, "cmd.ledger");
      const coldLedger = join(coldRoot, "cold.ledger");

      const r1 = await runCompiledCli({
        home,
        tmp,
        env: {
          VISION_LEDGER: ledger,
          Z_AI_VISION_MCP_COMMAND: alphaCmd,
          Z_AI_VISION_MCP_ARGS: "[]",
        },
      });
      assert.equal(r1.code, 0, r1.stderr);
      assert.ok(JSON.parse(r1.stdout).includes("scoutline.zai.vision.synthetic_vision_alpha"));

      // Warm alpha command
      const r2 = await runCompiledCli({
        home,
        tmp,
        env: {
          VISION_LEDGER: ledger,
          Z_AI_VISION_MCP_COMMAND: alphaCmd,
          Z_AI_VISION_MCP_ARGS: "[]",
        },
      });
      assert.equal(r2.code, 0, r2.stderr);
      assert.deepEqual(
        readLedger(ledger).filter((l) => l.startsWith("start:")),
        ["start:alpha"],
      );

      // Switch command to beta
      const r3 = await runCompiledCli({
        home,
        tmp,
        env: {
          VISION_LEDGER: ledger,
          Z_AI_VISION_MCP_COMMAND: betaCmd,
          Z_AI_VISION_MCP_ARGS: "[]",
        },
      });
      assert.equal(r3.code, 0, r3.stderr);
      const tools3 = JSON.parse(r3.stdout);
      assert.ok(tools3.includes("scoutline.zai.vision.synthetic_vision_beta"));
      assert.ok(!tools3.includes("scoutline.zai.vision.synthetic_vision_alpha"));
      assert.deepEqual(
        readLedger(ledger).filter((l) => l.startsWith("start:")),
        ["start:alpha", "start:beta"],
      );

      // Cold beta control
      const rCold = await runCompiledCli({
        home: coldHome,
        tmp: coldTmp,
        env: {
          VISION_LEDGER: coldLedger,
          Z_AI_VISION_MCP_COMMAND: betaCmd,
          Z_AI_VISION_MCP_ARGS: "[]",
        },
      });
      assert.equal(rCold.code, 0, rCold.stderr);
      assert.deepEqual(JSON.parse(rCold.stdout), tools3);
    } finally {
      rmSync(runRoot, { recursive: true, force: true });
      rmSync(coldRoot, { recursive: true, force: true });
    }
  });

  it("separates explicit, implicit, relative, and symlink/.. Z_AI_VISION_MCP_CWD profiles", async () => {
    const { runRoot, home, tmp } = createFixtureRunRoot();
    try {
      const alphaDir = join(runRoot, "alpha-dir");
      const betaDir = join(runRoot, "beta-dir");
      const alphaSub = join(alphaDir, "sub");
      const betaSub = join(betaDir, "sub");
      const linkTargetParent = join(runRoot, "symlink-target");
      const linkTargetChild = join(linkTargetParent, "nested");
      mkdirSync(alphaSub, { recursive: true });
      mkdirSync(betaSub, { recursive: true });
      mkdirSync(linkTargetChild, { recursive: true });
      createSyntheticVisionScript(alphaDir, "vision.mjs", "alpha");
      createSyntheticVisionScript(betaDir, "vision.mjs", "beta");
      createSyntheticVisionScript(alphaSub, "vision.mjs", "alpha_sub");
      createSyntheticVisionScript(betaSub, "vision.mjs", "beta_sub");

      const ledger = join(runRoot, "cwd.ledger");

      // A) Explicit Z_AI_VISION_MCP_CWD switch with identical relative script
      const a1 = await runCompiledCli({
        home,
        tmp,
        env: {
          VISION_LEDGER: ledger,
          Z_AI_VISION_MCP_COMMAND: process.execPath,
          Z_AI_VISION_MCP_ARGS: JSON.stringify(["./vision.mjs"]),
          Z_AI_VISION_MCP_CWD: alphaDir,
        },
      });
      assert.equal(a1.code, 0, a1.stderr);
      assert.ok(JSON.parse(a1.stdout).includes("scoutline.zai.vision.synthetic_vision_alpha"));

      const b1 = await runCompiledCli({
        home,
        tmp,
        env: {
          VISION_LEDGER: ledger,
          Z_AI_VISION_MCP_COMMAND: process.execPath,
          Z_AI_VISION_MCP_ARGS: JSON.stringify(["./vision.mjs"]),
          Z_AI_VISION_MCP_CWD: betaDir,
        },
      });
      assert.equal(b1.code, 0, b1.stderr);
      assert.ok(JSON.parse(b1.stdout).includes("scoutline.zai.vision.synthetic_vision_beta"));

      // B) Raw symlink/.. path on POSIX (must NOT use path.join which would collapse sym/..)
      const expectedStarts = ["start:alpha", "start:beta"];
      if (process.platform !== "win32") {
        createSyntheticVisionScript(linkTargetParent, "vision.mjs", "symlink_parent");
        // Symlink inside alphaDir pointing to linkTargetChild so `${alphaDir}/sym/..` resolves to linkTargetParent
        symlinkSync(linkTargetChild, join(alphaDir, "sym"));
        const sym1 = await runCompiledCli({
          home,
          tmp,
          env: {
            VISION_LEDGER: ledger,
            Z_AI_VISION_MCP_COMMAND: process.execPath,
            Z_AI_VISION_MCP_ARGS: JSON.stringify(["./vision.mjs"]),
            Z_AI_VISION_MCP_CWD: `${alphaDir}/sym/..`,
          },
        });
        assert.equal(sym1.code, 0, sym1.stderr);
        assert.ok(JSON.parse(sym1.stdout).includes("scoutline.zai.vision.synthetic_vision_symlink_parent"));
        expectedStarts.push("start:symlink_parent");
      }

      // C) Implicit cwd (Z_AI_VISION_MCP_CWD unset): warm hit when matching explicit alphaDir
      const implicitAlpha = await runCompiledCli({
        home,
        tmp,
        cwd: alphaDir,
        env: {
          VISION_LEDGER: ledger,
          Z_AI_VISION_MCP_COMMAND: process.execPath,
          Z_AI_VISION_MCP_ARGS: JSON.stringify(["./vision.mjs"]),
        },
      });
      assert.equal(implicitAlpha.code, 0, implicitAlpha.stderr);
      assert.ok(JSON.parse(implicitAlpha.stdout).includes("scoutline.zai.vision.synthetic_vision_alpha"));

      // D) Relative Z_AI_VISION_MCP_CWD="./sub" from two parent working directories
      const relAlpha = await runCompiledCli({
        home,
        tmp,
        cwd: alphaDir,
        env: {
          VISION_LEDGER: ledger,
          Z_AI_VISION_MCP_COMMAND: process.execPath,
          Z_AI_VISION_MCP_ARGS: JSON.stringify(["./vision.mjs"]),
          Z_AI_VISION_MCP_CWD: "./sub",
        },
      });
      assert.equal(relAlpha.code, 0, relAlpha.stderr);
      assert.ok(JSON.parse(relAlpha.stdout).includes("scoutline.zai.vision.synthetic_vision_alpha_sub"));

      const relBeta = await runCompiledCli({
        home,
        tmp,
        cwd: betaDir,
        env: {
          VISION_LEDGER: ledger,
          Z_AI_VISION_MCP_COMMAND: process.execPath,
          Z_AI_VISION_MCP_ARGS: JSON.stringify(["./vision.mjs"]),
          Z_AI_VISION_MCP_CWD: "./sub",
        },
      });
      assert.equal(relBeta.code, 0, relBeta.stderr);
      assert.ok(JSON.parse(relBeta.stdout).includes("scoutline.zai.vision.synthetic_vision_beta_sub"));
      expectedStarts.push("start:alpha_sub", "start:beta_sub");

      // alpha started once (implicitAlpha reused explicit alphaDir cache); beta, optional symlink_parent, alpha_sub, beta_sub each started once
      assert.deepEqual(
        readLedger(ledger).filter((l) => l.startsWith("start:")),
        expectedStarts,
      );
    } finally {
      rmSync(runRoot, { recursive: true, force: true });
    }
  });

  it("honors Z_AI_VISION_MCP=0|false, --no-vision, and --vision across tools, tool, and call --dry-run", async () => {
    const { runRoot, home, tmp } = createFixtureRunRoot();
    try {
      const script = createSyntheticVisionScript(runRoot);
      const ledger = join(runRoot, "modes.ledger");
      const httpLedger = join(runRoot, "http.ledger");
      const preload = createHttpPreloadWithLedger(runRoot);

      // 1. tools --no-vision warms no-vision cache without starting vision child
      const r1 = await runCompiledCli({
        subcommand: "tools",
        home,
        tmp,
        preload,
        args: ["--no-vision"],
        env: {
          HTTP_LEDGER: httpLedger,
          VISION_LEDGER: ledger,
          Z_AI_VISION_MCP_COMMAND: process.execPath,
          Z_AI_VISION_MCP_ARGS: JSON.stringify([script, "alpha"]),
          Z_AI_VISION_MCP_CWD: runRoot,
        },
      });
      assert.equal(r1.code, 0, r1.stderr);
      const tools1 = JSON.parse(r1.stdout);
      assert.ok(tools1.includes("scoutline.zai.search.synthetic_http"));
      assert.ok(!tools1.some((t) => t.includes("synthetic_vision")));
      assert.deepEqual(readLedger(ledger), []);
      const httpAfterFirst = readLedger(httpLedger).length;
      assert.ok(httpAfterFirst > 0);

      // 2. Z_AI_VISION_MCP=false on ordinary `tools` (without --no-vision) hits same no-vision cache
      const r2 = await runCompiledCli({
        subcommand: "tools",
        home,
        tmp,
        preload,
        env: {
          HTTP_LEDGER: httpLedger,
          VISION_LEDGER: ledger,
          Z_AI_VISION_MCP: "false",
          Z_AI_VISION_MCP_COMMAND: "/nonexistent/vision",
          Z_AI_VISION_MCP_ARGS: JSON.stringify([script, "beta"]),
          Z_AI_VISION_MCP_CWD: tmp,
        },
      });
      assert.equal(r2.code, 0, r2.stderr);
      assert.deepEqual(JSON.parse(r2.stdout), tools1);
      assert.deepEqual(readLedger(ledger), []);
      assert.equal(readLedger(httpLedger).length, httpAfterFirst);

      // 3. `tool` and `call --dry-run` also honor Z_AI_VISION_MCP=0 without starting vision child
      const toolDisabled = await runCompiledCli({
        subcommand: "tool",
        home,
        tmp,
        preload,
        args: ["scoutline.zai.search.synthetic_http"],
        env: {
          HTTP_LEDGER: httpLedger,
          VISION_LEDGER: ledger,
          Z_AI_VISION_MCP: "0",
          Z_AI_VISION_MCP_COMMAND: "/nonexistent/vision",
          Z_AI_VISION_MCP_ARGS: "[]",
          Z_AI_VISION_MCP_CWD: tmp,
        },
      });
      assert.equal(toolDisabled.code, 0, toolDisabled.stderr);
      assert.equal(JSON.parse(toolDisabled.stdout).name, "scoutline_zai.search.synthetic_http");

      const callDisabled = await runCompiledCli({
        subcommand: "call",
        home,
        tmp,
        preload,
        args: ["scoutline.zai.search.synthetic_http", "--dry-run"],
        env: {
          HTTP_LEDGER: httpLedger,
          VISION_LEDGER: ledger,
          Z_AI_VISION_MCP: "0",
          Z_AI_VISION_MCP_COMMAND: "/nonexistent/vision",
          Z_AI_VISION_MCP_ARGS: "[]",
          Z_AI_VISION_MCP_CWD: tmp,
        },
      });
      assert.equal(callDisabled.code, 0, callDisabled.stderr);
      assert.equal(JSON.parse(callDisabled.stdout).tool, "scoutline_zai.search.synthetic_http");
      assert.deepEqual(readLedger(ledger), []);
      assert.equal(readLedger(httpLedger).length, httpAfterFirst);

      // 4. Explicit --vision overrides Z_AI_VISION_MCP=0 on `tools`, `tool`, and `call --dry-run`, and reuses profiled cache
      const rEnabled = await runCompiledCli({
        subcommand: "tools",
        home,
        tmp,
        preload,
        args: ["--vision"],
        env: {
          HTTP_LEDGER: httpLedger,
          VISION_LEDGER: ledger,
          Z_AI_VISION_MCP: "0",
          Z_AI_VISION_MCP_COMMAND: process.execPath,
          Z_AI_VISION_MCP_ARGS: JSON.stringify([script, "alpha"]),
          Z_AI_VISION_MCP_CWD: runRoot,
        },
      });
      assert.equal(rEnabled.code, 0, rEnabled.stderr);
      assert.ok(JSON.parse(rEnabled.stdout).includes("scoutline.zai.vision.synthetic_vision_alpha"));
      assert.deepEqual(
        readLedger(ledger).filter((l) => l.startsWith("start:")),
        ["start:alpha"],
      );
      const httpAfterEnabled = readLedger(httpLedger).length;

      const toolEnabled = await runCompiledCli({
        subcommand: "tool",
        home,
        tmp,
        preload,
        args: ["scoutline.zai.vision.synthetic_vision_alpha", "--vision"],
        env: {
          HTTP_LEDGER: httpLedger,
          VISION_LEDGER: ledger,
          Z_AI_VISION_MCP: "0",
          Z_AI_VISION_MCP_COMMAND: process.execPath,
          Z_AI_VISION_MCP_ARGS: JSON.stringify([script, "alpha"]),
          Z_AI_VISION_MCP_CWD: runRoot,
        },
      });
      assert.equal(toolEnabled.code, 0, toolEnabled.stderr);
      assert.equal(JSON.parse(toolEnabled.stdout).name, "scoutline_zai.vision.synthetic_vision_alpha");

      const callEnabled = await runCompiledCli({
        subcommand: "call",
        home,
        tmp,
        preload,
        args: ["scoutline.zai.vision.synthetic_vision_alpha", "--dry-run", "--vision"],
        env: {
          HTTP_LEDGER: httpLedger,
          VISION_LEDGER: ledger,
          Z_AI_VISION_MCP: "0",
          Z_AI_VISION_MCP_COMMAND: process.execPath,
          Z_AI_VISION_MCP_ARGS: JSON.stringify([script, "alpha"]),
          Z_AI_VISION_MCP_CWD: runRoot,
        },
      });
      assert.equal(callEnabled.code, 0, callEnabled.stderr);
      assert.equal(JSON.parse(callEnabled.stdout).tool, "scoutline_zai.vision.synthetic_vision_alpha");
      // Both tool and call --dry-run reused the alpha cache with zero extra child or HTTP calls
      assert.deepEqual(
        readLedger(ledger).filter((l) => l.startsWith("start:")),
        ["start:alpha"],
      );
      assert.equal(readLedger(httpLedger).length, httpAfterEnabled);
    } finally {
      rmSync(runRoot, { recursive: true, force: true });
    }
  });

  it("misses legacy un-profiled enabled entries, unlinks v1 entries, preserves cold/warm --full parity, and masks configured secrets", async () => {
    const { runRoot, home, tmp } = createFixtureRunRoot();
    try {
      const script = createSyntheticVisionScript(runRoot);
      const ledger = join(runRoot, "legacy.ledger");
      const toolsCacheDir = join(home, ".scoutline", "tools");
      mkdirSync(toolsCacheDir, { recursive: true });

      const apiKey = syntheticFixtureValue("secret");
      const embeddedConfiguredSecret = syntheticFixtureValue("tavily");
      const cfg = loadConfig({ [SYNTHETIC_KEY_ENV]: apiKey });
      const endpoints = getMcpEndpoints();

      // Seed a legacy un-profiled v2 cache file (enableVision: true, no vision profile)
      const legacyEnabledPath = buildToolCachePath(
        { mode: cfg.mode, baseUrl: cfg.baseUrl, endpoints, enableVision: true },
        toolsCacheDir,
      );
      writeFileSync(
        legacyEnabledPath,
        JSON.stringify({
          version: TOOL_CACHE_VERSION,
          timestamp: Date.now(),
          tools: [
            {
              name: "scoutline_zai.vision.legacy_unprofiled",
              description: "stale",
              inputSchema: { type: "object" },
            },
          ],
        }),
      );

      // Seed a legacy v1 envelope at the new profile-keyed path (with embedded configured secret)
      const alphaArgs = [script, "alpha", "--nonsecret-flag", embeddedConfiguredSecret];
      const profiledPath = buildToolCachePath(
        {
          mode: cfg.mode,
          baseUrl: cfg.baseUrl,
          endpoints,
          enableVision: true,
          vision: { command: process.execPath, args: alphaArgs, cwd: runRoot },
        },
        toolsCacheDir,
      );
      writeFileSync(
        profiledPath,
        JSON.stringify({
          version: 1,
          timestamp: Date.now(),
          tools: [
            {
              name: "scoutline_zai.vision.v1_stale",
              description: `Bearer ${apiKey}`,
              inputSchema: { type: "object" },
            },
          ],
        }),
      );
      assert.ok(existsSync(profiledPath));

      const runEnv = {
        VISION_LEDGER: ledger,
        VISION_ECHO_SECRET: apiKey,
        [SYNTHETIC_TAVILY_ENV]: embeddedConfiguredSecret,
        Z_AI_VISION_MCP_COMMAND: process.execPath,
        Z_AI_VISION_MCP_ARGS: JSON.stringify(alphaArgs),
        Z_AI_VISION_MCP_CWD: runRoot,
      };

      // Cold run with --full: misses legacy un-profiled entry and unlinks v1 entry
      const r1 = await runCompiledCli({
        home,
        tmp,
        args: ["--full"],
        env: runEnv,
      });
      assert.equal(r1.code, 0, r1.stderr);
      assert.ok(!r1.stdout.includes(apiKey), "CLI stdout must redact Z_AI_API_KEY");
      assert.ok(!r1.stdout.includes(embeddedConfiguredSecret), "CLI stdout must redact configured secret embedded in args");
      const coldFullTools = JSON.parse(r1.stdout);
      const alphaCold = coldFullTools.find((t) => t.name === "scoutline.zai.vision.synthetic_vision_alpha");
      assert.ok(alphaCold, "must discover alpha rather than serving legacy un-profiled or v1 entries");
      assert.ok(!coldFullTools.some((t) => t.name.includes("legacy_unprofiled")));
      assert.ok(!coldFullTools.some((t) => t.name.includes("v1_stale")));
      assert.ok(alphaCold.tool_call_template.config.mcpServers.vision.args.includes("--nonsecret-flag"));
      assert.ok(alphaCold.tool_call_template.config.mcpServers.vision.args.includes("[REDACTED]"));
      assert.deepEqual(
        readLedger(ledger).filter((l) => l.startsWith("start:")),
        ["start:alpha"],
      );

      // Persisted cache envelope: only { version, timestamp, tools }, configured secrets masked
      const written = readFileSync(profiledPath, "utf8");
      const parsedEnvelope = JSON.parse(written);
      assert.equal(parsedEnvelope.version, TOOL_CACHE_VERSION);
      assert.deepEqual(Object.keys(parsedEnvelope).sort(), ["timestamp", "tools", "version"]);
      assert.ok(!written.includes(apiKey), "cache file must not contain raw Z_AI_API_KEY");
      assert.ok(!written.includes(embeddedConfiguredSecret), "cache file must not contain raw configured secret from args");
      assert.ok(written.includes("[REDACTED]"), "cache file must contain [REDACTED]");

      // Warm run with --full: byte-for-byte parity with cold --full, zero additional child starts
      const r2 = await runCompiledCli({
        home,
        tmp,
        args: ["--full"],
        env: runEnv,
      });
      assert.equal(r2.code, 0, r2.stderr);
      assert.deepEqual(JSON.parse(r2.stdout), coldFullTools);
      assert.deepEqual(
        readLedger(ledger).filter((l) => l.startsWith("start:")),
        ["start:alpha"],
      );
      assert.ok(readdirSync(toolsCacheDir).some((name) => name.endsWith(".json")));
    } finally {
      rmSync(runRoot, { recursive: true, force: true });
    }
  });
});
