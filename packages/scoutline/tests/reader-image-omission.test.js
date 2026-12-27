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
import { createFirecrawlDescriptor } from "../dist/providers/firecrawl/adapter.js";
import { createYouDescriptor } from "../dist/providers/you/adapter.js";
import { createExaDescriptor } from "../dist/providers/exa/adapter.js";
import { createSpiderDescriptor } from "../dist/providers/spider/adapter.js";
import { createLinkupDescriptor } from "../dist/providers/linkup/adapter.js";
import { createTavilyDescriptor } from "../dist/providers/tavily/adapter.js";
import { fetchSpiderScrape } from "../dist/providers/spider/client.js";
import { executeProviderOperation } from "../dist/lib/execution.js";
import { TimeoutError } from "../dist/lib/errors.js";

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
    providerOverrides = {},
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
        ...providerOverrides,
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

// ---------------------------------------------------------------------------
// #652 — Six reader adapters: whitespace-only rejection, malformed non-retry,
//        and preservation controls (search, 503/429, Exa tags, You null,
//        Firecrawl {success:false} and diagnostics probe, Spider abort,
//        fallback, valid untrimmed cache hits).
// ---------------------------------------------------------------------------

const SIX_READER_SPECS = [
  {
    provider: "you",
    op: "op:you:contents",
    searchOp: "op:you:search",
    prefix: "YOU",
    validBody: (content) => [{ url: PAGE, title: "You Page", markdown: content }],
    blankBody: [{ url: PAGE, title: "You Page", markdown: "  \n\t" }],
    type42Body: [{ url: PAGE, title: "You Page", markdown: 42 }],
    emptyEnvelopeBody: [],
    blankError: "You.com contents request failed",
    malformedJsonError: "You.com contents returned a malformed response",
    malformed42Error: "You.com contents returned a malformed response",
    malformedEmptyError: "You.com contents returned a malformed response",
    http503Code: "NETWORK_ERROR",
    http503Status: undefined,
  },
  {
    provider: "exa",
    op: "op:exa:contents",
    searchOp: "op:exa:search",
    prefix: "EXA",
    validBody: (content) => ({
      statuses: [{ id: PAGE, status: "success" }],
      results: [{ id: PAGE, url: PAGE, title: "Exa Page", text: content }],
    }),
    blankBody: {
      statuses: [{ id: PAGE, status: "success" }],
      results: [{ id: PAGE, url: PAGE, title: "Exa Page", text: "  \n\t" }],
    },
    type42Body: {
      statuses: [{ id: PAGE, status: "success" }],
      results: [{ id: PAGE, url: PAGE, title: "Exa Page", text: 42 }],
    },
    emptyEnvelopeBody: { statuses: [], results: [] },
    imagesOnlyBody: {
      statuses: [{ id: PAGE, status: "success" }],
      results: [{ id: PAGE, url: PAGE, title: "Exa Page", text: "![img](https://img.example.test/x.png)\n\n" }],
    },
    blankError: "Exa request failed",
    malformedJsonError: "Exa request failed",
    malformed42Error: "Exa request failed",
    malformedEmptyError: "Exa request failed",
    http503Code: "API_ERROR",
    http503Status: 503,
  },
  {
    provider: "spider",
    op: "op:spider:scrape",
    searchOp: "op:spider:search",
    prefix: "SPIDER",
    validBody: (content) => [{ url: PAGE, metadata: { title: "Spider Page" }, content }],
    blankBody: [{ url: PAGE, metadata: { title: "Spider Page" }, content: "  \n\t" }],
    type42Body: [{ url: PAGE, content: 42 }],
    emptyEnvelopeBody: [],
    blankError: "Spider request failed",
    malformedJsonError: "Spider request failed",
    malformed42Error: "Spider request failed",
    malformedEmptyError: "Spider request failed",
    http503Code: "API_ERROR",
    http503Status: 503,
  },
  {
    provider: "firecrawl",
    op: "op:firecrawl:scrape",
    searchOp: "op:firecrawl:search",
    prefix: "FIRECRAWL",
    validBody: (content) => ({
      success: true,
      data: { markdown: content, metadata: { title: "FC Page", sourceURL: PAGE } },
    }),
    blankBody: {
      success: true,
      data: { markdown: "  \n\t", metadata: { title: "FC Page", sourceURL: PAGE } },
    },
    type42Body: { success: true, data: { markdown: 42 } },
    emptyEnvelopeBody: { success: true, data: {} },
    blankError: "Firecrawl request failed",
    malformedJsonError: "Firecrawl request failed",
    malformed42Error: "Firecrawl request failed",
    malformedEmptyError: "Firecrawl request failed",
    http503Code: "NETWORK_ERROR",
    http503Status: undefined,
  },
  {
    provider: "linkup",
    op: "op:linkup:fetch",
    searchOp: "op:linkup:search",
    prefix: "LINKUP",
    validBody: (content) => ({ url: PAGE, markdown: content }),
    blankBody: { url: PAGE, markdown: "  \n\t" },
    type42Body: { url: PAGE, markdown: 42 },
    emptyEnvelopeBody: { url: PAGE },
    blankError: "Linkup fetch returned a malformed response",
    malformedJsonError: "Linkup fetch returned a malformed response",
    malformed42Error: "Linkup fetch returned a malformed response",
    malformedEmptyError: "Linkup fetch returned a malformed response",
    http503Code: "API_ERROR",
    http503Status: 503,
  },
  {
    provider: "tavily",
    op: "op:tavily:extract",
    searchOp: "op:tavily:search",
    prefix: "TAVILY",
    validBody: (content) => ({
      results: [{ url: PAGE, raw_content: content }],
      failed_results: [],
    }),
    blankBody: {
      results: [{ url: PAGE, raw_content: "  \n\t" }],
      failed_results: [],
    },
    type42Body: {
      results: [{ url: PAGE, raw_content: 42 }],
      failed_results: [],
    },
    emptyEnvelopeBody: { results: [] },
    imagesOnlyBody: {
      results: [{ url: PAGE, raw_content: "![img](https://img.example.test/x.png)\n\n" }],
      failed_results: [],
    },
    blankError: "Tavily request failed",
    malformedJsonError: "Tavily request failed",
    malformed42Error: "Tavily request failed",
    malformedEmptyError: "Tavily request failed",
    http503Code: "API_ERROR",
    http503Status: 503,
  },
];

