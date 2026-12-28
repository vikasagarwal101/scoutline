/**
 * T4 — watch add/list/remove command surface (watch-temporal-diff lane B).
 *
 * Pins:
 *   1. Hermetic main()-driven dispatch: SCOUTLINE_WATCH_DIR isolated per
 *      suite-scoped tmp dir, injected loadScoutlineConfig THROWS if
 *      called (watch is credential-free, dispatched before the config
 *      load — the archive/fetch precedent).
 *   2. add: entry shape (id/name/type/url/keep/createdAt), default name
 *      = host+path slug, --name, --keep bounds (CLI gate + store gate),
 *      http(s) URL validation, duplicate-name ValidationError.
 *   3. list: data envelope {schemaVersion, total, targets}.
 *   4. remove: by name AND by id; default keeps the per-target evidence
 *      dir, --purge deletes it; unknown target ValidationError.
 *   5. Parse-time guard: --isolated + watch subcommand = ValidationError;
 *      help/bare watch still render help.
 *   6. Terminal subcommand string (byte-pinned) and MAIN_HELP rows.
 *
 * Nothing reads process.env; nothing touches ~/.scoutline.
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import * as http from "node:http";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { main } from "../dist/index.js";
import { WATCH_HELP, parseWatchArgs } from "../dist/commands/watch.js";
import { useTempConfigDir } from "./helpers/config-dir-pin.js";
import { withTempDir } from "./helpers/temp-dir.js";

useTempConfigDir();
import {
  addTarget,
  appendChangeLog,
  listSnapshots,
  listTargets,
  readChangeLog,
  WATCH_CHANGELOG_FILENAME,
  WATCH_REGISTRY_FILENAME,
} from "../dist/lib/watch-store.js";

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
    setExitCode: (code) => {},
  };
  return { adapter, stdout, stderr };
}

/**
 * #667 production twin of `makeAdapter`: the Node adapter's `writeStdout`
 * writes `value + "\n"` (it owns the line terminator), which the verbatim
 * mock hid — the jsonl feed's double newline only reproduces here.
 */
function makeLineAdapter() {
  const made = makeAdapter();
  return {
    ...made,
    adapter: { ...made.adapter, writeStdout: (v) => made.stdout.push(v + "\n") },
  };
}

/** One main() run against the suite-scoped watch root (per-test tmp subdir). */
function makeRunner(watchRoot, now, make = makeAdapter) {
  return async (argv) => {
    const { adapter, stdout, stderr } = make();
    const code = await main(argv, {
      invocation: adapter,
      env: { SCOUTLINE_WATCH_DIR: watchRoot },
      // Must never be reached: watch dispatches before the config load.
      loadScoutlineConfig: () => {
        throw new Error("Should not be called!");
      },
      ...(now ? { now } : {}),
    });
    return { code, stdout: stdout.join(""), stderr: stderr.join("") };
  };
}

