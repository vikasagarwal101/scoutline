/**
 * save-artifacts T4 — the `--save` hook at the invocation seam.
 *
 * Hermetic end-to-end pins: every `main()` drive injects
 * `loadScoutlineConfig` (via `hermeticMainDeps`), a fake invocation
 * adapter, an isolated `SCOUTLINE_ARTIFACTS_DIR`, and counting search
 * descriptor doubles — no ambient config, no real cache, no network.
 *
 * Pins (ticket T4):
 *   1. Clean report: master = `{schemaVersion, requestId, result}` and
 *      NOTHING else (no provider/args/cliVersion/timestamp); `result` is
 *      the exact value data-mode stdout serializes; export copy is
 *      byte-identical to the master; log joins by requestId; the stderr
 *      notice carries requestId + both destinations.
 *   2. stdout is byte-identical with and without `--save`.
 *   3. Redaction: a credential-shaped fixture field + an injected-env
 *      credential appear in NEITHER master, export, nor log.
 *   4. Post-behavior failures: artifacts-dir-is-a-file -> FILE_ERROR,
 *      non-zero, NO stdout; an export target created mid-run (the T3
 *      pre-check race) is refused by the write-time exists-recheck.
 *   5. Log content: provider-influencing args only (no -O, --raw, or --save
 *      flags; no positional text); single requested/effective (fallback fixture
 *      pins requested != effective); fan-out pins {mode, arms} with no
 *      single effective.
 *   6. Markdown artifacts: comment header + stdout-markdown rendering.
 *   7. Non-capable commands still accept-and-drop: no store writes.
 *   8. --save-force overwrites the export through the write-time recheck.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, relative, resolve } from "node:path";
import { main } from "../dist/index.js";
import { TimeoutError } from "../dist/lib/errors.js";
import { createInMemoryResponseCache, hermeticMainDeps } from "./helpers/hermetic-main.js";
import { buildProviderCacheKey, buildLegacyReaderCacheKey } from "../dist/lib/cache.js";
import { createHash } from "node:crypto";
import crypto from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
import fsPromises from "node:fs/promises";

function makeTempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

function makeAdapter() {
  const stdout = [];
  const stderr = [];
  const adapter = {
    stdoutIsTTY: false,
    stdinIsTTY: false,
    environmentOutputMode: "data",
    readStdin: async () => "",
    writeStdout: (v) => stdout.push(v),
    writeStderr: (v) => stderr.push(v),
    runQuietly: async (op) => op(),
    setExitCode: () => {},
  };
  return { adapter, stdout, stderr };
}

/** Search descriptor double: counting, optionally failing / custom result / invoke side effect. */
function makeSaveSearchDescriptor(id, log, options = {}) {
  const { fail = false, result, onInvoke } = options;
  return {
    id,
    isConfigured: () => true,
    capabilities: () => new Set(["search"]),
    create: () => ({
      id,
      search: {
        validate() {},
        cacheIdentity(request) {
          return {
            provider: id,
            capability: "search",
            credentialFingerprint: `fp-${id}`,
            request,
            legacyCandidates: [],
          };
        },
        async invoke(request) {
          log.push(id);
          if (onInvoke) onInvoke();
          if (fail) throw new TimeoutError(`simulated outage on ${id}`);
          return result ?? [{ title: id, url: `https://${id}/r`, summary: "s" }];
        },
      },
    }),
  };
}

/** Reader-shaped descriptor double: nested `{ fetch: operation }` — the cold-review finding-1 shape. */
function makeSaveReaderDescriptor(id, log, options = {}) {
  const { fail = false } = options;
  return {
    id,
    isConfigured: () => true,
    capabilities: () => new Set(["reader"]),
    create: () => ({
      id,
      reader: {
        fetch: {
          kind: "reader-fetch",
          validate() {},
          cacheIdentity(request) {
            return {
              provider: id,
              capability: "reader",
              credentialFingerprint: `fp-${id}`,
              request,
              legacyCandidates: [],
            };
          },
          decodeCached: () => null,
          async invoke() {
            log.push(id);
            if (fail) throw new TimeoutError(`simulated outage on ${id}`);
            return { content: `read by ${id}`, format: "markdown" };
          },
        },
      },
    }),
  };
}

function baseDeps(adapter, log, extra = {}) {
  return hermeticMainDeps({
    invocation: adapter,
    env: {},
    providerDescriptors: [makeSaveSearchDescriptor("zai", log)],
    ...extra,
  });
}

/** Read the artifacts dir: returns {masterName, requestId, report, store}. */
function readStore(artifactsDir, extension = "json") {
  const files = readdirSync(artifactsDir).sort();
  const masters = files.filter((f) => f !== "index.json");
  assert.strictEqual(masters.length, 1, `expected one master, got ${files.join(",")}`);
  const masterName = masters[0];
  const report =
    extension === "json"
      ? JSON.parse(readFileSync(join(artifactsDir, masterName), "utf8"))
      : undefined;
  const store = JSON.parse(readFileSync(join(artifactsDir, "index.json"), "utf8"));
  return {
    masterName,
    requestId: masterName.replace(new RegExp(`\\.${extension}$`), ""),
    report,
    store,
  };
}

