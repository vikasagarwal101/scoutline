/**
 * Compiled-CLI regression suite for #365 — preserve omitted reader image
 * controls during normal CLI and batch dispatch.
 *
 * Every row spawns the built `bin/scoutline.js` with the synthetic transport in
 * `helpers/reader-image-omission-transport.mjs`, an isolated throwaway HOME and
 * TMPDIR, and per-run config/cache/artifact directories.
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { readLog } from "../dist/lib/artifacts.js";
import { buildProviderCacheKey } from "../dist/lib/cache.js";
import { createJinaDescriptor } from "../dist/providers/jina/adapter.js";
import { createZaiDescriptor } from "../dist/providers/zai/adapter.js";

const execFileP = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const BIN = join(HERE, "..", "bin", "scoutline.js");
const TRANSPORT = join(HERE, "helpers", "reader-image-omission-transport.mjs");
const PAGE = "https://example.com/page";

const SCRATCH = await mkdtemp(join(tmpdir(), "scoutline-reader-image-omission-"));
after(() => rm(SCRATCH, { recursive: true, force: true }));

let seq = 0;

/**
 * Spawn the compiled CLI against synthetic transport with isolated HOME,
 * TMPDIR, config, cache, and artifact directories.
 */
async function runCli(
  argv,
  {
    home = join(SCRATCH, `home-${seq}`),
    keys = [],
    manifest,
    recordHeaders = false,
    jinaBody,
    jinaRaw,
    jinaStatus,
    parallelBody,
    deepseekBody,
    deepseekRaw,
    failParallel = false,
    execute = execFileP,
  } = {},
) {
  const runId = seq++;
  const traffic = join(home, `traffic-${runId}.log`);
  const headersLog = join(home, `headers-${runId}.log`);
  const childTmp = join(home, "tmp");
  await mkdir(home, { recursive: true });
  await mkdir(childTmp, { recursive: true });
  await writeFile(traffic, "");
  if (recordHeaders) await writeFile(headersLog, "");

  if (manifest !== undefined) {
    const manifestPath = join(home, `manifest-${runId}.json`);
    await writeFile(manifestPath, JSON.stringify(manifest));
    argv = ["batch", manifestPath, ...argv];
  }

  let code = 0;
  let stdout = "";
  let stderr = "";
  try {
    const res = await execute(process.execPath, ["--import", TRANSPORT, BIN, ...argv], {
      env: {
        PATH: process.env.PATH,
        HOME: home,
        TMPDIR: childTmp,
        SCOUTLINE_CONFIG_DIR: join(home, "config"),
        SCOUTLINE_CACHE_DIR: join(home, "cache"),
        SCOUTLINE_ARTIFACTS_DIR: join(home, "artifacts"),
        SCOUTLINE_TEST_TRAFFIC: traffic,
        ...(jinaBody !== undefined ? { SCOUTLINE_TEST_JINA_BODY: JSON.stringify(jinaBody) } : {}),
        ...(jinaRaw !== undefined ? { SCOUTLINE_TEST_JINA_RAW: jinaRaw } : {}),
        ...(jinaStatus !== undefined ? { SCOUTLINE_TEST_JINA_STATUS: String(jinaStatus) } : {}),
        ...(parallelBody !== undefined ? { SCOUTLINE_TEST_PARALLEL_BODY: JSON.stringify(parallelBody) } : {}),
        ...(deepseekBody !== undefined ? { SCOUTLINE_TEST_DEEPSEEK_BODY: JSON.stringify(deepseekBody) } : {}),
        ...(deepseekRaw !== undefined ? { SCOUTLINE_TEST_DEEPSEEK_RAW: deepseekRaw } : {}),
        ...(failParallel ? { SCOUTLINE_TEST_FAIL_PARALLEL: "1", SCOUTLINE_PROVIDER: "parallel" } : {}),
        ...(recordHeaders ? { SCOUTLINE_TEST_HEADERS: headersLog } : {}),
        ...Object.fromEntries(
          keys.map((provider) => [`${provider.toUpperCase()}_API_KEY`, `synthetic-${provider}`]),
        ),
      },
      timeout: 30_000,
    });
    stdout = res.stdout;
    stderr = res.stderr;
  } catch (error) {
    if (error.signal != null || typeof error.code !== "number") {
      throw error;
    }
    code = error.code;
    stdout = error.stdout ?? "";
    stderr = error.stderr ?? "";
  }

  const calls = (await readFile(traffic, "utf8")).split("\n").filter(Boolean);
  const opCalls = calls.filter((line) => line.startsWith("op:"));
  const { log, notice } = await readLog(join(home, "artifacts"));
  assert.equal(notice, undefined, "artifact log stays readable");
  const headers = recordHeaders
    ? (await readFile(headersLog, "utf8"))
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : [];
  return { home, code, stdout, stderr, calls, opCalls, entries: log.entries, headers };
}

