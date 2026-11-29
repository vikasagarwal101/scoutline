/**
 * Executable smoke tests.
 *
 * Only spawns the compiled CLI binary to confirm it loads and exposes its
 * top-level help/version surface. P1-03 extends this file with load and
 * validation failures.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { runProcess } from "./helpers/run-process.js";

const BASE_ENV = { Z_AI_API_KEY: "smoke-test-key" };

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.resolve(__dirname, "..", "bin", "scoutline.js");

function makeSmokeTempDir(prefix) {
  return mkdtempSync(path.join(tmpdir(), prefix));
}

describe("scoutline executable smoke", () => {
  it("keeps load-failure fixtures isolated from a temp root's dist and path spelling", () => {
    const root = makeSmokeTempDir("scoutline-smoke-parent-");
    try {
      const dist = path.join(root, "dist");
      mkdirSync(dist);
      writeFileSync(path.join(dist, "package.json"), '{"type":"module"}');
      writeFileSync(path.join(dist, "index.js"), "export async function main() { return 0; }");
      writeFileSync(path.join(dist, "node-command-invocation-adapter.js"),
        "export function createNodeCommandInvocationAdapter() { return { setExitCode() {} }; }");
      for (const tempRoot of [root, `${root}/.`]) {
        const env = { ...process.env, TMPDIR: tempRoot, TEMP: tempRoot, TMP: tempRoot };
        delete env.NODE_TEST_CONTEXT;
        const result = spawnSync(process.execPath,
          ["--test-reporter=spec", "--test-name-pattern=load failure", fileURLToPath(import.meta.url)],
          { env, encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
        assert.ifError(result.error);
        assert.match(result.stdout, /tests 2/);
        assert.strictEqual(result.status, 0, `TMPDIR=${tempRoot}\n${result.stdout}\n${result.stderr}`);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("creates unique fixture directories under the configured temp root", () => {
    const first = makeSmokeTempDir("scoutline-smoke-test-");
    let second;
    try {
      second = makeSmokeTempDir("scoutline-smoke-test-");
      assert.strictEqual(path.resolve(path.dirname(first)), path.resolve(tmpdir()));
      assert.strictEqual(path.resolve(path.dirname(second)), path.resolve(tmpdir()));
      assert.notStrictEqual(first, second);
    } finally {
      rmSync(first, { recursive: true, force: true });
      if (second) rmSync(second, { recursive: true, force: true });
    }
  });

  it("--help writes stdout only and exits 0", async () => {
    const result = await runProcess(["--help"], { env: BASE_ENV });
    assert.strictEqual(result.code, 0);
    assert.strictEqual(result.stderr, "");
    assert.ok(result.stdout.includes("scoutline"));
  });

  it("load failure (missing dist) produces structured LOAD_ERROR on stderr and exits 1", async () => {
    // Copy the bin to a temp dir where ../dist/index.js does not exist,
    // so the dynamic import fails and the catch handler fires.
    const tmpDir = makeSmokeTempDir("scoutline-load-test-");
    const tmpBin = path.join(tmpDir, "bin", "scoutline.js");
    try {
      assert.strictEqual(path.resolve(path.dirname(tmpDir)), path.resolve(tmpdir()));
      mkdirSync(path.dirname(tmpBin));
      copyFileSync(CLI_PATH, tmpBin);
      const result = await new Promise((resolve, reject) => {
        const proc = spawn(process.execPath, [tmpBin, "--help"], {
          env: { ...process.env, ...BASE_ENV },
          stdio: ["ignore", "pipe", "pipe"],
          timeout: 10000,
          killSignal: "SIGKILL",
        });
        let stdout = "";
        let stderr = "";
        proc.stdout.on("data", (c) => (stdout += c));
        proc.stderr.on("data", (c) => (stderr += c));
        proc.on("close", (code, signal) => {
          if (signal) return reject(new Error(`load fixture terminated by ${signal}`));
          resolve({ stdout, stderr, code: code ?? 0 });
        });
        proc.on("error", reject);
      });
      assert.strictEqual(result.code, 1);
      const err = JSON.parse(result.stderr);
      assert.strictEqual(err.success, false);
      assert.strictEqual(err.code, "LOAD_ERROR");
      assert.ok(err.error.length > 0);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("load failure redaction strips credential-shaped substrings from the message", async () => {
    // Reuse the same isolated-binary trick: copy bin/scoutline.js into a
    // tmp dir without dist, then run with credential-bearing env vars.
    // The dynamic import failure must surface a structured LOAD_ERROR
    // envelope whose `error` field is free of the credential material.
    const tmpDir = makeSmokeTempDir("scoutline-load-redact-");
    const tmpBin = path.join(tmpDir, "bin", "scoutline.js");
    const secret = "smoke-load-secret-XYZ";
    const secretAlias = "smoke-load-secret-alias-UVW";
    const secretM = "smoke-load-secret-minimax-AAA";
    try {
      assert.strictEqual(path.resolve(path.dirname(tmpDir)), path.resolve(tmpdir()));
      mkdirSync(path.dirname(tmpBin));
      copyFileSync(CLI_PATH, tmpBin);
      const result = await new Promise((resolve, reject) => {
        const proc = spawn(process.execPath, [tmpBin, "--help"], {
          env: {
            ...process.env,
            Z_AI_API_KEY: secret,
            ZAI_API_KEY: secretAlias,
            MINIMAX_API_KEY: secretM,
          },
          stdio: ["ignore", "pipe", "pipe"],
          timeout: 10000,
          killSignal: "SIGKILL",
        });
        let stdout = "";
        let stderr = "";
        proc.stdout.on("data", (c) => (stdout += c));
        proc.stderr.on("data", (c) => (stderr += c));
        proc.on("close", (code, signal) => {
          if (signal) return reject(new Error(`redaction fixture terminated by ${signal}`));
          resolve({ stdout, stderr, code: code ?? 0 });
        });
        proc.on("error", reject);
      });
      assert.strictEqual(result.code, 1);
      const stderr = result.stderr;
      const err = JSON.parse(stderr);
      assert.strictEqual(err.success, false);
      assert.strictEqual(err.code, "LOAD_ERROR");
      assert.ok(!stderr.includes(secret), `stderr leaked Z_AI_API_KEY: ${stderr}`);
      assert.ok(!stderr.includes(secretAlias), `stderr leaked ZAI_API_KEY: ${stderr}`);
      assert.ok(!stderr.includes(secretM), `stderr leaked MINIMAX_API_KEY: ${stderr}`);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
