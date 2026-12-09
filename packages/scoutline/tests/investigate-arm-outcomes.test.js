/**
 * GitHub #354 — dropped search-arm outcomes survive into stdout and the
 * saved EvidencePack (`coverage.arms`).
 *
 * Every row drives the compiled `main()` dispatcher with synthetic
 * providers (`hermeticMainDeps` — `env: {}` is NOT isolation). The healthy
 * control and the dropped-arm case surface the SAME merged URL, so their
 * sources, verdict and coverage counts are identical; only `coverage.arms`
 * (and the stderr notice) tell them apart.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";

import { main } from "../dist/index.js";
import { investigate } from "../dist/commands/investigate.js";
import { decodeInvestigationPack } from "../dist/capabilities/investigation.js";
import {
  ApiError,
  AuthError,
  ConfigurationError,
  FileError,
  NetworkError,
  QuotaError,
  ScoutlineError,
  TimeoutError,
  UnsupportedCapabilityError,
  UnsupportedOptionError,
  ValidationError,
  ZaiError,
} from "../dist/lib/errors.js";
import { createFakeReaderDescriptor, createFakeSearchDescriptor } from "./helpers/fake-adapter.js";
import { hermeticMainDeps } from "./helpers/hermetic-main.js";
import { withTempDir } from "./helpers/temp-dir.js";

const CLAIM = "Alpha reactors process data.";
const URL_S1 = "https://e/s1";
const ROW = [{ title: "s1 page", url: URL_S1, summary: "s1" }];
const PAGE = {
  schemaVersion: 1,
  url: URL_S1,
  finalUrl: URL_S1,
  title: "Page s1",
  content: "Alpha reactors process data cleanly. Filler without terms.",
  contentFormat: "markdown",
};
const INVESTIGATE = ["investigate", CLAIM, "--verify", "--save", "--no-cache", "--no-journal"];
const fanout = (ids) => ["--provider", ids.join(","), ...INVESTIGATE];
const OK = { search: { result: ROW } };
const DROPPED = { search: { error: new ApiError("exa exploded", 500) } };
const ok = (provider, results = 1) => ({ provider, status: "ok", results });
const dropped = (provider, reason) => ({ provider, status: "dropped", reason });
const withFailures = (t, tavily, thrown) => {
  const arms = { tavily };
  for (const [id, error] of Object.entries(thrown)) arms[id] = { search: { error } };
  return dispatch(t, { arms, argv: fanout(Object.keys(arms)) });
};

/**
 * One dispatcher run: one synthetic search arm per `arms` entry, plus a zai
 * reader serving `page` (omitted for the readerless `search` rows). Returns
 * the exit status, stderr, the stdout pack and the saved masters — the
 * delivered pack, and the untrimmed compaction artifact when `--max-chars`
 * fired (both are `kind: "save"` entries; the artifact is the one named by
 * `compaction.ref`).
 */
async function dispatch(t, { arms, argv, page = PAGE, configFanout = false, routing }) {
  return withTempDir(t, async (dir) => {
    const stdout = [];
    const stderr = [];
    const descriptors = Object.entries(arms).map(([id, search]) =>
      createFakeSearchDescriptor({ id, capabilityOptions: search }).descriptor,
    );
    if (page !== undefined) {
      descriptors.push(createFakeReaderDescriptor({ id: "zai", capabilityOptions: { fetch: { result: page } } }).descriptor);
    }
    const status = await main(
      argv,
      hermeticMainDeps({
        invocation: {
          stdoutIsTTY: false,
          stdinIsTTY: false,
          environmentOutputMode: "data",
          readStdin: async () => "",
          writeStdout: (value) => stdout.push(value),
          writeStderr: (value) => stderr.push(value),
          runQuietly: async (operation) => operation(),
          setExitCode: () => {},
        },
        env: { SCOUTLINE_ARTIFACTS_DIR: dir },
        providerDescriptors: descriptors,
        configFanout,
        ...(routing !== undefined ? { routing } : {}),
        now: () => 1_700_000_000_000,
      }),
    );
    const log = path.join(dir, "index.json");
    const entries = fs.existsSync(log)
      ? JSON.parse(fs.readFileSync(log, "utf8")).entries.filter((e) => e.kind === "save" && e.command === "investigate")
      : [];
    const pack = stdout.length === 0 ? undefined : JSON.parse(stdout[0]);
    const untrimmed = entries.find((e) => e.requestId === pack?.compaction?.ref);
    const saved = entries.find((e) => e !== untrimmed);
    const read = (entry) => fs.readFileSync(path.join(dir, entry.masterPath), "utf8");
    return {
      status,
      text: stdout.join(""),
      stderr,
      pack,
      saved: saved === undefined ? undefined : read(saved),
      untrimmed: untrimmed === undefined ? undefined : read(untrimmed),
    };
  });
}