async function cachedResponses(home) {
  try {
    const entries = await readdir(join(home, "cache"), { recursive: true, withFileTypes: true });
    return entries.filter((entry) => entry.isFile()).map((entry) => entry.name);
  } catch (error) {
    if (error && error.code === "ENOENT") return [];
    throw error;
  }
}

test("defect pin (no-fallback, no-journal): bare Parallel read runs Parallel extract and preserves images", async () => {
  const res = await runCli(
    ["read", PAGE, "--provider", "parallel", "--no-fallback", "--no-journal", "--no-cache"],
    { keys: ["parallel"] },
  );
  assert.equal(res.code, 0, res.stderr);
  assert.deepEqual(res.opCalls, ["op:parallel:extract"]);
  const body = JSON.parse(res.stdout);
  assert.equal(body.title, "Parallel Synthetic Page");
  assert.match(body.content, /!\[parallel-diagram\]\(https:\/\/img\.example\.test\/parallel\.png\)/);
  assert.equal(res.entries.length, 0);
});

test("Parallel --no-images (no-fallback, no-journal): runs Parallel extract and strips image markdown", async () => {
  const res = await runCli(
    ["read", PAGE, "--provider", "parallel", "--no-images", "--no-fallback", "--no-journal", "--no-cache"],
    { keys: ["parallel"] },
  );
  assert.equal(res.code, 0, res.stderr);
  assert.deepEqual(res.opCalls, ["op:parallel:extract"]);
  const body = JSON.parse(res.stdout);
  assert.equal(body.title, "Parallel Synthetic Page");
  assert.doesNotMatch(body.content, /!\[[^\]]*\]\([^)]*\)/);
  assert.match(body.content, /Parallel intro\./);
  assert.match(body.content, /Parallel outro\./);
});

test("defect pin (no-fallback, no-journal): bare Spider read runs Spider scrape and preserves images", async () => {
  const res = await runCli(
    ["read", PAGE, "--provider", "spider", "--no-fallback", "--no-journal", "--no-cache"],
    { keys: ["spider"] },
  );
  assert.equal(res.code, 0, res.stderr);
  assert.deepEqual(res.opCalls, ["op:spider:scrape"]);
  const body = JSON.parse(res.stdout);
  assert.equal(body.title, "Spider Synthetic Page");
  assert.match(body.content, /!\[spider-photo\]\(https:\/\/img\.example\.test\/spider\.png\)/);
  assert.equal(res.entries.length, 0);
});

test("provenance (fallback enabled): bare Parallel read does not silently fall back to Jina", async () => {
  const res = await runCli(
    ["read", PAGE, "--provider", "parallel", "--no-journal", "--no-cache"],
    { keys: ["parallel"] },
  );
  assert.equal(res.code, 0, res.stderr);
  assert.deepEqual(res.opCalls, ["op:parallel:extract"]);
  assert.doesNotMatch(res.stderr, /⚠|completed via|does not support|\bjina\b/i);
  const body = JSON.parse(res.stdout);
  assert.equal(body.title, "Parallel Synthetic Page");
  assert.match(body.content, /!\[parallel-diagram\]/);
});

test("provenance (fallback enabled): bare Spider read does not silently fall back to Jina", async () => {
  const res = await runCli(
    ["read", PAGE, "--provider", "spider", "--no-journal", "--no-cache"],
    { keys: ["spider"] },
  );
  assert.equal(res.code, 0, res.stderr);
  assert.deepEqual(res.opCalls, ["op:spider:scrape"]);
  assert.doesNotMatch(res.stderr, /⚠|completed via|does not support|\bjina\b/i);
  const body = JSON.parse(res.stdout);
  assert.equal(body.title, "Spider Synthetic Page");
  assert.match(body.content, /!\[spider-photo\]/);
});

