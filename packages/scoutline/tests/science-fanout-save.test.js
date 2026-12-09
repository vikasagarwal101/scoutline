/**
 * Science search fan-out saved output and full compaction attribution (#459).
 *
 * Drives the compiled CLI (`bin/scoutline.js`) with synthetic scholarly
 * supplier HTTP responses via a `--import` preload (no live provider traffic,
 * no real credentials) and disjoint sibling HOME/TMPDIR/config/cache/artifacts
 * roots, inspecting raw saved envelopes (`<requestId>.json`) and `index.json`.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { access, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const PACKAGE_ROOT = resolve(import.meta.dirname, "..");
const CLI_PATH = join(PACKAGE_ROOT, "bin", "scoutline.js");

const PRELOAD_SOURCE = `
import { appendFileSync } from "node:fs";
const mode = process.env.SYNTH_MODE;
const responseOrder = mode === "openalex-first" ? ["openalex", "crossref"]
  : mode === "crossref-first" ? ["crossref", "openalex"]
  : undefined;
const pendingResponses = new Map();
let entryDeadline;
let entryFailure;

const oaPaper = {
  id: "https://openalex.org/W459",
  doi: "https://doi.org/10.1000/oa-459",
  title: "OpenAlex Synthetic Study",
  publication_year: 2024,
  primary_location: {
    landing_page_url: "https://example.org/oa-459",
    source: { display_name: "OA Journal" },
  },
  authorships: [{ author: { display_name: "Alice Researcher" } }],
  abstract_inverted_index:
    mode === "compaction"
      ? Object.fromEntries(Array.from({ length: 120 }, (_, i) => [\`word\${i}\`, [i]]))
      : { Synthetic: [0], abstract: [1] },
};

const crPaper = {
  DOI: "10.1000/cr-459",
  title: ["Crossref Synthetic Study"],
  URL: "https://example.org/cr-459",
  issued: { "date-parts": [[2023]] },
  "container-title": ["CR Proceedings"],
  author: [{ given: "Bob", family: "Scientist" }],
  type: "journal-article",
};

function respond(supplier, body) {
  const reply = () => {
    appendFileSync(process.env.SYNTH_TRACE, supplier + "\\n");
    return Response.json(body);
  };
  if (!responseOrder) return reply();
  if (entryFailure) throw entryFailure;
  if (pendingResponses.has(supplier)) throw new Error("Duplicate synthetic request: " + supplier);

  const { promise, resolve, reject } = Promise.withResolvers();
  pendingResponses.set(supplier, {
    release() {
      try { resolve(reply()); } catch (error) { reject(error); }
    },
    reject,
  });
  if (pendingResponses.size === 1) {
    entryDeadline = setTimeout(() => {
      const missing = responseOrder.find((name) => !pendingResponses.has(name));
      entryFailure = new Error("Synthetic science supplier did not enter: " + missing);
      try {
        appendFileSync(process.env.SYNTH_TRACE, entryFailure.message + "\\n");
      } catch (error) {
        entryFailure = error;
      }
      for (const pending of pendingResponses.values()) pending.reject(entryFailure);
    }, 5000);
  } else {
    clearTimeout(entryDeadline);
    const [first, second] = responseOrder;
    // Both callers attach their response handlers before either release.
    // Separate turns let the first response settle before the second.
    setImmediate(() => {
      pendingResponses.get(first).release();
      setImmediate(() => pendingResponses.get(second).release());
    });
  }
  return promise;
}

globalThis.fetch = async (input) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  const host = new URL(url).hostname;

  if (host === "api.openalex.org") {
    if (mode === "one-survivor") {
      return new Response(JSON.stringify({ error: "excluded" }), {
        status: 400,
        headers: { "content-type": "application/json" },
      });
    }
    return respond("openalex", { results: [oaPaper] });
  }

  if (host === "api.crossref.org") {
    return respond("crossref", { message: { items: [crPaper] } });
  }

  if (host === "export.arxiv.org" || host === "eutils.ncbi.nlm.nih.gov" || host === "www.ebi.ac.uk") {
    return new Response("synthetic non-participant", { status: 400 });
  }

  throw new Error(\`Blocked unexpected network request in test: \${url}\`);
};
`;

async function runCli(args, { synthMode, artifactsDir, preloadPath, rootDir }) {
  const homeDir = join(rootDir, "home");
  const tmpDir = join(rootDir, "tmp");
  const configDir = join(rootDir, "config");
  const cacheDir = join(rootDir, "cache");
  await Promise.all([
    mkdir(homeDir, { recursive: true }),
    mkdir(tmpDir, { recursive: true }),
    mkdir(configDir, { recursive: true }),
    mkdir(cacheDir, { recursive: true }),
    mkdir(artifactsDir, { recursive: true }),
  ]);

  const env = {
    PATH: process.env.PATH,
    HOME: homeDir,
    TMPDIR: tmpDir,
    TEMP: tmpDir,
    TMP: tmpDir,
    SCOUTLINE_CONFIG_DIR: configDir,
    SCOUTLINE_CACHE_DIR: cacheDir,
    SCOUTLINE_ARTIFACTS_DIR: artifactsDir,
    SYNTH_MODE: synthMode,
    SYNTH_TRACE: join(artifactsDir, "response-order.txt"),
  };

  return await new Promise((resolveRun, reject) => {
    const child = spawn(
      process.execPath,
      ["--import", preloadPath, CLI_PATH, ...args],
      { cwd: PACKAGE_ROOT, env, stdio: ["ignore", "pipe", "pipe"] },
    );
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, 15000);
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (timedOut) {
        reject(new Error(`CLI timed out for args=${JSON.stringify(args)}`));
        return;
      }
      if (signal) {
        reject(new Error(`CLI killed by signal ${signal}`));
        return;
      }
      resolveRun({ code, stdout, stderr });
    });
  });
}

async function readStore(artifactsDir) {
  const index = JSON.parse(await readFile(join(artifactsDir, "index.json"), "utf8"));
  return index;
}

async function readMaster(artifactsDir, masterPath) {
  return JSON.parse(await readFile(join(artifactsDir, masterPath), "utf8"));
}

describe("science search fan-out supplier attribution for saved output and compaction (#459)", () => {
  it("records deterministic {mode:'fanout', arms} regardless of settlement order, preserving result body and journal saveRef", async () => {
    const rootDir = await mkdtemp(join(tmpdir(), "scoutline-459-order-"));
    try {
      const preloadPath = join(rootDir, "preload.mjs");
      await writeFile(preloadPath, PRELOAD_SOURCE);

      const artOaFast = join(rootDir, "art-oa-fast");
      const artCrFast = join(rootDir, "art-cr-fast");

      const runOaFast = await runCli(
        ["science", "search", "synthetic query", "--no-cache", "--save"],
        { synthMode: "openalex-first", artifactsDir: artOaFast, preloadPath, rootDir },
      );
      assert.strictEqual(runOaFast.code, 0, runOaFast.stderr);

      const runCrFast = await runCli(
        ["science", "search", "synthetic query", "--no-cache", "--save"],
        { synthMode: "crossref-first", artifactsDir: artCrFast, preloadPath, rootDir },
      );
      assert.strictEqual(runCrFast.code, 0, runCrFast.stderr);

      assert.strictEqual(await readFile(join(artOaFast, "response-order.txt"), "utf8"), "openalex\ncrossref\n");
      assert.strictEqual(await readFile(join(artCrFast, "response-order.txt"), "utf8"), "crossref\nopenalex\n");

      const logOa = await readStore(artOaFast);
      const logCr = await readStore(artCrFast);

      const saveOa = logOa.entries.find((e) => e.kind === "save");
      const saveCr = logCr.entries.find((e) => e.kind === "save");
      const journalOa = logOa.entries.find((e) => e.kind === "journal");
      const journalCr = logCr.entries.find((e) => e.kind === "journal");

      assert.ok(saveOa && saveCr && journalOa && journalCr, "save and journal entries present");
      assert.deepStrictEqual(saveOa.provider, {
        mode: "fanout",
        arms: ["openalex", "crossref"],
      });
      assert.deepStrictEqual(saveCr.provider, {
        mode: "fanout",
        arms: ["openalex", "crossref"],
      });
      assert.deepStrictEqual(journalOa.provider, {
        mode: "fanout",
        arms: ["openalex", "crossref"],
      });
      assert.deepStrictEqual(journalCr.provider, {
        mode: "fanout",
        arms: ["openalex", "crossref"],
      });
      assert.strictEqual(journalOa.saveRef, saveOa.requestId);
      assert.strictEqual(journalCr.saveRef, saveCr.requestId);

      const masterOa = await readMaster(artOaFast, saveOa.masterPath);
      const masterCr = await readMaster(artCrFast, saveCr.masterPath);
      assert.strictEqual(masterOa.schemaVersion, 1);
      assert.strictEqual(masterOa.requestId, saveOa.requestId);
      assert.strictEqual(masterCr.requestId, saveCr.requestId);
      assert.deepStrictEqual(masterOa.result, masterCr.result);
      assert.deepStrictEqual(
        masterOa.result.map((w) => w.title),
        ["OpenAlex Synthetic Study", "Crossref Synthetic Study"],
      );

      // Verify history show recovers the fan-out attribution offline.
      const showRun = await runCli(["history", "show", saveOa.requestId], {
        synthMode: "unordered",
        artifactsDir: artOaFast,
        preloadPath,
        rootDir,
      });
      assert.strictEqual(showRun.code, 0, showRun.stderr);
      const shown = JSON.parse(showRun.stdout);
      assert.deepStrictEqual(shown.entry.provider, {
        mode: "fanout",
        arms: ["openalex", "crossref"],
      });
    } finally {
      await rm(rootDir, { recursive: true, force: true });
    }
  });

  it("fails at the fixture deadline when the second supplier never enters", async () => {
    const rootDir = await mkdtemp(join(tmpdir(), "scoutline-459-missing-"));
    try {
      const preloadPath = join(rootDir, "preload.mjs");
      const artifactsDir = join(rootDir, "artifacts");
      await writeFile(preloadPath, PRELOAD_SOURCE);
      const run = await runCli(
        ["science", "search", "synthetic query", "--provider", "openalex", "--no-fallback", "--no-cache", "--save"],
        { synthMode: "openalex-first", artifactsDir, preloadPath, rootDir },
      );
      assert.equal(run.code, 1, run.stderr);
      assert.equal(run.stdout, "");
      assert.equal(JSON.parse(run.stderr).code, "NETWORK_ERROR");
      assert.equal(await readFile(join(artifactsDir, "response-order.txt"), "utf8"),
        "Synthetic science supplier did not enter: crossref\n");
      await assert.rejects(access(join(artifactsDir, "index.json")), { code: "ENOENT" });
    } finally {
      await rm(rootDir, { recursive: true, force: true });
    }
    await assert.rejects(access(rootDir), { code: "ENOENT" });
  });

  it("keeps mode:'fanout' with the single surviving arm and preserves --no-journal attribution", async () => {
    const rootDir = await mkdtemp(join(tmpdir(), "scoutline-459-survivor-"));
    try {
      const preloadPath = join(rootDir, "preload.mjs");
      await writeFile(preloadPath, PRELOAD_SOURCE);

      const artOne = join(rootDir, "art-one-survivor");
      const artNoJr = join(rootDir, "art-no-journal");

      const oneRun = await runCli(
        ["science", "search", "synthetic query", "--no-cache", "--save"],
        { synthMode: "one-survivor", artifactsDir: artOne, preloadPath, rootDir },
      );
      assert.strictEqual(oneRun.code, 0, oneRun.stderr);

      const logOne = await readStore(artOne);
      const saveOne = logOne.entries.find((e) => e.kind === "save");
      const journalOne = logOne.entries.find((e) => e.kind === "journal");
      assert.ok(saveOne && journalOne);
      assert.deepStrictEqual(saveOne.provider, { mode: "fanout", arms: ["crossref"] });
      assert.deepStrictEqual(journalOne.provider, { mode: "fanout", arms: ["crossref"] });
      assert.strictEqual(journalOne.saveRef, saveOne.requestId);
      const masterOne = await readMaster(artOne, saveOne.masterPath);
      assert.deepStrictEqual(
        masterOne.result.map((w) => w.title),
        ["Crossref Synthetic Study"],
      );

      const noJrRun = await runCli(
        ["science", "search", "synthetic query", "--no-cache", "--save", "--no-journal"],
        { synthMode: "unordered", artifactsDir: artNoJr, preloadPath, rootDir },
      );
      assert.strictEqual(noJrRun.code, 0, noJrRun.stderr);

      const logNoJr = await readStore(artNoJr);
      assert.strictEqual(
        logNoJr.entries.filter((e) => e.kind === "journal").length,
        0,
        "--no-journal writes no journal entry",
      );
      const saveNoJr = logNoJr.entries.find((e) => e.kind === "save");
      assert.ok(saveNoJr);
      assert.deepStrictEqual(saveNoJr.provider, {
        mode: "fanout",
        arms: ["openalex", "crossref"],
      });
      const masterNoJr = await readMaster(artNoJr, saveNoJr.masterPath);
      assert.deepStrictEqual(
        masterNoJr.result.map((w) => w.title),
        ["OpenAlex Synthetic Study", "Crossref Synthetic Study"],
      );
    } finally {
      await rm(rootDir, { recursive: true, force: true });
    }
  });

  it("records fan-out supplier routing on --max-chars full compaction masters (including --no-journal)", async () => {
    const rootDir = await mkdtemp(join(tmpdir(), "scoutline-459-compact-"));
    try {
      const preloadPath = join(rootDir, "preload.mjs");
      await writeFile(preloadPath, PRELOAD_SOURCE);

      const artCompact = join(rootDir, "art-compact");
      const artCompactNoJr = join(rootDir, "art-compact-nojr");

      const runCompact = await runCli(
        ["science", "search", "synthetic query", "--no-cache", "--max-chars", "250"],
        { synthMode: "compaction", artifactsDir: artCompact, preloadPath, rootDir },
      );
      assert.strictEqual(runCompact.code, 0, runCompact.stderr);
      const stdoutPayload = JSON.parse(runCompact.stdout);
      assert.ok(stdoutPayload.compaction?.ref, "compaction ref emitted");

      const logCompact = await readStore(artCompact);
      const compactSave = logCompact.entries.find((e) => e.kind === "save");
      const compactJournal = logCompact.entries.find((e) => e.kind === "journal");
      assert.ok(compactSave && compactJournal);
      assert.strictEqual(compactSave.requestId, stdoutPayload.compaction.ref);
      assert.deepStrictEqual(compactSave.provider, {
        mode: "fanout",
        arms: ["openalex", "crossref"],
      });
      assert.deepStrictEqual(compactJournal.provider, {
        mode: "fanout",
        arms: ["openalex", "crossref"],
      });
      const compactMaster = await readMaster(artCompact, compactSave.masterPath);
      assert.deepStrictEqual(
        compactMaster.result.map((w) => w.title),
        ["OpenAlex Synthetic Study", "Crossref Synthetic Study"],
      );
      assert.ok(
        compactMaster.result[0].summary.includes("word119"),
        "full compaction master retains untrimmed summary",
      );

      const runCompactNoJr = await runCli(
        ["science", "search", "synthetic query", "--no-cache", "--max-chars", "250", "--no-journal"],
        { synthMode: "compaction", artifactsDir: artCompactNoJr, preloadPath, rootDir },
      );
      assert.strictEqual(runCompactNoJr.code, 0, runCompactNoJr.stderr);
      const logCompactNoJr = await readStore(artCompactNoJr);
      assert.strictEqual(logCompactNoJr.entries.filter((e) => e.kind === "journal").length, 0);
      const compactNoJrSave = logCompactNoJr.entries.find((e) => e.kind === "save");
      assert.ok(compactNoJrSave);
      assert.deepStrictEqual(compactNoJrSave.provider, {
        mode: "fanout",
        arms: ["openalex", "crossref"],
      });
    } finally {
      await rm(rootDir, { recursive: true, force: true });
    }
  });

  it("preserves pinned single-provider save metadata, --provider all requested attribution, and single-operation compaction", async () => {
    const rootDir = await mkdtemp(join(tmpdir(), "scoutline-459-controls-"));
    try {
      const preloadPath = join(rootDir, "preload.mjs");
      await writeFile(preloadPath, PRELOAD_SOURCE);

      const artPinned = join(rootDir, "art-pinned");
      const artPinnedCompact = join(rootDir, "art-pinned-compact");
      const artAll = join(rootDir, "art-all");

      const pinnedRun = await runCli(
        ["science", "search", "synthetic query", "--provider", "openalex", "--no-cache", "--save"],
        { synthMode: "unordered", artifactsDir: artPinned, preloadPath, rootDir },
      );
      assert.strictEqual(pinnedRun.code, 0, pinnedRun.stderr);
      const logPinned = await readStore(artPinned);
      const savePinned = logPinned.entries.find((e) => e.kind === "save");
      const journalPinned = logPinned.entries.find((e) => e.kind === "journal");
      assert.ok(savePinned && journalPinned);
      assert.deepStrictEqual(savePinned.provider, {
        mode: "single",
        requested: "openalex",
        effective: "openalex",
        servedFrom: "live",
      });
      assert.deepStrictEqual(journalPinned.provider, {
        mode: "single",
        effective: "openalex",
        servedFrom: "live",
      });
      assert.strictEqual(journalPinned.saveRef, savePinned.requestId);
      const masterPinned = await readMaster(artPinned, savePinned.masterPath);
      assert.deepStrictEqual(
        masterPinned.result.map((w) => w.title),
        ["OpenAlex Synthetic Study"],
      );

      // #518: the single-provider compaction entry carries the same
      // routing as the save entry above (it recorded effective
      // "science" before). The full matrix lives in
      // tests/science-single-compaction-routing.test.js.
      const pinnedCompactRun = await runCli(
        [
          "science",
          "search",
          "synthetic query",
          "--provider",
          "openalex",
          "--no-cache",
          "--max-chars",
          "250",
        ],
        { synthMode: "compaction", artifactsDir: artPinnedCompact, preloadPath, rootDir },
      );
      assert.strictEqual(pinnedCompactRun.code, 0, pinnedCompactRun.stderr);
      const logPinnedCompact = await readStore(artPinnedCompact);
      const savePinnedCompact = logPinnedCompact.entries.find((e) => e.kind === "save");
      assert.ok(savePinnedCompact);
      assert.deepStrictEqual(savePinnedCompact.provider, {
        mode: "single",
        requested: "openalex",
        effective: "openalex",
        servedFrom: "live",
      });

      const allRun = await runCli(
        ["science", "search", "synthetic query", "--provider", "all", "--no-cache", "--save"],
        { synthMode: "unordered", artifactsDir: artAll, preloadPath, rootDir },
      );
      assert.strictEqual(allRun.code, 0, allRun.stderr);
      const logAll = await readStore(artAll);
      const saveAll = logAll.entries.find((e) => e.kind === "save");
      assert.ok(saveAll);
      assert.deepStrictEqual(saveAll.provider, {
        mode: "fanout",
        requested: "all",
        arms: ["openalex", "crossref"],
      });
    } finally {
      await rm(rootDir, { recursive: true, force: true });
    }
  });
});
