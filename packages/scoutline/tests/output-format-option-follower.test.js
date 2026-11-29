import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../dist/index.js";
import { createDefaultQuotaStore } from "../dist/lib/quota-store.js";
import { BUILT_IN_PROVIDER_DESCRIPTORS } from "../dist/providers/registry.js";
import { hermeticMainDeps } from "./helpers/hermetic-main.js";

async function run(args) {
  let stdout = "", stderr = "", requests = 0, writes = 0;
  const invocation = {
    stdoutIsTTY: false, stdinIsTTY: false, environmentOutputMode: "data",
    readStdin: async () => "", writeStdout: (s) => { stdout += s; },
    writeStderr: (s) => { stderr += s; }, runQuietly: async (fn) => fn(),
    setExitCode() {},
  };
  const descriptor = {
    id: "zai", isConfigured: () => true, capabilities: () => new Set(["search"]),
    create: () => ({ id: "zai", search: {
      validate() {}, cacheIdentity: (request) => ({ provider: "zai", capability: "search", credentialFingerprint: "synthetic", request, legacyCandidates: [] }),
      async invoke() { requests++; return [{ title: "synthetic", url: "https://example.test", summary: "synthetic" }]; },
    } }),
  };
  const cache = { async get() { return null; }, async set() { writes++; } };
  const code = await main(args, hermeticMainDeps({ invocation, providerDescriptors: [descriptor],
    searchCache: cache, consume: { async record() { writes++; } },
    loadScoutlineConfig: async () => ({ version: 1, providers: { zai: {} } }),
  }));
  return { code, stdout, stderr, requests, writes };
}

for (const flag of ["--output-format", "-O"]) {
  test(`${flag} rejects an option follower before provider dispatch`, async () => {
    const result = await run(["search", "synthetic", flag, "--no-cache", "--output-format", "data"]);
    assert.equal(result.code, 1, JSON.stringify(result));
    assert.equal(result.stdout, "");
    assert.equal(JSON.parse(result.stderr).code, "VALIDATION_ERROR");
    assert.match(JSON.parse(result.stderr).error, /requires a value/);
    assert.equal(result.requests, 0);
    assert.equal(result.writes, 0);
  });
}

test("reported quota sequence rejects before synthetic Brave transport or state writes", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "scoutline-396-quota-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const originalDescriptors = BUILT_IN_PROVIDER_DESCRIPTORS.slice();
  const originalConfigDir = process.env.SCOUTLINE_CONFIG_DIR;
  process.env.SCOUTLINE_CONFIG_DIR = root;
  t.after(() => {
    BUILT_IN_PROVIDER_DESCRIPTORS.splice(0, Infinity, ...originalDescriptors);
    if (originalConfigDir === undefined) delete process.env.SCOUTLINE_CONFIG_DIR;
    else process.env.SCOUTLINE_CONFIG_DIR = originalConfigDir;
  });
  for (const flag of ["--output-format", "-O", null]) {
    const configRoot = join(root, flag ?? "positive");
    await mkdir(configRoot);
    process.env.SCOUTLINE_CONFIG_DIR = configRoot;
    const statePath = join(configRoot, "state.json");
    let requests = 0, stdout = "", stderr = "";
    const descriptor = {
      id: "brave", isConfigured: () => true, capabilities: () => new Set(["quota"]),
      create: () => ({ quota: { async invoke() {
        requests++;
        return { provider: "brave", status: "ok", categories: [{ name: "search", unit: "requests", current: { used: 1, limit: 10 } }] };
      } } }),
    };
    BUILT_IN_PROVIDER_DESCRIPTORS.splice(0, Infinity, descriptor);
    const invocation = {
      stdoutIsTTY: false, stdinIsTTY: false, environmentOutputMode: "data",
      readStdin: async () => "", writeStdout: (s) => { stdout += s; },
      writeStderr: (s) => { stderr += s; }, runQuietly: async (fn) => fn(), setExitCode() {},
    };
    const args = ["quota", "--provider", "brave", ...(flag ? [flag, "--raw"] : []), "--output-format", "data"];
    const code = await main(args, { invocation,
      env: { BRAVE_API_KEY: "synthetic-brave-key", SCOUTLINE_CONFIG_DIR: configRoot },
      quotaStore: createDefaultQuotaStore({ filePath: statePath }), agentRegistrationCheck: async () => {},
    });
    if (flag) {
      assert.equal(code, 1, stderr);
      assert.equal(stdout, "");
      assert.equal(JSON.parse(stderr).code, "VALIDATION_ERROR");
      assert.match(JSON.parse(stderr).error, /requires a value/);
      assert.equal(requests, 0);
      await assert.rejects(stat(statePath), { code: "ENOENT" });
    } else {
      assert.equal(code, 0, stderr);
      assert.ok(requests > 0);
      assert.ok(JSON.parse(await readFile(statePath, "utf8")).quota.brave);
    }
  }
});

test("valid space, equals, and repeated formats retain precedence", async () => {
  for (const args of [
    ["--output-format", "pretty", "--output-format", "data"],
    ["-O", "pretty", "-O", "data"],
    ["--output-format=pretty", "--output-format=data"],
  ]) {
    const result = await run(["search", "synthetic", ...args]);
    assert.equal(result.code, 0, result.stderr);
    assert.ok(Array.isArray(JSON.parse(result.stdout)));
    assert.equal(result.requests, 1);
  }
});

test("extraction errors retain best-effort output formatting", async () => {
  const pretty = await run(["search", "synthetic", "--output-format", "pretty", "--provider"]);
  assert.equal(pretty.code, 1);
  assert.match(pretty.stderr, /^\{\n  "success"/);
  assert.equal(JSON.parse(pretty.stderr).code, "VALIDATION_ERROR");
  const fallback = await run(["search", "synthetic", "--output-format", "invalid", "--provider"]);
  assert.equal(fallback.code, 1);
  assert.match(fallback.stderr, /^\{"success"/);
  assert.equal(JSON.parse(fallback.stderr).code, "VALIDATION_ERROR");
  assert.equal(pretty.requests + fallback.requests, 0);
  assert.equal(pretty.writes + fallback.writes, 0);
});

test("earlier malformed globals keep their diagnostic", async () => {
  const result = await run(["search", "synthetic", "--provider", "--output-format", "--no-cache", "--output-format", "data"]);
  assert.equal(result.code, 1);
  assert.match(JSON.parse(result.stderr).error, /--provider requires a value/);
  assert.equal(result.stdout, "");
  assert.equal(result.requests + result.writes, 0);
});

test("an equals value resembling a format option keeps help behavior", async () => {
  for (const value of ["--output-format", "-O"]) {
    const result = await run(["--help", `--unregister=${value}`, "--provider", "--output-format", "json"]);
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /Usage:/);
    assert.equal(result.stderr, "");
    assert.equal(result.requests + result.writes, 0);
  }
});