test("normal journaling-enabled bare read works with #373 capture receiver on Parallel and Spider", async () => {
  for (const [provider, opLabel, expectedTitle] of [
    ["parallel", "op:parallel:extract", "Parallel Synthetic Page"],
    ["spider", "op:spider:scrape", "Spider Synthetic Page"],
  ]) {
    const res = await runCli(
      ["read", PAGE, "--provider", provider, "--no-fallback"],
      { keys: [provider] },
    );
    assert.equal(res.code, 0, `${provider} failed: ${res.stderr}`);
    assert.deepEqual(res.opCalls, [opLabel]);
    const body = JSON.parse(res.stdout);
    assert.equal(body.title, expectedTitle);
    assert.equal(res.entries.length, 1);
    const [entry] = res.entries;
    assert.equal(entry.kind, "journal");
    assert.equal(entry.capability, "read");
    assert.deepEqual(entry.provider, {
      mode: "single",
      effective: provider,
      servedFrom: "live",
    });
    assert.deepEqual(entry.skeleton, {
      results: [{ title: expectedTitle, url: PAGE }],
    });
    assert.deepEqual(await cachedResponses(res.home), [entry.cacheKey]);
  }
});

test("bare batch read (omitted noImages) and explicit noImages:true work end-to-end through handleRead", async () => {
  const res = await runCli([], {
    keys: ["parallel", "spider"],
    manifest: {
      schemaVersion: 1,
      operations: [
        { name: "p-bare", command: "read", provider: "parallel", input: { url: PAGE } },
        { name: "p-strip", command: "read", provider: "parallel", input: { url: PAGE, noImages: true } },
        { name: "s-bare", command: "read", provider: "spider", input: { url: PAGE } },
      ],
    },
  });
  assert.equal(res.code, 0, res.stderr);
  assert.deepEqual(
    res.opCalls.slice().sort(),
    ["op:parallel:extract", "op:parallel:extract", "op:spider:scrape"],
  );
  const summary = JSON.parse(res.stdout);
  assert.equal(summary.total, 3);
  assert.equal(summary.ok, 3);
  assert.equal(summary.failed, 0);
  assert.equal(summary.results.length, 3);

  const [pBare, pStrip, sBare] = summary.results;
  assert.deepEqual([pBare.ok, pBare.resolvedProvider], [true, "parallel"]);
  assert.match(pBare.stdout, /!\[parallel-diagram\]/);
  assert.deepEqual([pStrip.ok, pStrip.resolvedProvider], [true, "parallel"]);
  assert.doesNotMatch(pStrip.stdout, /!\[parallel-diagram\]/);
  assert.deepEqual([sBare.ok, sBare.resolvedProvider], [true, "spider"]);
  assert.match(sBare.stdout, /!\[spider-photo\]/);
  assert.equal(res.entries.length, 3);
});

test("documented unsupported controls remain rejected before transport", async () => {
  for (const [provider, extraFlags, expectedOption] of [
    ["spider", ["--no-images"], "retainImages"],
    ["linkup", ["--no-images"], "retainImages"],
    ["parallel", ["--format", "text"], "format"],
    ["parallel", ["--with-links"], "withLinksSummary"],
  ]) {
    const res = await runCli(
      ["read", PAGE, "--provider", provider, "--no-fallback", "--no-journal", "--no-cache", ...extraFlags],
      { keys: [provider] },
    );
    assert.equal(res.code, 1, `${provider} ${extraFlags.join(" ")} must exit 1`);
    assert.deepEqual(res.opCalls, [], "validation failure must send zero operation requests");
    const err = JSON.parse(res.stderr.split("\n").find((l) => l.startsWith("{")));
    assert.equal(err.code, "UNSUPPORTED_OPTION");
    assert.match(err.error, new RegExp(expectedOption));
  }

  const linkupBare = await runCli(
    ["read", PAGE, "--provider", "linkup", "--no-fallback", "--no-journal", "--no-cache"],
    { keys: ["linkup"] },
  );
  assert.equal(linkupBare.code, 0, linkupBare.stderr);
  assert.deepEqual(linkupBare.opCalls, ["op:linkup:fetch"]);
  assert.match(JSON.parse(linkupBare.stdout).content, /!\[linkup-img\]/);
});

