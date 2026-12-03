/**
 * SCOUTLINE_STRICT_FLAGS opt-in strict flag mode (#241).
 *
 * Outside `batch` (and `vision batch` / `history clear`, which carry
 * their own gates) unknown CLI flags are silently ignored: a typo like
 * `search "q" --fusio rrf` runs as if the flag were absent and the
 * value is swallowed into flag state. This file pins the opt-in strict
 * mode: SCOUTLINE_STRICT_FLAGS set to any non-empty value rejects
 * unknown `--flags` on EVERY command pre-dispatch with the batch-style
 * error, while the default (unset) stays byte-identical lenient.
 *
 * Also pins the #239 rider: MAIN_HELP's capability prose names every
 * Provider — searchapi and kagi included.
 *
 * Tests import from ../dist (the established convention); build first.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fsMod from "node:fs/promises";
import * as osMod from "node:os";
import * as pathMod from "node:path";

import { main, findUnknownStrictFlag, STRICT_FLAG_ALLOWLIST } from "../dist/index.js";
import { useTempConfigDir } from "./helpers/config-dir-pin.js";
import { hermeticMainDeps } from "./helpers/hermetic-main.js";
import { runProcess } from "./helpers/run-process.js";

useTempConfigDir();

function makeInvocation() {
  const stdout = [];
  const stderr = [];
  return {
    invocation: {
      stdoutIsTTY: false,
      stdinIsTTY: false,
      environmentOutputMode: "data",
      readStdin: async () => "",
      writeStdout: (text) => stdout.push(text),
      writeStderr: (text) => stderr.push(text),
      runQuietly: async (op) => op(),
      setExitCode: () => {},
    },
    stdout: () => stdout.join(""),
    stderr: () => stderr.join(""),
  };
}

async function withTempConfig(t, run) {
  const dir = await fsMod.mkdtemp(pathMod.join(osMod.tmpdir(), "scoutline-strict-"));
  t.after(async () => {
    await fsMod.rm(dir, { recursive: true, force: true });
  });
  await run(dir);
}

// ---------------------------------------------------------------------------
// Pure gate: findUnknownStrictFlag(command, args)
// ---------------------------------------------------------------------------

describe("findUnknownStrictFlag (pure)", () => {
  it("returns undefined for an empty/flagless argv", () => {
    assert.strictEqual(findUnknownStrictFlag("search", ["q"]), undefined);
    assert.strictEqual(findUnknownStrictFlag("cache", ["stats"]), undefined);
  });

  it("returns the offending token for a typo'd flag", () => {
    assert.strictEqual(findUnknownStrictFlag("search", ["q", "--fusio", "rrf"]), "--fusio");
  });

  it("exact-spelling semantics: accepted --no-X does not license bare --X", () => {
    // search accepts --no-journal; the plain --journal spelling is not a flag.
    assert.strictEqual(findUnknownStrictFlag("search", ["q", "--no-journal"]), undefined);
    assert.strictEqual(findUnknownStrictFlag("search", ["q", "--journal"]), "--journal");
  });

  it("short flags are checked too (-h accepted, -x rejected)", () => {
    assert.strictEqual(findUnknownStrictFlag("search", ["--help"]), undefined);
    assert.strictEqual(findUnknownStrictFlag("search", ["-h"]), undefined);
    assert.strictEqual(findUnknownStrictFlag("search", ["q", "-x"]), "-x");
  });

  it("a lone '-' (batch stdin marker) is positional, not a flag", () => {
    assert.strictEqual(findUnknownStrictFlag("batch", ["-"]), undefined);
  });

  it("every dispatched command has an allowlist row", async () => {
    const { DISPATCHED_COMMANDS } = await import("../dist/index.js");
    for (const command of DISPATCHED_COMMANDS) {
      assert.ok(
        STRICT_FLAG_ALLOWLIST[command] instanceof Set,
        `STRICT_FLAG_ALLOWLIST must cover "${command}"`,
      );
    }
  });

  it("representative accepted argv per command passes the gate", () => {
    const vectors = {
      vision: ["analyze", "./shot.png", "prompt", "--focus", "ui"],
      search: [
        "q",
        "--count",
        "5",
        "--topic",
        "news",
        "--domain",
        "example.com",
        "--recency",
        "7d",
        "--fields",
        "title,url",
        "--location",
        "us",
        "--content-size",
        "high",
        "--merge",
        "--max-summary",
        "80",
        "--no-cache",
        "--max-chars",
        "2000",
        "--context",
        "notes.md",
        "--no-journal",
      ],
      read: [
        "https://example.com",
        "--format",
        "markdown",
        "--extract",
        "code",
        "--with-links",
        "--with-images-summary",
        "--no-gfm",
        "--no-images",
        "--keep-img-data-url",
        "--timeout",
        "30",
        "--no-cache",
        "--max-chars",
        "3000",
        "--full-envelope",
        "--no-journal",
      ],
      crawl: [
        "https://example.com",
        "--depth",
        "2",
        "--breadth",
        "10",
        "--limit",
        "20",
        "--select-paths",
        "docs",
        "--exclude-paths",
        "private",
        "--instructions",
        "focus",
        "--format",
        "text",
        "--content-size",
        "high",
        "--timeout",
        "60",
        "--no-cache",
        "--max-chars",
        "2000",
      ],
      map: [
        "https://example.com",
        "--depth",
        "2",
        "--breadth",
        "10",
        "--limit",
        "20",
        "--select-paths",
        "docs",
        "--exclude-paths",
        "private",
        "--instructions",
        "focus",
        "--no-cache",
      ],
      research: [
        "query",
        "--model",
        "m",
        "--citation-format",
        "inline",
        "--output-length",
        "long",
        "--domain",
        "example.com",
        "--timeout",
        "600",
        "--no-cache",
        "--context",
        "notes.md",
        "--context-mode",
        "bias",
        "--context-stdin",
        "--no-journal",
      ],
      repo: [
        "search",
        "owner/repo",
        "q",
        "--language",
        "en",
        "--lang",
        "en",
        "--path",
        "src",
        "--depth",
        "2",
        "--focus",
        "readme",
        "--no-focus",
        "--max-chars",
        "500",
        "--no-cache",
      ],
      batch: ["manifest.json", "--concurrency", "4", "--fail-fast", "--dry-run"],
      tools: ["--filter", "web", "--full", "--typescript", "--ts", "--vision", "--no-vision"],
      tool: ["web_search", "--vision", "--no-vision"],
      call: ["web_search", "--dry-run", "--file", "req.json", "--json", "--stdin", "--vision"],
      doctor: ["--health", "--no-tools", "--available"],
      quota: ["--all-providers"],
      code: ["script.ts", "--logs", "--timeout", "60"],
      cache: ["prune", "--older-than", "24h", "--provider", "tavily", "--capability", "search"],
      usage: ["--days", "7", "--provider", "tavily"],
      history: [
        "note",
        "--capability",
        "search",
        "obs",
        "--url",
        "https://go.dev/doc",
        "--title",
        "Go Docs",
        "--tags",
        "x",
        "list",
        "--since",
        "7",
        "--command",
        "search",
        "--kind",
        "journal",
        "--limit",
        "5",
        "--repeats",
        "on",
        "--all",
        "--as-of",
        "2026-01-01",
      ],
      init: ["--unregister"],
      config: ["get", "routing"],
      fetch: [
        "https://example.com",
        "--md5",
        "--sha256",
        "--out",
        "f.bin",
        "--ua",
        "bot",
        "--user-agent",
        "bot",
        "-A",
        "bot",
        "--method",
        "GET",
        "-X",
        "GET",
        "--data",
        "{}",
        "--header",
        "X: 1",
        "-H",
        "X: 1",
        "--pdf",
        "text",
        "--pdf-repair",
        "--timeout",
        "30",
      ],
      // #410: this vector used to be one `diff` invocation that also carried
      // `--at`, `--from`, `--to`, `--limit`, `--status` and `--raw` — flags
      // only `get` and `cdx` read. It passed because the archive row was the
      // union of all three subcommands, so the expectation pinned the defect:
      // under strict flags `archive diff <url> --at 2020` exited 0 and dispatch
      // dropped `--at`. What a subcommand reads is its own flags, so the valid
      // expectation is one subcommand's flags.
      archive: ["get", "https://example.com", "--at", "20230601000000", "--raw", "--timeout", "30"],
      watch: [
        "add",
        "https://example.com",
        "--name",
        "x",
        "--keep",
        "5",
        "--format",
        "jsonl",
        "--all",
        "--purge",
        "--timeout",
        "30",
      ],
      science: [
        "search",
        "q",
        "--author",
        "Vaswani",
        "--year",
        "2020:2024",
        "--venue",
        "NeurIPS",
        "--type",
        "article",
        "--provider",
        "arxiv",
        "--no-cache",
        "--max-chars",
        "1000",
        "--no-journal",
      ],
    };
    for (const [command, argv] of Object.entries(vectors)) {
      assert.strictEqual(
        findUnknownStrictFlag(command, argv),
        undefined,
        `accepted argv for "${command}" must pass: ${argv.join(" ")}`,
      );
    }
  });

  it("mutation teeth: removing an accepted flag from a set rejects its vector", () => {
    // Direct probe of the gate's dependence on the allowlist contents:
    // `--count` is accepted only because "count" is in search's set.
    assert.strictEqual(findUnknownStrictFlag("search", ["q", "--count", "5"]), undefined);
    const saved = STRICT_FLAG_ALLOWLIST.search;
    STRICT_FLAG_ALLOWLIST.search = new Set([...saved].filter((k) => k !== "count"));
    try {
      assert.strictEqual(findUnknownStrictFlag("search", ["q", "--count", "5"]), "--count");
    } finally {
      STRICT_FLAG_ALLOWLIST.search = saved;
    }
  });

  it("archive checks each flag against the subcommand the parser selects (#410)", () => {
    // A flag another subcommand reads is unknown to the selected one, and the
    // subcommand is found behind leading options, as dispatch finds it.
    for (const [argv, rejected] of [
      [["get", "https://example.com", "--limit", "5"], "--limit"],
      [["cdx", "https://example.com", "--at", "2020"], "--at"],
      [["diff", "https://example.com", "--since", "30d", "--from", "2020"], "--from"],
      [["--limit", "5", "get", "https://example.com"], "--limit"],
      [["--at", "2020", "cdx", "https://example.com"], "--at"],
    ]) {
      assert.strictEqual(findUnknownStrictFlag("archive", argv), rejected, argv.join(" "));
    }
    for (const argv of [
      ["cdx", "https://example.com", "--from", "2020", "--to", "2021", "--status", "200", "--limit", "5", "--timeout", "30"],
      ["get", "https://example.com", "--at", "best", "--raw", "--timeout", "30"],
      ["diff", "https://example.com", "--since", "30d", "--timeout", "30"],
      ["--timeout", "30", "get", "https://example.com"],
    ]) {
      assert.strictEqual(findUnknownStrictFlag("archive", argv), undefined, argv.join(" "));
    }
  });

  it("archive with no subcommand, or an unknown one, keeps the union row (#410)", () => {
    // The handler prints help for the first and names the subcommand for the
    // second. Neither sends a request, so no flag is silently dropped. The
    // last vector is named after an inherited property: still an unknown
    // subcommand, not a flag set to read off the prototype chain.
    for (const argv of [
      ["--help"],
      ["--limit", "5"],
      ["frobnicate", "--at", "2020"],
      ["constructor", "https://example.com", "--limit", "5"],
      ["toString", "https://example.com", "--at", "2020"],
      ["__proto__", "--raw", "--limit", "5"],
    ]) {
      assert.strictEqual(findUnknownStrictFlag("archive", argv), undefined, argv.join(" "));
    }
  });

  it("an unknown command scans nothing, including a name inherited from Object.prototype (#431)", () => {
    // `command` is user input and indexes the allowlist. The lookup used to
    // read `constructor` and `toString` off the prototype chain and throw on
    // `.has` instead of leaving the name to the dispatcher.
    for (const name of Object.getOwnPropertyNames(Object.prototype)) {
      assert.strictEqual(findUnknownStrictFlag(name, ["--frobnicate"]), undefined, name);
    }
    assert.strictEqual(findUnknownStrictFlag("frobnicate", ["--frobnicate"]), undefined);
  });
});

// ---------------------------------------------------------------------------
// main() wiring: opt-in gate, lenient default
// ---------------------------------------------------------------------------

describe("SCOUTLINE_STRICT_FLAGS wiring through main()", () => {
  it("default (unset): unknown flag is silently ignored — the probe from #241 stays true", async (t) => {
    await withTempConfig(t, async (dir) => {
      const { invocation, stderr } = makeInvocation();
      const deps = hermeticMainDeps({
        invocation,
        env: { SCOUTLINE_CONFIG_DIR: dir },
      });
      const status = await main(["cache", "stats", "--fusio", "rrf"], deps);
      assert.strictEqual(status, 0, "lenient mode accepts-and-drops unknown flags");
      assert.strictEqual(stderr(), "");
    });
  });

  it("strict: unknown flag rejects on a credentialed command (search typo probe)", async (t) => {
    await withTempConfig(t, async (dir) => {
      const { invocation, stdout, stderr } = makeInvocation();
      const deps = hermeticMainDeps({
        invocation,
        env: { SCOUTLINE_CONFIG_DIR: dir, SCOUTLINE_STRICT_FLAGS: "1" },
      });
      const status = await main(["search", "q", "--fusio", "rrf", "--count", "1"], deps);
      assert.strictEqual(status, 1);
      assert.match(stderr(), /VALIDATION_ERROR/);
      assert.match(stderr(), /--fusio/);
      assert.match(stderr(), /SCOUTLINE_STRICT_FLAGS/);
      assert.match(stderr(), /scoutline search --help/);
      assert.strictEqual(stdout(), "");
    });
  });

  it("strict: unknown flag rejects on an early-return command (cache) too", async (t) => {
    await withTempConfig(t, async (dir) => {
      const { invocation, stderr } = makeInvocation();
      const deps = hermeticMainDeps({
        invocation,
        env: { SCOUTLINE_CONFIG_DIR: dir, SCOUTLINE_STRICT_FLAGS: "yes" },
      });
      const status = await main(["cache", "stats", "--frobnicate"], deps);
      assert.strictEqual(status, 1);
      assert.match(stderr(), /--frobnicate/);
    });
  });

  it("strict: known flags still run (cache stats passes)", async (t) => {
    await withTempConfig(t, async (dir) => {
      const { invocation, stderr } = makeInvocation();
      const deps = hermeticMainDeps({
        invocation,
        env: { SCOUTLINE_CONFIG_DIR: dir, SCOUTLINE_STRICT_FLAGS: "1" },
      });
      const status = await main(["cache", "stats"], deps);
      assert.strictEqual(status, 0);
      assert.strictEqual(stderr(), "");
    });
  });

  it("strict: empty-string env value keeps lenient behavior (non-empty = on)", async (t) => {
    await withTempConfig(t, async (dir) => {
      const { invocation } = makeInvocation();
      const deps = hermeticMainDeps({
        invocation,
        env: { SCOUTLINE_CONFIG_DIR: dir, SCOUTLINE_STRICT_FLAGS: "" },
      });
      const status = await main(["cache", "stats", "--frobnicate"], deps);
      assert.strictEqual(status, 0);
    });
  });
});

// ---------------------------------------------------------------------------
// Compiled CLI: strict mode on a command that is not dispatched (#431)
// ---------------------------------------------------------------------------

describe("compiled CLI: strict mode on a command that is not dispatched (#431)", () => {
  const strict = { env: { SCOUTLINE_STRICT_FLAGS: "1" } };
  const lenient = { env: { SCOUTLINE_STRICT_FLAGS: undefined } };
  const PAGE = "https://example.com/";

  // The gate indexes the allowlist with the command name. A name inherited
  // from Object.prototype read a function, or the prototype itself, off the
  // chain, and `.has` threw: exit 1 with LOAD_ERROR and a rebuild hint
  // instead of the unknown-command error the dispatcher prints.
  for (const name of Object.getOwnPropertyNames(Object.prototype)) {
    it(`strict: ${name} followed by a flag gets the unknown-command error`, async () => {
      const { stdout, stderr, code } = await runProcess([name, "--frobnicate"], strict);
      assert.strictEqual(code, 1);
      const { error, code: errorCode } = JSON.parse(stderr);
      assert.strictEqual(errorCode, "VALIDATION_ERROR");
      assert.strictEqual(error, `Unknown command: ${name}`);
      assert.strictEqual(stdout, "");
    });
  }

  it("strict: an ordinary unknown command gets the same error", async () => {
    const { stdout, stderr, code } = await runProcess(["frobnicate", "--frobnicate"], strict);
    assert.strictEqual(code, 1);
    const { error, code: errorCode } = JSON.parse(stderr);
    assert.strictEqual(errorCode, "VALIDATION_ERROR");
    assert.strictEqual(error, "Unknown command: frobnicate");
    assert.strictEqual(stdout, "");
  });

  it("strict: an inherited name followed by --help is still an unknown command", async () => {
    const { stdout, stderr, code } = await runProcess(["constructor", "--help"], strict);
    assert.strictEqual(code, 1);
    const { error, code: errorCode } = JSON.parse(stderr);
    assert.strictEqual(errorCode, "VALIDATION_ERROR");
    assert.strictEqual(error, "Unknown command: constructor");
    assert.strictEqual(stdout, "");
  });

  it("strict: a dispatched command still rejects a flag it does not read", async () => {
    const { stdout, stderr, code } = await runProcess(["cache", "stats", "--frobnicate"], strict);
    assert.strictEqual(code, 1);
    const { error, code: errorCode } = JSON.parse(stderr);
    assert.strictEqual(errorCode, "VALIDATION_ERROR");
    assert.strictEqual(error, 'unknown flag "--frobnicate" for command "cache" (SCOUTLINE_STRICT_FLAGS is enabled)');
    assert.strictEqual(stdout, "");
  });

  it("strict: a dispatched command still runs with a flag it reads", async () => {
    const { stdout, code } = await runProcess(["cache", "stats", "--capability", "search"], strict);
    assert.strictEqual(code, 0);
    assert.notStrictEqual(stdout, "");
  });

  it("default mode: an inherited name followed by a flag gets the unknown-command error", async () => {
    const { stdout, stderr, code } = await runProcess(["constructor", "--frobnicate"], lenient);
    assert.strictEqual(code, 1);
    const { error, code: errorCode } = JSON.parse(stderr);
    assert.strictEqual(errorCode, "VALIDATION_ERROR");
    assert.strictEqual(error, "Unknown command: constructor");
    assert.strictEqual(stdout, "");
  });

  it("strict: help stays reachable", async () => {
    // Bare help returns before the gate; the other two pass it on a command
    // row and on the archive union row.
    for (const argv of [["--help"], ["search", "--help"], ["archive", "--help"]]) {
      const { stdout, code } = await runProcess(argv, strict);
      assert.strictEqual(code, 0, argv.join(" "));
      assert.notStrictEqual(stdout, "", argv.join(" "));
    }
  });

  it("strict: archive still checks a flag against the subcommand it selects (#410)", async () => {
    for (const [argv, flag] of [
      [["cdx", PAGE, "--at", "banana"], "--at"],
      [["get", PAGE, "--limit", "banana"], "--limit"],
    ]) {
      const { stdout, stderr, code } = await runProcess(["archive", ...argv], strict);
      assert.strictEqual(code, 1, argv.join(" "));
      const { error, code: errorCode } = JSON.parse(stderr);
      assert.strictEqual(errorCode, "VALIDATION_ERROR", argv.join(" "));
      assert.strictEqual(
        error,
        `unknown flag "${flag}" for command "archive" (SCOUTLINE_STRICT_FLAGS is enabled)`,
        argv.join(" "),
      );
      assert.strictEqual(stdout, "", argv.join(" "));
    }
  });

  it("strict: an archive flag the selected subcommand reads passes the gate", async () => {
    // Same flag as the cdx row above, which the gate rejects.
    const { stdout, stderr, code } = await runProcess(["archive", "get", PAGE, "--at", "banana"], strict);
    assert.strictEqual(code, 1);
    const { error, code: errorCode } = JSON.parse(stderr);
    assert.strictEqual(errorCode, "VALIDATION_ERROR");
    assert.strictEqual(error, 'Invalid --at timestamp: "banana".');
    assert.strictEqual(stdout, "");
  });
});

// ---------------------------------------------------------------------------
// MAIN_HELP documentation + #239 rider (searchapi + kagi prose)
// ---------------------------------------------------------------------------

describe("MAIN_HELP: strict-flags note + provider prose (#241 doc + #239 rider)", () => {
  it("intro documents the silent-accept default and the SCOUTLINE_STRICT_FLAGS opt-in", async (t) => {
    await withTempConfig(t, async (dir) => {
      const { invocation, stdout } = makeInvocation();
      const deps = hermeticMainDeps({ invocation, env: { SCOUTLINE_CONFIG_DIR: dir } });
      await main(["--help"], deps);
      const help = stdout();
      assert.match(help, /SCOUTLINE_STRICT_FLAGS/);
      assert.match(help, /unknown/i);
    });
  });

  it("capability prose names searchapi and kagi (#239 rider)", async (t) => {
    await withTempConfig(t, async (dir) => {
      const { invocation, stdout } = makeInvocation();
      const deps = hermeticMainDeps({ invocation, env: { SCOUTLINE_CONFIG_DIR: dir } });
      await main(["--help"], deps);
      const prose = stdout().slice(stdout().indexOf("Shared capabilities accept"));
      assert.match(prose, /SearchApi\s+advertises and supplies search/);
      assert.match(prose, /Kagi\s+advertises and supplies search/);
    });
  });
});
