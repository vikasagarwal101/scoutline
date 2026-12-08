/**
 * Configuration characterization tests.
 *
 * Tests the precedence and alias behaviour of Z.AI environment variables and
 * the normalized error contract for configuration accessors.
 *
 * P1-09: `loadConfig` and `getApiKey` THROW `ConfigurationError` (exit 3)
 * instead of terminating the process. The missing-key path is now testable
 * in-process without spawning children. The precedence/alias paths still
 * spawn a child that imports dist/lib/config.js so each case runs with an
 * isolated environment.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as path from "node:path";
import { runProcess } from "./helpers/run-process.js";
import { loadConfig, getApiKey } from "../dist/lib/config.js";
import { ConfigurationError } from "../dist/lib/errors.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_JS = path.resolve(__dirname, "..", "dist", "lib", "config.js");

/**
 * Spawn a child Node process that imports dist/lib/config.js with the given
 * env. Resolves with { stdout, stderr, code, signal } or rejects after timeoutMs.
 *
 * The child writes a JSON line on success describing the loaded config.
 * (When no key is set loadConfig now throws ConfigurationError inside the
 * child; the missing-key contract is asserted in-process below instead.)
 */
function runConfig(env, { timeoutMs = 8000 } = {}) {
  return new Promise((resolve, reject) => {
    const loader = `
      import(${JSON.stringify(CONFIG_JS)}).then((m) => {
        const c = m.loadConfig();
        console.log(JSON.stringify({
          apiKey: c.apiKey,
          mode: c.mode,
          baseUrl: c.baseUrl,
          timeout: c.timeout,
        }));
      });
    `;
    const proc = spawn(process.execPath, ["--input-type=module", "-e", loader], {
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      proc.kill("SIGKILL");
      reject(new Error(`config child timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    proc.stdout.on("data", (c) => (stdout += c.toString()));
    proc.stderr.on("data", (c) => (stderr += c.toString()));
    proc.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    proc.on("close", (code, signal) => {
      clearTimeout(timer);
      resolve({ stdout, stderr, code, signal });
    });
  });
}

describe("Z_AI_API_KEY precedence and aliases", () => {
  it("Z_AI_API_KEY is preferred over ZAI_API_KEY", async () => {
    const r = await runConfig({
      Z_AI_API_KEY: "primary-key",
      ZAI_API_KEY: "legacy-key",
    });
    assert.strictEqual(r.code, 0);
    const out = JSON.parse(r.stdout.trim().split("\n").pop());
    assert.strictEqual(out.apiKey, "primary-key");
  });

  it("ZAI_API_KEY is accepted when Z_AI_API_KEY is unset", async () => {
    const r = await runConfig({
      Z_AI_API_KEY: "",
      ZAI_API_KEY: "legacy-key",
    });
    assert.strictEqual(r.code, 0);
    const out = JSON.parse(r.stdout.trim().split("\n").pop());
    assert.strictEqual(out.apiKey, "legacy-key");
  });

  it("missing key causes loadConfig to throw ConfigurationError (in-process, no transport)", () => {
    const savedZai = process.env.Z_AI_API_KEY;
    const savedLegacy = process.env.ZAI_API_KEY;
    delete process.env.Z_AI_API_KEY;
    delete process.env.ZAI_API_KEY;
    try {
      assert.throws(
        () => loadConfig(),
        (err) => {
          assert.ok(err instanceof ConfigurationError, "should be ConfigurationError");
          assert.strictEqual(err.exitCode, 3);
          assert.strictEqual(err.code, "CONFIGURATION_ERROR");
          assert.ok(err.message.includes("Z_AI_API_KEY"));
          return true;
        },
      );
    } finally {
      if (savedZai !== undefined) process.env.Z_AI_API_KEY = savedZai;
      else delete process.env.Z_AI_API_KEY;
      if (savedLegacy !== undefined) process.env.ZAI_API_KEY = savedLegacy;
      else delete process.env.ZAI_API_KEY;
    }
  });
});

describe("configuration accessors throw ConfigurationError", () => {
  function withClearedKey(fn) {
    const savedZai = process.env.Z_AI_API_KEY;
    const savedLegacy = process.env.ZAI_API_KEY;
    delete process.env.Z_AI_API_KEY;
    delete process.env.ZAI_API_KEY;
    try {
      return fn();
    } finally {
      if (savedZai !== undefined) process.env.Z_AI_API_KEY = savedZai;
      else delete process.env.Z_AI_API_KEY;
      if (savedLegacy !== undefined) process.env.ZAI_API_KEY = savedLegacy;
      else delete process.env.ZAI_API_KEY;
    }
  }

  it("loadConfig throws a single structured ConfigurationError with exit 3 and no transport", () => {
    withClearedKey(() => {
      assert.throws(
        () => loadConfig(),
        (err) => {
          assert.ok(err instanceof ConfigurationError);
          assert.strictEqual(err.exitCode, 3);
          assert.strictEqual(err.code, "CONFIGURATION_ERROR");
          // No transport/authorization fields leak onto the thrown error.
          assert.strictEqual(err.statusCode, undefined);
          assert.ok(err.message.includes("Z_AI_API_KEY"));
          return true;
        },
      );
    });
  });

  it("getApiKey throws ConfigurationError with exit 3 and no transport", () => {
    withClearedKey(() => {
      assert.throws(
        () => getApiKey(),
        (err) => {
          assert.ok(err instanceof ConfigurationError);
          assert.strictEqual(err.exitCode, 3);
          assert.strictEqual(err.code, "CONFIGURATION_ERROR");
          return true;
        },
      );
    });
  });

  it("configuration failure is testable in-process without a subprocess hang", () => {
    // The whole point of P1-09: a thrown error reaches the caller instead
    // of process.exit(3). This test would hang under the old contract.
    let threw = false;
    withClearedKey(() => {
      try {
        getApiKey();
      } catch {
        threw = true;
      }
    });
    assert.strictEqual(threw, true);
  });
});

describe("mode and base URL precedence", () => {
  it("Z_AI_MODE overrides PLATFORM_MODE", async () => {
    const r = await runConfig({
      Z_AI_API_KEY: "k",
      Z_AI_MODE: "ZHIPU",
      PLATFORM_MODE: "ZAI",
    });
    assert.strictEqual(r.code, 0);
    const out = JSON.parse(r.stdout.trim().split("\n").pop());
    assert.strictEqual(out.mode, "ZHIPU");
    assert.strictEqual(out.baseUrl, "https://open.bigmodel.cn/api/paas/v4");
  });

  it("PLATFORM_MODE is accepted when Z_AI_MODE is unset", async () => {
    const r = await runConfig({
      Z_AI_API_KEY: "k",
      PLATFORM_MODE: "ZHIPU",
    });
    assert.strictEqual(r.code, 0);
    const out = JSON.parse(r.stdout.trim().split("\n").pop());
    assert.strictEqual(out.mode, "ZHIPU");
  });

  it("default mode is ZAI with Z.AI base URL", async () => {
    const r = await runConfig({ Z_AI_API_KEY: "k" });
    assert.strictEqual(r.code, 0);
    const out = JSON.parse(r.stdout.trim().split("\n").pop());
    assert.strictEqual(out.mode, "ZAI");
    assert.strictEqual(out.baseUrl, "https://api.z.ai/api/coding/paas/v4");
  });

  it("Z_AI_BASE_URL overrides default URL for the resolved mode", async () => {
    const r = await runConfig({
      Z_AI_API_KEY: "k",
      Z_AI_BASE_URL: "https://example.test/api/v4/",
    });
    assert.strictEqual(r.code, 0);
    const out = JSON.parse(r.stdout.trim().split("\n").pop());
    assert.strictEqual(out.baseUrl, "https://example.test/api/v4/");
  });
});

describe("timeout precedence and default", () => {
  it("Z_AI_TIMEOUT overrides default", async () => {
    const r = await runConfig({
      Z_AI_API_KEY: "k",
      Z_AI_TIMEOUT: "12345",
    });
    assert.strictEqual(r.code, 0);
    const out = JSON.parse(r.stdout.trim().split("\n").pop());
    assert.strictEqual(out.timeout, 12345);
  });

  it("default timeout is 30000", async () => {
    const r = await runConfig({ Z_AI_API_KEY: "k" });
    assert.strictEqual(r.code, 0);
    const out = JSON.parse(r.stdout.trim().split("\n").pop());
    assert.strictEqual(out.timeout, 30000);
  });
});

describe("vision model default", () => {
  it("defaults to the documented current Z.AI vision model (#136)", () => {
    const config = loadConfig({ Z_AI_API_KEY: "k" });
    assert.strictEqual(
      config.visionModel,
      "glm-5.3-flash",
      "the default must stay the documented current vision model — glm-5v-turbo is undocumented",
    );
  });

  it("Z_AI_VISION_MODEL still overrides the default", () => {
    const config = loadConfig({ Z_AI_API_KEY: "k", Z_AI_VISION_MODEL: "custom-vision-model" });
    assert.strictEqual(config.visionModel, "custom-vision-model");
  });
});

describe("vision generation-param defaults (#136 remainder)", () => {
  it("temperature and top-p default to the glm-5.3-flash documented recipe", () => {
    // docs.z.ai/guides/vlm/glm-5.3-flash Recommended Settings:
    // temperature 1, top_p 0.95 (reasoning_effort max and thinking.type
    // enabled live on the wire client, not config). The model was
    // designed for these values; the pre-#136 0.8/0.6 defaults predate
    // the GLM-5 series.
    const config = loadConfig({ Z_AI_API_KEY: "k" });
    assert.strictEqual(config.temperature, 1);
    assert.strictEqual(config.topP, 0.95);
    // max_tokens stays the deliberate 32k output bound (the documented
    // 1M context is a ceiling, not a generation recommendation).
    assert.strictEqual(config.maxTokens, 32768);
  });

  it("Z_AI_TEMPERATURE / Z_AI_TOP_P still override the defaults", () => {
    const config = loadConfig({
      Z_AI_API_KEY: "k",
      Z_AI_TEMPERATURE: "0.2",
      Z_AI_TOP_P: "0.4",
    });
    assert.strictEqual(config.temperature, 0.2);
    assert.strictEqual(config.topP, 0.4);
  });
});

describe("missing credential through the CLI", () => {
  it("scoutline quota with no key returns one structured error, exit 3, and no transport", async () => {
    // Pin to zai (which requires a key) so the config gate fires with
    // CONFIGURATION_ERROR. Without a pin, keyless Jina would make the
    // command succeed, which defeats the test's intent.
    const r = await runProcess(["quota"], {
      env: {
        Z_AI_API_KEY: "",
        ZAI_API_KEY: "",
        MINIMAX_API_KEY: "",
        TAVILY_API_KEY: "",
        BRAVE_SEARCH_API_KEY: "",
        EXA_API_KEY: "",
        FIRECRAWL_API_KEY: "",
        SCOUTLINE_PROVIDER: "zai",
      },
      timeoutMs: 8000,
    });
    assert.strictEqual(r.code, 3);
    // Exactly one structured stderr value (the invocation seam converts the
    // thrown ConfigurationError into a single envelope write).
    const lines = r.stderr.trim().split("\n");
    assert.strictEqual(lines.length, 1, "exactly one stderr line");
    const err = JSON.parse(lines[0]);
    assert.strictEqual(err.success, false);
    assert.strictEqual(err.code, "CONFIGURATION_ERROR");
    assert.ok(err.error.includes("Z_AI_API_KEY"));
    // No transport/authorization leakage in the public envelope.
    assert.strictEqual(err.statusCode, undefined);
    assert.strictEqual(err.authorization, undefined);
  });
});

describe("runConfig child outcomes (#553)", () => {
  let fixtureDir;
  let emptyConfigDir;
  let preloadUrl;
  before(() => {
    fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), "scoutline-config-runner-"));
    emptyConfigDir = path.join(fixtureDir, "empty-config");
    fs.mkdirSync(emptyConfigDir, { recursive: true });
    const preloadPath = path.join(fixtureDir, "preload.mjs");
    fs.writeFileSync(
      preloadPath,
      `const outcome = process.env.RUN_CONFIG_TEST_OUTCOME;
process.stdout.write("synthetic stdout\\n");
process.stderr.write("synthetic stderr\\n");
if (outcome === "hang") {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
}
if (outcome === "signal") process.kill(process.pid, "SIGTERM");
if (outcome === "exit-code") process.exit(7);
`,
    );
    preloadUrl = pathToFileURL(preloadPath).href;
  });
  after(() => {
    if (fixtureDir) fs.rmSync(fixtureDir, { recursive: true, force: true });
  });

  it("preserves exit 0, signal null, and captured output", async () => {
    const r = await runConfig({
      Z_AI_API_KEY: "k",
      SCOUTLINE_CONFIG_DIR: emptyConfigDir,
    });
    assert.strictEqual(r.code, 0);
    assert.strictEqual(r.signal, null);
    assert.strictEqual(JSON.parse(r.stdout.trim().split("\n").pop()).apiKey, "k");
  });

  it("preserves ordinary nonzero exit code and captured output", async () => {
    const r = await runConfig({
      NODE_OPTIONS: `--import=${preloadUrl}`,
      RUN_CONFIG_TEST_OUTCOME: "exit-code",
    });
    assert.strictEqual(r.code, 7);
    assert.strictEqual(r.signal, null);
    assert.strictEqual(r.stdout, "synthetic stdout\n");
    assert.strictEqual(r.stderr, "synthetic stderr\n");
  });

  it(
    "preserves signal termination and does not report exit 0",
    { skip: process.platform === "win32" ? "requires POSIX signal handling" : false },
    async () => {
      const r = await runConfig({
        NODE_OPTIONS: `--import=${preloadUrl}`,
        RUN_CONFIG_TEST_OUTCOME: "signal",
      });
      assert.notStrictEqual(r.code, 0);
      assert.strictEqual(r.code, null);
      assert.strictEqual(r.signal, "SIGTERM");
      assert.strictEqual(r.stdout, "synthetic stdout\n");
      assert.strictEqual(r.stderr, "synthetic stderr\n");
    },
  );

  it("preserves timeout rejection on a hung child", async () => {
    await assert.rejects(
      runConfig(
        {
          NODE_OPTIONS: `--import=${preloadUrl}`,
          RUN_CONFIG_TEST_OUTCOME: "hang",
        },
        { timeoutMs: 200 },
      ),
      /config child timed out after 200ms/,
    );
  });
});