test("cache hit, --no-images cache separation, and --no-cache behavior are preserved", async () => {
  const first = await runCli(
    ["read", PAGE, "--provider", "parallel", "--no-fallback", "--no-journal"],
    { keys: ["parallel"] },
  );
  assert.equal(first.code, 0, first.stderr);
  assert.deepEqual(first.opCalls, ["op:parallel:extract"]);

  const hit = await runCli(
    ["read", PAGE, "--provider", "parallel", "--no-fallback", "--no-journal"],
    { home: first.home, keys: ["parallel"] },
  );
  assert.equal(hit.code, 0, hit.stderr);
  assert.deepEqual(hit.opCalls, [], "second identical bare read must hit cache");
  assert.equal(hit.stdout, first.stdout);

  const stripped = await runCli(
    ["read", PAGE, "--provider", "parallel", "--no-images", "--no-fallback", "--no-journal"],
    { home: first.home, keys: ["parallel"] },
  );
  assert.equal(stripped.code, 0, stripped.stderr);
  assert.deepEqual(stripped.opCalls, ["op:parallel:extract"], "--no-images uses a distinct cache key");
  assert.doesNotMatch(JSON.parse(stripped.stdout).content, /!\[parallel-diagram\]/);

  const uncached = await runCli(
    ["read", PAGE, "--provider", "parallel", "--no-fallback", "--no-journal", "--no-cache"],
    { keys: ["parallel"] },
  );
  assert.equal(uncached.code, 0, uncached.stderr);
  assert.deepEqual(await cachedResponses(uncached.home), [], "--no-cache must not populate cache");
});

test("Jina rejects a malformed read before extraction or cache insertion", async () => {
  const res = await runCli(
    ["read", PAGE, "--provider", "jina", "--no-fallback", "--no-journal", "--extract", "tables"],
    { jinaBody: { data: { content: 42 } } },
  );
  assert.notEqual(res.code, 0, res.stdout);
  assert.match(res.stderr, /API_ERROR/);
  assert.doesNotMatch(res.stderr, /UNKNOWN_ERROR/);
  assert.ok(res.opCalls.includes("op:jina:read"));
  assert.deepEqual(await cachedResponses(res.home), []);
});

test("ordinary fallback rejects empty keyless Jina result after primary failure", async () => {
  const res = await runCli(["read", PAGE, "--no-journal"], {
    keys: ["parallel"], failParallel: true, jinaBody: { data: [] },
  });
  assert.notEqual(res.code, 0, res.stdout);
  assert.ok(res.opCalls.includes("op:parallel:extract"));
  assert.ok(res.opCalls.includes("op:jina:read"));
  assert.deepEqual(await cachedResponses(res.home), []);
  assert.doesNotMatch(res.stderr, /UNKNOWN_ERROR/);
});

test("valid keyless Jina reads remain cacheable", async () => {
  const argv = ["read", PAGE, "--provider", "jina", "--no-fallback", "--no-journal"];
  const first = await runCli(argv);
  assert.equal(first.code, 0, first.stderr);
  assert.deepEqual(first.opCalls, ["op:jina:read"]);
  const hit = await runCli(argv, { home: first.home });
  assert.equal(hit.code, 0, hit.stderr);
  assert.deepEqual(hit.opCalls, []);
  assert.equal(hit.stdout, first.stdout);
});

