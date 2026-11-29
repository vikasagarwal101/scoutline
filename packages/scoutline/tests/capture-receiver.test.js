/**
 * Regression for #357 — capture wrappers keep the provider method's
 * receiver.
 *
 * Default journaling, `--save`, and the batch runner's per-operation
 * capture all wrap a provider operation's `invoke()`. The wrapper called
 * the extracted method without its receiver, so every adapter whose
 * `invoke` reaches a sibling through `this` (`this.validate(request)`)
 * failed with UNKNOWN_ERROR before its request left the machine.
 *
 * Each row spawns the built `bin/scoutline.js` with the synthetic
 * transport in `helpers/capture-receiver-transport.mjs`, a throwaway HOME
 * and its own config, cache and artifact dirs, then checks three
 * independent witnesses that the intended provider served the operation:
 * its request in the traffic log, its own marker in the result, and the
 * captured identity. Traffic keeps `op:` lines apart from `quota:jina`
 * (Jina's after-command quota probe, on its search host) and from a cache
 * hit (no `op:` line).
 *
 * Parallel reads pass `--no-images`: its default image-control error is
 * a separate issue (#365) and stays out of this setup.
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

const execFileP = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const BIN = join(HERE, "..", "bin", "scoutline.js");
const TRANSPORT = join(HERE, "helpers", "capture-receiver-transport.mjs");

const SCRATCH = await mkdtemp(join(tmpdir(), "scoutline-capture-receiver-"));
after(() => rm(SCRATCH, { recursive: true, force: true }));

const QUERY = "receiver query";
const PAGE = "https://example.com/page";
const SOURCE = { title: "source title", url: "https://example.com/source" };
/** The url + title rows each command's journal skeleton keeps. */
const SKELETON_ROWS = {
  search: (provider) => [{ title: `${provider} title`, url: `https://example.com/${provider}` }],
  read: (provider) => [{ title: `${provider} page`, url: PAGE }],
  research: () => [SOURCE],
};
/** The response-cache partition each capability is cached and journaled under. */
const CACHE_NAMESPACE = {
  search: "search",
  read: "reader-reader-fetch",
  research: "research-research-fetch",
};
/** [command, provider, the requests the operation makes]. */
const CASES = [
  ["search", "parallel", ["op:parallel:search"]],
  ["search", "jina", ["op:jina:search"]],
  ["search", "bocha", ["op:bocha:search"]],
  ["search", "kagi", ["op:kagi:search"]],
  ["search", "perplexity", ["op:perplexity:search"]],
  ["read", "jina", ["op:jina:read"]],
  ["read", "parallel", ["op:parallel:read"]],
  ["research", "jina", ["op:jina:research"]],
  // Parallel research creates a task, then polls its result.
  ["research", "parallel", ["op:parallel:research", "op:parallel:research"]],
  ["research", "perplexity", ["op:perplexity:research"]],
];

/** Parallel reads pass --no-images: its default image-control error is #365, not this one. */
const noImages = ([command, provider]) => command === "read" && provider === "parallel";
const directArgv = ([command, provider]) => [
  command,
  ...(command === "read" ? [PAGE] : [QUERY]),
  "--provider",
  provider,
  ...(noImages([command, provider]) ? ["--no-images"] : []),
];
const batchManifest = ([command, provider]) => ({
  schemaVersion: 1,
  operations: [
    {
      name: "op",
      command,
      provider,
      input: command === "read" ? { url: PAGE, noImages: noImages([command, provider]) } : { query: QUERY },
    },
  ],
});

let seq = 0;
/**
 * One compiled run. `home` is a fresh dir unless given (a warm re-ask
 * reuses the priming run's) and carries its own config, cache and artifact
 * dirs. `keys` are the providers the child is configured for; `fail` is
 * the one operation label the transport answers with HTTP 401; a
 * `manifest` runs a batch instead of `argv`. Returns the run's stdout,
 * its traffic (`calls`) and its artifact-log entries.
 */