/** Coverage without the #354 field — the part that must not change. */
function baseCoverage(pack) {
  const { arms, ...rest } = pack.coverage;
  return rest;
}

describe("investigate: coverage.arms — per-arm search outcomes (#354)", () => {
  it("healthy control: both arms ok when they surface the same URL; stdout, saved pack and decoder agree", async (t) => {
    const run = await dispatch(t, { arms: { tavily: OK, exa: OK }, argv: fanout(["tavily", "exa"]) });
    assert.strictEqual(run.status, 0, run.stderr.join("\n"));
    assert.deepStrictEqual(run.pack.coverage.arms, [ok("tavily"), ok("exa")]);
    assert.deepStrictEqual(JSON.parse(run.saved).result, run.pack, "the saved pack carries the arms");
    assert.deepStrictEqual(decodeInvestigationPack(run.pack), run.pack);
    assert.ok(run.stderr.every((line) => !line.includes("dropped")), `no drop notice: ${run.stderr}`);
  });

  it("dropped arm: exit 0 and identical evidence, but the pack names the dropped arm with a closed reason", async (t) => {
    const healthy = await dispatch(t, { arms: { tavily: OK, exa: OK }, argv: fanout(["tavily", "exa"]) });
    const degraded = await dispatch(t, { arms: { tavily: OK, exa: DROPPED }, argv: fanout(["tavily", "exa"]) });

    // Partial success is unchanged: same verdict, same sources, same coverage counts.
    assert.strictEqual(degraded.status, 0, degraded.stderr.join("\n"));
    assert.strictEqual(degraded.pack.verify.claims[0].verdict, "corroborated");
    assert.deepStrictEqual(degraded.pack.verify, healthy.pack.verify);
    assert.deepStrictEqual(degraded.pack.sources, healthy.pack.sources);
    assert.deepStrictEqual(baseCoverage(degraded.pack), {
      subQueries: 1,
      armsUsed: 2,
      sourcesConsidered: 1,
      sourcesRead: 1,
      cacheHits: 0,
      unread: [],
    });
    assert.deepStrictEqual(baseCoverage(degraded.pack), baseCoverage(healthy.pack));
    assert.ok(degraded.stderr.includes("arm exa dropped: API_ERROR: exa exploded"), `notice preserved: ${degraded.stderr}`);

    // The one structured difference, in stdout and in the saved pack.
    assert.deepStrictEqual(degraded.pack.coverage.arms, [ok("tavily"), dropped("exa", "API_ERROR")]);
    assert.deepStrictEqual(JSON.parse(degraded.saved).result, degraded.pack);
    assert.deepStrictEqual(JSON.parse(degraded.saved).result.sources, JSON.parse(healthy.saved).result.sources);
  });

  it("results is the arm's row count BEFORE fusion, across its sub-queries; 0 is a successful empty arm", async (t) => {
    const byQuery = (alpha, beta) => ({ search: { result: (request) => (request.query === "alpha" ? alpha : beta) } });
    const run = await dispatch(t, {
      arms: { tavily: byQuery(ROW, ROW), exa: byQuery(ROW, []), brave: byQuery([], []) },
      argv: ["--provider", "tavily,exa,brave", "investigate", "alpha | beta", "--save", "--no-cache", "--no-journal"],
    });
    assert.strictEqual(run.status, 0, run.stderr.join("\n"));
    assert.strictEqual(run.pack.coverage.sourcesConsidered, 1, "every row is the same URL, fused into one source");
    assert.deepStrictEqual(run.pack.coverage.arms, [ok("tavily", 2), ok("exa", 1), ok("brave", 0)]);
  });

  it("a dropped arm's reason is its typed failure's public code — one row per planned arm, in plan order", async (t) => {
    const thrown = {
      API_ERROR: new ApiError("boom", 500),
      AUTH_ERROR: new AuthError("bad key"),
      QUOTA_ERROR: new QuotaError(),
      TIMEOUT_ERROR: new TimeoutError(10),
      NETWORK_ERROR: new NetworkError("offline"),
      VALIDATION_ERROR: new ValidationError("bad query"),
      UNSUPPORTED_OPTION: new UnsupportedOptionError("bocha", "search", "topic"),
      CONFIGURATION_ERROR: new ConfigurationError("no key"),
      FILE_ERROR: new FileError("disk full"),
      UNSUPPORTED_CAPABILITY: new UnsupportedCapabilityError("kagi", "search"),
    };
    const providers = ["exa", "brave", "firecrawl", "parallel", "jina", "linkup", "bocha", "perplexity", "spider", "kagi"];
    const run = await withFailures(t, OK, Object.fromEntries(providers.map((id, i) => [id, Object.values(thrown)[i]])));
    assert.strictEqual(run.status, 0, run.stderr.join("\n"));
    assert.deepStrictEqual(run.pack.coverage.arms, [
      ok("tavily"),
      ...providers.map((id, i) => dropped(id, Object.keys(thrown)[i])),
    ]);
    assert.strictEqual(run.pack.coverage.armsUsed, 11, "armsUsed stays the planned count");
  });

  it("arbitrary error codes and prose never become a reason — only a sanctioned code can", async (t) => {
    const run = await withFailures(t, OK, {
      exa: new ZaiError("legacy prose sk-synthetic-legacy", "ECONNRESET", 500),
      brave: new ScoutlineError("store prose sk-synthetic-store", "STORE_CAPACITY"),
      firecrawl: Object.assign(new Error("plain error wearing a code"), { code: "QUOTA_ERROR" }),
      parallel: () => "not even an Error: sk-synthetic-string",
      jina: new ZaiError("rate prose sk-synthetic-rate", "QUOTA_ERROR", 429),
    });
    assert.strictEqual(run.status, 0, run.stderr.join("\n"));
    assert.deepStrictEqual(run.pack.coverage.arms, [
      ok("tavily"),
      dropped("exa", "UNKNOWN_ERROR"),
      dropped("brave", "UNKNOWN_ERROR"),
      dropped("firecrawl", "UNKNOWN_ERROR"),
      dropped("parallel", "UNKNOWN_ERROR"),
      dropped("jina", "QUOTA_ERROR"),
    ]);
    for (const leak of ["ECONNRESET", "STORE_CAPACITY", "sk-synthetic", "prose", "plain error", "not even an Error"]) {
      assert.ok(!run.text.includes(leak) && !run.saved.includes(leak), `"${leak}" never reaches the pack`);
    }
  });

  it("the reason is the very code the closed check admitted — an error's code is read exactly once", async () => {
    // No retries and no CommandContext: neither the retry classifier nor an arm
    // notice reads `code`, so the classifier under test is its only reader.
    let reads = 0;
    const fickle = new ApiError("code changes between reads", 500);
    Object.defineProperty(fickle, "code", { get: () => (reads++ === 0 ? "API_ERROR" : "ECONNRESET") });
    const result = await investigate(CLAIM, { provider: "tavily,exa", verify: true, noCache: true }, {
      descriptors: [
        createFakeSearchDescriptor({ id: "tavily", capabilityOptions: OK }).descriptor,
        createFakeSearchDescriptor({ id: "exa", capabilityOptions: { search: { error: fickle } } }).descriptor,
      ],
      env: {},
      configFanout: false,
      cache: { async get() { return null; }, async set() {} },
      sleep: async () => {},
      random: () => 0.5,
      retryPolicy: { maxRetries: 0, baseDelayMs: 0, maxDelayMs: 0, jitterMs: 0 },
      loadContextText: async () => { throw new Error("verify mode never plans"); },
      readerCapabilityFor: () => undefined,
    });
    assert.deepStrictEqual(result.data.coverage.arms, [ok("tavily"), dropped("exa", "API_ERROR")]);
    assert.strictEqual(reads, 1);
  });

  it("a single-arm pack carries no arms and still decodes — packs saved before #354 stay readable", async (t) => {
    const run = await dispatch(t, { arms: { tavily: OK }, argv: fanout(["tavily"]) });
    assert.strictEqual(run.status, 0, run.stderr.join("\n"));
    assert.strictEqual(run.pack.coverage.armsUsed, 1);
    assert.strictEqual(Object.hasOwn(run.pack.coverage, "arms"), false);
    assert.deepStrictEqual(decodeInvestigationPack(run.pack), run.pack);
  });

  it("a fan-out that resolved to ONE arm is a single-arm pack too: --provider all, standing fan-out and a one-provider routing list emit no arms", async (t) => {
    const pinned = await dispatch(t, { arms: { tavily: OK }, argv: fanout(["tavily"]) });
    const expanded = await dispatch(t, { arms: { tavily: OK }, argv: ["--provider", "all", ...INVESTIGATE] });
    const standing = await dispatch(t, { arms: { tavily: OK }, argv: INVESTIGATE, configFanout: true });
    // Two providers configured: the one-arm plan comes from the routing list, not from the configured set.
    const routed = await dispatch(t, { arms: { tavily: OK, exa: OK }, argv: INVESTIGATE, configFanout: true, routing: { search: ["tavily"] } });
    for (const [name, run] of [["--provider all", expanded], ["config fanout", standing], ["routing list", routed]]) {
      assert.strictEqual(run.status, 0, `${name}: ${run.stderr.join("\n")}`);
      // Fan-out MODE with one arm — a different path from the single pin.
      assert.ok(run.stderr.includes("fanned out to 1 providers (tavily) → 1 unique of 1 results"), `${name}: took the fan-out path`);
      assert.strictEqual(Object.hasOwn(run.pack.coverage, "arms"), false, `${name}: no arms key`);
      assert.strictEqual(run.pack.coverage.armsUsed, 1);
      assert.deepStrictEqual(run.pack, pinned.pack, `${name}: printed pack equals the single pin`);
      assert.deepStrictEqual(JSON.parse(run.saved).result, pinned.pack, `${name}: saved pack equals it too`);
    }
  });

  it("every arm dropped still fails the run: typed exit, no pack, no artifact", async (t) => {
    const run = await dispatch(t, { arms: { tavily: DROPPED, exa: DROPPED }, argv: fanout(["tavily", "exa"]) });
    assert.strictEqual(run.status, 1);
    assert.strictEqual(run.pack, undefined);
    assert.strictEqual(run.saved, undefined);
  });

  it("standalone search is unchanged: merged rows and notices only, never arms", async (t) => {
    const search = ["--provider", "tavily,exa", "search", CLAIM, "--no-cache", "--no-journal"];
    const healthy = await dispatch(t, { arms: { tavily: OK, exa: OK }, argv: search, page: undefined });
    const degraded = await dispatch(t, { arms: { tavily: OK, exa: DROPPED }, argv: search, page: undefined });
    const row = (occurrences, mergedFrom, fusionScore) => ({ rank: 1, title: "s1 page", url: URL_S1, summary: "s1", occurrences, mergedFrom, fusionScore });
    assert.strictEqual(healthy.status, 0, healthy.stderr.join("\n"));
    assert.deepStrictEqual(healthy.pack, [row(2, ["tavily", "exa"], "0.033")]);
    assert.deepStrictEqual(healthy.stderr, ["fanned out to 2 providers (tavily, exa) → 1 unique of 2 results"]);
    assert.strictEqual(degraded.status, 0, degraded.stderr.join("\n"));
    assert.deepStrictEqual(degraded.pack, [row(1, ["tavily"], "0.016")]);
    assert.deepStrictEqual(degraded.stderr, [
      "arm exa dropped: API_ERROR: exa exploded",
      "fanned out to 2 providers (tavily, exa) → 1 unique of 1 results",
    ]);
  });

  it("--max-chars: the budget still holds and coverage.arms survives in the compacted pack and the untrimmed artifact", async (t) => {
    const LONG = Array.from({ length: 8 }, (_, i) => `alpha evidence sentence ${i} ${"detail ".repeat(12)}`).join(" ");
    for (const budget of [1200, 900]) {
      const run = await dispatch(t, {
        arms: { tavily: OK, exa: DROPPED },
        argv: [...fanout(["tavily", "exa"]), "--max-chars", String(budget)],
        page: { ...PAGE, content: LONG },
      });
      const pack = run.pack;
      assert.strictEqual(run.status, 0, `${budget}: ${run.stderr.join("\n")}`);
      assert.strictEqual(pack.compaction.budget, budget, `${budget}: the budget fired`);
      assert.ok(JSON.stringify(pack).length <= budget, `${budget}: compacted pack fits (${JSON.stringify(pack).length})`);
      // LONG's passages share only the term "alpha" with the claim — hint
      // pointers, so the claim is unresolved (#566) at every budget level.
      assert.strictEqual(pack.verify.claims[0].verdict, "unresolved", `${budget}: the verdict survives every level`);
      assert.deepStrictEqual(pack.coverage.arms, [ok("tavily"), dropped("exa", "API_ERROR")], `${budget}: arms kept`);
      assert.deepStrictEqual(JSON.parse(run.saved).result, pack, `${budget}: the saved pack equals stdout`);
      assert.deepStrictEqual(JSON.parse(run.untrimmed).result.coverage.arms, pack.coverage.arms, `${budget}: arms untrimmed`);
      assert.notStrictEqual(decodeInvestigationPack(pack), null, `${budget}: the compacted pack still decodes`);
    }
  });
});