for (const spec of SIX_READER_SPECS) {
  test(`#652 ${spec.provider}: fresh whitespace-only response makes 1 request, returns sanitized API_ERROR, and writes no cache`, async () => {
    const res = await runCli(
      ["read", PAGE, "--provider", spec.provider, "--no-fallback", "--no-journal"],
      {
        keys: [spec.provider],
        providerOverrides: { [`SCOUTLINE_TEST_${spec.prefix}_BODY`]: JSON.stringify(spec.blankBody) },
      },
    );
    assert.equal(res.code, 1, res.stdout);
    assert.deepEqual(res.opCalls, [spec.op]);
    const err = JSON.parse(res.stderr.split("\n").find((l) => l.startsWith("{")));
    assert.equal(err.code, "API_ERROR");
    assert.equal(err.statusCode, 500);
    assert.equal(err.error, spec.blankError);
    assert.deepEqual(await cachedResponses(res.home), []);
  });

  test(`#652 ${spec.provider}: stale blank cache entry re-fetches cleanly (still blank fails once; valid refreshes and caches)`, async () => {
    const argv = ["read", PAGE, "--provider", spec.provider, "--no-fallback", "--no-journal"];
    const seeded = await runCli(argv, {
      keys: [spec.provider],
      providerOverrides: {
        [`SCOUTLINE_TEST_${spec.prefix}_BODY`]: JSON.stringify(spec.validBody("  real body  \n")),
      },
    });
    assert.equal(seeded.code, 0, seeded.stderr);
    const cacheName = await rewriteOnlyCachedContent(seeded.home, "  \n\t");
    const entries = await readdir(join(seeded.home, "cache"), { recursive: true, withFileTypes: true });
    const staleFile = entries.find((entry) => entry.isFile() && entry.name === cacheName);
    const stalePath = join(staleFile.parentPath, staleFile.name);
    const staleBytesBefore = await readFile(stalePath);

    const stillBlank = await runCli(argv, {
      home: seeded.home,
      keys: [spec.provider],
      providerOverrides: { [`SCOUTLINE_TEST_${spec.prefix}_BODY`]: JSON.stringify(spec.blankBody) },
    });
    assert.equal(stillBlank.code, 1, stillBlank.stdout);
    assert.deepEqual(stillBlank.opCalls, [spec.op]);
    const err = JSON.parse(stillBlank.stderr.split("\n").find((l) => l.startsWith("{")));
    assert.equal(err.code, "API_ERROR");
    assert.equal(err.statusCode, 500);
    assert.deepEqual(await readFile(stalePath), staleBytesBefore);

    const refreshed = await runCli(argv, {
      home: seeded.home,
      keys: [spec.provider],
      providerOverrides: {
        [`SCOUTLINE_TEST_${spec.prefix}_BODY`]: JSON.stringify(spec.validBody("  real body  \n")),
      },
    });
    assert.equal(refreshed.code, 0, refreshed.stderr);
    assert.deepEqual(refreshed.opCalls, [spec.op]);
    assert.equal(JSON.parse(refreshed.stdout).content, "  real body  \n");

    const hit = await runCli(argv, { home: seeded.home, keys: [spec.provider] });
    assert.equal(hit.code, 0, hit.stderr);
    assert.deepEqual(hit.opCalls, []);
    assert.equal(hit.stdout, refreshed.stdout);
  });

  if (spec.imagesOnlyBody) {
    test(`#652 ${spec.provider}: images-only --no-images returns sanitized API_ERROR 422 after 1 request and writes no cache`, async () => {
      const res = await runCli(
        ["read", PAGE, "--provider", spec.provider, "--no-images", "--no-fallback", "--no-journal"],
        {
          keys: [spec.provider],
          providerOverrides: { [`SCOUTLINE_TEST_${spec.prefix}_BODY`]: JSON.stringify(spec.imagesOnlyBody) },
        },
      );
      assert.equal(res.code, 1, res.stdout);
      assert.deepEqual(res.opCalls, [spec.op]);
      const err = JSON.parse(res.stderr.split("\n").find((l) => l.startsWith("{")));
      assert.equal(err.code, "API_ERROR");
      assert.equal(err.statusCode, 422);
      assert.equal(err.error, spec.blankError);
      assert.deepEqual(await cachedResponses(res.home), []);
    });
  }

  for (const [kind, overrideKey, overrideValue, expectedMsg] of [
    ["not json", `SCOUTLINE_TEST_${spec.prefix}_RAW`, "not json", spec.malformedJsonError],
    ["content 42", `SCOUTLINE_TEST_${spec.prefix}_BODY`, JSON.stringify(spec.type42Body), spec.malformed42Error],
    ["empty envelope", `SCOUTLINE_TEST_${spec.prefix}_BODY`, JSON.stringify(spec.emptyEnvelopeBody), spec.malformedEmptyError],
  ]) {
    test(`#652 ${spec.provider} malformed (${kind}): 1 request and sanitized API_ERROR 500`, async () => {
      const res = await runCli(
        ["read", PAGE, "--provider", spec.provider, "--no-fallback", "--no-journal", "--no-cache"],
        { keys: [spec.provider], providerOverrides: { [overrideKey]: overrideValue } },
      );
      assert.equal(res.code, 1, res.stdout);
      assert.deepEqual(res.opCalls, [spec.op]);
      const err = JSON.parse(res.stderr.split("\n").find((l) => l.startsWith("{")));
      assert.equal(err.code, "API_ERROR");
      assert.equal(err.statusCode, 500);
      assert.equal(err.error, expectedMsg);
      assert.deepEqual(await cachedResponses(res.home), []);
    });
  }

  test(`#652 control ${spec.provider}: valid non-blank read preserves leading/trailing whitespace and hits cache`, async () => {
    const argv = ["read", PAGE, "--provider", spec.provider, "--no-fallback", "--no-journal"];
    const first = await runCli(argv, {
      keys: [spec.provider],
      providerOverrides: {
        [`SCOUTLINE_TEST_${spec.prefix}_BODY`]: JSON.stringify(spec.validBody("  real body  \n")),
      },
    });
    assert.equal(first.code, 0, first.stderr);
    assert.deepEqual(first.opCalls, [spec.op]);
    assert.equal(JSON.parse(first.stdout).content, "  real body  \n");

    const second = await runCli(argv, {
      home: first.home,
      keys: [spec.provider],
      providerOverrides: {
        [`SCOUTLINE_TEST_${spec.prefix}_BODY`]: JSON.stringify(spec.validBody("  real body  \n")),
      },
    });
    assert.equal(second.code, 0, second.stderr);
    assert.deepEqual(second.opCalls, []);
    assert.equal(second.stdout, first.stdout);
  });

  test(`#652 control ${spec.provider}: HTTP 503 and HTTP 429 keep 2 requests and base error codes`, async () => {
    const r503 = await runCli(
      ["read", PAGE, "--provider", spec.provider, "--no-fallback", "--no-journal", "--no-cache"],
      { keys: [spec.provider], providerOverrides: { [`SCOUTLINE_TEST_${spec.prefix}_STATUS`]: "503" } },
    );
    assert.equal(r503.code, 1, r503.stdout);
    assert.deepEqual(r503.opCalls, [spec.op, spec.op]);
    const e503 = JSON.parse(r503.stderr.split("\n").find((l) => l.startsWith("{")));
    assert.equal(e503.code, spec.http503Code);
    assert.equal(e503.statusCode, spec.http503Status);

    const r429 = await runCli(
      ["read", PAGE, "--provider", spec.provider, "--no-fallback", "--no-journal", "--no-cache"],
      { keys: [spec.provider], providerOverrides: { [`SCOUTLINE_TEST_${spec.prefix}_STATUS`]: "429" } },
    );
    assert.equal(r429.code, 1, r429.stdout);
    assert.deepEqual(r429.opCalls, [spec.op, spec.op]);
    const e429 = JSON.parse(r429.stderr.split("\n").find((l) => l.startsWith("{")));
    assert.equal(e429.code, "API_ERROR");
    assert.equal(e429.statusCode, 429);
  });

  test(`#652 control ${spec.provider}: search non-JSON HTTP 200 still makes 2 requests (API_ERROR 500)`, async () => {
    const res = await runCli(
      ["search", "synthetic query", "--provider", spec.provider, "--no-fallback", "--no-journal", "--no-cache"],
      { keys: [spec.provider], providerOverrides: { SCOUTLINE_TEST_SEARCH_RAW: "not json" } },
    );
    assert.equal(res.code, 1, res.stdout);
    assert.deepEqual(res.opCalls, [spec.searchOp, spec.searchOp]);
    const err = JSON.parse(res.stderr.split("\n").find((l) => l.startsWith("{")));
    assert.equal(err.code, "API_ERROR");
    assert.equal(err.statusCode, 500);
  });
}

