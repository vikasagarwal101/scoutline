import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../bin/scoutline.js", import.meta.url));

function run(t, command, args) {
  const root = mkdtempSync(join(tmpdir(), "scoutline-map-crawl-flags-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const configDir = join(root, "config");
  const log = join(root, "requests.jsonl");
  const preload = join(root, "transport.mjs");
  mkdirSync(configDir);
  writeFileSync(join(configDir, "config.json"), JSON.stringify({
    version: 1,
    providers: { tavily: { apiKey: "synthetic-key" } },
  }));
  writeFileSync(preload, `
    import { appendFileSync } from "node:fs";
    globalThis.fetch = async (url, init) => {
      const endpoint = String(url);
      appendFileSync(process.env.REQUEST_LOG, JSON.stringify({
        endpoint,
        body: init?.body ? JSON.parse(init.body) : null,
      }) + "\\n");
      if (endpoint === "https://api.tavily.com/map") {
        return Response.json({ results: ["https://example.test/a"] });
      }
      if (endpoint === "https://api.tavily.com/crawl") {
        return Response.json({ results: [{ url: "https://example.test/a", raw_content: "synthetic page" }] });
      }
      return new Response(null, { status: 503 });
    };
  `);
  const result = spawnSync(process.execPath, [
    "--import", preload, cli, "--provider", "tavily", "--no-fallback",
    command, "https://example.test", "--no-cache", ...args,
  ], {
    encoding: "utf8",
    timeout: 15_000,
    env: {
      HOME: root,
      PATH: process.env.PATH,
      SCOUTLINE_CONFIG_DIR: configDir,
      SCOUTLINE_CACHE_DIR: join(root, "cache"),
      SCOUTLINE_ARTIFACTS_DIR: join(root, "artifacts"),
      REQUEST_LOG: log,
    },
  });
  assert.ifError(result.error);
  const requests = existsSync(log)
    ? readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line))
    : [];
  // A non-isolated command may perform separate background quota housekeeping.
  const operations = requests.filter(({ endpoint }) => endpoint === `https://api.tavily.com/${command}`);
  return { ...result, operations };
}

function expectRejected(t, command, args) {
  const result = run(t, command, args);
  assert.deepEqual(result.operations, [], "invalid flags must reach no operation transport");
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.stdout, "");
  const error = JSON.parse(result.stderr);
  assert.equal(error.code, "VALIDATION_ERROR");
  assert.ok(error.error.includes(args[0].split("=")[0]), error.error);
}

for (const command of ["map", "crawl"]) {
  for (const [label, args] of [
    ["missing value", ["--limit"]],
    ["empty equals value", ["--limit="]],
    ["nonnumeric value", ["--limit", "bad"]],
    ["numeric prefix", ["--limit=3garbage"]],
    ["fraction", ["--limit", "3.5"]],
    ["unsafe integer", ["--limit", "9007199254740992"]],
    ["zero", ["--limit", "0"]],
  ]) {
    test(`${command} rejects ${label} for --limit before dispatch`, (t) => {
      expectRejected(t, command, args);
    });
  }

  for (const [label, args, value] of [
    ["omitted", [], undefined],
    ["space form", ["--limit", "3"], 3],
    ["equals form", ["--limit=3"], 3],
  ]) {
    test(`${command} preserves --limit ${label}`, (t) => {
      const result = run(t, command, args);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.operations.length, 1);
      assert.equal(result.operations[0].body.limit, value);
      assert.equal(result.operations[0].body.max_depth, undefined);
      assert.equal(result.operations[0].body.max_breadth, undefined);
    });
  }

  for (const option of ["--depth", "--breadth"]) {
    test(`${command} rejects malformed ${option} before dispatch`, (t) => {
      expectRejected(t, command, [option, "3garbage"]);
    });

    test(`${command} rejects missing ${option} before dispatch`, (t) => {
      expectRejected(t, command, [option]);
    });
  }

  test(`${command} preserves valid --depth and --breadth`, (t) => {
    const result = run(t, command, ["--depth", "3", "--breadth=4"]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.operations.length, 1);
    assert.equal(result.operations[0].body.max_depth, 3);
    assert.equal(result.operations[0].body.max_breadth, 4);
  });
}