describe("decodeInvestigationPack — coverage.arms (additive, schemaVersion 1)", () => {
  it("fails closed on a malformed arms value or row; a valid row round-trips", async (t) => {
    const { pack } = await dispatch(t, { arms: { tavily: OK, exa: OK }, argv: fanout(["tavily", "exa"]) });
    // `armsUsed` follows the list unless a case says otherwise, so a bad ROW is
    // rejected by its own shape — never by the one-row-per-arm cross-check.
    const withArms = (arms, armsUsed = (Array.isArray(arms) ? arms.length : pack.coverage.armsUsed)) =>
      ({ ...pack, coverage: { ...pack.coverage, armsUsed, arms } });
    const bad = [
      "tavily,exa",
      null,
      [{}],
      [{ provider: "exa" }],
      [{ ...ok("tavily"), provider: "" }],
      [{ ...ok("tavily"), status: "maybe" }],
      [{ provider: "exa", status: "ok" }],
      [{ ...ok("tavily"), results: "1" }],
      [{ ...ok("tavily"), results: -1 }],
      [{ ...ok("tavily"), results: 1.5 }],
      [{ provider: "exa", status: "dropped" }],
      [{ ...dropped("exa", "API_ERROR"), reason: "ECONNRESET" }],
      [{ ...dropped("exa", "API_ERROR"), reason: "upstream rejected credential sk-synthetic" }],
    ];
    for (const arms of bad) {
      assert.strictEqual(decodeInvestigationPack(withArms(arms)), null, JSON.stringify(arms));
    }
    // One row per planned arm: a list that disagrees with armsUsed is malformed.
    assert.strictEqual(decodeInvestigationPack(withArms([ok("tavily")], 2)), null, "short list");
    assert.strictEqual(decodeInvestigationPack(withArms([ok("tavily"), ok("exa"), ok("brave")], 2)), null, "long list");
    const valid = [ok("tavily", 0), dropped("exa", "API_ERROR")];
    assert.deepStrictEqual(decodeInvestigationPack(withArms(valid)).coverage.arms, valid);
  });
});