async function run(argv, { home = join(SCRATCH, `home-${seq}`), keys = [], fail, manifest } = {}) {
  const traffic = join(home, `traffic-${seq++}.log`);
  await mkdir(home, { recursive: true });
  await writeFile(traffic, "");
  if (manifest !== undefined) {
    await writeFile(join(home, "manifest.json"), JSON.stringify(manifest));
    argv = ["batch", join(home, "manifest.json")];
  }
  const { stdout, stderr, code = 0 } = await execFileP(
    process.execPath,
    ["--import", TRANSPORT, BIN, ...argv],
    {
      env: {
        PATH: process.env.PATH,
        HOME: home,
        TMPDIR: home,
        SCOUTLINE_CONFIG_DIR: join(home, "config"),
        SCOUTLINE_CACHE_DIR: join(home, "cache"),
        SCOUTLINE_ARTIFACTS_DIR: join(home, "artifacts"),
        SCOUTLINE_TEST_TRAFFIC: traffic,
        ...(fail === undefined ? {} : { SCOUTLINE_TEST_FAIL: fail }),
        ...Object.fromEntries(
          keys.map((provider) => [`${provider.toUpperCase()}_API_KEY`, `synthetic-${provider}`]),
        ),
      },
      timeout: 30_000,
    },
  ).catch((error) => error);
  assert.equal(code, 0, `child exit code (null means killed or timed out)\n${stderr}`);
  const { log, notice } = await readLog(join(home, "artifacts"));
  assert.equal(notice, undefined, "the artifact log stays readable");
  return {
    home,
    stdout,
    calls: (await readFile(traffic, "utf8")).split("\n").filter(Boolean),
    entries: log.entries,
  };
}

/** The names of the response-cache files written under the run's cache dir. */
async function cachedResponses(home) {
  const entries = await readdir(join(home, "cache"), { recursive: true, withFileTypes: true });
  return entries.filter((entry) => entry.isFile()).map((entry) => entry.name);
}

/** The operation's data-mode result carries the serving provider's own markers. */
function assertServed(command, provider, stdout) {
  const result = JSON.parse(stdout);
  if (command === "search") {
    assert.deepEqual(
      [result[0].title, result[0].url, result[0].summary],
      [`${provider} title`, `https://example.com/${provider}`, `${provider} summary`],
    );
  } else if (command === "read") {
    assert.deepEqual([result.title, result.content], [`${provider} page`, `${provider} body`]);
  } else {
    assert.deepEqual([result.sections[0].body, result.sources], [`${provider} report`, [SOURCE]]);
  }
}

/** `flags` ride the direct command; `batch` runs the operation through a one-op manifest. */
const MODES = [
  { name: "default journaling", flags: [], journal: true },
  { name: "save-only (--no-journal --save)", flags: ["--no-journal", "--save"], save: true },
  { name: "--save beside default journaling", flags: ["--save"], journal: true, save: true },
  { name: "batch per-operation capture", batch: true, journal: true },
];

