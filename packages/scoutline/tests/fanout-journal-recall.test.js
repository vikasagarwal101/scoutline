import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  appendJournalEntry,
  appendJournalEntryMaybeRepeat,
  buildJournalEntry,
  buildJournalRepeatMarker,
} from "../dist/lib/journal.js";

const cli = fileURLToPath(new URL("../bin/scoutline.js", import.meta.url));
const query = "synthetic journal recall";

const emptyScienceSuppliers = {
  arxiv: "https://export.arxiv.org/api/query",
  pubmed: "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi",
  europepmc: "https://www.ebi.ac.uk/europepmc/webservices/rest/search",
};

const fixtures = {
  [emptyScienceSuppliers.pubmed]: { esearchresult: { count: "0", idlist: [] } },
  [emptyScienceSuppliers.europepmc]: { resultList: { result: [] } },
  "https://api.tavily.com/search": {
    results: [{ title: "Tavily fixture", url: "https://example.test/tavily", content: "Tavily result", score: 1 }],
  },
  "https://api.parallel.ai/v1/search": {
    results: [{ title: "Parallel fixture", url: "https://example.test/parallel", excerpts: ["Parallel result"] }],
  },
  "https://api.openalex.org/works": {
    results: [{
      id: "https://openalex.org/W123",
      doi: "https://doi.org/10.5555/openalex-fixture",
      title: "OpenAlex fixture",
      primary_location: { landing_page_url: "https://example.test/openalex" },
    }],
  },
  "https://api.crossref.org/works": {
    message: { items: [{
      DOI: "10.5555/crossref-fixture",
      title: ["Crossref fixture"],
      URL: "https://example.test/crossref",
    }] },
  },
};