test("Jina omits X-Retain-Images on bare read while keeping existing default headers and image retention", async () => {
  const bare = await runCli(
    ["read", PAGE, "--provider", "jina", "--no-fallback", "--no-journal", "--no-cache"],
    { recordHeaders: true, keys: ["jina"] },
  );
  assert.equal(bare.code, 0, bare.stderr);
  assert.deepEqual(bare.opCalls, ["op:jina:read"]);
  assert.ok(bare.calls.includes("synthetic-jina-authorization-present"));
  assert.equal(bare.headers.length, 1);
  assert.equal("x-retain-images" in bare.headers[0], false);
  assert.equal(bare.headers[0]["x-with-links-summary"], "false");
  assert.equal(bare.headers[0]["x-no-gfm"], "false");
  assert.equal(bare.headers[0]["x-keep-img-data-url"], "false");
  assert.equal(bare.headers[0]["x-with-images-summary"], "false");
  assert.equal("authorization" in bare.headers[0], false);
  assert.doesNotMatch(JSON.stringify(bare.headers), /synthetic-jina/);
  assert.match(JSON.parse(bare.stdout).content, /!\[jina-chart\]/);

  const explicitNoImages = await runCli(
    ["read", PAGE, "--provider", "jina", "--no-images", "--no-fallback", "--no-journal", "--no-cache"],
    { recordHeaders: true },
  );
  assert.equal(explicitNoImages.code, 0, explicitNoImages.stderr);
  assert.equal(explicitNoImages.headers[0]["x-retain-images"], "false");
});

test("CLI harness rejects signal and spawn failures instead of reporting exit code 1", async () => {
  const signalFailure = Object.assign(new Error("terminated"), { signal: "SIGTERM", code: 1 });
  const spawnFailure = Object.assign(new Error("spawn failed"), { code: "ENOENT" });
  for (const failure of [signalFailure, spawnFailure]) {
    await assert.rejects(runCli([], { execute: async () => { throw failure; } }), (error) => error === failure);
  }
  const normalFailure = Object.assign(new Error("exit"), { code: 1, stdout: "", stderr: "unsupported" });
  const result = await runCli([], { execute: async () => { throw normalFailure; } });
  assert.equal(result.code, 1);
  assert.equal(result.stderr, "unsupported");
});

test("omitted bare-read cache keys stay distinct from legacy implicit retainImages:true and --no-images", () => {
  const jina = createJinaDescriptor().create({ env: {} }).reader.fetch;
  const jinaOmitted = buildProviderCacheKey(jina.cacheIdentity({ url: PAGE }));
  const jinaExplicitTrue = buildProviderCacheKey(jina.cacheIdentity({ url: PAGE, retainImages: true }));
  const jinaNoImages = buildProviderCacheKey(jina.cacheIdentity({ url: PAGE, retainImages: false }));
  assert.notEqual(jinaOmitted, jinaExplicitTrue);
  assert.notEqual(jinaOmitted, jinaNoImages);
  assert.notEqual(jinaExplicitTrue, jinaNoImages);

  const zai = createZaiDescriptor().create({ env: { Z_AI_API_KEY: "synthetic-zai" } }).reader.fetch;
  const zaiOmittedId = zai.cacheIdentity({ url: PAGE });
  const zaiExplicitTrueId = zai.cacheIdentity({ url: PAGE, retainImages: true });
  const zaiNoImagesId = zai.cacheIdentity({ url: PAGE, retainImages: false });
  assert.notEqual(buildProviderCacheKey(zaiOmittedId), buildProviderCacheKey(zaiExplicitTrueId));
  assert.notEqual(buildProviderCacheKey(zaiOmittedId), buildProviderCacheKey(zaiNoImagesId));
  assert.notEqual(zaiOmittedId.legacyCandidates[0].key, zaiExplicitTrueId.legacyCandidates[0].key);
});