it("compiled save remints a journal ID and binds its saved reference", async () => {
  const dir = makeTempDir("scoutline-save-id-");
  const original = crypto.randomBytes;
  const now = () => 1788868800000;
  try {
    crypto.randomBytes = (size) => Buffer.alloc(size, 1);
    syncBuiltinESMExports();
    const note = makeAdapter();
    assert.equal(await main(["history", "note", "--capability", "search", "prior note"],
      baseDeps(note.adapter, [], { env: { SCOUTLINE_ARTIFACTS_DIR: dir }, now })), 0);
    let draws = 0;
    crypto.randomBytes = (size) => Buffer.alloc(size, Math.min(++draws, 3));
    syncBuiltinESMExports();
    const save = makeAdapter();
    assert.equal(await main(["search", "q", "--save", join(dir, "export.json")],
      baseDeps(save.adapter, [], { env: { SCOUTLINE_ARTIFACTS_DIR: dir }, now })), 0);
    const entries = JSON.parse(readFileSync(join(dir, "index.json"), "utf8")).entries;
    const prior = entries[0];
    const saved = entries.find((entry) => entry.kind === "save");
    const journal = entries.at(-1);
    assert.notEqual(saved.requestId, prior.requestId);
    assert.equal(journal.saveRef, saved.requestId);
    assert.equal(saved.masterPath, `${saved.requestId}.json`);
    assert.equal(JSON.parse(readFileSync(join(dir, saved.masterPath), "utf8")).requestId, saved.requestId);
    assert.ok(save.stderr.join("").includes(saved.requestId));
    const show = makeAdapter();
    assert.equal(await main(["history", "show", prior.requestId], baseDeps(show.adapter, [], { env: { SCOUTLINE_ARTIFACTS_DIR: dir }, now })), 0);
    assert.ok(show.stdout.join("").includes("prior note"));
  } finally {
    crypto.randomBytes = original;
    syncBuiltinESMExports();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("compiled compaction remints an existing markdown save ID and preserves both reports", async () => {
  const dir = makeTempDir("scoutline-cross-format-");
  const exportDir = makeTempDir("scoutline-cross-export-");
  const original = crypto.randomBytes;
  const now = () => 1788868800000;
  try {
    let draws = 0;
    crypto.randomBytes = (size) => Buffer.alloc(size, ++draws);
    syncBuiltinESMExports();
    const savedRun = makeAdapter();
    const deps = (adapter) => baseDeps(adapter, [], {
      env: { SCOUTLINE_ARTIFACTS_DIR: dir }, now,
      providerDescriptors: [makeSaveSearchDescriptor("zai", [], { result: [{ title: "long", url: "https://example.com", summary: "content ".repeat(300) }] })],
    });
    assert.equal(await main(["search", "first", "--save", join(exportDir, "report.md"), "--save-format", "markdown"], deps(savedRun.adapter)), 0);
    const old = JSON.parse(readFileSync(join(dir, "index.json"), "utf8")).entries.find((entry) => entry.kind === "save");
    const oldContent = readFileSync(join(dir, old.masterPath), "utf8");
    draws = 0;
    const compacted = makeAdapter();
    assert.equal(await main(["search", "second", "--max-chars", "100"], deps(compacted.adapter)), 0);
    const ref = JSON.parse(compacted.stdout[0]).compaction.ref;
    assert.notEqual(ref, old.requestId);
    const entries = JSON.parse(readFileSync(join(dir, "index.json"), "utf8")).entries;
    const row = entries.find((entry) => entry.requestId === ref);
    assert.equal(row.masterPath, `${ref}.json`);
    assert.equal(JSON.parse(readFileSync(join(dir, row.masterPath), "utf8")).requestId, ref);
    assert.equal(readFileSync(join(dir, old.masterPath), "utf8"), oldContent);
    for (const id of [old.requestId, ref]) {
      const show = makeAdapter();
      assert.equal(await main(["history", "show", id], deps(show.adapter)), 0);
      assert.ok(show.stdout.length);
    }
  } finally {
    crypto.randomBytes = original;
    syncBuiltinESMExports();
    rmSync(dir, { recursive: true, force: true });
    rmSync(exportDir, { recursive: true, force: true });
  }
});

for (const clearFirst of [false, true]) {
  it(`compiled compaction and full clear serialize when clear is ${clearFirst ? "first" : "second"}`, async () => {
    const dir = makeTempDir("scoutline-clear-publication-");
    const originalRename = fsPromises.rename;
    const originalOpen = fsPromises.open;
    const originalUnlink = fsPromises.unlink;
    let release;
    let reached;
    let contended;
    const held = new Promise((resolve) => { reached = resolve; });
    const wait = new Promise((resolve) => { release = resolve; });
    const attempted = new Promise((resolve) => { contended = resolve; });
    let unlocked;
    let resume;
    const unlockedPromise = new Promise((resolve) => { unlocked = resolve; });
    const resumePromise = new Promise((resolve) => { resume = resolve; });
    let armed = true;
    let holding = false;
    const bounded = async (promise, label) => {
      let timer;
      try {
        return await Promise.race([
          promise,
          new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`Timed out waiting for ${label}`)), 10000); }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    };
    try {
      fsPromises.rename = async (from, to) => {
        const result = await originalRename(from, to);
        if (armed && String(to).startsWith(dir) && (clearFirst ? basename(String(to)) === "index.json" : /\d{8}T\d{6}Z-[0-9a-f]{4}\.json$/.test(String(to)))) {
          armed = false;
          holding = true;
          reached();
          await wait;
          holding = false;
        }
        return result;
      };
      fsPromises.open = async (...args) => {
        try { return await originalOpen(...args); }
        catch (error) {
          if (holding && args[1] === "wx" && String(args[0]).endsWith("artifacts-write.lock") && error.code === "EEXIST") contended();
          throw error;
        }
      };
      let pauseUnlock = !clearFirst;
      fsPromises.unlink = async (target) => {
        const result = await originalUnlink(target);
        if (pauseUnlock && String(target).endsWith("artifacts-write.lock")) {
          pauseUnlock = false;
          unlocked();
          await resumePromise;
        }
        return result;
      };
      syncBuiltinESMExports();
      const run = makeAdapter();
      const clear = makeAdapter();
      const deps = (adapter) => baseDeps(adapter, [], {
        env: { SCOUTLINE_ARTIFACTS_DIR: dir },
        providerDescriptors: [makeSaveSearchDescriptor("zai", [], { result: [{ title: "long", url: "https://example.com", summary: "content ".repeat(300) }] })],
      });
      const runCompaction = () => main(["search", "q", "--max-chars", "100"], deps(run.adapter));
      const runClear = () => main(["history", "clear", "--all"], deps(clear.adapter));
      const first = clearFirst ? runClear() : runCompaction();
      await bounded(held, "first publication hook");
      const second = clearFirst ? runCompaction() : runClear();
      await bounded(attempted, "contending lock attempt");
      release();
      if (!clearFirst) {
        await bounded(unlockedPromise, "first lock release");
        assert.equal(await bounded(second, "clear completion"), 0);
        resume();
      }
      assert.equal(await bounded(first, "first command"), 0);
      assert.equal(await bounded(second, "second command"), 0);
      const ref = JSON.parse(run.stdout[0]).compaction.ref;
      const entries = JSON.parse(readFileSync(join(dir, "index.json"), "utf8")).entries;
      const entry = entries.find((item) => item.requestId === ref);
      if (clearFirst) {
        assert.ok(entry);
        assert.equal(JSON.parse(readFileSync(join(dir, entry.masterPath), "utf8")).requestId, ref);
        const show = makeAdapter();
        assert.equal(await main(["history", "show", ref], deps(show.adapter)), 0);
        assert.ok(show.stdout.join("").includes("content content"));
      } else {
        assert.equal(entry, undefined);
        assert.ok(!readdirSync(dir).includes(`${ref}.json`));
      }
    } finally {
      release?.();
      resume?.();
      fsPromises.rename = originalRename;
      fsPromises.open = originalOpen;
      fsPromises.unlink = originalUnlink;
      syncBuiltinESMExports();
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

describe("save-artifacts T4: the --save hook at the invocation seam", () => {
  it("writes a clean report {schemaVersion, requestId, result} and nothing else", async () => {
    const artifactsDir = makeTempDir("scoutline-save-t4-artifacts-");
    const exportDir = makeTempDir("scoutline-save-t4-export-");
    const exportTarget = join(exportDir, "report.json");
    const log = [];
    const { adapter, stdout, stderr } = makeAdapter();
    try {
      const status = await main(
        ["search", "q", "--save", exportTarget],
        baseDeps(adapter, log, { env: { SCOUTLINE_ARTIFACTS_DIR: artifactsDir } }),
      );
      assert.strictEqual(status, 0, `stderr=${JSON.stringify(stderr)}`);
      const { masterName, requestId, report, store } = readStore(artifactsDir);
      // The owner ruling: exactly three keys, in any order — and none of
      // the metadata keys the log owns.
      assert.deepStrictEqual([...Object.keys(report)].sort(), [
        "requestId",
        "result",
        "schemaVersion",
      ]);
      assert.strictEqual(report.schemaVersion, 1);
      assert.strictEqual(report.requestId, requestId);
      // `result` is the same value the data-mode stdout path serialized.
      const stdoutData = JSON.parse(stdout[0]);
      assert.deepStrictEqual(report.result, stdoutData);
      // Export copy is byte-identical to the master.
      assert.strictEqual(
        readFileSync(exportTarget, "utf8"),
        readFileSync(join(artifactsDir, masterName), "utf8"),
      );
      // The log joins by requestId and records the export destination.
      // T2a: the same run ALWAYS-ON journals beside the save — the log
      // holds both the save entry and its cross-linked journal entry.
      assert.deepStrictEqual(
        store.entries.map((e) => e.kind),
        ["save", "journal"],
      );
      // Review round 3 (cubic P3): the old assertion compared
      // store.entries[1].requestId against itself — vacuous. The journal
      // entry mints its OWN requestId: pin that it exists and differs.
      assert.ok(
        store.entries[1].requestId.length > 0,
        "the journal entry carries its own requestId",
      );
      assert.notStrictEqual(
        store.entries[1].requestId,
        requestId,
        "journal requestId is distinct from the save's",
      );
      assert.strictEqual(store.entries[0].exportPath, exportTarget);
      assert.strictEqual(store.entries[1].saveRef, requestId);
      // The stderr notice carries the requestId + both destinations.
      const notice = stderr.find((line) => line.includes(requestId));
      assert.ok(notice, `no notice carrying the requestId; stderr=${JSON.stringify(stderr)}`);
      assert.ok(notice.includes(masterName), `notice misses the master path: ${notice}`);
      assert.ok(notice.includes(exportTarget), `notice misses the export path: ${notice}`);
    } finally {
      rmSync(artifactsDir, { recursive: true, force: true });
      rmSync(exportDir, { recursive: true, force: true });
    }
  });

  it("leaves stdout byte-identical with and without --save", async () => {
    const artifactsDir = makeTempDir("scoutline-save-t4-stdout-");
    const run = async (argv) => {
      const log = [];
      const { adapter, stdout, stderr } = makeAdapter();
      const status = await main(
        argv,
        baseDeps(adapter, log, { env: { SCOUTLINE_ARTIFACTS_DIR: artifactsDir } }),
      );
      return { status, stdout, stderr };
    };
    try {
      const plain = await run(["search", "q"]);
      const saved = await run(["search", "q", "--save"]);
      assert.strictEqual(plain.status, 0, `plain stderr=${JSON.stringify(plain.stderr)}`);
      assert.strictEqual(saved.status, 0, `saved stderr=${JSON.stringify(saved.stderr)}`);
      assert.deepStrictEqual(
        saved.stdout,
        plain.stdout,
        "stdout must be byte-identical with and without --save",
      );
    } finally {
      rmSync(artifactsDir, { recursive: true, force: true });
    }
  });

  it("redacts credential-shaped fields and injected-env credentials from master, export, and log", async () => {
    const artifactsDir = makeTempDir("scoutline-save-t4-redact-artifacts-");
    const exportDir = makeTempDir("scoutline-save-t4-redact-export-");
    const exportTarget = join(exportDir, "report.json");
    const SECRET_VALUE = "super-secret-credential-value-9f2";
    const SECRET_KEY_VALUE = "sk-fake-credential-key-abcdef0123456789";
    const log = [];
    const { adapter, stdout, stderr } = makeAdapter();
    try {
      const status = await main(
        ["search", "q", "--save", exportTarget],
        baseDeps(adapter, log, {
          env: { SCOUTLINE_ARTIFACTS_DIR: artifactsDir, Z_AI_API_KEY: SECRET_VALUE },
          providerDescriptors: [
            makeSaveSearchDescriptor("zai", log, {
              result: [
                {
                  title: "leaky",
                  url: "https://leaky/r",
                  summary: `wrapped ${SECRET_VALUE} inside text`,
                  apiKey: SECRET_KEY_VALUE,
                },
              ],
            }),
          ],
        }),
      );
      assert.strictEqual(status, 0, `stderr=${JSON.stringify(stderr)}`);
      const { masterName } = readStore(artifactsDir);
      for (const file of [
        join(artifactsDir, masterName),
        exportTarget,
        join(artifactsDir, "index.json"),
      ]) {
        const text = readFileSync(file, "utf8");
        assert.ok(!text.includes(SECRET_VALUE), `credential value leaked into ${file}`);
        assert.ok(!text.includes(SECRET_KEY_VALUE), `credential-shaped field leaked into ${file}`);
      }
      // stdout keeps its own redaction contract (same secrets, same pass).
      assert.ok(!stdout.join("").includes(SECRET_VALUE), "credential value leaked to stdout");
    } finally {
      rmSync(artifactsDir, { recursive: true, force: true });
      rmSync(exportDir, { recursive: true, force: true });
    }
  });

  it("turns a post-behavior save failure into FILE_ERROR with NO stdout (behavior ran)", async () => {
    const blockedParent = makeTempDir("scoutline-save-t4-blocked-");
    const fileDir = join(blockedParent, "not-a-dir");
    writeFileSync(fileDir, "x");
    const log = [];
    const { adapter, stdout, stderr } = makeAdapter();
    try {
      const status = await main(
        ["search", "q", "--save"],
        baseDeps(adapter, log, { env: { SCOUTLINE_ARTIFACTS_DIR: fileDir } }),
      );
      assert.strictEqual(status, 1);
      assert.deepStrictEqual(stdout, [], "stdout must stay empty when the save fails");
      const envelope = JSON.parse(stderr.at(-1));
      assert.strictEqual(envelope.success, false);
      assert.strictEqual(envelope.code, "FILE_ERROR");
      assert.deepStrictEqual(log, ["zai"], "the behavior ran; the save failed after it");
    } finally {
      rmSync(blockedParent, { recursive: true, force: true });
    }
  });

  it("refuses an export target created mid-run (the write-time recheck closes the T3 race)", async () => {
    const artifactsDir = makeTempDir("scoutline-save-t4-race-artifacts-");
    const exportDir = makeTempDir("scoutline-save-t4-race-export-");
    const exportTarget = join(exportDir, "report.json");
    const log = [];
    const { adapter, stdout, stderr } = makeAdapter();
    try {
      const status = await main(
        ["search", "q", "--save", exportTarget],
        baseDeps(adapter, log, {
          env: { SCOUTLINE_ARTIFACTS_DIR: artifactsDir },
          providerDescriptors: [
            makeSaveSearchDescriptor("zai", log, {
              onInvoke: () => writeFileSync(exportTarget, "mid-run"),
            }),
          ],
        }),
      );
      assert.strictEqual(status, 1);
      assert.deepStrictEqual(stdout, [], "stdout must stay empty when the save fails");
      const envelope = JSON.parse(stderr.at(-1));
      assert.strictEqual(envelope.code, "FILE_ERROR");
      assert.match(envelope.error, /artifact exists/);
      assert.match(envelope.help, /--save-force/);
      // The refused write leaves the winner byte-identical.
      assert.strictEqual(readFileSync(exportTarget, "utf8"), "mid-run");
      // D6 write order: master and log entry persist; only the export
      // failed. Cluster F (cubic P2): the always-on journal hook now
      // runs even when the save hook threw — the completed provider run
      // leaves its journal row (saveRef cross-link intact).
      const { store } = readStore(artifactsDir);
      assert.strictEqual(store.entries.length, 2);
      assert.deepStrictEqual(
        store.entries.map((e) => e.kind),
        ["save", "journal"],
      );
      assert.strictEqual(store.entries[0].exportPath, exportTarget);
    } finally {
      rmSync(artifactsDir, { recursive: true, force: true });
      rmSync(exportDir, { recursive: true, force: true });
    }
  });

  it("logs the full save entry: kinds, clock, routing, formats, and the master path", async () => {
    const artifactsDir = makeTempDir("scoutline-save-t4-log-");
    const log = [];
    const { adapter, stdout, stderr } = makeAdapter();
    try {
      const status = await main(
        ["search", "q", "--save"],
        baseDeps(adapter, log, { env: { SCOUTLINE_ARTIFACTS_DIR: artifactsDir } }),
      );
      assert.strictEqual(status, 0, `stderr=${JSON.stringify(stderr)}`);
      const { masterName, requestId, store } = readStore(artifactsDir);
      const entry = store.entries[0];
      assert.strictEqual(store.version, 1);
      assert.strictEqual(entry.kind, "save");
      assert.strictEqual(entry.command, "search");
      assert.strictEqual(typeof entry.timestamp, "number");
      assert.strictEqual(entry.requestId, requestId);
      assert.deepStrictEqual(entry.provider, {
        mode: "single",
        requested: "zai",
        effective: "zai",
        servedFrom: "live",
      });
      // Issue #108: unpinned runs now record the defaulted `requested`
      // (the pre-run effective) so a cache-served defaulted run is
      // distinguishable from a pinned live one.
      assert.strictEqual(entry.provider.requested, "zai");
      assert.strictEqual(
        entry.provider.requested,
        entry.provider.effective,
        "unpinned: requested mirrors the defaulted effective",
      );
      assert.deepStrictEqual(entry.args, {});
      assert.strictEqual(entry.outputFormat, "data");
      assert.strictEqual(entry.artifactFormat, "json");
      assert.strictEqual(typeof entry.cliVersion, "string");
      assert.ok(entry.cliVersion.length > 0, "cliVersion must be stamped");
      assert.strictEqual(entry.masterPath, masterName);
      assert.ok(!("exportPath" in entry), "master-only save records no exportPath");
    } finally {
      rmSync(artifactsDir, { recursive: true, force: true });
    }
  });

  it("records provider-influencing args only; -O/--raw/--save* and positionals stay out", async () => {
    const artifactsDir = makeTempDir("scoutline-save-t4-args-");
    const log = [];
    const { adapter, stdout, stderr } = makeAdapter();
    try {
      const status = await main(
        ["search", "q", "--provider", "zai", "--count", "5", "-O", "json", "--raw", "--save"],
        baseDeps(adapter, log, { env: { SCOUTLINE_ARTIFACTS_DIR: artifactsDir } }),
      );
      assert.strictEqual(status, 0, `stderr=${JSON.stringify(stderr)}`);
      const { store } = readStore(artifactsDir);
      const entry = store.entries[0];
      assert.deepStrictEqual(entry.args, { provider: "zai", count: 5 });
      const argsFlat = JSON.stringify(entry.args);
      for (const forbidden of ['"-O"', '"raw"', '"save"', '"save-format"', '"save-force"', '"q"']) {
        assert.ok(!argsFlat.includes(forbidden), `args must not carry ${forbidden}: ${argsFlat}`);
      }
      assert.strictEqual(entry.provider.requested, "zai");
      assert.strictEqual(entry.provider.effective, "zai");
    } finally {
      rmSync(artifactsDir, { recursive: true, force: true });
    }
  });

  it("fallback fixture: the log records requested != effective (the provider that actually served)", async () => {
    const artifactsDir = makeTempDir("scoutline-save-t4-fallback-");
    const log = [];
    const { adapter, stdout, stderr } = makeAdapter();
    try {
      const status = await main(
        ["search", "q", "--provider", "tavily", "--save"],
        baseDeps(adapter, log, {
          env: { SCOUTLINE_ARTIFACTS_DIR: artifactsDir },
          providerDescriptors: [
            makeSaveSearchDescriptor("tavily", log, { fail: true }),
            makeSaveSearchDescriptor("zai", log),
          ],
        }),
      );
      assert.strictEqual(status, 0, `stderr=${JSON.stringify(stderr)}`);
      // TimeoutError is the retryable class: the executor may re-attempt the
      // primary before falling back (observed ['tavily','tavily','zai']). The
      // pin is who SERVED, not the attempt count — the latter would pin
      // executor policy, not the save contract.
      assert.ok(log.includes("tavily"), "tavily was attempted");
      assert.strictEqual(log.at(-1), "zai", "zai served after tavily failed");
      const { store } = readStore(artifactsDir);
      assert.deepStrictEqual(store.entries[0].provider, {
        mode: "single",
        requested: "tavily",
        effective: "zai",
        servedFrom: "live",
      });
    } finally {
      rmSync(artifactsDir, { recursive: true, force: true });
    }
  });

  it("cold-review f1: nested operation capture — read fallback records the provider that actually served", async () => {
    const artifactsDir = makeTempDir("scoutline-save-t4-readfallback-");
    const log = [];
    const { adapter, stdout, stderr } = makeAdapter();
    try {
      const status = await main(
        ["read", "https://example.com/a", "--provider", "tavily", "--save"],
        baseDeps(adapter, log, {
          env: { SCOUTLINE_ARTIFACTS_DIR: artifactsDir },
          providerDescriptors: [
            makeSaveReaderDescriptor("tavily", log, { fail: true }),
            makeSaveReaderDescriptor("zai", log),
          ],
        }),
      );
      assert.strictEqual(status, 0, `stderr=${JSON.stringify(stderr)}`);
      assert.ok(log.includes("tavily"), "tavily was attempted");
      assert.strictEqual(log.at(-1), "zai", "zai served after tavily failed");
      const { store } = readStore(artifactsDir);
      assert.deepStrictEqual(
        store.entries[0].provider,
        {
          mode: "single",
          requested: "tavily",
          effective: "zai",
          servedFrom: "live",
        },
        "nested {fetch:{invoke}} operations must be captured, not just direct-invoke slots",
      );
    } finally {
      rmSync(artifactsDir, { recursive: true, force: true });
    }
  });

  // Review round 2 (macroscope, index.ts capture): a fallback candidate
  // that serves from CACHE never reaches invoke() — the shared executors
  // return straight after the cache lookup — so the invoke-only capture
  // stayed unset and the log recorded the pre-run effective (the FAILED
  // provider) instead of the provider whose cache served.
  it("review r2: a cache-hit fallback records the provider whose cache served, not the pre-run effective", async () => {
    const artifactsDir = makeTempDir("scoutline-save-r2-cachehit-");
    const invokeLog = [];
    const cache = createInMemoryResponseCache();
    const { adapter, stdout, stderr } = makeAdapter();
    try {
      const descriptors = [
        makeSaveSearchDescriptor("tavily", invokeLog, { fail: true }),
        makeSaveSearchDescriptor("zai", invokeLog),
      ];
      const depsFor = () =>
        baseDeps(adapter, invokeLog, {
          env: { SCOUTLINE_ARTIFACTS_DIR: artifactsDir },
          searchCache: cache,
          providerDescriptors: descriptors,
        });
      const argv = ["search", "q", "--provider", "tavily", "--save"];

      // Run 1: tavily fails live, zai serves live (warms zai's cache entry).
      const status1 = await main(argv, depsFor());
      assert.strictEqual(status1, 0, `stderr=${JSON.stringify(stderr)}`);
      const zaiLive = invokeLog.filter((id) => id === "zai").length;
      assert.ok(zaiLive > 0, "run 1: zai served live");

      // Run 2: identical request — zai now serves from cache (no invoke).
      const zaiBefore = invokeLog.filter((id) => id === "zai").length;
      const status2 = await main(argv, depsFor());
      assert.strictEqual(status2, 0, `stderr=${JSON.stringify(stderr)}`);
      assert.strictEqual(
        invokeLog.filter((id) => id === "zai").length,
        zaiBefore,
        "run 2: zai must serve from cache — invoke must not run",
      );

      const store = JSON.parse(readFileSync(join(artifactsDir, "index.json"), "utf8"));
      assert.ok(store.entries.length >= 2, "both runs logged");
      // T2b: always-on journaling appends journal entries beside the
      // saves (run 2's cache hit adds a repeat MARKER), so position
      // indexing is no longer stable — select by kind instead. The #108
      // pin itself is unchanged: each SAVE entry's provider truth.
      const saveEntries = store.entries.filter((e) => e.kind === "save");
      assert.strictEqual(saveEntries.length, 2, "one save entry per run");
      const run1 = saveEntries[0];
      assert.strictEqual(run1.provider.servedFrom, "live", "run 1: zai served live");
      const run2 = saveEntries[1];
      assert.deepStrictEqual(
        run2.provider,
        {
          mode: "single",
          requested: "tavily",
          effective: "zai",
          servedFrom: "cache",
        },
        "the cache-served provider must be recorded as effective",
      );
    } finally {
      rmSync(artifactsDir, { recursive: true, force: true });
    }
  });

  // Review round 2, amended thread (macroscope, index.ts:1979): DESIGN D6/G6
  // scopes the log args allow-list to provider-influencing options —
  // "capability controls" — with the exact list locked at T4. Research's
  // request-affecting controls were never locked OUT; record them with the
  // same set-only-when-given convention as search --no-cache / crawl --limit.
  it("review r2: research records its request-affecting controls in the args allow-list", async () => {
    const artifactsDir = makeTempDir("scoutline-save-r2-research-args-");
    const invokes = [];
    // Research-shaped descriptor double (mirrors async-fallback.test.js).
    const researchDescriptor = {
      id: "tavily",
      isConfigured: (env) =>
        typeof env.TAVILY_API_KEY === "string" && env.TAVILY_API_KEY.length > 0,
      capabilities: () => new Set(["research"]),
      create: () => ({
        id: "tavily",
        research: {
          run: {
            kind: "research-run",
            validate() {},
            cacheIdentity(request) {
              return {
                provider: "tavily",
                capability: "research",
                credentialFingerprint: "fp-tavily",
                request,
                legacyCandidates: [],
              };
            },
            async invoke(request) {
              invokes.push(request);
              return {
                schemaVersion: 1,
                query: request.query,
                model: request.model ?? "auto",
                report: `Report from tavily for "${request.query}"`,
                sources: [{ title: "tavily source", url: "https://example.com/tavily-source" }],
              };
            },
          },
        },
      }),
    };
    const { adapter, stdout, stderr } = makeAdapter();
    const deps = hermeticMainDeps({
      invocation: adapter,
      env: { TAVILY_API_KEY: "tv", SCOUTLINE_ARTIFACTS_DIR: artifactsDir },
      providerDescriptors: [researchDescriptor],
    });
    try {
      const status = await main(
        [
          "research",
          "scoutline state",
          "--provider",
          "tavily",
          "--save",
          "--model",
          "pro",
          "--output-length",
          "long",
          "--citation-format",
          "mla",
          "--domain",
          "example.com",
          "--no-cache",
        ],
        deps,
      );
      assert.strictEqual(status, 0, `stderr=${JSON.stringify(stderr)}`);
      const store = JSON.parse(readFileSync(join(artifactsDir, "index.json"), "utf8"));
      // History-journal T3: research journals always-on now, so the log
      // holds [save, journal]; the args pin reads the SAVE entry.
      const saveEntry = store.entries.find((e) => e.kind === "save");
      assert.deepStrictEqual(saveEntry.args, {
        provider: "tavily",
        "no-cache": true,
        model: "pro",
        "output-length": "long",
        "citation-format": "mla",
        domain: "example.com",
      });
    } finally {
      rmSync(artifactsDir, { recursive: true, force: true });
    }
  });

  it("cold-review f3: search records --no-cache in its args allow-list (sibling parity)", async () => {
    const artifactsDir = makeTempDir("scoutline-save-t4-nocache-");
    const log = [];
    const { adapter, stdout, stderr } = makeAdapter();
    try {
      const status = await main(
        ["search", "q", "--no-cache", "--save"],
        baseDeps(adapter, log, { env: { SCOUTLINE_ARTIFACTS_DIR: artifactsDir } }),
      );
      assert.strictEqual(status, 0, `stderr=${JSON.stringify(stderr)}`);
      const { store } = readStore(artifactsDir);
      assert.deepStrictEqual(store.entries[0].args, { "no-cache": true });
    } finally {
      rmSync(artifactsDir, { recursive: true, force: true });
    }
  });

  it("fan-out fixture: the log records {mode:'fanout', arms} with no single effective", async () => {
    const artifactsDir = makeTempDir("scoutline-save-t4-fanout-");
    const log = [];
    const { adapter, stdout, stderr } = makeAdapter();
    try {
      const status = await main(
        ["search", "q", "--save"],
        baseDeps(adapter, log, {
          env: { SCOUTLINE_ARTIFACTS_DIR: artifactsDir },
          configFanout: true,
          providerDescriptors: [
            makeSaveSearchDescriptor("zai", log),
            makeSaveSearchDescriptor("brave", log),
          ],
        }),
      );
      assert.strictEqual(status, 0, `stderr=${JSON.stringify(stderr)}`);
      const { store } = readStore(artifactsDir);
      const provider = store.entries[0].provider;
      assert.strictEqual(provider.mode, "fanout");
      assert.deepStrictEqual(provider.arms, ["zai", "brave"]);
      assert.ok(!("effective" in provider), "fan-out has no single effective provider");
      assert.ok(!("requested" in provider), "no pin: requested stays absent");
    } finally {
      rmSync(artifactsDir, { recursive: true, force: true });
    }
  });

  it("markdown artifacts: comment header, then the stdout-markdown rendering", async () => {
    const artifactsDir = makeTempDir("scoutline-save-t4-md-artifacts-");
    const exportDir = makeTempDir("scoutline-save-t4-md-export-");
    const exportTarget = join(exportDir, "report.md");
    const log = [];
    const { adapter, stdout, stderr } = makeAdapter();
    try {
      const status = await main(
        ["search", "q", "--save", exportTarget, "--save-format", "markdown"],
        baseDeps(adapter, log, { env: { SCOUTLINE_ARTIFACTS_DIR: artifactsDir } }),
      );
      assert.strictEqual(status, 0, `stderr=${JSON.stringify(stderr)}`);
      const { masterName, requestId, store } = readStore(artifactsDir, "md");
      assert.ok(masterName.endsWith(".md"), `master must be .md: ${masterName}`);
      assert.strictEqual(store.entries[0].artifactFormat, "markdown");
      const exported = readFileSync(exportTarget, "utf8");
      const lines = exported.split("\n");
      assert.strictEqual(
        lines[0],
        `<!-- scoutline artifact requestId=${requestId} schemaVersion=1 -->`,
      );
      assert.ok(lines.slice(1).join("\n").trim().length > 0, "markdown body must not be empty");
      // Export copy is byte-identical to the master.
      assert.strictEqual(exported, readFileSync(join(artifactsDir, masterName), "utf8"));
    } finally {
      rmSync(artifactsDir, { recursive: true, force: true });
      rmSync(exportDir, { recursive: true, force: true });
    }
  });

  it("--save-force overwrites a pre-existing export through the write-time recheck", async () => {
    const artifactsDir = makeTempDir("scoutline-save-t4-force-artifacts-");
    const exportDir = makeTempDir("scoutline-save-t4-force-export-");
    const exportTarget = join(exportDir, "report.json");
    writeFileSync(exportTarget, "stale");
    const log = [];
    const { adapter, stdout, stderr } = makeAdapter();
    try {
      const status = await main(
        ["search", "q", "--save", exportTarget, "--save-force"],
        baseDeps(adapter, log, { env: { SCOUTLINE_ARTIFACTS_DIR: artifactsDir } }),
      );
      assert.strictEqual(status, 0, `stderr=${JSON.stringify(stderr)}`);
      const exported = JSON.parse(readFileSync(exportTarget, "utf8"));
      assert.deepStrictEqual([...Object.keys(exported)].sort(), [
        "requestId",
        "result",
        "schemaVersion",
      ]);
      const { store } = readStore(artifactsDir);
      assert.strictEqual(store.entries[0].exportPath, exportTarget);
    } finally {
      rmSync(artifactsDir, { recursive: true, force: true });
      rmSync(exportDir, { recursive: true, force: true });
    }
  });

  it("non-capable commands still accept-and-drop --save: exit shape identical, store untouched", async () => {
    const artifactsDir = makeTempDir("scoutline-save-t4-noncap-artifacts-");
    const cacheDir = makeTempDir("scoutline-save-t4-noncap-cache-");
    const exportDir = makeTempDir("scoutline-save-t4-noncap-export-");
    try {
      const run = async (argv) => {
        const { adapter, stdout, stderr } = makeAdapter();
        const status = await main(
          argv,
          baseDeps(adapter, [], {
            env: { SCOUTLINE_CACHE_DIR: cacheDir, SCOUTLINE_ARTIFACTS_DIR: artifactsDir },
          }),
        );
        return { status, stdout, stderr };
      };
      const plain = await run(["cache", "stats"]);
      const saved = await run(["cache", "stats", "--save", join(exportDir, "r.json")]);
      assert.strictEqual(plain.status, 0, `plain stderr=${JSON.stringify(plain.stderr)}`);
      assert.strictEqual(saved.status, plain.status);
      assert.deepStrictEqual(saved.stdout, plain.stdout);
      assert.deepStrictEqual(
        readdirSync(artifactsDir),
        [],
        "a non-capable command must never write the artifacts store",
      );
    } finally {
      rmSync(artifactsDir, { recursive: true, force: true });
      rmSync(cacheDir, { recursive: true, force: true });
      rmSync(exportDir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// Issue #108: --save entries must distinguish served-live vs
// served-from-cache. Ported from the hermetic repro: zai unreachable
// (invoke always throws TimeoutError) but zai's response-cache entry is
// warm — the v2 partitioned key (variant A) or the v0.2 legacy
// read-through key (variant B). The command must succeed from cache and
// the log entry must pin { effective: "zai", servedFrom: "cache" } while
// zai's invoke never runs. Reader descriptor doubles mirror the
// production zai adapter: cacheIdentity computes the REAL v2 key via
// buildProviderCacheKey and one legacy candidate via
// buildLegacyReaderCacheKey; only the transport (invoke) is doubled.
// ---------------------------------------------------------------------------
const PROVENANCE_URL = "https://example.com/docs";
const PROVENANCE_API_KEY = "save-provenance-zai-key";
const PROVENANCE_FP = createHash("sha256").update(PROVENANCE_API_KEY).digest("hex");
const PROVENANCE_READER_TOOL = "scoutline.zai.reader.webReader";

function decodeReaderFetchResult(value) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  if (value.schemaVersion !== 1) return null;
  if (typeof value.url !== "string" || !value.url) return null;
  if (typeof value.finalUrl !== "string" || !value.finalUrl) return null;
  if (typeof value.content !== "string" || !value.content) return null;
  if (value.contentFormat !== "markdown" && value.contentFormat !== "text") return null;
  return value;
}

/** Reader double whose cacheIdentity mirrors the zai adapter: real v2 key + one legacy candidate. */
function makeProvenanceReaderDescriptor(
  id,
  { down = false, warm = "none" } = {},
  cache = null,
  invokeLog = null,
) {
  return {
    id,
    isConfigured: () => true,
    capabilities: () => new Set(["reader"]),
    create: () => ({
      id,
      reader: {
        fetch: {
          kind: "reader-fetch",
          validate() {},
          cacheIdentity(request) {
            const legacyArgs = { url: request.url };
            const legacyKey = buildLegacyReaderCacheKey(
              PROVENANCE_API_KEY,
              PROVENANCE_READER_TOOL,
              legacyArgs,
            );
            if (warm === "legacy" && cache) {
              cache.set(legacyKey, {
                title: "Cached docs",
                url: request.url,
                content: `cached body from ${id} (legacy key)`,
              });
            }
            if (warm === "v2" && cache) {
              // Seed exactly as a prior successful zai run would have: the
              // executor writes the normalized result under the v2 key
              // computed from this same request.
              cache.set(
                buildProviderCacheKey({
                  provider: id,
                  capability: "reader-reader-fetch",
                  credentialFingerprint: PROVENANCE_FP,
                  request,
                }),
                {
                  schemaVersion: 1,
                  url: request.url,
                  finalUrl: request.url,
                  title: "Cached docs (v2)",
                  content: `cached body from ${id} (v2 key)`,
                  contentFormat: "markdown",
                },
              );
            }
            return {
              provider: id,
              capability: "reader",
              operation: "reader-fetch",
              credentialFingerprint: PROVENANCE_FP,
              request,
              legacyCandidates: [
                {
                  key: legacyKey,
                  decode: (raw) => {
                    if (typeof raw !== "object" || raw === null) return null;
                    if (typeof raw.content !== "string" || !raw.content) return null;
                    return {
                      schemaVersion: 1,
                      url: request.url,
                      finalUrl: request.url,
                      title: typeof raw.title === "string" ? raw.title : null,
                      content: raw.content,
                      contentFormat: "markdown",
                    };
                  },
                },
              ],
            };
          },
          decodeCached: decodeReaderFetchResult,
          async invoke(request) {
            // Review nit 3: the invoke log makes the "must NOT run" pins
            // live — without the push, deepStrictEqual(invokeLog, []) was
            // vacuously true.
            if (invokeLog) invokeLog.push(id);
            if (down) {
              throw new TimeoutError(`simulated outage: ${id} unreachable (ECONNREFUSED)`);
            }
            return {
              schemaVersion: 1,
              url: request.url,
              finalUrl: request.url,
              title: "Live docs",
              content: `live body from ${id}`,
              contentFormat: "markdown",
            };
          },
        },
      },
    }),
  };
}

async function runProvenanceScenario({ warm }) {
  const artifactsDir = makeTempDir("scoutline-save-108-provenance-");
  const invokeLog = [];
  try {
    const store = new Map();
    const cache = {
      async get(key) {
        return store.has(key) ? store.get(key) : null;
      },
      async set(key, value) {
        store.set(key, value);
      },
    };
    const { adapter, stdout, stderr } = makeAdapter();
    const status = await main(
      ["read", PROVENANCE_URL, "--save"],
      hermeticMainDeps({
        invocation: adapter,
        env: { SCOUTLINE_ARTIFACTS_DIR: artifactsDir },
        readerCache: cache,
        providerDescriptors: [
          makeProvenanceReaderDescriptor("zai", { down: true, warm }, cache, invokeLog),
          makeProvenanceReaderDescriptor("tavily", {}, cache, invokeLog),
        ],
      }),
    );
    const log = JSON.parse(readFileSync(join(artifactsDir, "index.json"), "utf8"));
    // History-journal T3: read journals too; the #108 provenance pins
    // read the SAVE entry.
    const entry = log.entries.find((e) => e.kind === "save");
    return { status, invokeLog, entry, stdout, stderr };
  } finally {
    rmSync(artifactsDir, { recursive: true, force: true });
  }
}

describe("save entries distinguish served-live vs served-from-cache (issue #108)", () => {
  it("variant A: zai v2-partitioned cache warm + zai unreachable — entry pins servedFrom:'cache'", async () => {
    const out = await runProvenanceScenario({ warm: "v2" });
    assert.strictEqual(out.status, 0, `stderr=${JSON.stringify(out.stderr)}`);
    assert.deepStrictEqual(out.invokeLog, [], "zai invoke must NOT run (v2 cache hit)");
    assert.strictEqual(
      JSON.parse(out.stdout[0]).content,
      "cached body from zai (v2 key)",
      "stdout served zai's cached body",
    );
    assert.deepStrictEqual(
      out.entry.provider,
      {
        mode: "single",
        requested: "zai",
        effective: "zai",
        servedFrom: "cache",
      },
      "entry must say zai's cache served while zai was never contacted",
    );
  });

  it("variant B: zai legacy v0.2 read-through warm + zai unreachable — entry pins servedFrom:'cache'", async () => {
    const out = await runProvenanceScenario({ warm: "legacy" });
    assert.strictEqual(out.status, 0, `stderr=${JSON.stringify(out.stderr)}`);
    assert.deepStrictEqual(out.invokeLog, [], "zai invoke must NOT run (legacy read-through hit)");
    assert.strictEqual(
      JSON.parse(out.stdout[0]).content,
      "cached body from zai (legacy key)",
      "stdout served zai's legacy-cached body",
    );
    assert.deepStrictEqual(
      out.entry.provider,
      {
        mode: "single",
        requested: "zai",
        effective: "zai",
        servedFrom: "cache",
      },
      "entry must say zai's cache served (legacy read-through) while zai was never contacted",
    );
  });

  it("control: cold cache + zai unreachable — live tavily fallback pins servedFrom:'live'", async () => {
    const out = await runProvenanceScenario({ warm: "none" });
    assert.strictEqual(out.status, 0, `stderr=${JSON.stringify(out.stderr)}`);
    // Review nit 3: was a dead `|| true` assert. zai is the registry-first
    // effective — the executor must attempt it (and its invoke must throw)
    // before tavily serves live.
    assert.ok(out.invokeLog.includes("zai"), "control: zai must be attempted (and fail)");
    assert.ok(out.invokeLog.includes("tavily"), "control: tavily must serve live");
    assert.deepStrictEqual(
      out.entry.provider,
      {
        mode: "single",
        requested: "zai",
        effective: "tavily",
        servedFrom: "live",
      },
      "live fallback attributes the actual server with servedFrom:'live'",
    );
  });
});

// ---------------------------------------------------------------------------
// Review round 3 (PR #111): replace the vacuous requestId self-comparison
// with a real assertion on the journal entry's own identity.
// ---------------------------------------------------------------------------

describe("review r3: save+journal pin has teeth (cubic P3)", () => {
  it("the journal entry's requestId is a distinct, non-empty id; the saveRef is the cross-link", async () => {
    // The existing T4 pin above already builds the store; here we pin
    // the corrected assertion shape directly against the seam contract:
    // entry[1].requestId must be a non-empty string DIFFERENT from the
    // run's requestId, and entry[1].saveRef must equal the run's.
    const { buildJournalEntry } = await import("../dist/lib/journal.js");
    const runId = "20260908T120000Z-cafe";
    const entry = buildJournalEntry({
      capability: "search",
      provider: { mode: "single", effective: "zai", servedFrom: "live" },
      query: "q",
      cacheKey: "k",
      skeleton: { results: [] },
      now: () => 1788868800000,
      saveRef: runId,
    });
    assert.ok(entry.requestId.length > 0, "journal entry mints its own requestId");
    assert.notStrictEqual(entry.requestId, runId, "journal id is distinct from the run's");
    assert.strictEqual(entry.saveRef, runId, "saveRef is the cross-link");
  });
});

// ---------------------------------------------------------------------------
// Review batch 1 (PR #111, macroscope cubic P2): the log's exportPath must
// be ABSOLUTE — a relative --save value is resolved against the invoking
// process's cwd at save time, so a later `history` read or a
// `history clear --all` sweep never re-resolves it in some other working
// directory. The stderr notice keeps the relative form the user typed.
// ---------------------------------------------------------------------------
describe("review A2: a relative --save path is logged absolute", () => {
  it("resolves the relative export target against cwd for the log; the notice keeps the relative form", async () => {
    const artifactsDir = makeTempDir("scoutline-save-a2-relative-artifacts-");
    const exportDir = makeTempDir("scoutline-save-a2-relative-export-");
    // A path relative to THIS cwd that lands inside the throwaway export
    // dir: no chdir, nothing written to the repo working tree.
    const relativeTarget = relative(process.cwd(), join(exportDir, "report.json"));
    const log = [];
    const { adapter, stdout, stderr } = makeAdapter();
    try {
      const status = await main(
        ["search", "q", "--save", relativeTarget],
        baseDeps(adapter, log, { env: { SCOUTLINE_ARTIFACTS_DIR: artifactsDir } }),
      );
      assert.strictEqual(status, 0, `stderr=${JSON.stringify(stderr)}`);
      const { requestId, store } = readStore(artifactsDir);
      const saveEntry = store.entries.find((e) => e.kind === "save");
      assert.strictEqual(
        saveEntry.exportPath,
        resolve(relativeTarget),
        "the log carries the cwd-resolved ABSOLUTE path",
      );
      assert.strictEqual(saveEntry.exportPath, join(exportDir, "report.json"));
      // The user-facing notice still shows the relative form.
      const notice = stderr.find((line) => line.includes(requestId));
      assert.ok(notice, `no notice carrying the requestId; stderr=${JSON.stringify(stderr)}`);
      assert.ok(notice.includes(relativeTarget), `notice must show the relative form: ${notice}`);
    } finally {
      rmSync(artifactsDir, { recursive: true, force: true });
      rmSync(exportDir, { recursive: true, force: true });
    }
  });
});
