import { test } from "node:test";
import assert from "node:assert/strict";
import { main } from "../dist/index.js";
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