async function rewriteOnlyCachedContent(home, content) {
  const entries = await readdir(join(home, "cache"), { recursive: true, withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile());
  assert.equal(files.length, 1, "expected exactly one CLI-written cache file");
  const filePath = join(files[0].parentPath, files[0].name);
  const parsed = JSON.parse(await readFile(filePath, "utf8"));
  assert.equal(typeof parsed.data?.content, "string");
  parsed.data.content = content;
  await writeFile(filePath, JSON.stringify(parsed));
  return files[0].name;
}

const BLANK_READER_CASES = [
  {
    provider: "jina",
    op: "op:jina:read",
    keys: [],
    blankOpts: { jinaBody: { data: { url: PAGE, title: "Page", content: "  \n" } } },
    validOpts: {},
    validMarker: "Jina intro.",
    errorStatus: 500,
    errorMessage: "Jina AI request failed",
    blankRequests: 1,
  },
  {
    provider: "parallel",
    op: "op:parallel:extract",
    keys: ["parallel"],
    blankOpts: {
      parallelBody: { results: [{ url: PAGE, title: "Page", full_content: "  \n" }] },
    },
    validOpts: {},
    validMarker: "Parallel intro.",
    errorStatus: 422,
    errorMessage: "Parallel AI request failed",
    blankRequests: 1,
  },
  {
    provider: "deepseek",
    op: "op:deepseek:read",
    keys: ["deepseek"],
    blankOpts: { deepseekBody: { title: "Page", content: "  \n" } },
    validOpts: {},
    validMarker: "DeepSeek intro.",
    errorStatus: 502,
    errorMessage: "DeepSeek returned a malformed fetch response",
    blankRequests: 1,
  },
];

for (const spec of BLANK_READER_CASES) {
  test(`#648 ${spec.provider}: stale blank cache entry re-fetches and fails cleanly when provider stays blank`, async () => {
    const argv = ["read", PAGE, "--provider", spec.provider, "--no-fallback", "--no-journal"];
    const seeded = await runCli(argv, { keys: spec.keys, ...spec.validOpts });
    assert.equal(seeded.code, 0, seeded.stderr);
    const cacheName = await rewriteOnlyCachedContent(seeded.home, "  \n");
    const entries = await readdir(join(seeded.home, "cache"), { recursive: true, withFileTypes: true });
    const staleFile = entries.find((entry) => entry.isFile() && entry.name === cacheName);
    assert.ok(staleFile, "stale cache file must exist before refetch");
    const staleFilePath = join(staleFile.parentPath, staleFile.name);
    const staleBytesBefore = await readFile(staleFilePath);

    const res = await runCli(argv, {
      home: seeded.home,
      keys: spec.keys,
      ...spec.blankOpts,
    });
    assert.equal(res.code, 1, res.stdout);
    assert.equal(
      res.opCalls.filter((c) => c === spec.op).length,
      spec.blankRequests,
      `${spec.provider} must bypass blank cache entry and call provider`,
    );
    const err = JSON.parse(res.stderr.split("\n").find((l) => l.startsWith("{")));
    assert.equal(err.code, "API_ERROR");
    assert.equal(err.statusCode, spec.errorStatus);
    assert.equal(err.error, spec.errorMessage);
    assert.deepEqual(await cachedResponses(seeded.home), [cacheName]);
    assert.deepEqual(await readFile(staleFilePath), staleBytesBefore, "stale cache entry bytes must stay unchanged");
  });

  test(`#648 ${spec.provider}: stale blank cache entry refreshes with real content and caches subsequent hit`, async () => {
    const argv = ["read", PAGE, "--provider", spec.provider, "--no-fallback", "--no-journal"];
    const seeded = await runCli(argv, { keys: spec.keys, ...spec.validOpts });
    assert.equal(seeded.code, 0, seeded.stderr);
    const cacheName = await rewriteOnlyCachedContent(seeded.home, "  \n");

    const refreshed = await runCli(argv, {
      home: seeded.home,
      keys: spec.keys,
      ...spec.validOpts,
    });
    assert.equal(refreshed.code, 0, refreshed.stderr);
    assert.deepEqual(refreshed.opCalls, [spec.op]);
    assert.match(JSON.parse(refreshed.stdout).content, new RegExp(spec.validMarker));
    assert.deepEqual(await cachedResponses(seeded.home), [cacheName]);

    const hit = await runCli(argv, {
      home: seeded.home,
      keys: spec.keys,
      ...spec.validOpts,
    });
    assert.equal(hit.code, 0, hit.stderr);
    assert.deepEqual(hit.opCalls, []);
    assert.equal(hit.stdout, refreshed.stdout);
  });

  test(`#648 ${spec.provider}: fresh blank response returns typed ApiError and writes no cache entry`, async () => {
    const argv = ["read", PAGE, "--provider", spec.provider, "--no-fallback", "--no-journal"];
    const res = await runCli(argv, { keys: spec.keys, ...spec.blankOpts });
    assert.equal(res.code, 1, res.stdout);
    assert.equal(res.opCalls.filter((c) => c === spec.op).length, spec.blankRequests);
    const err = JSON.parse(res.stderr.split("\n").find((l) => l.startsWith("{")));
    assert.equal(err.code, "API_ERROR");
    assert.equal(err.statusCode, spec.errorStatus);
    assert.equal(err.error, spec.errorMessage);
    assert.deepEqual(await cachedResponses(res.home), []);
  });
}

const MALFORMED_READER_CASES = [
  {
    label: "jina non-string content",
    provider: "jina",
    op: "op:jina:read",
    keys: [],
    opts: { jinaBody: { data: { content: 42 } } },
    statusCode: 500,
    errorMessage: "Jina AI request failed",
  },
  {
    label: "jina data {}",
    provider: "jina",
    op: "op:jina:read",
    keys: [],
    opts: { jinaBody: { data: {} } },
    statusCode: 500,
    errorMessage: "Jina AI request failed",
  },
  {
    label: "jina data []",
    provider: "jina",
    op: "op:jina:read",
    keys: [],
    opts: { jinaBody: { data: [] } },
    statusCode: 500,
    errorMessage: "Jina AI request failed",
  },
  {
    label: "jina not JSON",
    provider: "jina",
    op: "op:jina:read",
    keys: [],
    opts: { jinaRaw: "not JSON" },
    statusCode: 500,
    errorMessage: "Jina AI request failed",
  },
  {
    label: "deepseek non-string content",
    provider: "deepseek",
    op: "op:deepseek:read",
    keys: ["deepseek"],
    opts: { deepseekBody: { title: "Page", content: 42 } },
    statusCode: 502,
    errorMessage: "DeepSeek returned a malformed fetch response",
  },
  {
    label: "deepseek not JSON",
    provider: "deepseek",
    op: "op:deepseek:read",
    keys: ["deepseek"],
    opts: { deepseekRaw: "not JSON" },
    statusCode: 502,
    errorMessage: "DeepSeek returned malformed JSON",
  },
];

for (const spec of MALFORMED_READER_CASES) {
  test(`#649 ${spec.label}: makes one request and preserves sanitized API_ERROR envelope`, async () => {
    const res = await runCli(
      ["read", PAGE, "--provider", spec.provider, "--no-fallback", "--no-journal", "--no-cache"],
      { keys: spec.keys, ...spec.opts },
    );
    assert.equal(res.code, 1, res.stdout);
    assert.deepEqual(res.opCalls, [spec.op]);
    const err = JSON.parse(res.stderr.split("\n").find((l) => l.startsWith("{")));
    assert.equal(err.code, "API_ERROR");
    assert.equal(err.statusCode, spec.statusCode);
    assert.equal(err.error, spec.errorMessage);
    assert.deepEqual(await cachedResponses(res.home), []);
  });
}

test("#649 control: Jina HTTP 503 still retries once (two requests)", async () => {
  const res = await runCli(
    ["read", PAGE, "--provider", "jina", "--no-fallback", "--no-journal", "--no-cache"],
    { jinaStatus: 503 },
  );
  assert.equal(res.code, 1, res.stdout);
  assert.deepEqual(res.opCalls, ["op:jina:read", "op:jina:read"]);
  const err = JSON.parse(res.stderr.split("\n").find((l) => l.startsWith("{")));
  assert.equal(err.code, "API_ERROR");
  assert.equal(err.statusCode, 503);
  assert.equal(err.error, "Jina AI request failed");
});

test("#649 fallback: failing Parallel primary retries twice, malformed keyless Jina runs once", async () => {
  const res = await runCli(
    ["read", PAGE, "--provider", "parallel", "--no-journal", "--no-cache"],
    { keys: ["parallel"], failParallel: true, jinaBody: { data: { content: 42 } } },
  );
  assert.equal(res.code, 1, res.stdout);
  assert.equal(res.opCalls.filter((c) => c === "op:parallel:extract").length, 2);
  assert.equal(res.opCalls.filter((c) => c === "op:jina:read").length, 1);
  const err = JSON.parse(res.stderr.split("\n").find((l) => l.startsWith("{")));
  assert.equal(err.code, "API_ERROR");
  assert.equal(err.statusCode, 503);
  assert.equal(err.error, "Parallel AI request failed");
});
