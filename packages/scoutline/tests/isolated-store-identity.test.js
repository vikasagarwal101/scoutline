/**
 * Isolated store identity (#364).
 *
 * `--isolated` keys three per-process stores — the response cache, the
 * tool-discovery cache and the `--save` artifact store — off one shared
 * `isolated/<pid>-<token>` segment. The numeric PID is an inspection hint;
 * the token keeps two independent processes apart, because two processes in
 * different PID namespaces can both be PID 1 while sharing a mounted home or
 * an explicit store root.
 *
 * The old `isolated/<pid>` naming is established by SOURCE: at 9571c8aa both
 * `artifacts.ts` and `cache.ts` joined `"isolated"` with the bare pid. Nothing
 * here recreates the cross-process access. Resolver rows use synthetic
 * platforms with an equal numeric PID, the legacy fixtures are written by this
 * process into its own scratch root, and the only other processes are
 * children that compute a path string and touch no store. Every row that goes
 * on to touch a store first asserts a path, so a weakened identity stops the
 * row before anything is read or written.
 *
 * Pins:
 *   1. Synthetic equal-PID platforms with different tokens resolve to
 *      different directories in all three stores; one platform resolves to
 *      the same directory every time.
 *   2. All three stores share one segment for one platform.
 *   3. Non-isolated resolution ignores pid and token; a malformed token
 *      stays inert there. Explicit roots nest.
 *   4. The live token is random per process and fixed for the process,
 *      generated on the first isolated use only.
 *   5. An injected token must be a string that is a safe single path
 *      component. Anything else that is supplied is rejected by type, never
 *      coerced; only an omitted token selects the process token.
 *   6. Identity is never read from the environment.
 *   7. Static: exactly one builder joins `"isolated"` onto a path.
 *   8. The reported response-cache scenario through the real cache seam: a
 *      second PID-1 identity misses the first one's entry and reaches
 *      transport. This row is for the fixed build only.
 *   9. Legacy `isolated/<pid>` directories stay where they are — skipped by
 *      the non-isolated views, never reopened by an isolated run with the
 *      same numeric PID, and still open to explicit inspection.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { main } from "../dist/index.js";
import {
  resolveResponseCacheDirPure,
  resolveToolCacheDirPure,
  createFileResponseCache,
  readCacheInDir,
  cacheStats,
  clearAllCaches,
  pruneCaches,
} from "../dist/lib/cache.js";
import { resolveArtifactsDir } from "../dist/lib/artifacts.js";
import { hermeticMainDeps } from "./helpers/hermetic-main.js";

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const execFileAsync = promisify(execFile);

const DAY_MS = 24 * 60 * 60 * 1000;
const PROBE = "/probe-store-root";

/** The three resolvers, each handed the same env stamp and platform. */
const STORES = [
  {
    name: "response cache",
    isolatedEnv: { SCOUTLINE_CACHE_DIR: PROBE, SCOUTLINE_ISOLATED: "1" },
    plainEnv: { SCOUTLINE_CACHE_DIR: PROBE },
    shared: path.join(PROBE, "cache"),
    resolve: (env, platform) => resolveResponseCacheDirPure(env, platform),
  },
  {
    name: "tool cache",
    isolatedEnv: { SCOUTLINE_CACHE_DIR: PROBE, SCOUTLINE_ISOLATED: "1" },
    plainEnv: { SCOUTLINE_CACHE_DIR: PROBE },
    shared: path.join(PROBE, "tools"),
    resolve: (env, platform) => resolveToolCacheDirPure(env, platform),
  },
  {
    name: "artifact store",
    isolatedEnv: { SCOUTLINE_ARTIFACTS_DIR: PROBE, SCOUTLINE_ISOLATED: "1" },
    plainEnv: { SCOUTLINE_ARTIFACTS_DIR: PROBE },
    shared: PROBE,
    resolve: (env, platform) => resolveArtifactsDir(env, platform),
  },
];