test("#652 exa format=text: markdown stripping leaving blank fails after 1 request with no cache", async () => {
  const res = await runCli(
    ["read", PAGE, "--provider", "exa", "--format", "text", "--no-fallback", "--no-journal"],
    {
      keys: ["exa"],
      providerOverrides: {
        SCOUTLINE_TEST_EXA_BODY: JSON.stringify({
          statuses: [{ id: PAGE, status: "success" }],
          results: [{ id: PAGE, url: PAGE, title: "Rule Only", text: "---" }],
        }),
      },
    },
  );
  assert.equal(res.code, 1, res.stdout);
  assert.deepEqual(res.opCalls, ["op:exa:contents"]);
  const err = JSON.parse(res.stderr.split("\n").find((l) => l.startsWith("{")));
  assert.equal(err.code, "API_ERROR");
  assert.equal(err.statusCode, 500);
  assert.deepEqual(await cachedResponses(res.home), []);
});

test("#652 control exa: per-URL statuses error tags preserve base request counts and statuses", async () => {
  for (const [tag, expectedReqs, expectedStatus] of [
    ["CRAWL_NOT_FOUND", 1, 404],
    ["CRAWL_TIMEOUT", 2, 504],
    ["CRAWL_UNKNOWN_ERROR", 2, 500],
  ]) {
    const res = await runCli(
      ["read", PAGE, "--provider", "exa", "--no-fallback", "--no-journal", "--no-cache"],
      {
        keys: ["exa"],
        providerOverrides: {
          SCOUTLINE_TEST_EXA_BODY: JSON.stringify({
            statuses: [{ id: PAGE, status: "error", error: { tag } }],
            results: [],
          }),
        },
      },
    );
    assert.equal(res.code, 1, `${tag}: ${res.stdout}`);
    assert.equal(res.opCalls.filter((c) => c === "op:exa:contents").length, expectedReqs, tag);
    const err = JSON.parse(res.stderr.split("\n").find((l) => l.startsWith("{")));
    assert.equal(err.code, "API_ERROR", tag);
    assert.equal(err.statusCode, expectedStatus, tag);
  }
});