describe("scoutline watch command (T4)", () => {
  let watchRoot;
  let run;

  before(async () => {
    watchRoot = await fs.mkdtemp(path.join(os.tmpdir(), "scoutline-watch-cmd-"));
    run = makeRunner(watchRoot);
  });

  after(async () => {
    await fs.rm(watchRoot, { recursive: true, force: true }).catch(() => {});
  });

  describe("Option Parsing & Validation", () => {
    it("parses add/list/remove argument shapes", () => {
      const parsed = parseWatchArgs([
        "add",
        "https://example.com/docs",
        "--name",
        "docs",
        "--keep",
        "10",
      ]);
      assert.equal(parsed.subcommand, "add");
      assert.equal(parsed.positional[0], "https://example.com/docs");
      assert.equal(parsed.flags.name, "docs");
      assert.equal(parsed.flags.keep, "10");

      assert.equal(parseWatchArgs(["list"]).subcommand, "list");
      const remove = parseWatchArgs(["remove", "docs", "--purge"]);
      assert.equal(remove.subcommand, "remove");
      assert.equal(remove.positional[0], "docs");
      assert.equal(remove.flags.purge, true);
    });

    it("#280 L2: raw-argv equals-form parity — --keep=5 ≡ --keep 5", () => {
      const parsed = parseWatchArgs([
        "add",
        "https://example.com/docs",
        "--name=docs",
        "--keep=5",
      ]);
      assert.equal(parsed.subcommand, "add");
      assert.equal(parsed.positional[0], "https://example.com/docs");
      assert.equal(parsed.flags.name, "docs");
      assert.equal(parsed.flags.keep, "5");
    });

    it("rejects --keep outside 1..100, non-numeric, or valueless", async () => {
      for (const keep of ["0", "101", "abc", "1.5"]) {
        const r = await run(["watch", "add", "https://a.example/", "--keep", keep]);
        assert.equal(r.code, 1, `--keep ${keep} must be rejected`);
        assert.match(r.stderr, /VALIDATION_ERROR/);
        assert.match(r.stderr, /Invalid --keep/);
      }
      const valueless = await run(["watch", "add", "https://a.example/", "--keep"]);
      assert.equal(valueless.code, 1);
      assert.match(valueless.stderr, /--keep requires a value/);
    });

    it("rejects a valueless or empty --name", async () => {
      const valueless = await run(["watch", "add", "https://a.example/", "--name"]);
      assert.equal(valueless.code, 1);
      assert.match(valueless.stderr, /--name requires a value/);
      const empty = await run(["watch", "add", "https://a.example/", "--name", ""]);
      assert.equal(empty.code, 1);
      assert.match(empty.stderr, /VALIDATION_ERROR/);
    });

    it("requires a URL for add and a ref for remove", async () => {
      const add = await run(["watch", "add"]);
      assert.equal(add.code, 1);
      assert.match(add.stderr, /URL is required for watch add/);
      const remove = await run(["watch", "remove"]);
      assert.equal(remove.code, 1);
      assert.match(remove.stderr, /watch remove requires a target name or id/);
    });

    it("rejects non-http(s) URLs with VALIDATION_ERROR and persists nothing", async () => {
      for (const url of ["ftp://example.com/docs", "not a url", "httpx://example.com/"]) {
        const r = await run(["watch", "add", url]);
        assert.equal(r.code, 1, `${url} must be rejected`);
        assert.match(r.stderr, /VALIDATION_ERROR/);
      }
      // The rejected adds never wrote a registry.
      const list = await run(["watch", "list"]);
      assert.equal(JSON.parse(list.stdout).total, 0);
    });

    it("rejects a duplicate name (case-sensitive)", async () => {
      const first = await run(["watch", "add", "https://a.example/", "--name", "dup-docs"]);
      assert.equal(first.code, 0);
      const second = await run(["watch", "add", "https://b.example/", "--name", "dup-docs"]);
      assert.equal(second.code, 1);
      assert.match(second.stderr, /already in use/);
      const data = JSON.parse(first.stdout);
      assert.equal(data.total, undefined); // add reports the entry, not a list
      const list = await run(["watch", "list"]);
      assert.equal(JSON.parse(list.stdout).total, 1);
    });
  });

  describe("CLI & Main Dispatch", () => {
    it("prints help when bare watch is called", async () => {
      const r = await run(["watch"]);
      assert.equal(r.code, 0);
      assert.match(r.stdout, /scoutline watch <subcommand>/);
    });

    it("prints help when --help is passed", async () => {
      const r = await run(["watch", "--help"]);
      assert.equal(r.code, 0);
      assert.match(r.stdout, /Options for 'watch add':/);
    });

    it("rejects unknown subcommands with the byte-pinned terminal string", async () => {
      const r = await run(["watch", "teleport"]);
      assert.equal(r.code, 1);
      assert.match(r.stderr, /Unknown watch subcommand \\"teleport\\"/);
      assert.match(r.stderr, /Valid subcommands: add, list, remove, run, feed\./);
    });

    it("--isolated plus a subcommand is a parse-time VALIDATION_ERROR", async () => {
      const r = await run(["watch", "--isolated", "add", "https://example.com/iso"]);
      assert.equal(r.code, 1);
      assert.match(r.stderr, /VALIDATION_ERROR/);
      assert.match(r.stderr, /isolated/i);
      // And with the flag after the subcommand (extraction order-agnostic).
      const r2 = await run(["watch", "add", "https://example.com/iso2", "--isolated"]);
      assert.equal(r2.code, 1);
      assert.match(r2.stderr, /VALIDATION_ERROR/);
      // Neither run registered a target (suite watchRoot may hold earlier
      // suites' targets — assert the ISO URLs are absent, not global zero).
      const list = await run(["watch", "list"]);
      const urls = JSON.parse(list.stdout).targets.map((x) => x.url);
      assert.ok(!urls.some((u) => u.includes("example.com/iso")), "isolated add must not persist");
    });

    it("--isolated still renders help for bare watch and --help", async () => {
      const bare = await run(["watch", "--isolated"]);
      assert.equal(bare.code, 0);
      assert.match(bare.stdout, /scoutline watch <subcommand>/);
      const help = await run(["watch", "--isolated", "--help"]);
      assert.equal(help.code, 0);
      assert.match(help.stdout, /scoutline watch <subcommand>/);
    });

    it("MAIN_HELP lists the watch command and its help entry", async () => {
      const { adapter, stdout } = makeAdapter();
      const code = await main(["--help"], {
        invocation: adapter,
        env: {},
        loadScoutlineConfig: () => {
          throw new Error("Should not be called!");
        },
      });
      assert.equal(code, 0);
      const text = stdout.join("");
      assert.match(text, /watch\s+Keyless page monitoring/);
      assert.ok(text.includes("scoutline watch --help"));
    });

    it("WATCH_HELP documents every subcommand and the --keep bounds", () => {
      assert.match(WATCH_HELP, /add <url>/);
      assert.match(WATCH_HELP, /--name <name>/);
      assert.match(WATCH_HELP, /--keep <1\.\.100>/);
      assert.match(WATCH_HELP, /--purge/);
      assert.match(WATCH_HELP, /run/);
      assert.match(WATCH_HELP, /feed/);
    });
  });

  describe("add / list round-trip", () => {
    it("registers a target with the default host+path slug name and keep 5", async () => {
      const r = await makeRunner(watchRoot, () => Date.parse("2026-09-05T12:00:00Z"))([
        "watch",
        "add",
        "https://example.com/docs/getting-started",
      ]);
      assert.equal(r.code, 0);
      const data = JSON.parse(r.stdout);
      assert.equal(data.schemaVersion, 1);
      assert.equal(data.name, "example.com-docs-getting-started");
      assert.equal(data.type, "page");
      assert.equal(data.url, "https://example.com/docs/getting-started");
      assert.equal(data.keep, 5);
      assert.equal(data.createdAt, "2026-09-05T12:00:00.000Z");
      assert.match(data.id, /^20260905T120000Z-[0-9a-f]{4}$/);

      // Persisted to the real registry file under the isolated watch dir.
      const raw = JSON.parse(
        await fs.readFile(path.join(watchRoot, WATCH_REGISTRY_FILENAME), "utf8"),
      );
      const row = raw.targets.find((x) => x.id === data.id);
      assert.ok(row, "the added target is persisted to targets.json");
      assert.deepEqual(row, {
        id: data.id,
        name: data.name,
        type: "page",
        url: data.url,
        keep: 5,
        createdAt: data.createdAt,
      });

      const list = await run(["watch", "list"]);
      assert.equal(
        JSON.parse(list.stdout).targets.filter((x) => x.id === data.id).length,
        1,
      );
    });

    it("honors --name and --keep at both bounds", async () => {
      for (const keep of [1, 100]) {
        const r = await run([
          "watch", "add", "https://bounds.example/", "--name", `t${keep}`, "--keep", String(keep),
        ]);
        assert.equal(r.code, 0, `--keep ${keep} must be accepted`);
        assert.equal(JSON.parse(r.stdout).keep, keep);
      }
    });

    it("lists an empty registry as {schemaVersion:1, total:0, targets:[]}", async () => {
      const root = await fs.mkdtemp(path.join(os.tmpdir(), "scoutline-watch-empty-"));
      try {
        const r = await makeRunner(root)(["watch", "list"]);
        assert.equal(r.code, 0);
        assert.deepEqual(JSON.parse(r.stdout), {
          schemaVersion: 1,
          total: 0,
          targets: [],
        });
      } finally {
        await fs.rm(root, { recursive: true, force: true }).catch(() => {});
      }
    });

    it("renders one-line text presentations in tty mode", async () => {
      const add = await run(["watch", "add", "https://tty.example/docs", "-O", "tty"]);
      assert.equal(add.code, 0);
      assert.match(add.stdout, /added watch target tty\.example-docs/);
      const list = await run(["watch", "list", "-O", "tty"]);
      assert.match(list.stdout, /target\(s\)/);
      assert.match(list.stdout, /tty\.example-docs/);
    });
  });

  describe("remove", () => {
    it("removes by name: registry entry gone, evidence dir KEPT by default", async () => {
      const add = await run(["watch", "add", "https://remove.example/", "--name", "rm-docs"]);
      const added = JSON.parse(add.stdout);
      const idDir = path.join(watchRoot, added.id);
      await appendChangeLog(watchRoot, added.id, {
        at: new Date("2026-09-05T12:00:00Z"),
        kind: "baseline",
        exit: 0,
        gen: 1,
      });

      const r = await run(["watch", "remove", "rm-docs"]);
      assert.equal(r.code, 0);
      const data = JSON.parse(r.stdout);
      assert.equal(data.id, added.id);
      assert.equal(data.name, "rm-docs");
      assert.equal(data.purged, false);
      // Registry no longer lists it; the evidence dir survives.
      const registry = JSON.parse(
        await fs.readFile(path.join(watchRoot, WATCH_REGISTRY_FILENAME), "utf8"),
      );
      assert.equal(registry.targets.filter((x) => x.id === added.id).length, 0);
      await fs.access(idDir);
    });

    it("removes by id, and --purge deletes the evidence dir too", async () => {
      const add = await run(["watch", "add", "https://purge.example/", "--name", "purge-docs"]);
      const added = JSON.parse(add.stdout);
      const idDir = path.join(watchRoot, added.id);
      await appendChangeLog(watchRoot, added.id, {
        at: new Date("2026-09-05T12:00:00Z"),
        kind: "baseline",
        exit: 0,
        gen: 1,
      });

      const r = await run(["watch", "remove", added.id, "--purge"]);
      assert.equal(r.code, 0);
      assert.equal(JSON.parse(r.stdout).purged, true);
      await assert.rejects(() => fs.access(idDir));
    });

    it("unknown target is a VALIDATION_ERROR naming the ref", async () => {
      const r = await run(["watch", "remove", "no-such-target"]);
      assert.equal(r.code, 1);
      assert.match(r.stderr, /VALIDATION_ERROR/);
      assert.match(r.stderr, /Unknown watch target \\"no-such-target\\"/);
    });
  });

  describe("watch run (T5 — cron tick with 0/1/2 exit contract)", () => {
    // Mutable loopback fixtures (T3 precedent): each test tunes routes
    // on a dedicated server, then drives `main()` ticks through the
    // real dispatcher against an isolated SCOUTLINE_WATCH_DIR subdir.
    const HTML_V1 = `<html><head><title>Doc</title></head><body>
<h1>Install</h1><p>Run the installer.</p>
</body></html>`;
    const HTML_V2 = `<html><head><title>Doc</title></head><body>
<h1>Install</h1><p>Run the installer.</p>
<h2>Security</h2><p>Enable the firewall.</p>
</body></html>`;

    const makeTickServer = async () => {
      const routes = { "/page": { body: HTML_V1, status: 200, type: "text/html; charset=utf-8" } };
      const server = http.createServer((req, res) => {
        const r = routes[new URL(req.url, `http://${req.headers.host}`).pathname] ?? { status: 404, body: "Not found", type: "text/plain" };
        if (r.location) {
          res.writeHead(r.status, { Location: r.location });
          res.end();
          return;
        }
        res.writeHead(r.status, { "Content-Type": r.type });
        res.end(Buffer.isBuffer(r.body) ? r.body : Buffer.from(r.body, "utf8"));
      });
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      return { server, routes, base: `http://127.0.0.1:${server.address().port}` };
    };

    const makeRunnerAt = (dir, clock) => {
      let tick = 0;
      return async (argv) => {
        const { adapter, stdout, stderr } = makeAdapter();
        const now = clock ? () => clock + tick++ * 60000 : undefined;
        const code = await main(argv, {
          invocation: adapter,
          env: { SCOUTLINE_WATCH_DIR: dir },
          loadScoutlineConfig: () => {
            throw new Error("Should not be called!");
          },
          ...(now ? { now } : {}),
        });
        return { code, stdout: stdout.join(""), stderr: stderr.join("") };
      };
    };

    const ringState = async (root, id) => {
      const snaps = await listSnapshots(root, id);
      return { maxGen: snaps.reduce((m, s) => Math.max(m, s.gen), 0), count: snaps.length };
    };

    const addAt = async (runner, url, name) => {
      const r = await runner(["watch", "add", url, "--name", name]);
      assert.equal(r.code, 0, r.stderr);
      return JSON.parse(r.stdout);
    };

    it("first run is a baseline: exit 0, gen 1, log entry, snapshot exists", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scoutline-watch-run-"));
      const { server, base } = await makeTickServer();
      try {
        const runner = makeRunnerAt(dir, Date.parse("2026-09-06T08:00:00Z"));
        const target = await addAt(runner, `${base}/page`, "baseline-docs");
        const r = await runner(["watch", "run", "baseline-docs"]);
        assert.equal(r.code, 0);
        const data = JSON.parse(r.stdout);
        assert.equal(data.schemaVersion, 1);
        assert.equal(data.target, "baseline-docs");
        assert.equal(data.result, "baseline");
        assert.equal(data.baseline, true);
        assert.equal(data.gen, 1);
        assert.deepEqual(data.diff, { added: [], removed: [], changed: [] });
        assert.equal(data.hashOnly, false);
        assert.equal(data.finalUrl, `${base}/page`);
        assert.equal(data.prevAt, null);
        assert.equal(data.nowAt, "2026-09-06T08:01:00.000Z");
        const snaps = await listSnapshots(dir, target.id);
        assert.equal(snaps.length, 1);
        assert.equal(snaps[0].gen, 1);
        const log = await readChangeLog(dir, target.id);
        assert.equal(log.length, 1);
        assert.equal(log[0].kind, "baseline");
        assert.equal(log[0].exit, 0);
        assert.equal(log[0].gen, 1);
      } finally {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
        await new Promise((resolve) => server.close(resolve));
      }
    });

    it("identical second tick is no-change: exit 0, gen advances to 2", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scoutline-watch-run-"));
      const { server, base } = await makeTickServer();
      try {
        const runner = makeRunnerAt(dir, Date.parse("2026-09-06T08:00:00Z"));
        await addAt(runner, `${base}/page`, "nochange-docs");
        await runner(["watch", "run", "nochange-docs"]);
        const r = await runner(["watch", "run", "nochange-docs"]);
        assert.equal(r.code, 0);
        const data = JSON.parse(r.stdout);
        assert.equal(data.result, "no-change");
        assert.equal(data.baseline, false);
        assert.equal(data.gen, 2);
        assert.deepEqual(data.diff, { added: [], removed: [], changed: [] });
        assert.equal(data.hashOnly, false);
        const listed = JSON.parse((await runner(["watch", "list"])).stdout);
        const log = await readChangeLog(dir, listed.targets.find((t) => t.name === "nochange-docs").id);
        assert.equal(log.at(-1).kind, "no-change");
        assert.equal(log.at(-1).exit, 0);
        assert.equal(log.at(-1).gen, 2);
      } finally {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
        await new Promise((resolve) => server.close(resolve));
      }
    });

    it("mutated third tick is change: exit 1, diff arrays, gen 3", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scoutline-watch-run-"));
      const { server, routes, base } = await makeTickServer();
      try {
        const runner = makeRunnerAt(dir, Date.parse("2026-09-06T08:00:00Z"));
        const target = await addAt(runner, `${base}/page`, "change-docs");
        await runner(["watch", "run", "change-docs"]);
        await runner(["watch", "run", "change-docs"]);
        routes["/page"] = { body: HTML_V2, status: 200, type: "text/html; charset=utf-8" };
        const r = await runner(["watch", "run", "change-docs"]);
        assert.equal(r.code, 1);
        const data = JSON.parse(r.stdout);
        assert.equal(data.result, "change");
        assert.equal(data.baseline, false);
        assert.equal(data.gen, 3);
        assert.deepEqual(data.diff.added, ["Security"]);
        assert.deepEqual(data.diff.removed, []);
        assert.deepEqual(data.diff.changed, []);
        assert.equal(data.hashOnly, false);
        assert.equal(data.finalUrl, `${base}/page`);
        const log = await readChangeLog(dir, target.id);
        assert.equal(log.at(-1).kind, "change");
        assert.equal(log.at(-1).exit, 1);
        assert.equal(log.at(-1).gen, 3);
        assert.deepEqual(log.at(-1).added, ["Security"]);
        assert.deepEqual(log.at(-1).changed, []);
        assert.equal(log.at(-1).hashOnly, false);
        assert.equal(log.at(-1).finalUrl, `${base}/page`);
      } finally {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
        await new Promise((resolve) => server.close(resolve));
      }
    });

    it("fetch failure: exit 2, ring UNCHANGED, error log entry has gen:null", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scoutline-watch-run-"));
      const { server, routes, base } = await makeTickServer();
      try {
        const runner = makeRunnerAt(dir, Date.parse("2026-09-06T08:00:00Z"));
        const target = await addAt(runner, `${base}/page`, "err-docs");
        await runner(["watch", "run", "err-docs"]);
        const before = await ringState(dir, target.id);
        routes["/page"] = { status: 500, body: "boom", type: "text/plain" };
        const r = await runner(["watch", "run", "err-docs"]);
        assert.equal(r.code, 2);
        const data = JSON.parse(r.stdout);
        assert.equal(data.result, "error");
        assert.equal(data.gen, null);
        const after = await ringState(dir, target.id);
        assert.deepEqual(after, before, "ring must not advance on a failed capture");
        const log = await readChangeLog(dir, target.id);
        assert.equal(log.at(-1).kind, "error");
        assert.equal(log.at(-1).exit, 2);
        assert.equal(log.at(-1).gen, null);
      } finally {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
        await new Promise((resolve) => server.close(resolve));
      }
    });

    it("hash-only: non-HTML both sides, one mutated byte: exit 1, changed [(hash)]", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scoutline-watch-run-"));
      const { server, routes, base } = await makeTickServer();
      try {
        const runner = makeRunnerAt(dir, Date.parse("2026-09-06T08:00:00Z"));
        const target = await addAt(runner, `${base}/page`, "binary-docs");
        routes["/page"] = { body: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00]), status: 200, type: "application/octet-stream" };
        await runner(["watch", "run", "binary-docs"]);
        routes["/page"] = { body: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x01]), status: 200, type: "application/octet-stream" };
        const r = await runner(["watch", "run", "binary-docs"]);
        assert.equal(r.code, 1);
        const data = JSON.parse(r.stdout);
        assert.equal(data.result, "change");
        assert.equal(data.hashOnly, true);
        assert.deepEqual(data.diff.changed, ["(hash)"]);
        assert.deepEqual(data.diff.added, []);
        assert.deepEqual(data.diff.removed, []);
      } finally {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
        await new Promise((resolve) => server.close(resolve));
      }
    });

    it("permanent move (301, identical content): exit 1, result moved, finalUrl updated, gen advances", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scoutline-watch-run-"));
      const { server, routes, base } = await makeTickServer();
      try {
        const runner = makeRunnerAt(dir, Date.parse("2026-09-06T08:00:00Z"));
        const target = await addAt(runner, `${base}/a`, "moved-docs");
        routes["/a"] = { status: 301, location: `${base}/b` };
        routes["/b"] = { body: HTML_V1, status: 200, type: "text/html; charset=utf-8" };
        const r1 = await runner(["watch", "run", "moved-docs"]);
        assert.equal(r1.code, 0);
        assert.equal(JSON.parse(r1.stdout).result, "baseline");
        assert.equal(JSON.parse(r1.stdout).finalUrl, `${base}/b`);
        // Second tick: content byte-identical at /b — but the identity is
        // /a (moved to /b): durable move wins, exit 1, kind "moved".
        const r2 = await runner(["watch", "run", "moved-docs"]);
        assert.equal(r2.code, 1);
        const data = JSON.parse(r2.stdout);
        assert.equal(data.result, "moved");
        assert.equal(data.moved, true);
        assert.equal(data.finalUrl, `${base}/b`);
        assert.equal(data.gen, 2);
        assert.deepEqual(data.diff, { added: [], removed: [], changed: [] });
        const log = await readChangeLog(dir, target.id);
        assert.equal(log.at(-1).kind, "moved");
        assert.equal(log.at(-1).exit, 1);
        assert.equal(log.at(-1).gen, 2);
        assert.equal(log.at(-1).finalUrl, `${base}/b`);
      } finally {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
        await new Promise((resolve) => server.close(resolve));
      }
    });

    it("temporary redirect (302) is NOT moved: normal no-change semantics", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scoutline-watch-run-"));
      const { server, routes, base } = await makeTickServer();
      try {
        const runner = makeRunnerAt(dir, Date.parse("2026-09-06T08:00:00Z"));
        await addAt(runner, `${base}/a`, "temp-docs");
        routes["/a"] = { status: 302, location: `${base}/b` };
        routes["/b"] = { body: HTML_V1, status: 200, type: "text/html; charset=utf-8" };
        await runner(["watch", "run", "temp-docs"]);
        const r2 = await runner(["watch", "run", "temp-docs"]);
        assert.equal(r2.code, 0);
        const data = JSON.parse(r2.stdout);
        assert.equal(data.result, "no-change");
        assert.equal(data.moved ?? false, false);
        assert.equal(data.finalUrl, `${base}/b`);
      } finally {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
        await new Promise((resolve) => server.close(resolve));
      }
    });

    it("permanent 301 to a trailing-slash variant of the SAME path is NOT moved (cross-surface rule)", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scoutline-watch-run-"));
      const { server, routes, base } = await makeTickServer();
      try {
        const runner = makeRunnerAt(dir, Date.parse("2026-09-06T08:00:00Z"));
        // Baseline serves /a directly (no redirect yet).
        routes["/a"] = { body: HTML_V1, status: 200, type: "text/html; charset=utf-8" };
        const target = await addAt(runner, `${base}/a`, "slash-docs");
        await runner(["watch", "run", "slash-docs"]);
        // 301 to /a/ — same document by the archive.ts normalization.
        routes["/a"] = { status: 301, location: `${base}/a/` };
        routes["/a/"] = { body: HTML_V1, status: 200, type: "text/html; charset=utf-8" };
        const r2 = await runner(["watch", "run", "slash-docs"]);
        assert.equal(r2.code, 0, "trailing-slash 301 is not a durable move");
        const data = JSON.parse(r2.stdout);
        assert.equal(data.result, "no-change");
        assert.equal(data.moved ?? false, false);
        const log = await readChangeLog(dir, target.id);
        assert.equal(log.at(-1).kind, "no-change");
      } finally {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
        await new Promise((resolve) => server.close(resolve));
      }
    });

    it("--all: worst exit wins, every target in results in id order", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scoutline-watch-run-"));
      const { server, routes, base } = await makeTickServer();
      try {
        const runner = makeRunnerAt(dir, Date.parse("2026-09-06T08:00:00Z"));
        // Seed baselines so the --all tick produces one of each outcome.
        routes["/change"] = { body: HTML_V1, status: 200, type: "text/html; charset=utf-8" };
        routes["/stable"] = { body: HTML_V1, status: 200, type: "text/html; charset=utf-8" };
        routes["/broken"] = { body: HTML_V1, status: 200, type: "text/html; charset=utf-8" };
        const tA = await addAt(runner, `${base}/change`, "a-change");
        const tB = await addAt(runner, `${base}/stable`, "b-stable");
        const tC = await addAt(runner, `${base}/broken`, "c-broken");
        await runner(["watch", "run", "--all"]);
        // First tick of each target is a baseline — second tick compares.
        routes["/change"] = { body: HTML_V2, status: 200, type: "text/html; charset=utf-8" };
        routes["/broken"] = { status: 500, body: "boom", type: "text/plain" };
        const r = await runner(["watch", "run", "--all"]);
        assert.equal(r.code, 2, "worst of (2,0,1) is 2");
        const data = JSON.parse(r.stdout);
        assert.equal(data.schemaVersion, 1);
        assert.ok(Array.isArray(data.results));
        const byName = new Map(data.results.map((x) => [x.target, x]));
        assert.equal(data.results.length, 3);
        assert.equal(byName.get("a-change").result, "change");
        assert.equal(byName.get("b-stable").result, "no-change");
        assert.equal(byName.get("c-broken").result, "error");
        // Id order (== chronological): a-change < b-stable < c-broken.
        assert.deepEqual(data.results.map((x) => x.name ?? x.target), ["a-change", "b-stable", "c-broken"]);
        assert.ok(tA.id < tB.id && tB.id < tC.id, "ids minted in registration order");
        // And when the worst is 1: two targets (change + no-change) → 1.
        const dir2 = await fs.mkdtemp(path.join(os.tmpdir(), "scoutline-watch-run-"));
        const { server: s2, routes: r2, base: b2 } = await makeTickServer();
        try {
          const runner2 = makeRunnerAt(dir2, Date.parse("2026-09-06T08:00:00Z"));
          r2["/x"] = { body: HTML_V1, status: 200, type: "text/html; charset=utf-8" };
          r2["/y"] = { body: HTML_V1, status: 200, type: "text/html; charset=utf-8" };
          await addAt(runner2, `${b2}/x`, "x-docs");
          await addAt(runner2, `${b2}/y`, "y-docs");
          await runner2(["watch", "run", "--all"]);
          r2["/x"] = { body: HTML_V2, status: 200, type: "text/html; charset=utf-8" };
          const rr = await runner2(["watch", "run", "--all"]);
          assert.equal(rr.code, 1, "worst of (1,0) is 1");
          const d2 = JSON.parse(rr.stdout);
          assert.equal(d2.results.length, 2);
        } finally {
          await fs.rm(dir2, { recursive: true, force: true }).catch(() => {});
          await new Promise((resolve) => s2.close(resolve));
        }
      } finally {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
        await new Promise((resolve) => server.close(resolve));
      }
    });

    it("--all contains a per-target ValidationError as an error report (review r3)", async () => {
      // A snapshot with its BYTES deleted reads as an internal
      // ValidationError (incomplete generation). The old rethrow
      // rejected Promise.all and suppressed the whole results document.
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scoutline-watch-run-"));
      const { server, routes, base } = await makeTickServer();
      try {
        const runner = makeRunnerAt(dir, Date.parse("2026-09-06T08:00:00Z"));
        routes["/ok"] = { body: HTML_V1, status: 200, type: "text/html; charset=utf-8" };
        const ok = await addAt(runner, `${base}/ok`, "ok-docs");
        const broken = await addAt(runner, `${base}/ok`, "broken-docs");
        await runner(["watch", "run", "ok-docs"]);
        await runner(["watch", "run", "broken-docs"]);
        // Corrupt the newest generation of broken-docs: kill its bytes.
        const snaps = await listSnapshots(dir, broken.id);
        await fs.unlink(path.join(dir, broken.id, "snapshots", `gen-${snaps[snaps.length - 1].gen}.snapshot.bytes`));
        routes["/ok"] = { body: HTML_V2, status: 200, type: "text/html; charset=utf-8" };
        const rr = await runner(["watch", "run", "--all"]);
        // Worst exit wins (2 > 1): the error report escalates the batch
        // to 2, and BOTH outcomes still appear — never an abort.
        assert.equal(rr.code, 2);
        const data = JSON.parse(rr.stdout);
        assert.equal(data.results.length, 2);
        const byName = new Map(data.results.map((r) => [r.name ?? r.target, r]));
        assert.equal(byName.get("ok-docs").result, "change");
        assert.equal(byName.get("broken-docs").result, "error");
      } finally {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
        await new Promise((resolve) => server.close(resolve));
      }
    });

    it("--all on an empty registry: exit 0, results []", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scoutline-watch-run-"));
      try {
        const runner = makeRunnerAt(dir, Date.parse("2026-09-06T08:00:00Z"));
        const r = await runner(["watch", "run", "--all"]);
        assert.equal(r.code, 0);
        const data = JSON.parse(r.stdout);
        assert.equal(data.schemaVersion, 1);
        assert.deepEqual(data.results, []);
      } finally {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    });

    it("validates --timeout (positive integer) and rejects unknown targets", async () => {
      const { server, base } = await makeTickServer();
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scoutline-watch-run-"));
      try {
        const runner = makeRunnerAt(dir);
        for (const bad of ["0", "-1", "abc", "5.5"]) {
          const r = await runner(["watch", "run", "some-target", "--timeout", bad]);
          assert.equal(r.code, 1, `--timeout ${bad} must be rejected`);
          assert.match(r.stderr, /VALIDATION_ERROR/);
          assert.match(r.stderr, /--timeout/);
        }
        const unknown = await runner(["watch", "run", "no-such-target"]);
        assert.equal(unknown.code, 1);
        assert.match(unknown.stderr, /Unknown watch target/);
      } finally {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
        await new Promise((resolve) => server.close(resolve));
      }
    });

    it("rejects --all combined with an explicit target", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scoutline-watch-run-"));
      const { server, base } = await makeTickServer();
      try {
        const runner = makeRunnerAt(dir);
        // Flag AFTER the ref: the parser eats `--all docs` as the flag's
        // value, so the order-swapped form is the honest probe.
        const r = await runner(["watch", "run", "docs", "--all"]);
        assert.equal(r.code, 1);
        assert.match(r.stderr, /VALIDATION_ERROR/);
        assert.match(r.stderr, /--all/);
        void base;
      } finally {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
        await new Promise((resolve) => server.close(resolve));
      }
    });
  });
  describe("watch feed (T6 — JSONL + RSS 2.0 renderers)", () => {
    // Store-direct seeding (T2 injection seams): frozen ids/gens/clock.
    // The feed only READS the log, so no loopback server is needed —
    // hostile/moved/log-noise shapes are appended straight through
    // appendChangeLog, which writes the same line shapes the tick does.
    const FROZEN_NOW = Date.parse("2026-09-06T08:00:00Z");
    const FROZEN_HEX = () => new Uint8Array([0xab, 0xcd]);
    const TARGET_URL = "https://example.com/docs";

    const seedTarget = async (dir) =>
      addTarget(dir, {
        url: TARGET_URL,
        name: "example-docs",
        now: FROZEN_NOW,
        randomBytes: FROZEN_HEX,
      });

    const feed = (dir, make = makeAdapter) => async (argv) => {
      const { adapter, stdout, stderr } = make();
      const code = await main(argv, {
        invocation: adapter,
        env: { SCOUTLINE_WATCH_DIR: dir },
        loadScoutlineConfig: () => {
          throw new Error("Should not be called!");
        },
      });
      return { code, stdout: stdout.join(""), stderr: stderr.join("") };
    };

    it("jsonl default: stdout byte-equals the change-log file", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scoutline-watch-feed-"));
      try {
        const target = await seedTarget(dir);
        // Full kind coverage via store-direct appends (same shapes the
        // tick writes; the feed must pass every line through verbatim).
        await appendChangeLog(dir, target.id, { at: FROZEN_NOW, kind: "baseline", exit: 0, gen: 1 });
        await appendChangeLog(dir, target.id, {
          at: FROZEN_NOW + 60000,
          kind: "change",
          exit: 1,
          gen: 2,
          added: ["Security"],
          removed: [],
          changed: ["Install"],
          hashOnly: false,
          finalUrl: TARGET_URL,
        });
        await appendChangeLog(dir, target.id, { at: FROZEN_NOW + 120000, kind: "no-change", exit: 0, gen: 3 });
        await appendChangeLog(dir, target.id, { at: FROZEN_NOW + 180000, kind: "error", exit: 2, gen: null });

        const r = await feed(dir, makeLineAdapter)(["watch", "feed", target.id]);
        assert.equal(r.code, 0);
        const file = await fs.readFile(path.join(dir, target.id, WATCH_CHANGELOG_FILENAME), "utf8");
        assert.equal(r.stdout, file);
        assert.match(r.stdout, /"kind":"change"/);
        assert.match(r.stdout, /"kind":"error"/);
      } finally {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    });

    it("--format jsonl explicit works", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scoutline-watch-feed-"));
      try {
        const target = await seedTarget(dir);
        await appendChangeLog(dir, target.id, { at: FROZEN_NOW, kind: "baseline", exit: 0, gen: 1 });
        const r = await feed(dir, makeLineAdapter)(["watch", "feed", target.id, "--format", "jsonl"]);
        assert.equal(r.code, 0);
        assert.equal(
          r.stdout,
          await fs.readFile(path.join(dir, target.id, WATCH_CHANGELOG_FILENAME), "utf8"),
        );
      } finally {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    });

    it("rss renders the frozen plan fixture byte-exactly", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scoutline-watch-feed-"));
      try {
        const target = await seedTarget(dir);
        await appendChangeLog(dir, target.id, { at: FROZEN_NOW, kind: "baseline", exit: 0, gen: 1, finalUrl: TARGET_URL });
        await appendChangeLog(dir, target.id, {
          at: FROZEN_NOW + 60000,
          kind: "change",
          exit: 1,
          gen: 2,
          added: ["Security"],
          removed: [],
          changed: ["Install"],
          hashOnly: false,
          finalUrl: TARGET_URL,
        });
        const r = await feed(dir)(["watch", "feed", target.id, "--format", "rss"]);
        assert.equal(r.code, 0);
        assert.equal(r.stdout, [
          '<?xml version="1.0" encoding="UTF-8"?>',
          '<rss version="2.0"><channel>',
          "  <title>scoutline watch: example-docs</title>",
          `  <link>${TARGET_URL}</link>`,
          "  <description>Change history for example-docs</description>",
          "  <item>",
          "    <title>changed: Install</title>",
          `    <guid isPermaLink="false">${target.id}:2</guid>`,
          "    <pubDate>Sun, 06 Sep 2026 08:01:00 GMT</pubDate>",
          "    <description>added: Security; changed: Install</description>",
          "  </item>",
          "</channel></rss>",
        ].join("\n"));
      } finally {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    });

    it("moved item: title moved:, description ends with the move, guid gen", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scoutline-watch-feed-"));
      try {
        const target = await seedTarget(dir);
        const movedUrl = "https://example.com/docs/v2";
        await appendChangeLog(dir, target.id, {
          at: FROZEN_NOW,
          kind: "moved",
          exit: 1,
          gen: 4,
          added: [],
          removed: [],
          changed: [],
          hashOnly: false,
          finalUrl: movedUrl,
        });
        const r = await feed(dir)(["watch", "feed", target.id, "--format", "rss"]);
        assert.equal(r.code, 0);
        assert.match(r.stdout, /<title>moved: https:\/\/example\.com\/docs\/v2<\/title>/);
        assert.match(r.stdout, /<description>moved to https:\/\/example\.com\/docs\/v2<\/description>/);
        assert.match(r.stdout, new RegExp(`<guid isPermaLink="false">${target.id}:4</guid>`));
      } finally {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    });

    it("xml-escapes hostile section headings everywhere", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scoutline-watch-feed-"));
      try {
        const target = await seedTarget(dir);
        await appendChangeLog(dir, target.id, {
          at: FROZEN_NOW,
          kind: "change",
          exit: 1,
          gen: 2,
          added: ['<script>alert("x")</script> & "quotes" \'single\''],
          removed: [],
          changed: [],
          hashOnly: false,
        });
        const r = await feed(dir)(["watch", "feed", target.id, "--format", "rss"]);
        assert.equal(r.code, 0);
        assert.ok(!r.stdout.includes("<script"), "unescaped markup must not appear");
        assert.match(
          r.stdout,
          /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt; &amp; &quot;quotes&quot; &#39;single&#39;/,
        );
      } finally {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    });

    it("strips XML-invalid control chars (raw \\x01 must never reach the feed bytes)", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scoutline-watch-feed-"));
      try {
        const target = await seedTarget(dir);
        await appendChangeLog(dir, target.id, {
          at: FROZEN_NOW,
          kind: "change",
          exit: 1,
          gen: 2,
          added: ["Bad\x01Heading"],
          removed: [],
          changed: [],
          hashOnly: false,
        });
        const r = await feed(dir)(["watch", "feed", target.id, "--format", "rss"]);
        assert.equal(r.code, 0);
        assert.ok(!r.stdout.includes("\x01"), "raw control chars are XML-invalid");
        assert.ok(!r.stdout.includes("Bad\x01"), "stripped, not entity-encoded");
        assert.match(r.stdout, /<title>added: BadHeading<\/title>/);
        // Tab/newline/CR are the three legal XML 1.0 control chars — kept.
        await appendChangeLog(dir, target.id, {
          at: FROZEN_NOW + 60000,
          kind: "change",
          exit: 1,
          gen: 3,
          added: ["Keep\tTab\nNL\rCR"],
          removed: [],
          changed: [],
          hashOnly: false,
        });
        const r2 = await feed(dir)(["watch", "feed", target.id, "--format", "rss"]);
        assert.equal(r2.code, 0);
        assert.match(r2.stdout, /<title>added: Keep\tTab\nNL\rCR<\/title>/);
      } finally {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    });

    it("finalUrl-only change: fallback title/description, never an empty 'removed: '", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scoutline-watch-feed-"));
      try {
        const target = await seedTarget(dir);
        const newUrl = "https://example.com/docs/v3";
        await appendChangeLog(dir, target.id, {
          at: FROZEN_NOW,
          kind: "change",
          exit: 1,
          gen: 2,
          added: [],
          removed: [],
          changed: [],
          hashOnly: false,
          finalUrl: newUrl,
        });
        const r = await feed(dir)(["watch", "feed", target.id, "--format", "rss"]);
        assert.equal(r.code, 0);
        assert.ok(!r.stdout.includes("removed: </title>"), "garbage empty title");
        assert.match(r.stdout, /<title>changed: https:\/\/example\.com\/docs\/v3<\/title>/);
        assert.match(r.stdout, /<description>url changed to https:\/\/example\.com\/docs\/v3<\/description>/);
      } finally {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    });

    it("end-to-end: 302 to a new URL with identical content → exit 1, kind change, empty arrays; rss renders the fallback", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scoutline-watch-run-"));
      const routes = {
        "/a": {
          body: `<html><head><title>Doc</title></head><body>
<h1>Install</h1><p>Run the installer.</p>
</body></html>`,
          status: 200,
          type: "text/html; charset=utf-8",
        },
      };
      const server = http.createServer((req, res) => {
        const r = routes[new URL(req.url, `http://${req.headers.host}`).pathname] ?? {
          status: 404,
          body: "Not found",
          type: "text/plain",
        };
        if (r.location) {
          res.writeHead(r.status, { Location: r.location });
          res.end();
          return;
        }
        res.writeHead(r.status, { "Content-Type": r.type });
        res.end(Buffer.from(r.body, "utf8"));
      });
      try {
        await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
        const base = `http://127.0.0.1:${server.address().port}`;
        const runner = makeRunner(dir);
        // add through the CLI so the registry lives under `dir`
        const added = await main(["watch", "add", `${base}/a`, "--name", "hop-docs"], {
          invocation: makeAdapter().adapter,
          env: { SCOUTLINE_WATCH_DIR: dir },
          loadScoutlineConfig: () => {
            throw new Error("Should not be called!");
          },
          now: () => Date.parse("2026-09-06T08:00:00Z"),
        });
        assert.equal(added, 0);
        await runner(["watch", "run", "hop-docs"]);
        routes["/a"] = { status: 302, location: `${base}/b` };
        routes["/b"] = {
          body: `<html><head><title>Doc</title></head><body>
<h1>Install</h1><p>Run the installer.</p>
</body></html>`,
          status: 200,
          type: "text/html; charset=utf-8",
        };
        const r2 = await runner(["watch", "run", "hop-docs"]);
        assert.equal(r2.code, 1, "durable state (finalUrl) changed");
        const data = JSON.parse(r2.stdout);
        assert.equal(data.result, "change");
        assert.deepEqual(data.diff, { added: [], removed: [], changed: [] });
        const listed = await listTargets(dir);
        const target = listed.find((t) => t.name === "hop-docs");
        assert.ok(target);
        const log = await readChangeLog(dir, target.id);
        assert.equal(log.at(-1).kind, "change");
        const rf = await feed(dir)(["watch", "feed", target.id, "--format", "rss"]);
        assert.equal(rf.code, 0);
        assert.ok(!rf.stdout.includes("removed: </title>"), "garbage empty title");
        assert.match(rf.stdout, new RegExp(`<title>changed: ${base}/b</title>`));
        assert.match(rf.stdout, new RegExp(`<description>url changed to ${base}/b</description>`));
      } finally {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
        await new Promise((resolve) => server.close(resolve));
      }
    });

    it("item filter: baseline/no-change/error produce no items (jsonl keeps them)", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scoutline-watch-feed-"));
      try {
        const target = await seedTarget(dir);
        await appendChangeLog(dir, target.id, { at: FROZEN_NOW, kind: "baseline", exit: 0, gen: 1 });
        await appendChangeLog(dir, target.id, { at: FROZEN_NOW + 60000, kind: "no-change", exit: 0, gen: 2 });
        await appendChangeLog(dir, target.id, { at: FROZEN_NOW + 120000, kind: "error", exit: 2, gen: null });
        const rss = await feed(dir)(["watch", "feed", target.id, "--format", "rss"]);
        assert.equal(rss.code, 0);
        assert.ok(!rss.stdout.includes("<item>"), "log noise must not become items");
        assert.ok(rss.stdout.includes("<channel>"));
        const jsonl = await feed(dir)(["watch", "feed", target.id]);
        assert.equal(
          (jsonl.stdout.match(/"kind":"(baseline|no-change|error)"/g) ?? []).length,
          3,
        );
      } finally {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    });

    it("empty log: rss is a valid empty channel, jsonl is empty stdout, both exit 0", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scoutline-watch-feed-"));
      try {
        const target = await seedTarget(dir);
        const rss = await feed(dir)(["watch", "feed", target.id, "--format", "rss"]);
        assert.equal(rss.code, 0);
        assert.equal(rss.stdout, [
          '<?xml version="1.0" encoding="UTF-8"?>',
          '<rss version="2.0"><channel>',
          "  <title>scoutline watch: example-docs</title>",
          `  <link>${TARGET_URL}</link>`,
          "  <description>Change history for example-docs</description>",
          "</channel></rss>",
        ].join("\n"));
        const jsonl = await feed(dir, makeLineAdapter)(["watch", "feed", target.id]);
        assert.equal(jsonl.code, 0);
        assert.equal(jsonl.stdout, "");
      } finally {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    });

    it("unknown target and invalid --format are VALIDATION_ERROR", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scoutline-watch-feed-"));
      try {
        await seedTarget(dir);
        const runner = feed(dir);
        const unknown = await runner(["watch", "feed", "no-such-target"]);
        assert.equal(unknown.code, 1);
        assert.match(unknown.stderr, /VALIDATION_ERROR/);
        assert.match(unknown.stderr, /Unknown watch target/);
        const badFormat = await runner(["watch", "feed", "example-docs", "--format", "atom"]);
        assert.equal(badFormat.code, 1);
        assert.match(badFormat.stderr, /VALIDATION_ERROR/);
        assert.match(badFormat.stderr, /--format/);
        // stdout pin: validation failures emit no partial document.
        assert.equal(unknown.stdout, "");
        assert.equal(badFormat.stdout, "");
      } finally {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    });

    it("valueless --format is a VALIDATION_ERROR (no silent jsonl default)", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scoutline-watch-feed-"));
      try {
        const target = await seedTarget(dir);
        await appendChangeLog(dir, target.id, { at: FROZEN_NOW, kind: "baseline", exit: 0, gen: 1 });
        // Parser hands a trailing --format as boolean true; the sibling
        // --keep/--name gates refuse that form, and so must --format.
        const r = await feed(dir)(["watch", "feed", target.id, "--format"]);
        assert.equal(r.code, 1);
        assert.match(r.stderr, /VALIDATION_ERROR/);
        assert.match(r.stderr, /--format requires a value/);
        assert.equal(r.stdout, "");
      } finally {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    });

    it("determinism pin: rendering twice is byte-identical", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scoutline-watch-feed-"));
      try {
        const target = await seedTarget(dir);
        await appendChangeLog(dir, target.id, {
          at: FROZEN_NOW,
          kind: "change",
          exit: 1,
          gen: 2,
          added: ["A"],
          removed: ["B"],
          changed: ["C"],
          finalUrl: TARGET_URL,
        });
        const runner = feed(dir);
        const r1 = await runner(["watch", "feed", target.id, "--format", "rss"]);
        const r2 = await runner(["watch", "feed", target.id, "--format", "rss"]);
        assert.equal(r1.stdout, r2.stdout);
      } finally {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    });

    it("rejects --timeout above the Node setTimeout ceiling (review)", async () => {
      const r = await run(["watch", "run", "whatever", "--timeout", "3000000000"]);
      assert.equal(r.code, 1);
      assert.match(r.stderr, /VALIDATION_ERROR/);
      assert.match(r.stderr, /2147483647/);
    });

    it("feed redacts configured secrets from jsonl and rss output (review)", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scoutline-watch-feed-"));
      try {
        const target = await seedTarget(dir);
        await appendChangeLog(dir, target.id, {
          at: FROZEN_NOW,
          kind: "moved",
          exit: 1,
          gen: 2,
          added: [],
          removed: [],
          changed: [],
          finalUrl: "https://example.com/redirect?token=sekrit-token-value",
        });
        const feedWithSecret = (d) => async (argv) => {
          const { adapter, stdout, stderr } = makeLineAdapter();
          const code = await main(argv, {
            invocation: adapter,
            env: { SCOUTLINE_WATCH_DIR: d, Z_AI_API_KEY: "sekrit-token-value" },
            loadScoutlineConfig: () => {
              throw new Error("Should not be called!");
            },
          });
          return { code, stdout: stdout.join(""), stderr: stderr.join("") };
        };
        const r = await feedWithSecret(dir)(["watch", "feed", target.id, "--format", "rss"]);
        assert.equal(r.code, 0);
        assert.ok(!r.stdout.includes("sekrit-token-value"), "RSS must redact secrets");
        assert.ok(r.stdout.includes("example.com/redirect"), "URL survives, only the token goes");
        const r2 = await feedWithSecret(dir)(["watch", "feed", target.id, "--format", "jsonl"]);
        assert.equal(r2.code, 0);
        assert.ok(!r2.stdout.includes("sekrit-token-value"), "JSONL must redact secrets");
      } finally {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    });

    it("RSS redacts secrets containing XML-sensitive characters before escaping (review round 2)", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scoutline-watch-feed-"));
      try {
        const target = await seedTarget(dir);
        await appendChangeLog(dir, target.id, {
          at: FROZEN_NOW,
          kind: "moved",
          exit: 1,
          gen: 2,
          added: [],
          removed: [],
          changed: [],
          finalUrl: "https://example.com/r?tok=pa&ss",
        });
        const feedWithSecret = (d) => async (argv) => {
          const { adapter, stdout, stderr } = makeAdapter();
          const code = await main(argv, {
            invocation: adapter,
            env: { SCOUTLINE_WATCH_DIR: d, Z_AI_API_KEY: "pa&ss" },
            loadScoutlineConfig: () => {
              throw new Error("Should not be called!");
            },
          });
          return { code, stdout: stdout.join(""), stderr: stderr.join("") };
        };
        const r = await feedWithSecret(dir)(["watch", "feed", target.id, "--format", "rss"]);
        assert.equal(r.code, 0);
        assert.ok(!r.stdout.includes("pa&ss"), "raw secret must be gone");
        assert.ok(!r.stdout.includes("pa&amp;ss"), "escaped secret form must be gone too");
      } finally {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    });

    it("RSS strips XML 1.0-forbidden U+FFFE/U+FFFF (review)", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scoutline-watch-feed-"));
      try {
        const target = await seedTarget(dir);
        const bad = "Bad\uFFFEHeading\uFFFF";
        await appendChangeLog(dir, target.id, {
          at: FROZEN_NOW,
          kind: "change",
          exit: 1,
          gen: 2,
          added: [bad],
          removed: [],
          changed: [],
        });
        const r = await feed(dir)(["watch", "feed", target.id, "--format", "rss"]);
        assert.equal(r.code, 0);
        assert.ok(!r.stdout.includes("\uFFFE"), "U+FFFE must never reach the feed");
        assert.ok(!r.stdout.includes("\uFFFF"), "U+FFFF must never reach the feed");
        assert.match(r.stdout, /<title>added: BadHeading<\/title>/);
      } finally {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    });

    it("jsonl feed emits exactly one trailing newline per line (streamed passthrough)", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scoutline-watch-feed-"));
      try {
        const target = await seedTarget(dir);
        await appendChangeLog(dir, target.id, { at: FROZEN_NOW, kind: "baseline", exit: 0, gen: 1 });
        const r = await feed(dir, makeLineAdapter)(["watch", "feed", target.id, "--format", "jsonl"]);
        assert.equal(r.code, 0);
        const lines = r.stdout.split("\n");
        assert.equal(lines[lines.length - 1], "", "document ends with one newline");
        assert.equal(lines.filter((l) => l.trim() === "").length, 1, "no blank lines");
        const onDisk = await fs.readFile(
          path.join(dir, target.id, "change-log.jsonl"),
          "utf8",
        );
        assert.equal(r.stdout, onDisk, "byte-equal passthrough preserved");
      } finally {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    });

    it("hand-edited log line with an unknown kind fails closed loudly", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scoutline-watch-feed-"));
      try {
        const target = await seedTarget(dir);
        await appendChangeLog(dir, target.id, { at: FROZEN_NOW, kind: "baseline", exit: 0, gen: 1 });
        const file = path.join(dir, target.id, WATCH_CHANGELOG_FILENAME);
        const original = await fs.readFile(file, "utf8");
        await fs.writeFile(file, `${original}{"at":"2026-09-06T08:05:00.000Z","kind":"exploded","exit":1,"gen":9}\n`);
        for (const format of ["rss", "jsonl"]) {
          const r = await feed(dir)(["watch", "feed", target.id, "--format", format]);
          assert.equal(r.code, 1, `${format} must fail closed`);
          assert.match(r.stderr, /VALIDATION_ERROR/);
          assert.match(r.stderr, /unknown kind/);
          // stdout pin: no partial document may precede the failure.
          assert.equal(r.stdout, "");
        }
      } finally {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    });
  });
});

