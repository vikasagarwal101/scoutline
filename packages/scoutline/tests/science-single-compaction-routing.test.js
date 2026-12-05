/**
 * Single-provider science compaction attribution (#518).
 *
 * Drives the compiled CLI (`bin/scoutline.js`) through the synthetic
 * scholarly-supplier transport in `helpers/science-supplier-transport.mjs`
 * with a `--max-chars` that forces a compaction on either serving supplier,
 * then reads the run's own artifacts store. A single-provider full
 * compaction entry must name the supplier that actually served the result —
 * the routing the run's `--save` entry records — never the generic
 * `"science"` label.
 */
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { runProcess } from "./helpers/run-process.js";

const preload = new URL("./helpers/science-supplier-transport.mjs", import.meta.url).href;
const DOI = "10.1000/scoutline-518";
const GET = ["science", "get", DOI, "--max-chars", "300"];
const SEARCH = ["science", "search", "synthetic query", "--max-chars", "300"];
const PINNED_SEARCH = [...SEARCH, "--provider", "openalex"];
const NO_FALLBACK_SEARCH = [...SEARCH, "--provider", "crossref", "--no-fallback"];
const OPENALEX_DOWN = { fail: "op:openalex:search" };

/**
 * One isolated artifacts store and response cache shared by its runs.
 * `run(args, { fail })` returns the exit code, the streams, and the
 * supplier traffic of that run.
 */