test("#652 control you: markdown null per-URL failure keeps 2 requests and API_ERROR 500", async () => {
  const res = await runCli(
    ["read", PAGE, "--provider", "you", "--no-fallback", "--no-journal", "--no-cache"],
    {
      keys: ["you"],
      providerOverrides: {
        SCOUTLINE_TEST_YOU_BODY: JSON.stringify([{ url: PAGE, title: null, markdown: null }]),
      },
    },
  );
  assert.equal(res.code, 1, res.stdout);
  assert.deepEqual(res.opCalls, ["op:you:contents", "op:you:contents"]);
  const err = JSON.parse(res.stderr.split("\n").find((l) => l.startsWith("{")));
  assert.equal(err.code, "API_ERROR");
  assert.equal(err.statusCode, 500);
  assert.equal(err.error, "You.com contents request failed");
});

test("#652 control firecrawl: {success:false} on HTTP 200 keeps 1 request and API_ERROR 400", async () => {
  const res = await runCli(
    ["read", PAGE, "--provider", "firecrawl", "--no-fallback", "--no-journal", "--no-cache"],
    {
      keys: ["firecrawl"],
      providerOverrides: {
        SCOUTLINE_TEST_FIRECRAWL_BODY: JSON.stringify({ success: false, error: "bad page" }),
      },
    },
  );
  assert.equal(res.code, 1, res.stdout);
  assert.deepEqual(res.opCalls, ["op:firecrawl:scrape"]);
  const err = JSON.parse(res.stderr.split("\n").find((l) => l.startsWith("{")));
  assert.equal(err.code, "API_ERROR");
  assert.equal(err.statusCode, 400);
});