// ---------------------------------------------------------------------------
// Review round 3: feed framing fail-closed, RSS channel description,
// --all per-target error containment
// ---------------------------------------------------------------------------

describe("watch review round 3", () => {
    const feed = (dir) => makeRunner(dir, undefined, makeLineAdapter);

    it("feed --format jsonl rejects a blank line in the log (fail-closed, not silently dropped)", async () => {
        const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scoutline-watch-r3a-"));
        try {
            const target = await addTarget(dir, { url: "https://blank.example/a", name: "blank-a" });
            const file = path.join(dir, target.id, "change-log.jsonl");
            await fs.mkdir(path.dirname(file), { recursive: true });
            await fs.writeFile(
                file,
                JSON.stringify({ at: "2026-09-05T12:00:00.000Z", kind: "baseline", exit: 0, gen: 1 }) +
                    "\n\n" +
                    JSON.stringify({ at: "2026-09-05T12:01:00.000Z", kind: "change", exit: 1, gen: 2 }) +
                    "\n",
            );
            const r = await feed(dir)(["watch", "feed", target.id, "--format", "jsonl"]);
            assert.equal(r.code, 1);
            assert.match(r.stderr, /blank/);
            // No partial document reached stdout.
            assert.equal(r.stdout, "");
        } finally {
            await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
        }
    });

    it("feed --format jsonl rejects an unterminated final record (torn append)", async () => {
        const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scoutline-watch-r3b-"));
        try {
            const target = await addTarget(dir, { url: "https://torn.example/a", name: "torn-a" });
            const file = path.join(dir, target.id, "change-log.jsonl");
            await fs.mkdir(path.dirname(file), { recursive: true });
            await fs.writeFile(
                file,
                JSON.stringify({ at: "2026-09-05T12:00:00.000Z", kind: "baseline", exit: 0, gen: 1 }) +
                    "\n" +
                    '{"at":"2026-09-05T12:01:00.000Z","kind":"cha',
            );
            const r = await feed(dir)(["watch", "feed", target.id, "--format", "jsonl"]);
            assert.equal(r.code, 1);
            assert.match(r.stderr, /terminating newline/);
            assert.equal(r.stdout, "");
        } finally {
            await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
        }
    });

    it("well-formed logs still stream through the jsonl feed untouched", async () => {
        const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scoutline-watch-r3c-"));
        try {
            const target = await addTarget(dir, { url: "https://okfeed.example/a", name: "ok-a" });
            await appendChangeLog(dir, target.id, { at: "2026-09-05T12:00:00.000Z", kind: "baseline", exit: 0, gen: 1 });
            const r = await feed(dir)(["watch", "feed", target.id, "--format", "jsonl"]);
            assert.equal(r.code, 0);
            assert.match(r.stdout, /"kind":"baseline"/);
        } finally {
            await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
        }
    });

    it("jsonl feed round-trips a multi-MB log (8000 lines, exit 0)", async () => {
        const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scoutline-watch-r3e-"));
        try {
            const target = await addTarget(dir, { url: "https://biglog.example/a", name: "biglog-a" });
            const file = path.join(dir, target.id, "change-log.jsonl");
            await fs.mkdir(path.dirname(file), { recursive: true });
            // ~4MB of well-formed entries (one per line, terminated).
            // No timing assertion (review): wall-clock is load-flaky in
            // both directions — it fails slow CI on a correct stream and
            // passes a fast whole-file slurp. The streaming implementation
            // (two readline passes + 1-byte tail check, never readFile) is
            // pinned by construction; this test pins scale correctness.
            const entry = JSON.stringify({ at: "2026-09-05T12:00:00.000Z", kind: "no-change", exit: 0, gen: 1, pad: "x".repeat(512) });
            const handle = await fs.open(file, "w");
            try {
                for (let i = 0; i < 8000; i += 1) await handle.write(entry + "\n");
            } finally {
                await handle.close();
            }
            const r = await feed(dir)(["watch", "feed", target.id, "--format", "jsonl"]);
            assert.equal(r.code, 0, r.stderr);
            const lines = r.stdout.split("\n");
            assert.equal(lines.filter((l) => l !== "").length, 8000);
            // #667 framing at scale: the non-blank count alone hid a blank
            // line after every record. 8000 terminated lines split into 8001
            // elements, and the only empty one follows the final newline.
            assert.equal(lines.length, 8001, "8000 lines, each terminated once");
            assert.equal(lines.slice(0, -1).filter((l) => l.trim() === "").length, 0, "zero blank lines");
        } finally {
            await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
        }
    });

    it("RSS channel carries a channel-level <description> even with no items", async () => {
        const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scoutline-watch-r3d-"));
        try {
            const target = await addTarget(dir, { url: "https://nodesc.example/a", name: "nodesc-a" });
            // Empty log: the channel must still be valid RSS 2.0 (title,
            // link, description all present).
            const r = await feed(dir)(["watch", "feed", target.id, "--format", "rss"]);
            assert.equal(r.code, 0);
            assert.match(r.stdout, /<title>scoutline watch: nodesc-a<\/title>/);
            assert.match(r.stdout, /<link>https:\/\/nodesc\.example\/a<\/link>/);
            assert.match(r.stdout, /<description>Change history for nodesc-a<\/description>/);
            assert.doesNotMatch(r.stdout, /<item>/);
        } finally {
            await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
        }
    });
});