for (const { command, first, second, fanout, firstEndpoint, secondEndpoint, credentials, emptySuppliers = {} } of [
  {
    command: ["search"],
    first: "tavily",
    second: "parallel",
    fanout: "parallel,tavily",
    firstEndpoint: "https://api.tavily.com/search",
    secondEndpoint: "https://api.parallel.ai/v1/search",
    credentials: { TAVILY_API_KEY: "synthetic-tavily-key", PARALLEL_API_KEY: "synthetic-parallel-key" },
  },
  {
    command: ["science", "search"],
    first: "openalex",
    second: "crossref",
    fanout: "all",
    emptySuppliers: emptyScienceSuppliers,
    firstEndpoint: "https://api.openalex.org/works",
    secondEndpoint: "https://api.crossref.org/works",
    credentials: {},
  },
]) {
  test(`${command.join(" ")} journals the merged warm result for offline recall`, (t) => {
    const dir = mkdtempSync(join(tmpdir(), "scoutline-fanout-recall-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const preload = join(dir, "fetch.mjs");
    const trace = join(dir, "trace");
    const quotaEndpoint = "https://api.tavily.com/usage";
    const refreshedTitle = "Refreshed fixture result";
    let refreshed = false;
    writeFileSync(preload, `
      import { appendFileSync } from "node:fs";
      const fixtures = ${JSON.stringify(fixtures)};
      globalThis.fetch = async (input) => {
        const url = new URL(input instanceof Request ? input.url : input);
        const endpoint = url.origin + url.pathname;
        appendFileSync(${JSON.stringify(trace)}, endpoint + "\\n");
        if (endpoint === ${JSON.stringify(quotaEndpoint)}) return Response.json({});
        if (!process.env.FIXTURE_OFFLINE && endpoint === ${JSON.stringify(emptyScienceSuppliers.arxiv)}) {
          return new Response('<feed xmlns="http://www.w3.org/2005/Atom"></feed>');
        }
        if (process.env.FIXTURE_OFFLINE || !Object.hasOwn(fixtures, endpoint)) {
          throw new Error("Unexpected transport: " + endpoint);
        }
        const payload = fixtures[endpoint];
        if (process.env.FIXTURE_REFRESH && endpoint === ${JSON.stringify(firstEndpoint)}) {
          payload.results[0].title = ${JSON.stringify(refreshedTitle)};
        }
        return Response.json(payload);
      };
    `);
    const artifacts = join(dir, "artifacts");
    const run = (args, { offline = false } = {}) => {
      writeFileSync(trace, "");
      const stdout = execFileSync(process.execPath, ["--import", preload, cli, ...args, "--json"], {
        encoding: "utf8",
        env: {
          HOME: dir,
          TMPDIR: dir,
          SCOUTLINE_CONFIG_DIR: join(dir, "config"),
          SCOUTLINE_CACHE_DIR: join(dir, "cache"),
          SCOUTLINE_ARTIFACTS_DIR: artifacts,
          ...(refreshed ? { FIXTURE_REFRESH: "1" } : {}),
          ...(offline ? { FIXTURE_OFFLINE: "1" } : credentials),
        },
      });
      const requests = readFileSync(trace, "utf8").split("\n").filter(Boolean);
      return { data: JSON.parse(stdout), requests };
    };
    const search = (provider, ...flags) => run([...command, query, "--provider", provider, ...flags]);
    const entries = () => JSON.parse(readFileSync(join(artifacts, "index.json"), "utf8")).entries;
    const searchRequests = ({ requests }) => requests.filter((url) => url !== quotaEndpoint);

    const pinned = search(first);
    assert.deepEqual(searchRequests(pinned), [firstEndpoint]);
    assert.equal(pinned.data.length, 1);
    const [pinnedEntry] = entries();

    const pinnedRepeat = search(first);
    assert.deepEqual(searchRequests(pinnedRepeat), []);
    assert.deepEqual(pinnedRepeat.data, pinned.data);
    assert.equal(entries()[1].repeatOf, pinnedEntry.requestId);

    const seeded = search(second, "--no-journal");
    assert.deepEqual(searchRequests(seeded), [secondEndpoint]);
    assert.equal(seeded.data.length, 1);
    assert.equal(entries().length, 2);

    for (const [supplier, endpoint] of Object.entries(emptySuppliers)) {
      const empty = search(supplier, "--no-journal");
      assert.deepEqual(searchRequests(empty), [endpoint]);
      assert.deepEqual(empty.data, []);
    }
    const warm = search(fanout);
    assert.deepEqual(searchRequests(warm), []);
    assert.deepEqual(warm.data.map(({ title }) => title).sort(), [
      pinned.data[0].title, seeded.data[0].title,
    ].sort());

    const expected = warm.data.map(({ url, title, identifiers }) => ({
      url, title, ...(identifiers ? { identifiers } : {}),
    }));
    const recalled = run(["history", "recall", query], { offline: true });
    assert.deepEqual(recalled.requests, []);
    assert.deepEqual(recalled.data.results.map(({ results }) => results), [expected, pinnedEntry.skeleton.results]);

    const journal = entries();
    assert.equal(journal.length, 3);
    const mergedEntry = journal[2];
    assert.equal(mergedEntry.provider.mode, "fanout");
    assert.deepEqual(new Set(mergedEntry.provider.arms), new Set([first, second, ...Object.keys(emptySuppliers)]));
    assert.deepEqual(mergedEntry.skeleton.results, expected);
    assert.equal(recalled.data.results[0].requestId, mergedEntry.requestId);
    assert.equal(recalled.data.results[1].lastAsked, journal[1].timestamp);

    const repeat = search(fanout);
    assert.deepEqual(searchRequests(repeat), []);
    assert.deepEqual(repeat.data, warm.data);
    const afterRepeat = entries();
    assert.equal(afterRepeat.length, 4);
    assert.equal(afterRepeat[3].repeatOf, mergedEntry.requestId);
    assert.equal(afterRepeat[3].skeleton, undefined);

    const pinnedAfterFanout = search(first);
    assert.deepEqual(searchRequests(pinnedAfterFanout), []);
    assert.deepEqual(pinnedAfterFanout.data, pinned.data);
    const afterPinned = entries();
    assert.equal(afterPinned.length, 5);
    assert.equal(afterPinned[4].repeatOf, pinnedEntry.requestId);
    const recalledAfterPinned = run(["history", "recall", query], { offline: true });
    assert.deepEqual(recalledAfterPinned.requests, []);
    const byId = new Map(recalledAfterPinned.data.results.map((row) => [row.requestId, row]));
    assert.equal(byId.get(mergedEntry.requestId)?.lastAsked, afterRepeat[3].timestamp);
    assert.deepEqual(byId.get(mergedEntry.requestId)?.results, expected);
    assert.equal(byId.get(pinnedEntry.requestId)?.lastAsked, afterPinned[4].timestamp);
    assert.deepEqual(byId.get(pinnedEntry.requestId)?.results, pinnedEntry.skeleton.results);

    // Refill the same supplier cache keys without updating journal history.
    run(["cache", "clear"], { offline: true });
    refreshed = true;
    const refill = search(fanout, "--no-journal");
    assert.deepEqual(searchRequests(refill).sort(), [
      firstEndpoint, secondEndpoint, ...Object.values(emptySuppliers),
    ].sort());
    assert.equal(entries().length, afterPinned.length);
    const warmRefreshed = search(fanout);
    assert.deepEqual(searchRequests(warmRefreshed), []);
    assert.deepEqual(warmRefreshed.data, refill.data);
    assert.ok(warmRefreshed.data.some((row) => row.title === refreshedTitle));
    const refreshedMergedEntry = entries().at(-1);
    assert.equal(refreshedMergedEntry.provider.mode, "fanout");
    assert.ok(refreshedMergedEntry.requestId);
    assert.equal(refreshedMergedEntry.cacheKey, pinnedEntry.cacheKey);

    const pinnedRefreshed = search(first);
    assert.deepEqual(searchRequests(pinnedRefreshed), []);
    assert.equal(pinnedRefreshed.data[0].title, refreshedTitle);
    const recalledRefreshed = run(["history", "recall", query], { offline: true });
    assert.deepEqual(recalledRefreshed.requests, []);
    const refreshedRows = new Map(recalledRefreshed.data.results.map((row) => [row.requestId, row]));
    const refreshedSingleRows = recalledRefreshed.data.results.filter((row) =>
      row.results.length === 1 && row.results[0].title === refreshedTitle,
    );
    assert.deepEqual({
      oldLastAsked: refreshedRows.get(pinnedEntry.requestId)?.lastAsked,
      mergedLastAsked: refreshedRows.get(refreshedMergedEntry.requestId)?.lastAsked,
      refreshedSingleCount: refreshedSingleRows.length,
    }, {
      oldLastAsked: afterPinned[4].timestamp,
      mergedLastAsked: refreshedMergedEntry.timestamp,
      refreshedSingleCount: 1,
    });
    const refreshedPinnedEntry = entries().at(-1);
    assert.equal(refreshedPinnedEntry.requestId, refreshedSingleRows[0].requestId);
    assert.equal(refreshedPinnedEntry.cacheKey, pinnedEntry.cacheKey);
    assert.equal(refreshedSingleRows[0].lastAsked, refreshedPinnedEntry.timestamp);
    const { url, title, identifiers } = pinnedRefreshed.data[0];
    assert.deepEqual(refreshedSingleRows[0].results, [{ url, title, ...(identifiers ? { identifiers } : {}) }]);

    const refreshedRepeat = search(first);
    assert.deepEqual(searchRequests(refreshedRepeat), []);
    assert.deepEqual(refreshedRepeat.data, pinnedRefreshed.data);
    assert.equal(entries().at(-1).repeatOf, refreshedPinnedEntry.requestId);
  });
}

const openalex = { mode: "single", effective: "openalex" };
const openalexCrossref = { mode: "fanout", arms: ["openalex", "crossref"] };
const results = [
  { title: "First paper", url: "https://example.test/first" },
  { title: "Second paper", url: "https://example.test/second" },
];

for (const { label, priorProvider, priorResults, priorIdentity, currentProvider = openalexCrossref, repeats } of [
  {
    label: "legacy incomplete skeleton",
    priorProvider: { mode: "fanout", arms: ["openalex", "crossref"] },
    priorResults: [{ title: "First paper", url: "https://example.test/first" }],
    repeats: false,
  },
  {
    label: "different supplier set",
    priorProvider: { mode: "fanout", arms: ["openalex", "pubmed"] },
    repeats: false,
  },
  {
    label: "single-provider target with the same skeleton",
    priorProvider: { mode: "single", effective: "openalex" },
    repeats: false,
  },
  {
    label: "different capability",
    priorIdentity: { capability: "search" },
    priorProvider: { mode: "fanout", arms: ["openalex", "crossref"] },
    repeats: false,
  },
  {
    label: "different query",
    priorIdentity: { query: "different original search" },
    priorProvider: { mode: "fanout", arms: ["openalex", "crossref"] },
    repeats: false,
  },
  {
    label: "same suppliers in a different order",
    priorProvider: { mode: "fanout", arms: ["crossref", "openalex"] },
    repeats: true,
  },
  {
    label: "pinned search with only a merged entry",
    priorProvider: openalexCrossref,
    currentProvider: openalex,
    repeats: false,
  },
  {
    label: "pinned search with a same-key entry from another supplier",
    priorProvider: { mode: "single", effective: "crossref" },
    currentProvider: openalex,
    repeats: false,
  },
  {
    label: "pinned search with a same-key entry for another capability",
    priorProvider: openalex,
    priorIdentity: { capability: "search" },
    currentProvider: openalex,
    repeats: false,
  },
  {
    label: "same fan-out routing with reversed result order",
    priorProvider: openalexCrossref,
    priorResults: results.toReversed(),
    repeats: false,
  },
  {
    label: "pinned search with a same-key entry for another recorded query",
    priorProvider: openalex,
    priorIdentity: { query: "different original search" },
    currentProvider: openalex,
    repeats: false,
  },
  {
    label: "pinned search with a legacy entry lacking cache provenance",
    priorProvider: openalex,
    currentProvider: { ...openalex, servedFrom: "cache" },
    repeats: true,
  },
]) {
  test(`journal repeat selection with ${label}`, async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "scoutline-fanout-target-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const shared = { capability: "science", query, cacheKey: "shared-first-arm-key" };
    const prior = buildJournalEntry({
      ...shared,
      ...priorIdentity,
      provider: priorProvider,
      skeleton: { results: priorResults ?? results },
      now: () => 1800000000000,
    });
    const current = buildJournalEntry({
      ...shared,
      provider: currentProvider,
      skeleton: { results },
      now: () => 1800000001000,
    });
    await appendJournalEntry(dir, prior);
    await appendJournalEntryMaybeRepeat(dir, current, (repeatOf) =>
      buildJournalRepeatMarker({
        capability: current.capability,
        provider: current.provider,
        repeatOf,
        now: () => current.timestamp,
      }),
    );
    const log = JSON.parse(readFileSync(join(dir, "index.json"), "utf8"));
    assert.equal(log.entries.length, 2);
    if (repeats) {
      assert.equal(log.entries[1].repeatOf, prior.requestId);
      assert.equal(log.entries[1].skeleton, undefined);
    } else {
      assert.deepEqual(log.entries[1], current);
    }
  });
}