test("#652 control firecrawl diagnostics: non-JSON HTTP 200 still retries (2 requests)", async () => {
  let reqCount = 0;
  const adapter = createFirecrawlDescriptor({
    transport: {
      fetch: async () => {
        reqCount += 1;
        return new Response("not json", { status: 200 });
      },
    },
  }).create({ env: { FIRECRAWL_API_KEY: "synthetic-firecrawl" } });
  await assert.rejects(
    () =>
      executeProviderOperation("diagnostics", () => adapter.diagnostics.invoke({ probe: true }), {
        sleep: async () => {},
        random: () => 0,
      }),
    (err) => err.code === "API_ERROR" && err.statusCode === 500,
  );
  assert.equal(reqCount, 2);
});

test("#652 control spider: abort during scrape body read surfaces TimeoutError and keeps retry", async () => {
  let attempts = 0;
  await assert.rejects(
    () =>
      executeProviderOperation(
        "reader-fetch",
        async () => {
          attempts += 1;
          let fire;
          const pending = fetchSpiderScrape(
            "k",
            { url: PAGE, return_format: "markdown", filter_output_main_only: true, stealth: true },
            {
              fetch: async (_url, init) => ({
                ok: true,
                status: 200,
                json: () =>
                  new Promise((_, reject) => {
                    init.signal.addEventListener("abort", () => {
                      reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
                    });
                  }),
                text: async () => "{}",
                headers: { get: () => null },
              }),
              setTimeout: (fn) => {
                fire = fn;
                return 1;
              },
              clearTimeout: () => {},
            },
          );
          await new Promise((resolve) => setImmediate(resolve));
          fire();
          return pending;
        },
        { sleep: async () => {}, random: () => 0 },
      ),
    (err) => err instanceof TimeoutError,
  );
  assert.equal(attempts, 2);
});

test("#652 fallback: malformed Tavily primary runs once then falls through to keyless Jina", async () => {
  const res = await runCli(
    ["read", PAGE, "--provider", "tavily", "--no-journal", "--no-cache"],
    {
      keys: ["tavily"],
      providerOverrides: {
        SCOUTLINE_TEST_TAVILY_BODY: JSON.stringify({ results: [{ url: PAGE, raw_content: 42 }] }),
      },
    },
  );
  assert.equal(res.code, 0, res.stderr);
  assert.deepEqual(res.opCalls, ["op:tavily:extract", "op:jina:read"]);
  assert.match(JSON.parse(res.stdout).content, /Jina intro\./);
});

for (const [provider, createDescriptor, envKey] of [
  ["you", createYouDescriptor, "YOU_API_KEY"],
  ["exa", createExaDescriptor, "EXA_API_KEY"],
  ["spider", createSpiderDescriptor, "SPIDER_API_KEY"],
  ["firecrawl", createFirecrawlDescriptor, "FIRECRAWL_API_KEY"],
  ["linkup", createLinkupDescriptor, "LINKUP_API_KEY"],
  ["tavily", createTavilyDescriptor, "TAVILY_API_KEY"],
]) {
  test(`#652 review ${provider}: interrupted body read (non-SyntaxError) keeps retry (2 attempts)`, async () => {
    let attempts = 0;
    const adapter = createDescriptor({
      transport: {
        fetch: async () => {
          attempts += 1;
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => {
              throw new TypeError("terminated");
            },
            text: async () => "",
          };
        },
      },
    }).create({ env: { [envKey]: `synthetic-${provider}` } });
    await assert.rejects(
      () =>
        executeProviderOperation("reader-fetch", () => adapter.reader.fetch.invoke({ url: PAGE }), {
          sleep: async () => {},
          random: () => 0,
        }),
      (err) => err.code === "API_ERROR" && err.statusCode === 500,
    );
    assert.equal(attempts, 2);
  });
}