describe("watch state validation (#606)", () => {
    const TARGET_A = {
        id: "20260905T120000Z-aaaa",
        name: "alpha",
        type: "page",
        url: "https://example.com/a",
        keep: 5,
        createdAt: "2026-09-05T12:00:00.000Z",
    };
    const TARGET_B = {
        id: "20260905T120001Z-bbbb",
        name: "beta",
        type: "page",
        url: "https://example.com/b",
        keep: 5,
        createdAt: "2026-09-05T12:00:01.000Z",
    };
    const TARGET_RETIRED = {
        id: "20260904T120000Z-cccc",
        name: "gamma",
        type: "page",
        url: "https://example.com/c",
        keep: 5,
        createdAt: "2026-09-04T12:00:00.000Z",
    };
    const LIST_FIELDS = ["added", "removed", "changed"];
    const NON_ARRAY_CASES = [
        ["null", null],
        ["string", "just-a-string"],
        ["number", 0],
        ["boolean", true],
        ["object", {}],
    ];
    const BAD_ELEMENT_CASES = [
        ["num_array", [1]],
        ["mixed_array", ["ok", 2]],
    ];

    function assertValidationEnvelope(res, checks, label) {
        assert.equal(res.code, 1, `${label}: expected exit 1`);
        assert.equal(res.stdout, "", `${label}: stdout must remain empty`);
        const env = JSON.parse(res.stderr);
        assert.equal(env.success, false, `${label}: success must be false`);
        assert.equal(env.code, "VALIDATION_ERROR", `${label}: expected VALIDATION_ERROR, got ${env.code}`);
        assert.equal(env.statusCode, 400, `${label}: expected statusCode 400`);
        assert.equal(typeof env.error, "string", `${label}: error must be a string`);
        assert.doesNotMatch(env.error, /UNKNOWN_ERROR|TypeError|is not a function|\n\s+at /i, `${label}: unexpected error text: ${env.error}`);
        for (const needle of checks) {
            assert.ok(env.error.includes(needle), `${label}: expected "${needle}" in "${env.error}"`);
        }
    }

    it("watch feed rejects non-array added/removed/changed for both rss and jsonl", async (t) => {
        await withTempDir(t, async (dir) => {
            await fs.writeFile(path.join(dir, WATCH_REGISTRY_FILENAME), JSON.stringify({ targets: [TARGET_A] }));
            const file = path.join(dir, TARGET_A.id, WATCH_CHANGELOG_FILENAME);
            await fs.mkdir(path.dirname(file), { recursive: true });
            const baseline = JSON.stringify({ at: "2026-09-05T12:00:00.000Z", kind: "baseline", exit: 0, gen: 1 });
            const run = makeRunner(dir);
            for (const field of LIST_FIELDS) {
                for (const [label, value] of NON_ARRAY_CASES) {
                    const bad = JSON.stringify({
                        at: "2026-09-06T08:05:00.000Z",
                        kind: "change",
                        exit: 1,
                        gen: 2,
                        [field]: value,
                    });
                    await fs.writeFile(file, `${baseline}\n${bad}\n`);
                    for (const format of ["rss", "jsonl"]) {
                        const r = await run(["watch", "feed", TARGET_A.id, "--format", format]);
                        assertValidationEnvelope(r, [file, "line 2", field], `${format} ${field}=${label}`);
                    }
                }
            }
        });
    });

    it("watch feed rejects non-string list elements in added/removed/changed for both rss and jsonl", async (t) => {
        await withTempDir(t, async (dir) => {
            await fs.writeFile(path.join(dir, WATCH_REGISTRY_FILENAME), JSON.stringify({ targets: [TARGET_A] }));
            const file = path.join(dir, TARGET_A.id, WATCH_CHANGELOG_FILENAME);
            await fs.mkdir(path.dirname(file), { recursive: true });
            const baseline = JSON.stringify({ at: "2026-09-05T12:00:00.000Z", kind: "baseline", exit: 0, gen: 1 });
            const run = makeRunner(dir);
            for (const field of LIST_FIELDS) {
                for (const [label, value] of BAD_ELEMENT_CASES) {
                    const bad = JSON.stringify({
                        at: "2026-09-06T08:05:00.000Z",
                        kind: "change",
                        exit: 1,
                        gen: 2,
                        [field]: value,
                    });
                    await fs.writeFile(file, `${baseline}\n${bad}\n`);
                    for (const format of ["rss", "jsonl"]) {
                        const r = await run(["watch", "feed", TARGET_A.id, "--format", format]);
                        assertValidationEnvelope(r, [file, "line 2", field], `${format} ${field}=${label}`);
                    }
                }
            }
        });
    });

    it("watch list rejects duplicate live target names", async (t) => {
        await withTempDir(t, async (dir) => {
            await fs.writeFile(
                path.join(dir, WATCH_REGISTRY_FILENAME),
                JSON.stringify({ targets: [TARGET_A, { ...TARGET_B, name: TARGET_A.name }] }),
            );
            const r = await makeRunner(dir)(["watch", "list"]);
            assertValidationEnvelope(r, ["duplicate", TARGET_A.name], "watch list dup name");
        });
    });

    it("watch list rejects duplicate live target ids", async (t) => {
        await withTempDir(t, async (dir) => {
            await fs.writeFile(
                path.join(dir, WATCH_REGISTRY_FILENAME),
                JSON.stringify({ targets: [TARGET_A, { ...TARGET_B, id: TARGET_A.id }] }),
            );
            const r = await makeRunner(dir)(["watch", "list"]);
            assertValidationEnvelope(r, ["duplicate", TARGET_A.id], "watch list dup id");
        });
    });

    it("preserves valid feed entries (omitted, empty, string arrays, moved) and valid registries", async (t) => {
        await withTempDir(t, async (dir) => {
            await fs.writeFile(
                path.join(dir, WATCH_REGISTRY_FILENAME),
                JSON.stringify({
                    targets: [TARGET_A, TARGET_B],
                    retiredIds: [TARGET_RETIRED.id],
                    pendingPurges: [TARGET_RETIRED],
                }),
            );
            const run = makeRunner(dir, undefined, makeLineAdapter);
            const list = await run(["watch", "list"]);
            assert.equal(list.code, 0, list.stderr);
            assert.equal(JSON.parse(list.stdout).total, 2);

            const file = path.join(dir, TARGET_A.id, WATCH_CHANGELOG_FILENAME);
            await fs.mkdir(path.dirname(file), { recursive: true });
            const logText = [
                { at: "2026-09-05T12:00:00.000Z", kind: "change", exit: 1, gen: 1 },
                { at: "2026-09-05T12:01:00.000Z", kind: "change", exit: 1, gen: 2, added: ["a", "b"], removed: ["c"], changed: ["d"] },
                { at: "2026-09-06T08:05:00.000Z", kind: "moved", exit: 1, gen: 3, finalUrl: "https://example.com/moved", added: [], removed: [], changed: [] },
            ].map((l) => JSON.stringify(l)).join("\n") + "\n";
            await fs.writeFile(file, logText);

            const jsonl = await run(["watch", "feed", TARGET_A.id, "--format", "jsonl"]);
            assert.equal(jsonl.code, 0, jsonl.stderr);
            assert.equal(jsonl.stdout, logText);

            const rss = await run(["watch", "feed", TARGET_A.id, "--format", "rss"]);
            assert.equal(rss.code, 0, rss.stderr);
            assert.match(rss.stdout, /<title>changed: \(content only\)<\/title>/);
            assert.match(rss.stdout, /<description>added: a, b; removed: c; changed: d<\/description>/);
            assert.match(rss.stdout, /<title>moved: https:\/\/example\.com\/moved<\/title>/);
        });
    });
});