// Two independent processes that both report PID 1 (separate PID namespaces).
const NAMESPACE_A = { platform: "linux", homedir: "/home/probe", pid: 1, isolatedToken: "namespace-a" };
const NAMESPACE_B = { platform: "linux", homedir: "/home/probe", pid: 1, isolatedToken: "namespace-b" };

/** A platform with neither pid nor token injected: the live process supplies both. */
const LIVE = { platform: process.platform, homedir: "/home/probe" };

function segment(dir) {
  return path.basename(dir);
}

function scratch(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

const CACHE_SWITCHES = ["SCOUTLINE_CACHE", "ZAI_CACHE", "SCOUTLINE_CACHE_TTL_MS", "ZAI_CACHE_TTL_MS"];

/**
 * `readCacheInDir` honours the ambient cache switches. Rows that read through
 * it pin the defaults (enabled, 24h) so a caller's SCOUTLINE_CACHE=0 cannot
 * fail them before they verify anything, and restore the switches after.
 */
async function withDefaultCacheEnv(run) {
  const saved = CACHE_SWITCHES.map((name) => [name, process.env[name]]);
  for (const name of CACHE_SWITCHES) delete process.env[name];
  try {
    return await run();
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

function makeAdapter() {
  const stdout = [];
  const stderr = [];
  const adapter = {
    stdoutIsTTY: false,
    stdinIsTTY: false,
    environmentOutputMode: "data",
    readStdin: async () => "",
    writeStdout: (value) => stdout.push(value),
    writeStderr: (value) => stderr.push(value),
    runQuietly: async (op) => op(),
    setExitCode: () => {},
  };
  return { adapter, stdout, stderr };
}

async function history(argv, env) {
  const { adapter, stdout, stderr } = makeAdapter();
  const status = await main(argv, hermeticMainDeps({ invocation: adapter, env }));
  assert.equal(status, 0, `exit ${status}; stderr=${JSON.stringify(stderr)}`);
  return JSON.parse(stdout[0]);
}

/** The request ids `history list` reports for a store — summary rows carry no query text. */
async function listIds(env, argv = ["history", "list"]) {
  const report = await history(argv, env);
  return report.entries.map((entry) => entry.requestId);
}

function* sourceFiles(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* sourceFiles(full);
    else if (entry.name.endsWith(".ts")) yield full;
  }
}

describe("isolated store segment: equal numeric PID, different identities (#364)", () => {
  for (const store of STORES) {
    it(`${store.name}: two PID-1 processes with different tokens get different directories`, () => {
      const a = store.resolve(store.isolatedEnv, NAMESPACE_A);
      const b = store.resolve(store.isolatedEnv, NAMESPACE_B);
      assert.equal(a, path.join(store.shared, "isolated", "1-namespace-a"));
      assert.equal(b, path.join(store.shared, "isolated", "1-namespace-b"));
      assert.notEqual(a, b, "an equal numeric PID must not merge two independent stores");
    });

    it(`${store.name}: one platform resolves to the same directory every time`, () => {
      const first = store.resolve(store.isolatedEnv, NAMESPACE_A);
      assert.equal(store.resolve(store.isolatedEnv, NAMESPACE_A), first);
      assert.equal(store.resolve(store.isolatedEnv, { ...NAMESPACE_A }), first);
    });

    it(`${store.name}: the pid is still part of the key`, () => {
      const other = store.resolve(store.isolatedEnv, { ...NAMESPACE_A, pid: 2 });
      assert.equal(other, path.join(store.shared, "isolated", "2-namespace-a"));
    });

    it(`${store.name}: non-isolated resolution ignores pid and token — a malformed token stays inert`, () => {
      // The seam is consulted only inside the isolated branch, so without
      // isolation a supplied token is never validated, however malformed.
      const malformed = [
        { pid: 1, isolatedToken: "" },
        { pid: 1, isolatedToken: "two/parts" },
        { pid: 1, isolatedToken: 123 },
        { pid: 1, isolatedToken: null },
      ];
      for (const platform of [NAMESPACE_A, NAMESPACE_B, LIVE, ...malformed]) {
        assert.equal(store.resolve(store.plainEnv, platform), store.shared);
      }
    });

    it(`${store.name}: an explicit root still holds the isolated directory`, () => {
      const env = { ...store.isolatedEnv, SCOUTLINE_ISOLATED: "true" };
      assert.equal(store.resolve(env, NAMESPACE_A), path.join(store.shared, "isolated", "1-namespace-a"));
    });
  }

  it("all three stores share one segment for one platform", () => {
    const segments = new Set(STORES.map((store) => segment(store.resolve(store.isolatedEnv, NAMESPACE_A))));
    assert.deepEqual([...segments], ["1-namespace-a"]);
    const live = new Set(STORES.map((store) => segment(store.resolve(store.isolatedEnv, LIVE))));
    assert.equal(live.size, 1, `live segment drifted across stores: ${[...live].join(", ")}`);
  });
});

describe("the live token is random per process and fixed for the process", () => {
  const liveDir = () => resolveResponseCacheDirPure(
    { SCOUTLINE_CACHE_DIR: PROBE, SCOUTLINE_ISOLATED: "1" },
    LIVE,
  );
  const tokenOf = (dir, pid) => segment(dir).slice(`${pid}-`.length);

  it("starts with this pid, is not the bare pid, and never changes", () => {
    const dir = liveDir();
    assert.ok(segment(dir).startsWith(`${process.pid}-`), `segment ${segment(dir)} lacks the pid hint`);
    assert.notEqual(segment(dir), `${process.pid}`, "the bare-pid segment is the collision");
    assert.equal(liveDir(), dir);
    assert.equal(liveDir(), dir);
  });

  it("differs from another real process's token", async () => {
    const childModule = pathToFileURL(path.join(PACKAGE_ROOT, "dist", "lib", "cache.js")).href;
    const script = `
      import path from "node:path";
      import { resolveResponseCacheDirPure } from ${JSON.stringify(childModule)};
      const dir = resolveResponseCacheDirPure(
        { SCOUTLINE_CACHE_DIR: ${JSON.stringify(PROBE)}, SCOUTLINE_ISOLATED: "1" },
        { platform: process.platform, homedir: "/home/probe" },
      );
      process.stdout.write(JSON.stringify({ pid: process.pid, segment: path.basename(dir) }));
    `;
    const { stdout } = await execFileAsync(process.execPath, ["-e", script], { cwd: PACKAGE_ROOT });
    const child = JSON.parse(stdout);
    assert.ok(child.segment.startsWith(`${child.pid}-`), `child segment ${child.segment} lacks its pid`);
    assert.notEqual(
      tokenOf(child.segment, child.pid),
      tokenOf(liveDir(), process.pid),
      "two processes must not share a token",
    );
  });

  it("is generated on the first isolated use only — never for a shared store, never twice", async () => {
    const childModule = pathToFileURL(path.join(PACKAGE_ROOT, "dist", "lib", "cache.js")).href;
    const script = `
      (async () => {
        const crypto = require("node:crypto");
        let calls = 0;
        const real = crypto.randomUUID;
        crypto.randomUUID = () => { calls += 1; return real(); };
        const { resolveResponseCacheDirPure } = await import(${JSON.stringify(childModule)});
        const platform = { platform: process.platform, homedir: "/home/probe" };
        const plain = { SCOUTLINE_CACHE_DIR: ${JSON.stringify(PROBE)} };
        const isolated = { ...plain, SCOUTLINE_ISOLATED: "1" };
        resolveResponseCacheDirPure(plain, platform);
        resolveResponseCacheDirPure(plain, platform);
        const afterShared = calls;
        const first = resolveResponseCacheDirPure(isolated, platform);
        const afterFirstIsolated = calls;
        const again = resolveResponseCacheDirPure(isolated, platform);
        process.stdout.write(JSON.stringify({ afterShared, afterFirstIsolated, afterAgain: calls, same: first === again }));
      })().catch((error) => { console.error(error); process.exitCode = 2; });
    `;
    const { stdout } = await execFileAsync(process.execPath, ["-e", script], { cwd: PACKAGE_ROOT });
    assert.deepEqual(JSON.parse(stdout), { afterShared: 0, afterFirstIsolated: 1, afterAgain: 1, same: true });
  });
});

describe("an injected token must be a safe single path component", () => {
  const env = { SCOUTLINE_CACHE_DIR: PROBE, SCOUTLINE_ISOLATED: "1" };

  it("rejects anything that is not one plain path segment", () => {
    const rejected = [
      "",
      ".",
      "..",
      ".hidden",
      "two/parts",
      "two\\parts",
      `nul\0byte`,
      "has space",
      "drive:letter",
      "x".repeat(65),
    ];
    for (const isolatedToken of rejected) {
      for (const resolve of [resolveResponseCacheDirPure, resolveToolCacheDirPure]) {
        assert.throws(
          () => resolve(env, { ...LIVE, pid: 1, isolatedToken }),
          /isolated store token/,
          `${JSON.stringify(isolatedToken)} must be rejected`,
        );
      }
      assert.throws(
        () => resolveArtifactsDir({ ...env, SCOUTLINE_ARTIFACTS_DIR: PROBE }, { ...LIVE, pid: 1, isolatedToken }),
        /isolated store token/,
        `${JSON.stringify(isolatedToken)} must be rejected`,
      );
    }
  });

  it("accepts a plain component; an omitted token selects the process token", () => {
    for (const isolatedToken of ["a", "namespace-a", "A_b-9", "x".repeat(64)]) {
      assert.equal(
        resolveResponseCacheDirPure(env, { ...LIVE, pid: 1, isolatedToken }),
        path.join(PROBE, "cache", "isolated", `1-${isolatedToken}`),
      );
    }
    const omitted = resolveResponseCacheDirPure(env, { ...LIVE, pid: 1 });
    assert.equal(
      resolveResponseCacheDirPure(env, { ...LIVE, pid: 1, isolatedToken: undefined }),
      omitted,
      "an explicit undefined is the same as an omitted token",
    );
    assert.ok(omitted.startsWith(path.join(PROBE, "cache", "isolated", "1-")));
  });

  it("rejects a supplied non-string token without coercing it — the number 123 is not the string \"123\"", () => {
    const stringDir = resolveResponseCacheDirPure(env, { ...LIVE, pid: 1, isolatedToken: "123" });
    assert.equal(stringDir, path.join(PROBE, "cache", "isolated", "1-123"));
    // Every conversion hook throws: building the error must call none of them.
    const poison = {
      toString: () => {
        throw new Error("toString was coerced");
      },
      valueOf: () => {
        throw new Error("valueOf was coerced");
      },
      [Symbol.toPrimitive]: () => {
        throw new Error("toPrimitive was coerced");
      },
    };
    const nonStrings = [
      [123, "number"],
      [true, "boolean"],
      [["123"], "object"],
      [{ toString: () => "123" }, "object"],
      [10n, "bigint"],
      [Symbol("123"), "symbol"],
      [null, "object"],
      [poison, "object"],
    ];
    const resolvers = [
      (platform) => resolveResponseCacheDirPure(env, platform),
      (platform) => resolveToolCacheDirPure(env, platform),
      (platform) => resolveArtifactsDir({ ...env, SCOUTLINE_ARTIFACTS_DIR: PROBE }, platform),
    ];
    for (const [isolatedToken, type] of nonStrings) {
      for (const resolve of resolvers) {
        assert.throws(
          () => resolve({ ...LIVE, pid: 1, isolatedToken }),
          (error) => error instanceof Error && error.message === `Invalid isolated store token: ${type}`,
          `a ${type} token must be rejected, named by type only`,
        );
      }
    }
  });
});

describe("identity is never read from the environment", () => {
  it("extra environment keys do not move the isolated directory", () => {
    const clean = { SCOUTLINE_CACHE_DIR: PROBE, SCOUTLINE_ISOLATED: "1" };
    const mined = {
      ...clean,
      SCOUTLINE_ISOLATED_TOKEN: "deadbeef",
      SCOUTLINE_PID: "1",
      SCOUTLINE_PROCESS_IDENTITY: "deadbeef",
      PID: "1",
    };
    assert.equal(resolveResponseCacheDirPure(mined, LIVE), resolveResponseCacheDirPure(clean, LIVE));
    assert.equal(resolveToolCacheDirPure(mined, LIVE), resolveToolCacheDirPure(clean, LIVE));
    assert.equal(
      resolveArtifactsDir({ ...mined, SCOUTLINE_ARTIFACTS_DIR: PROBE }, LIVE),
      resolveArtifactsDir({ ...clean, SCOUTLINE_ARTIFACTS_DIR: PROBE }, LIVE),
    );
  });
});

describe("the reported response-cache scenario, through the real cache seam", () => {
  it("a second PID-1 identity misses the first one's entry and reaches transport", () => withDefaultCacheEnv(async () => {
    // Path first: if the identities ever shared a directory, this row stops
    // here, before the cache seam touches any store.
    const probe = { SCOUTLINE_CACHE_DIR: PROBE, SCOUTLINE_ISOLATED: "1" };
    assert.notEqual(
      resolveResponseCacheDirPure(probe, NAMESPACE_A),
      resolveResponseCacheDirPure(probe, NAMESPACE_B),
      "path guard: the two identities must not share a directory",
    );
    const root = scratch("scoutline-364-scenario-");
    try {
      const isolatedEnv = { SCOUTLINE_CACHE_DIR: root, SCOUTLINE_ISOLATED: "1" };
      const key = "v2.search.parallel.fp.hash.json";
      let transportCalls = 0;
      const transport = async (who) => {
        transportCalls += 1;
        return { served: who };
      };
      const cacheOf = (platform) => createFileResponseCache(resolveResponseCacheDirPure(isolatedEnv, platform));

      const first = cacheOf(NAMESPACE_A);
      assert.equal(await first.get(key), null);
      await first.set(key, await transport("A"));
      assert.equal(transportCalls, 1);
      assert.deepEqual(await first.get(key), { served: "A" });
      assert.equal(transportCalls, 1, "A re-reads its own entry without transport");

      const second = cacheOf(NAMESPACE_B);
      assert.equal(await second.get(key), null, "B must not find A's response");
      await second.set(key, await transport("B"));
      assert.equal(transportCalls, 2, "B must reach transport instead of reusing A's result");
      assert.deepEqual(await second.get(key), { served: "B" });
      assert.deepEqual(await first.get(key), { served: "A" }, "A's entry is untouched");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }));
});

describe("static: one shared builder owns the isolated segment", () => {
  it("is the only place that joins \"isolated\" onto a path", () => {
    const cacheSource = fs.readFileSync(path.join(PACKAGE_ROOT, "src", "lib", "cache.ts"), "utf8");
    const declaration = cacheSource.indexOf("export function isolatedStoreDir(");
    assert.ok(declaration >= 0, "isolatedStoreDir must be exported from src/lib/cache.ts");
    const builderStart = declaration;
    const builderEnd = cacheSource.indexOf("\n}", declaration);
    assert.ok(builderEnd > builderStart, "isolatedStoreDir body not found");

    const joins = [];
    for (const file of sourceFiles(path.join(PACKAGE_ROOT, "src"))) {
      const source = fs.readFileSync(file, "utf8");
      for (const match of source.matchAll(/path\.join\([^)]*"isolated"/g)) {
        const relative = path.relative(PACKAGE_ROOT, file);
        if (relative !== path.join("src", "lib", "cache.ts")) joins.push(`${relative}:${match.index}`);
        else if (match.index < builderStart || match.index > builderEnd) joins.push(`${relative}:${match.index}`);
      }
    }
    assert.deepEqual(joins, [], "every isolated path must come from isolatedStoreDir");

    const builder = cacheSource.slice(builderStart, builderEnd);
    assert.match(builder, /path\.join\(baseDir, "isolated", /);
    assert.match(builder, /-\$\{token\}/, "the segment must carry pid AND token");
  });
});

describe("legacy isolated/<pid> directories stay where they are", () => {
  const LEGACY = String(process.pid);

  it("an isolated run with the same numeric PID never resolves onto the legacy cache directory", () => withDefaultCacheEnv(async () => {
    const root = scratch("scoutline-364-legacy-cache-");
    try {
      const legacyDir = path.join(root, "cache", "isolated", LEGACY);
      const key = "v2.search.zai.fp.hash.json";
      fs.mkdirSync(legacyDir, { recursive: true });
      fs.writeFileSync(path.join(legacyDir, key), JSON.stringify({ ts: Date.now(), data: { legacy: true } }));

      const env = { SCOUTLINE_CACHE_DIR: root, SCOUTLINE_ISOLATED: "1" };
      const withLiveToken = resolveResponseCacheDirPure(env, { ...LIVE, pid: process.pid });
      const withFreshToken = resolveResponseCacheDirPure(env, { ...LIVE, pid: process.pid, isolatedToken: "fresh" });
      assert.notEqual(withLiveToken, legacyDir, "a new isolated store must not reopen the legacy directory");
      assert.notEqual(withFreshToken, legacyDir);

      assert.deepEqual(await readCacheInDir(withLiveToken, key), null, "the legacy entry must not be readable");
      assert.deepEqual(await readCacheInDir(withFreshToken, key), null);
      assert.deepEqual(await readCacheInDir(legacyDir, key), { legacy: true }, "control: the fixture is readable");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }));

  it("cache stats/clear/prune skip a legacy subtree and still act on the shared level", async () => {
    const root = scratch("scoutline-364-legacy-views-");
    const previous = process.env.SCOUTLINE_CACHE_DIR;
    process.env.SCOUTLINE_CACHE_DIR = root;
    try {
      const legacyResponse = path.join(root, "cache", "isolated", LEGACY);
      const legacyTools = path.join(root, "tools", "isolated", LEGACY);
      const expired = { ts: Date.now() - 10 * DAY_MS, data: { legacy: true } };
      const expiredTools = { version: 2, timestamp: Date.now() - 10 * DAY_MS, tools: [] };
      fs.mkdirSync(legacyResponse, { recursive: true });
      fs.mkdirSync(legacyTools, { recursive: true });
      fs.mkdirSync(path.join(root, "cache"), { recursive: true });
      fs.mkdirSync(path.join(root, "tools"), { recursive: true });
      fs.writeFileSync(path.join(legacyResponse, "expired.json"), JSON.stringify(expired));
      fs.writeFileSync(path.join(legacyTools, "tools-legacy.json"), JSON.stringify(expiredTools));
      // Controls at the shared level: the same kind of entry, one level up.
      fs.writeFileSync(path.join(root, "cache", "control.json"), JSON.stringify(expired));
      fs.writeFileSync(path.join(root, "tools", "tools-control.json"), JSON.stringify(expiredTools));

      const stats = await cacheStats();
      assert.equal(stats.responseCache.entries, 1, "only the shared-level control is counted");
      assert.equal(stats.toolCache.entries, 1, "only the shared-level control is counted");

      await pruneCaches({ olderThanMs: 0 });
      assert.equal(fs.existsSync(path.join(root, "cache", "control.json")), false, "control: expired entries are pruned");
      assert.equal(fs.existsSync(path.join(root, "tools", "tools-control.json")), false, "control: expired entries are pruned");
      assert.deepEqual(fs.readFileSync(path.join(legacyResponse, "expired.json"), "utf8"), JSON.stringify(expired), "prune must leave the legacy subtree alone");
      assert.deepEqual(fs.readFileSync(path.join(legacyTools, "tools-legacy.json"), "utf8"), JSON.stringify(expiredTools), "prune must leave the legacy subtree alone");

      fs.writeFileSync(path.join(root, "cache", "control.json"), JSON.stringify(expired));
      fs.writeFileSync(path.join(root, "tools", "tools-control.json"), JSON.stringify(expiredTools));
      await clearAllCaches();
      assert.equal(fs.existsSync(path.join(root, "cache", "control.json")), false, "control: shared entries are cleared");
      assert.equal(fs.existsSync(path.join(root, "tools", "tools-control.json")), false, "control: shared entries are cleared");
      assert.equal(fs.existsSync(path.join(legacyResponse, "expired.json")), true, "clear must leave the legacy subtree alone");
      assert.equal(fs.existsSync(path.join(legacyTools, "tools-legacy.json")), true, "clear must leave the legacy subtree alone");
    } finally {
      if (previous === undefined) delete process.env.SCOUTLINE_CACHE_DIR;
      else process.env.SCOUTLINE_CACHE_DIR = previous;
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("a legacy artifact store is inspectable by explicit root and is left alone by an isolated run", async () => {
    const root = scratch("scoutline-364-legacy-artifacts-");
    try {
      // Written through an explicit root, which is how a reader reaches a
      // retained store: the file set is the production writer's.
      const legacyDir = path.join(root, "isolated", LEGACY);
      await history(["history", "note", "--capability", "search", "legacy note"], { SCOUTLINE_ARTIFACTS_DIR: legacyDir });
      const legacyLogBytes = fs.readFileSync(path.join(legacyDir, "index.json"));
      const legacyIds = await listIds({ SCOUTLINE_ARTIFACTS_DIR: legacyDir });
      assert.equal(legacyIds.length, 1, "explicit root must still list the retained entry");

      // The shared level above it never lists the legacy subtree.
      assert.deepEqual(await listIds({ SCOUTLINE_ARTIFACTS_DIR: root }), []);

      // An isolated run in this process has the SAME numeric PID as the
      // legacy directory name: it must open its own store, not the legacy one.
      const isolatedEnv = { SCOUTLINE_ARTIFACTS_DIR: root };
      // Path first: if the isolated store ever resolved onto the legacy
      // directory, this row stops here, before anything is read or written.
      assert.notEqual(
        resolveArtifactsDir({ ...isolatedEnv, SCOUTLINE_ISOLATED: "1" }, {}),
        legacyDir,
        "a same-PID isolated run must not resolve onto the legacy store",
      );
      assert.deepEqual(await listIds(isolatedEnv, ["--isolated", "history", "list"]), []);
      await history(
        ["--isolated", "history", "note", "--capability", "search", "fresh note"],
        isolatedEnv,
      );
      const names = fs.readdirSync(path.join(root, "isolated")).sort();
      assert.equal(names.length, 2, `isolated/ must hold the legacy store and the new one: ${names.join(", ")}`);
      const fresh = names.filter((name) => name !== LEGACY);
      assert.equal(fresh.length, 1);
      assert.ok(fresh[0].startsWith(`${LEGACY}-`), `new store ${fresh[0]} must carry the pid and a token`);
      assert.deepEqual(
        fs.readFileSync(path.join(legacyDir, "index.json")),
        legacyLogBytes,
        "an isolated write must not touch the legacy store",
      );
      const isolatedIds = await listIds(isolatedEnv, ["--isolated", "history", "list"]);
      assert.equal(isolatedIds.length, 1, "the isolated run sees exactly its own entry");
      assert.equal(legacyIds.includes(isolatedIds[0]), false, "the isolated run must not list the legacy entry");
      assert.deepEqual(await listIds({ SCOUTLINE_ARTIFACTS_DIR: legacyDir }), legacyIds, "legacy store still inspectable, unchanged");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