async function openStore(t) {
  const dir = await mkdtemp(join(tmpdir(), "scoutline-science-single-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let runs = 0;
  return async (args, { fail = "" } = {}) => {
    const ledger = join(dir, `traffic-${runs++}.txt`);
    await writeFile(ledger, "");
    const child = await runProcess(args, {
      env: {
        NODE_OPTIONS: `--import=${preload}`,
        SCOUTLINE_ARTIFACTS_DIR: join(dir, "artifacts"),
        SCOUTLINE_CACHE_DIR: join(dir, "cache"),
        SCOUTLINE_TEST_TRAFFIC: ledger,
        SCOUTLINE_TEST_FAIL: fail,
      },
    });
    return {
      ...child,
      dir,
      traffic: (await readFile(ledger, "utf8")).trimEnd().split("\n").filter(Boolean),
    };
  };
}

/** The store's log entries so far. */
const readEntries = async (run) =>
  JSON.parse(await readFile(join(run.dir, "artifacts", "index.json"), "utf8")).entries;

/** `[args, provider]` of every save entry the store holds so far. */
const saveRouting = async (run) =>
  (await readEntries(run))
    .filter((entry) => entry.kind === "save")
    .map((entry) => [entry.args, entry.provider]);

describe("science get --max-chars names the serving supplier (#518)", () => {
  it("records the requested and effective supplier live, cache-served on a warm run, and live again under --no-cache", async (t) => {
    const run = await openStore(t);
    const live = await run(GET);
    const warm = await run(GET);
    const bypassed = await run([...GET, "--no-cache"]);
    assert.equal(live.code, 0, live.stderr);
    assert.deepStrictEqual(live.traffic, ["op:openalex:get"]);
    assert.deepStrictEqual(warm.traffic, [], "the warm run contacts no supplier");
    assert.deepStrictEqual(
      bypassed.traffic,
      ["op:openalex:get"],
      "--no-cache contacts the supplier again",
    );
    const openalex = (servedFrom) => ({
      mode: "single",
      requested: "openalex",
      effective: "openalex",
      servedFrom,
    });
    assert.deepStrictEqual(await saveRouting(bypassed), [
      [{}, openalex("live")],
      [{}, openalex("cache")],
      [{ "no-cache": true }, openalex("live")],
    ]);
  });

  it("names the rerouted supplier after an eligible fallback", async (t) => {
    const run = await (await openStore(t))(GET, { fail: "op:openalex:get" });
    assert.equal(run.code, 0, run.stderr);
    assert.deepStrictEqual(run.traffic, ["op:openalex:get", "op:crossref:get"]);
    assert.match(run.stderr, /openalex get failed \([^)]*\) — rerouting to crossref\./);
    assert.deepStrictEqual((await saveRouting(run)).map(([, provider]) => provider), [
      { mode: "single", requested: "openalex", effective: "crossref", servedFrom: "live" },
    ]);
  });

  it("keeps the requested provider's raw spelling beside the canonical supplier", async (t) => {
    const run = await (await openStore(t))([...GET, "--provider", " CrossRef "]);
    assert.equal(run.code, 0, run.stderr);
    assert.deepStrictEqual(run.traffic, ["op:crossref:get"]);
    assert.deepStrictEqual(await saveRouting(run), [
      [
        { provider: " CrossRef " },
        { mode: "single", requested: " CrossRef ", effective: "crossref", servedFrom: "live" },
      ],
    ]);
  });

  it("writes no artifact when --no-fallback fails strict", async (t) => {
    const run = await (await openStore(t))([...GET, "--no-fallback"], { fail: "op:openalex:get" });
    assert.equal(run.code, 1);
    assert.deepStrictEqual(run.traffic, ["op:openalex:get"]);
    await assert.rejects(readFile(join(run.dir, "artifacts", "index.json")));
  });

  it("records the same routing as the --save entry and keeps the journal saveRef", async (t) => {
    const run = await (await openStore(t))([...GET, "--save"]);
    assert.equal(run.code, 0, run.stderr);
    const entries = await readEntries(run);
    const [compaction, delivered] = entries.filter((entry) => entry.kind === "save");
    assert.equal(entries.length, 3, "one compaction entry, one saved artifact, one journal entry");
    assert.strictEqual(compaction.requestId, JSON.parse(run.stdout).compaction.ref);
    assert.deepStrictEqual(compaction.provider, delivered.provider);
    assert.strictEqual(
      entries.find((entry) => entry.kind === "journal").saveRef,
      delivered.requestId,
      "the journal links the delivered artifact, not the compaction master",
    );
    const master = JSON.parse(await readFile(join(run.dir, "artifacts", compaction.masterPath), "utf8"));
    assert.match(master.result.summary, /word119/, "the compaction master keeps the untrimmed envelope");
  });
});

describe("single-provider science search --max-chars names the serving supplier (#518)", () => {
  it("records the pinned supplier live and cache-served on a warm pin", async (t) => {
    const run = await openStore(t);
    const live = await run(PINNED_SEARCH);
    const warm = await run(PINNED_SEARCH);
    assert.equal(live.code, 0, live.stderr);
    assert.deepStrictEqual(live.traffic, ["op:openalex:search"]);
    assert.deepStrictEqual(warm.traffic, [], "the warm run contacts no supplier");
    const openalex = (servedFrom) => ({
      mode: "single",
      requested: "openalex",
      effective: "openalex",
      servedFrom,
    });
    assert.deepStrictEqual(await saveRouting(warm), [
      [{ provider: "openalex" }, openalex("live")],
      [{ provider: "openalex" }, openalex("cache")],
    ]);
  });

  it("names the rerouted supplier, live and then from its cache, keeping the failed pin as requested", async (t) => {
    const run = await openStore(t);
    const live = await run(PINNED_SEARCH, OPENALEX_DOWN);
    const warm = await run(PINNED_SEARCH, OPENALEX_DOWN);
    assert.equal(live.code, 0, live.stderr);
    assert.deepStrictEqual(live.traffic, [
      "op:openalex:search",
      "op:arxiv:request",
      "op:crossref:search",
    ]);
    assert.deepStrictEqual(
      warm.traffic,
      ["op:openalex:search", "op:arxiv:request"],
      "the reroute arm serves from its cache",
    );
    assert.match(warm.stderr, /openalex search failed \([^)]*\) — rerouting to crossref\./);
    assert.deepStrictEqual((await saveRouting(warm)).map(([, provider]) => provider), [
      { mode: "single", requested: "openalex", effective: "crossref", servedFrom: "live" },
      { mode: "single", requested: "openalex", effective: "crossref", servedFrom: "cache" },
    ]);
  });

  it("names the single arm while fallback is off, live and cache-served", async (t) => {
    const run = await openStore(t);
    const live = await run(NO_FALLBACK_SEARCH);
    const warm = await run(NO_FALLBACK_SEARCH);
    assert.equal(live.code, 0, live.stderr);
    assert.deepStrictEqual(live.traffic, ["op:crossref:search"]);
    assert.deepStrictEqual(warm.traffic, [], "the warm run contacts no supplier");
    assert.deepStrictEqual((await saveRouting(warm)).map(([, provider]) => provider), [
      { mode: "single", requested: "crossref", effective: "crossref", servedFrom: "live" },
      { mode: "single", requested: "crossref", effective: "crossref", servedFrom: "cache" },
    ]);
  });

  it("writes no artifact when --no-fallback fails strict", async (t) => {
    const run = await (await openStore(t))(NO_FALLBACK_SEARCH, { fail: "op:crossref:search" });
    assert.equal(run.code, 1);
    assert.deepStrictEqual(run.traffic, ["op:crossref:search"]);
    await assert.rejects(readFile(join(run.dir, "artifacts", "index.json")));
  });

  it("names the one arm left by control narrowing without inventing a requested pin", async (t) => {
    const run = await (await openStore(t))([...SEARCH, "--venue", "Synthetic Venue"]);
    assert.equal(run.code, 0, run.stderr);
    assert.deepStrictEqual(run.traffic, ["op:crossref:search"]);
    assert.deepStrictEqual(await saveRouting(run), [
      [{}, { mode: "single", requested: "crossref", effective: "crossref", servedFrom: "live" }],
    ]);
  });

  it("keeps fanout for a fan-out that one supplier survives", async (t) => {
    const run = await (await openStore(t))([...SEARCH, "--provider", "all"], OPENALEX_DOWN);
    assert.equal(run.code, 0, run.stderr);
    // Each arm awaits its own cache lookup, so request arrival order can vary.
    assert.deepStrictEqual(run.traffic.toSorted(), [
      "op:arxiv:request",
      "op:crossref:search",
      "op:europepmc:request",
      "op:openalex:search",
      "op:pubmed:request",
    ]);
    assert.deepStrictEqual(await saveRouting(run), [
      [{ provider: "all" }, { mode: "fanout", requested: "all", arms: ["crossref"] }],
    ]);
  });
});