for (const { name, flags = [], journal, save, batch } of MODES) {
  for (const [command, provider, opLines] of CASES) {
    const operation = [command, provider];
    test(`${name}: cold ${command} through ${provider} reaches the provider and is captured`, async () => {
      const { home, stdout, calls, entries } = batch
        ? await run([], { keys: [provider], manifest: batchManifest(operation) })
        : await run([...directArgv(operation), ...flags], { keys: [provider] });
      const op = batch ? JSON.parse(stdout).results[0] : { stdout };
      if (batch) assert.deepEqual([op.ok, op.exitCode, op.resolvedProvider], [true, 0, provider]);
      assert.deepEqual(
        calls,
        [...opLines, "stdout", ...(provider === "jina" ? ["quota:jina"] : [])],
        "the operation's requests, then the result; Jina's after-command quota probe is separate",
      );
      assertServed(command, provider, op.stdout);

      const [journalEntry] = entries.filter((entry) => entry.kind === "journal");
      const [saveEntry] = entries.filter((entry) => entry.kind === "save");
      assert.equal(entries.length, (journal ? 1 : 0) + (save ? 1 : 0), "no other entry is written");
      if (journal) {
        assert.deepEqual([journalEntry.capability, journalEntry.provider], [
          command,
          { mode: "single", effective: provider, servedFrom: "live" },
        ]);
        assert.deepEqual(journalEntry.skeleton, { results: SKELETON_ROWS[command](provider) });
        assert.ok(
          journalEntry.cacheKey.startsWith(`v2.${CACHE_NAMESPACE[command]}.${provider}.`),
          `cacheKey names the capability's cache partition: ${journalEntry.cacheKey}`,
        );
        assert.deepEqual(
          await cachedResponses(home),
          [journalEntry.cacheKey],
          "the journal's cacheKey is the response cache's file",
        );
      }
      if (save) {
        assert.deepEqual([saveEntry.command, saveEntry.provider], [
          command,
          { mode: "single", requested: provider, effective: provider, servedFrom: "live" },
        ]);
        const master = JSON.parse(
          await readFile(join(home, "artifacts", saveEntry.masterPath), "utf8"),
        );
        assert.equal(master.requestId, saveEntry.requestId);
        assertServed(command, provider, JSON.stringify(master.result));
      }
      if (journal && save) {
        assert.equal(journalEntry.saveRef, saveEntry.requestId, "the journal entry links its save");
      }
    });
  }
}

// The cache control primes the cache with `--no-journal`, outside every
// capture wrapper, so it holds with or without the fix: a hit never
// reaches invoke().
test("a cache hit sends no request and is captured as cache-served: a full entry, then a repeat, and a linked save", async () => {
  const argv = directArgv(["search", "parallel"]);
  const primed = await run([...argv, "--no-journal"], { keys: ["parallel"] });
  assert.deepEqual(primed.calls, ["op:parallel:search", "stdout"]);
  const hit = await run(argv, { home: primed.home, keys: ["parallel"] });
  assert.deepEqual(hit.calls, ["stdout"], "no operation request: the cache served");
  assert.equal(hit.stdout, primed.stdout);
  const [full] = hit.entries;
  assert.deepEqual([full.provider, full.skeleton], [
    { mode: "single", effective: "parallel", servedFrom: "cache" },
    { results: SKELETON_ROWS.search("parallel") },
  ]);
  assert.deepEqual(await cachedResponses(primed.home), [full.cacheKey], "the cacheKey is the cached response");

  const again = await run(argv, { home: primed.home, keys: ["parallel"] });
  assert.deepEqual(again.calls, ["stdout"]);
  assert.equal(again.entries.length, 2, "one repeat marker, nothing else");
  const [repeat] = again.entries.slice(1);
  assert.deepEqual([repeat.repeatOf, repeat.provider.servedFrom, repeat.skeleton, repeat.cacheKey], [
    full.requestId,
    "cache",
    undefined,
    undefined,
  ]);

  const saved = await run([...argv, "--save"], { home: primed.home, keys: ["parallel"] });
  assert.deepEqual(saved.calls, ["stdout"]);
  assert.equal(saved.entries.length, 4, "one save entry and one repeat marker");
  const [saveEntry, linkedRepeat] = saved.entries.slice(2);
  assert.deepEqual([saveEntry.kind, saveEntry.provider.servedFrom], ["save", "cache"]);
  assert.equal(linkedRepeat.saveRef, saveEntry.requestId, "the repeat marker links the warm save");
});

test("fallback: a failed pinned request is served by the next configured provider, and the journal names the server", async () => {
  const { stdout, calls, entries } = await run(directArgv(["search", "parallel"]), {
    keys: ["parallel", "jina"],
    fail: "op:parallel:search",
  });
  assert.deepEqual(calls, ["op:parallel:search", "op:jina:search", "stdout", "quota:jina"]);
  assertServed("search", "jina", stdout);
  assert.deepEqual(
    entries.map((entry) => [entry.kind, entry.provider.effective, entry.provider.servedFrom]),
    [["journal", "jina", "live"]],
    "the journal records the provider that served, not the pinned one",
  );
});
