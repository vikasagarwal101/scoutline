/**
 * T6 — CLI wiring + controls conformance (investigate-pipeline lane;
 * docs/plans/investigate-pipeline TASKS T6, PRD AC-1/AC-9/AC-10).
 *
 * main()-hermetic dispatch: every run injects loadScoutlineConfig +
 * fixture providerDescriptors (hermeticMainDeps — `env: {}` is NOT
 * isolation; the real ~/.scoutline/config.json leaks fanout/routing).
 * Fixture adapters mirror tests/investigate-orchestrator.test.js
 * (tavily/exa search arms, a zai reader supplier); no network.
 *
 * Rows:
 *   - dispatch: `investigate "q"` → pack in data mode; json/pretty wrap
 *     {success,data,timestamp}; text modes fall back to JSON.
 *   - controls: --provider fan-out / single pin / config fanout tiers;
 *     --sources consumed; --context consumed; --max-chars consumed;
 *     --save writes the artifact; --no-journal suppresses the journal;
 *     --isolated accepted with the isolated/<pid> cache segment.
 *   - rejections: --depth/--arms/--budget-tokens/--context-stdin each
 *     VALIDATION_ERROR (unknown-flag rejection IS the feature); bad
 *     --sources / --max-chars values VALIDATION_ERROR.
 *   - INVESTIGATE_HELP printed on --help.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { main } from "../dist/index.js";
import { isolatedStoreDir } from "../dist/lib/cache.js";
import { INVESTIGATE_HELP } from "../dist/commands/investigate.js";
import { INVESTIGATE_REQUIREMENTS_HELP } from "../dist/commands/investigate-requirements.js";
import { INVESTIGATE_CALLER_HELP } from "../dist/commands/investigate-caller.js";
import { hermeticMainDeps } from "./helpers/hermetic-main.js";
import { withTempDir } from "./helpers/temp-dir.js";

const QUESTION = "alpha | beta";

// ---------------------------------------------------------------------------
// Fixture adapters (mirror tests/investigate-orchestrator.test.js)
// ---------------------------------------------------------------------------

const URLS = {
  s1: "https://e/s1",
  s2: "https://e/s2",
  s3: "https://e/s3",
  b2: "https://e/b2",
  va: "https://e/va",
  vb: "https://e/vb",
};

function makeSearchDescriptor(id, resultsByQuery) {
  const invokes = [];
  const descriptor = {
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
            credentialFingerprint: "fp-" + id,
            request,
            legacyCandidates: [],
          };
        },
        async invoke(request) {
          invokes.push(request.query);
          return resultsByQuery[request.query] ?? [];
        },
      },
    }),
  };
  return { descriptor, invokes };
}

function makeReaderDescriptor(id, results) {
  const invokes = [];
  const descriptor = {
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
              operation: "reader-fetch",
              credentialFingerprint: "fp-" + id,
              request,
              legacyCandidates: [],
            };
          },
          decodeCached(value) {
            if (value === null || typeof value !== "object") return null;
            return value;
          },
          async invoke(request) {
            invokes.push(request.url);
            const canned = results[request.url];
            if (canned === undefined) throw new Error("no canned result");
            return {
              schemaVersion: 1,
              url: request.url,
              finalUrl: request.url,
              title: "Page " + request.url,
              content: canned.content,
              contentFormat: "markdown",
            };
          },
        },
      },
    }),
  };
  return { descriptor, invokes };
}

function baseGrid() {
  return [
    makeSearchDescriptor("tavily", {
      alpha: [
        { title: "shared source one page summary", url: URLS.s1, summary: "s1" },
        { title: "second source page summary for alpha queries", url: URLS.s2, summary: "s2" },
      ],
      beta: [
        { title: "shared source one page summary", url: URLS.s1, summary: "s1 again" },
        { title: "fourth source page with beta analysis", url: URLS.b2, summary: "b2" },
      ],
    }),
    makeSearchDescriptor("exa", {
      alpha: [
        { title: "third source page about beta protocols", url: URLS.s3, summary: "s3" },
        { title: "shared source one page summary", url: URLS.s1, summary: "s1 third" },
      ],
      beta: [
        {
          title: "evaluating the performance characteristics of modern vector database systems in production today",
          url: URLS.va,
          summary: "va",
        },
        {
          title: "evaluating the performance characteristics of modern vector database systems in production environments",
          url: URLS.vb,
          summary: "vb",
        },
      ],
    }),
  ];
}

function baseReader() {
  const results = {};
  for (const url of Object.values(URLS)) {
    if (url === URLS.vb) continue; // cluster member never read
    results[url] = {
      content:
        "The alpha protocol overview. This page documents alpha internals. Unrelated filler text. More beta notes follow.",
    };
  }
  return makeReaderDescriptor("zai", results);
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

/** Parse the single stderr error envelope, if any. */
function stderrEnvelope(stderr) {
  const line = stderr.find((l) => l.trim().startsWith("{"));
  return line === undefined ? undefined : JSON.parse(line);
}

/** Envelope error code — `error` is the message string in this shape. */
function envelopeCode(envelope) {
  return envelope?.error?.code ?? envelope?.code;
}

/** Envelope error message. */
function envelopeMessage(envelope) {
  return typeof envelope?.error === "string" ? envelope.error : envelope?.error?.message ?? "";
}

// ---------------------------------------------------------------------------
// 1. Dispatch + output modes
// ---------------------------------------------------------------------------

describe("investigate: main() hermetic dispatch + output modes", () => {
  it("extracts canonical equivalents from synthetic sources with original ranges and digest", async () => {
    for (const [question, word, expected] of [
      ["café", "cafe\u0301", true], ["cafe\u0301", "café", true],
      ["café", "café", true], ["cafe\u0301", "cafe\u0301", true],
      ["cafe", "cafe\u0301", false], ["café", "cafe", false],
      ["rust", "trust", false], ["東京", "東京は大きい", true],
    ]) {
      const url = "https://e/canonical";
      const content = `😀 Intro.  A ${word} exists.`;
      const search = makeSearchDescriptor("tavily", new Proxy({}, {
        get: () => [{ title: "Synthetic source", url, summary: "fixture" }],
      }));
      const reader = makeReaderDescriptor("zai", { [url]: { content } });
      const { adapter, stdout, stderr } = makeAdapter();
      const status = await main(["--provider", "tavily", "investigate", question, "--no-cache", "--no-journal"],
        hermeticMainDeps({ invocation: adapter, providerDescriptors: [search.descriptor, reader.descriptor] }));
      assert.equal(status, 0, JSON.stringify(stderr));
      const source = JSON.parse(stdout[0]).sources[0];
      assert.equal(source.contentSha256, createHash("sha256").update(content, "utf8").digest("hex"));
      const quote = `A ${word} exists.`;
      assert.deepEqual(source.passages, expected ? [{ quote, charRange: [11, 11 + quote.length] }] : []);
      for (const passage of source.passages) assert.equal(content.slice(...passage.charRange), passage.quote);
    }
  });

  it("investigate \"q\" returns the pack in data mode", async () => {
    const grid = baseGrid();
    const reader = baseReader();
    const { adapter, stdout, stderr } = makeAdapter();
    const status = await main(["--provider", "tavily,exa", "investigate", QUESTION], {
      ...hermeticMainDeps({
        invocation: adapter,
        providerDescriptors: [grid[0].descriptor, grid[1].descriptor, reader.descriptor],
      }),
    });
    assert.strictEqual(status, 0, `stderr=${JSON.stringify(stderr)}`);
    const pack = JSON.parse(stdout[0]);
    assert.strictEqual(pack.schemaVersion, 1);
    assert.strictEqual(pack.question, QUESTION);
    assert.deepStrictEqual(pack.subQueries, ["alpha", "beta"]);
    assert.strictEqual(pack.coverage.sourcesRead, 5);
    assert.ok(pack.sources.every((s) => /^[0-9a-f]{64}$/.test(s.contentSha256)));
    assert.ok(pack.sources.every((s) => s.passages.length >= 1));
  });

  it("json / pretty wrap {success, data, timestamp}", async () => {
    for (const mode of ["json", "pretty"]) {
      const grid = baseGrid();
      const reader = baseReader();
      const { adapter, stdout, stderr } = makeAdapter();
      const status = await main(["--provider", "tavily,exa", "investigate", QUESTION, "-O", mode], {
        ...hermeticMainDeps({
          invocation: adapter,
          providerDescriptors: [grid[0].descriptor, grid[1].descriptor, reader.descriptor],
        }),
      });
      assert.strictEqual(status, 0, `${mode}: stderr=${JSON.stringify(stderr)}`);
      const envelope = JSON.parse(stdout[0]);
      assert.strictEqual(envelope.success, true);
      assert.strictEqual(typeof envelope.timestamp, "number");
      assert.strictEqual(envelope.data.schemaVersion, 1);
      assert.strictEqual(envelope.data.question, QUESTION);
    }
  });

  it("text modes (compact/markdown/refs/tty) fall back to JSON — the pack is data, not prose", async () => {
    for (const mode of ["compact", "markdown", "refs", "tty"]) {
      const grid = baseGrid();
      const reader = baseReader();
      const { adapter, stdout, stderr } = makeAdapter();
      const status = await main(["--provider", "tavily,exa", "investigate", QUESTION, "-O", mode], {
        ...hermeticMainDeps({
          invocation: adapter,
          providerDescriptors: [grid[0].descriptor, grid[1].descriptor, reader.descriptor],
        }),
      });
      assert.strictEqual(status, 0, `${mode}: stderr=${JSON.stringify(stderr)}`);
      // No presentation override: the pack itself prints as JSON.
      const pack = JSON.parse(stdout[0]);
      assert.strictEqual(pack.schemaVersion, 1, `${mode} emitted the pack as JSON`);
    }
  });

  it("--help prints INVESTIGATE_HELP and exits 0", async () => {
    const { adapter, stdout, stderr } = makeAdapter();
    const status = await main(["investigate", "--help"], {
      ...hermeticMainDeps({ invocation: adapter }),
    });
    assert.strictEqual(status, 0);
    assert.deepStrictEqual(stderr, []);
    // Requirements mode (unified-investigation) appends its own section
    // to the same stdout surface; the plain-mode text above it is
    // byte-identical.
    assert.strictEqual(
      stdout.join(""),
      INVESTIGATE_HELP + INVESTIGATE_REQUIREMENTS_HELP + INVESTIGATE_CALLER_HELP,
    );
  });
});

// ---------------------------------------------------------------------------
// 2. Rejected flags (rejection IS the feature)
// ---------------------------------------------------------------------------

describe("investigate: rejected flags are VALIDATION_ERROR, never accept-and-drop", () => {
  const REJECTED = [
    ["--depth", ["investigate", "q", "--depth", "2"]],
    ["--arms", ["investigate", "q", "--arms", "3"]],
    ["--budget-tokens", ["investigate", "q", "--budget-tokens", "1000"]],
    ["--context-stdin", ["investigate", "q", "--context-stdin"]],
  ];
  for (const [flag, argv] of REJECTED) {
    it(`${flag} rejects VALIDATION_ERROR naming investigate (exit 1, before any provider work)`, async () => {
      // Tripwire descriptors: the rejection must fire before any adapter
      // construction (parse-level, the handleSearch guard order).
      const descriptors = [
        {
          id: "tavily",
          isConfigured: () => true,
          capabilities: () => new Set(["search"]),
          create() {
            throw new Error("create() must not be reached on a rejected flag");
          },
        },
      ];
      const { adapter, stderr } = makeAdapter();
      const status = await main(argv, {
        ...hermeticMainDeps({ invocation: adapter, providerDescriptors: descriptors }),
      });
      assert.strictEqual(status, 1);
      const envelope = stderrEnvelope(stderr);
      assert.ok(envelope !== undefined, "stderr carries the error envelope");
      assert.strictEqual(envelopeCode(envelope), "VALIDATION_ERROR");
      const message = envelopeMessage(envelope);
      assert.ok(
        message.includes(flag.slice(2)) || message.includes("investigate"),
        `error names the flag/command: ${message}`,
      );
    });
  }

  it("both spellings: --no-depth rejects too (the #242 two-spelling contract)", async () => {
    const { adapter, stderr } = makeAdapter();
    const status = await main(["investigate", "q", "--no-depth"], {
      ...hermeticMainDeps({ invocation: adapter }),
    });
    assert.strictEqual(status, 1);
    assert.strictEqual(envelopeCode(stderrEnvelope(stderr)), "VALIDATION_ERROR");
  });

  it("--sources 0 / -1 / 2.5 / valueless are VALIDATION_ERROR before provider work", async () => {
    for (const argv of [
      ["investigate", "q", "--sources", "0"],
      ["investigate", "q", "--sources", "-1"],
      ["investigate", "q", "--sources", "2.5"],
      ["investigate", "q", "--sources"],
    ]) {
      const descriptors = [
        {
          id: "tavily",
          isConfigured: () => true,
          capabilities: () => new Set(["search"]),
          create() {
            throw new Error("create() must not be reached on a bad --sources");
          },
        },
      ];
      const { adapter, stderr } = makeAdapter();
      const status = await main(argv, {
        ...hermeticMainDeps({ invocation: adapter, providerDescriptors: descriptors }),
      });
      assert.strictEqual(status, 1, `argv=${argv.join(" ")}`);
      assert.strictEqual(envelopeCode(stderrEnvelope(stderr)), "VALIDATION_ERROR");
    }
  });

  it("--max-chars 0 / -5 / 2.5 are VALIDATION_ERROR before provider work", async () => {
    for (const value of ["0", "-5", "2.5"]) {
      const { adapter, stderr } = makeAdapter();
      const status = await main(["investigate", "q", "--max-chars", value], {
        ...hermeticMainDeps({ invocation: adapter }),
      });
      assert.strictEqual(status, 1);
      assert.strictEqual(envelopeCode(stderrEnvelope(stderr)), "VALIDATION_ERROR");
    }
  });
});

// ---------------------------------------------------------------------------
// 3. Provider tiers (AC-1: search's activation tiers verbatim)
// ---------------------------------------------------------------------------

describe("investigate: provider activation tiers", () => {
  it("--provider tavily,exa fans out — coverage.armsUsed 2, both arms invoked", async () => {
    const grid = baseGrid();
    const reader = baseReader();
    const { adapter, stdout, stderr } = makeAdapter();
    const status = await main(["--provider", "tavily,exa", "investigate", QUESTION], {
      ...hermeticMainDeps({
        invocation: adapter,
        providerDescriptors: [grid[0].descriptor, grid[1].descriptor, reader.descriptor],
      }),
    });
    assert.strictEqual(status, 0, `stderr=${JSON.stringify(stderr)}`);
    const pack = JSON.parse(stdout[0]);
    assert.strictEqual(pack.coverage.armsUsed, 2);
    assert.ok(grid[0].invokes.length > 0, "tavily arm ran");
    assert.ok(grid[1].invokes.length > 0, "exa arm ran");
  });

  it("single pin runs ONE arm — coverage.armsUsed 1, only the pinned arm invoked", async () => {
    const grid = baseGrid();
    const reader = baseReader();
    const { adapter, stdout, stderr } = makeAdapter();
    const status = await main(["--provider", "tavily", "investigate", QUESTION], {
      ...hermeticMainDeps({
        invocation: adapter,
        providerDescriptors: [grid[0].descriptor, grid[1].descriptor, reader.descriptor],
      }),
    });
    assert.strictEqual(status, 0, `stderr=${JSON.stringify(stderr)}`);
    const pack = JSON.parse(stdout[0]);
    assert.strictEqual(pack.coverage.armsUsed, 1);
    assert.strictEqual(grid[1].invokes.length, 0, "exa arm never ran under the pin");
    assert.ok(grid[0].invokes.length > 0);
    assert.ok(pack.sources.every((s) => s.provider === "tavily"));
  });

  it("config fanout: true (no pin) is a standing fan-out — armsUsed 2", async () => {
    const grid = baseGrid();
    const reader = baseReader();
    const { adapter, stdout, stderr } = makeAdapter();
    const status = await main(["investigate", QUESTION], {
      ...hermeticMainDeps({
        invocation: adapter,
        configFanout: true,
        providerDescriptors: [grid[0].descriptor, grid[1].descriptor, reader.descriptor],
      }),
    });
    assert.strictEqual(status, 0, `stderr=${JSON.stringify(stderr)}`);
    const pack = JSON.parse(stdout[0]);
    assert.strictEqual(pack.coverage.armsUsed, 2);
    assert.ok(grid[0].invokes.length > 0 && grid[1].invokes.length > 0);
  });

  it("--sources 2 threads the read cap — 2 sources read, merged order preserved", async () => {
    const grid = baseGrid();
    const reader = baseReader();
    const { adapter, stdout, stderr } = makeAdapter();
    const status = await main(
      ["--provider", "tavily,exa", "investigate", QUESTION, "--sources", "2"],
      {
        ...hermeticMainDeps({
          invocation: adapter,
          providerDescriptors: [grid[0].descriptor, grid[1].descriptor, reader.descriptor],
        }),
      },
    );
    assert.strictEqual(status, 0, `stderr=${JSON.stringify(stderr)}`);
    const pack = JSON.parse(stdout[0]);
    assert.deepStrictEqual(
      pack.sources.map((s) => s.url),
      [URLS.s1, URLS.va],
    );
    assert.strictEqual(pack.coverage.sourcesRead, 2);
    assert.strictEqual(pack.coverage.sourcesConsidered, 5);
  });
});

// ---------------------------------------------------------------------------
// 4. --context consumed (context tier through main())
// ---------------------------------------------------------------------------

describe("investigate: --context is wire-consumed", () => {
  it("a notes file derives the sub-query grid (planner context tier)", async (t) => {
    await withTempDir(t, async (dir) => {
      const notes = path.join(dir, "notes.md");
      fs.writeFileSync(notes, "# Heading One\n- What about alpha limits?\n");
      const arm = makeSearchDescriptor("tavily", {
        "What about alpha limits?": [{ title: "ctx page", url: "https://e/c1", summary: "s" }],
        "Heading One": [{ title: "ctx page", url: "https://e/c1", summary: "s" }],
      });
      const reader = makeReaderDescriptor("zai", {
        "https://e/p1": { content: "alpha body. beta body." },
        "https://e/c1": { content: "alpha body. beta body." },
      });
      const { adapter, stdout, stderr } = makeAdapter();
      const status = await main(
        // Pipe-free question: pipes would win over --context by design
        // (planner precedence), so the context tier test must not carry one.
        ["--provider", "tavily", "investigate", "alpha beta topic", "--context", notes],
        {
          ...hermeticMainDeps({
            invocation: adapter,
            providerDescriptors: [arm.descriptor, reader.descriptor],
          }),
        },
      );
      assert.strictEqual(status, 0, `stderr=${JSON.stringify(stderr)}`);
      const pack = JSON.parse(stdout[0]);
      // Context tier: deriveSubQueries output verbatim (no original
      // prepend) — the derived stream IS the grid.
      assert.ok(
        pack.subQueries.includes("What about alpha limits?") ||
          pack.subQueries.includes("Heading One"),
        `derived sub-queries present: ${JSON.stringify(pack.subQueries)}`,
      );
      assert.ok(!pack.subQueries.includes("alpha"), "original question not prepended");
      assert.strictEqual(pack.coverage.subQueries, pack.subQueries.length);
    });
  });
});

// ---------------------------------------------------------------------------
// 5. --no-journal (underlying op journals suppressed)
// ---------------------------------------------------------------------------

describe("investigate: --no-journal", () => {
  function readJournal(artifactsDir) {
    const file = path.join(artifactsDir, "index.json");
    if (!fs.existsSync(file)) return { entries: [] };
    return JSON.parse(fs.readFileSync(file, "utf8"));
  }

  it("with journaling: the run's underlying search op records a journal entry", async (t) => {
    await withTempDir(t, async (artifactsDir) => {
      const grid = baseGrid();
      const reader = baseReader();
      const { adapter } = makeAdapter();
      const status = await main(["--provider", "tavily,exa", "investigate", QUESTION], {
        ...hermeticMainDeps({
          invocation: adapter,
          env: { SCOUTLINE_ARTIFACTS_DIR: artifactsDir },
          providerDescriptors: [grid[0].descriptor, grid[1].descriptor, reader.descriptor],
        }),
      });
      assert.strictEqual(status, 0);
      const entries = readJournal(artifactsDir).entries.filter((e) => e.kind === "journal");
      assert.ok(entries.length >= 1, "the journaling run records underlying ops");
      assert.strictEqual(entries[0].capability, "search");
      assert.strictEqual(entries[0].provider.mode, "fanout");
    });
  });

  it("--no-journal: NO journal entries for the run's ops", async (t) => {
    await withTempDir(t, async (artifactsDir) => {
      const grid = baseGrid();
      const reader = baseReader();
      const { adapter, stdout, stderr } = makeAdapter();
      const status = await main(
        ["--provider", "tavily,exa", "investigate", QUESTION, "--no-journal"],
        {
          ...hermeticMainDeps({
            invocation: adapter,
            env: { SCOUTLINE_ARTIFACTS_DIR: artifactsDir },
            providerDescriptors: [grid[0].descriptor, grid[1].descriptor, reader.descriptor],
          }),
        },
      );
      assert.strictEqual(status, 0, `stderr=${JSON.stringify(stderr)}`);
      assert.ok(JSON.parse(stdout[0]).schemaVersion, "run itself succeeds");
      const store = readJournal(artifactsDir);
      assert.deepStrictEqual(
        store.entries.filter((e) => e.kind === "journal"),
        [],
        "no journal entries under --no-journal",
      );
    });
  });
});

// ---------------------------------------------------------------------------
// 6. --isolated accepted (cache under isolated/<pid>-<token>)
// ---------------------------------------------------------------------------

describe("investigate: --isolated accepted", () => {
  it("runs the full pack; the cache lands under <root>/cache/isolated/<pid>-<token>", async (t) => {
    await withTempDir(t, async (cacheRoot) => {
      const grid = baseGrid();
      const reader = baseReader();
      const { adapter, stdout, stderr } = makeAdapter();
      const deps = hermeticMainDeps({
        invocation: adapter,
        env: { SCOUTLINE_CACHE_DIR: cacheRoot },
        providerDescriptors: [grid[0].descriptor, grid[1].descriptor, reader.descriptor],
      });
      // Force the real isolated file cache (drop the injected in-memory doubles).
      delete deps.searchCache;
      delete deps.readerCache;
      delete deps.repositoryCache;
      const status = await main(["--isolated", "--provider", "tavily,exa", "investigate", QUESTION], deps);
      assert.strictEqual(status, 0, `stderr=${JSON.stringify(stderr)}`);
      const pack = JSON.parse(stdout[0]);
      assert.strictEqual(pack.coverage.sourcesRead, 5, "full pack — never rejected");
      // The pid-segment pin (isolated-cache.test.js idiom).
      const isolatedDir = isolatedStoreDir(path.join(cacheRoot, "cache"));
      assert.ok(fs.existsSync(isolatedDir), `isolated dir exists: ${isolatedDir}`);
      assert.ok(
        fs.readdirSync(isolatedDir).length > 0,
        "the run's cache entries live under isolated/<pid>-<token>",
      );
      // Nothing leaks at the shared root.
      assert.deepStrictEqual(fs.readdirSync(path.join(cacheRoot, "cache")), ["isolated"]);
    });
  });
});

// ---------------------------------------------------------------------------
// 7. --save (the pack is the saved result)
// ---------------------------------------------------------------------------

describe("investigate: --save", () => {
  it("writes the master artifact {schemaVersion, requestId, result: pack} + log entry", async (t) => {
    await withTempDir(t, async (artifactsDir) => {
      const grid = baseGrid();
      const reader = baseReader();
      const { adapter, stdout, stderr } = makeAdapter();
      const status = await main(["--provider", "tavily,exa", "investigate", QUESTION, "--save"], {
        ...hermeticMainDeps({
          invocation: adapter,
          env: { SCOUTLINE_ARTIFACTS_DIR: artifactsDir },
          providerDescriptors: [grid[0].descriptor, grid[1].descriptor, reader.descriptor],
        }),
      });
      assert.strictEqual(status, 0, `stderr=${JSON.stringify(stderr)}`);
      const pack = JSON.parse(stdout[0]);
      const log = JSON.parse(fs.readFileSync(path.join(artifactsDir, "index.json"), "utf8"));
      const entry = log.entries.find((e) => e.kind === "save" && e.command === "investigate");
      assert.ok(entry, "save log entry present");
      const master = JSON.parse(fs.readFileSync(path.join(artifactsDir, entry.masterPath), "utf8"));
      assert.deepStrictEqual(Object.keys(master).sort(), ["requestId", "result", "schemaVersion"]);
      assert.deepStrictEqual(master.result, pack);
      assert.strictEqual(entry.provider.mode, "fanout");
    });
  });
});

// ---------------------------------------------------------------------------
// 8. --max-chars through main() (budget consumed at the seam)
// ---------------------------------------------------------------------------

describe("investigate: --max-chars consumed through main()", () => {
  it("a crush budget stamps compaction {budget, ref} in-band", async (t) => {
    await withTempDir(t, async (artifactsDir) => {
      // Long passages so the assembled pack exceeds the 900-char budget.
      const LONG = Array.from(
        { length: 8 },
        (_, i) => `alpha evidence sentence number ${i} ${"detail ".repeat(12)}`,
      ).join(" ");
      const arm = makeSearchDescriptor("tavily", {
        alpha: [{ title: "one", url: "https://e/s1", summary: "s" }],
        beta: [{ title: "two", url: "https://e/s2", summary: "s" }],
      });
      const reader = makeReaderDescriptor("zai", {
        "https://e/s1": { content: LONG },
        "https://e/s2": { content: LONG },
      });
      const { adapter, stdout, stderr } = makeAdapter();
      const status = await main(
        ["--provider", "tavily", "investigate", "alpha | beta", "--max-chars", "900"],
        {
          ...hermeticMainDeps({
            invocation: adapter,
            env: { SCOUTLINE_ARTIFACTS_DIR: artifactsDir },
            providerDescriptors: [arm.descriptor, reader.descriptor],
          }),
        },
      );
      assert.strictEqual(status, 0, `stderr=${JSON.stringify(stderr)}`);
      const data = JSON.parse(stdout[0]);
      assert.ok(data.compaction, "compaction stamped");
      assert.strictEqual(data.compaction.budget, 900);
      assert.match(data.compaction.ref, /^\d{8}T\d{6}Z-[0-9a-f]{4}$/);
      assert.strictEqual(data.question, "alpha | beta", "question never cut");
      assert.strictEqual(data.sources.length, 2, "both sources survive the passage-first order");
    });
  });
});

// ---------------------------------------------------------------------------
// 9. Redaction at the compaction seam (review fix #1, DESIGN D7): a
// fired --max-chars persists the FULL untrimmed pack through
// persistCompaction POST-REDACTION — the handler threads deps.secrets
// into the command's execution deps; a missing thread leaves
// redactSecrets(pack, undefined) a no-op and the artifact leaks the
// secret token.
// ---------------------------------------------------------------------------

describe("investigate: --max-chars compaction artifact is redacted (review fix #1)", () => {
  it("the persisted master artifact and the printed pack both omit the secret token", async (t) => {
    await withTempDir(t, async (artifactsDir) => {
      const SECRET = "sk-fixture-secret-token-9f1a";
      // Long passages so the assembled pack exceeds the 900-char budget.
      const LONG = `alpha evidence with ${SECRET} embedded sentence number one ${"detail ".repeat(20)}`;
      const arm = makeSearchDescriptor("tavily", {
        alpha: [{ title: "one", url: "https://e/s1", summary: "s" }],
        beta: [{ title: "two", url: "https://e/s2", summary: "s" }],
      });
      const reader = makeReaderDescriptor("zai", {
        "https://e/s1": { content: LONG },
        "https://e/s2": { content: LONG },
      });
      const { adapter, stdout, stderr } = makeAdapter();
      const status = await main(
        ["--provider", "tavily", "investigate", "alpha | beta", "--max-chars", "900"],
        {
          ...hermeticMainDeps({
            invocation: adapter,
            // The secret rides a credential env door so main()'s
            // configuredSecrets(resolvedEnv) picks it up — the
            // production path for deps.secrets.
            env: { SCOUTLINE_ARTIFACTS_DIR: artifactsDir, TAVILY_API_KEY: SECRET },
            providerDescriptors: [arm.descriptor, reader.descriptor],
          }),
        },
      );
      assert.strictEqual(status, 0, `stderr=${JSON.stringify(stderr)}`);
      assert.ok(JSON.parse(stdout[0]).compaction, "budget fired");
      // Printed pack: redacted (invokeCommand boundary).
      assert.ok(!stdout.join("").includes(SECRET), "stdout omits the secret");
      // Persisted artifact: the FULL untrimmed pack, post-redaction.
      const log = JSON.parse(fs.readFileSync(path.join(artifactsDir, "index.json"), "utf8"));
      const printed = JSON.parse(stdout[0]);
      const entry = log.entries.find(
        (e) => e.command === "investigate" && e.requestId === printed.compaction.ref,
      );
      assert.ok(entry, "compaction log entry present");
      const master = fs.readFileSync(path.join(artifactsDir, entry.masterPath), "utf8");
      assert.ok(master.includes("alpha evidence"), "artifact holds the untrimmed content");
      assert.ok(!master.includes(SECRET), "artifact omits the secret (post-redaction)");
    });
  });
});
// ---------------------------------------------------------------------------
// investigate-verify lane T4 — --verify CLI wiring (DESIGN D5, PRD
// AC-1/AC-9). Flag parses; --context --verify pair-rejected (mode
// conflict); | literal end-to-end through main(); output modes over a
// verify pack; --no-journal/--isolated/--save compose in verify mode.
// ---------------------------------------------------------------------------

describe("investigate: --verify CLI wiring", () => {
  function verifyGrid() {
    // 2-claim statement over the fixture baseGrid vocabulary: disjoint
    // claims so verdicts are stable (A corroborated on s1's content;
    // B contradicted — the shared content carries "never"... no: the
    // shipped CONTENTS embed no cues, so B is corroborated too; the
    // wiring rows assert STRUCTURE, not the verdict table).
    const grid = baseGrid();
    const reader = baseReader();
    return { grid, reader };
  }
  const VSTATEMENT = "Alpha protocol works. Beta notes follow.";

  async function runVerifyMain(argv, extraDeps = {}) {
    const { grid, reader } = verifyGrid();
    const { adapter, stdout, stderr } = makeAdapter();
    const status = await main(argv, {
      ...hermeticMainDeps({
        invocation: adapter,
        providerDescriptors: [grid[0].descriptor, grid[1].descriptor, reader.descriptor],
        ...extraDeps,
      }),
    });
    return { status, stdout, stderr, adapter };
  }

  it("--verify parses: pack carries the verify block (data mode)", async () => {
    const { status, stdout, stderr } = await runVerifyMain([
      "--provider", "tavily,exa", "investigate", VSTATEMENT, "--verify",
    ]);
    assert.strictEqual(status, 0, `stderr=${JSON.stringify(stderr)}`);
    const pack = JSON.parse(stdout[0]);
    assert.strictEqual(pack.schemaVersion, 1);
    assert.ok(pack.verify, "verify block present");
    assert.strictEqual(pack.verify.statement, VSTATEMENT);
    assert.deepEqual(
      pack.verify.claims.map((c) => c.text),
      ["Alpha protocol works.", "Beta notes follow."],
    );
    assert.ok(pack.verify.claims.every((c) =>
      ["corroborated", "contradicted", "unresolved"].includes(c.verdict)));
    // Claims ARE the grid: one sub-query per claim, verbatim.
    assert.deepEqual(pack.subQueries, ["Alpha protocol works.", "Beta notes follow."]);
  });

  it("--context + --verify is pair-rejected (VALIDATION_ERROR naming the mode conflict)", async () => {
    const descriptors = [
      {
        id: "tavily",
        isConfigured: () => true,
        capabilities: () => new Set(["search"]),
        create() {
          throw new Error("create() must not be reached on a rejected flag pair");
        },
      },
    ];
    const { adapter, stderr } = makeAdapter();
    const status = await main(
      ["investigate", "some statement", "--verify", "--context", "notes.md"],
      { ...hermeticMainDeps({ invocation: adapter, providerDescriptors: descriptors }) },
    );
    assert.strictEqual(status, 1);
    const envelope = stderrEnvelope(stderr);
    assert.strictEqual(envelopeCode(envelope), "VALIDATION_ERROR");
    const message = envelopeMessage(envelope);
    assert.ok(
      /--verify/.test(message) && /--context/.test(message),
      `error names the mode conflict: ${message}`,
    );
  });

  it("| is literal end-to-end: a piped statement is ONE claim, never split", async () => {
    const { grid, reader } = verifyGrid();
    // Pipe-arm the search so the literal-pipe claim resolves rows.
    const arm = makeSearchDescriptor("tavily", {
      "Pipe stays | literal here.": [
        { title: "literal pipe page", url: URLS.s1, summary: "s" },
      ],
    });
    const { adapter, stdout, stderr } = makeAdapter();
    const status = await main(
      ["--provider", "tavily", "investigate", "Pipe stays | literal here.", "--verify"],
      {
        ...hermeticMainDeps({
          invocation: adapter,
          providerDescriptors: [arm.descriptor, reader.descriptor],
        }),
      },
    );
    assert.strictEqual(status, 0, `stderr=${JSON.stringify(stderr)}`);
    const pack = JSON.parse(stdout[0]);
    assert.deepEqual(pack.subQueries, ["Pipe stays | literal here."]);
    assert.deepEqual(pack.verify.claims.map((c) => c.text), ["Pipe stays | literal here."]);
    void grid;
  });

  it("> 8 claims through main() is VALIDATION_ERROR naming the cap", async () => {
    const nine = Array.from({ length: 9 }, (_, i) => `Claim ${i} states facts.`).join(" ");
    const { status, stderr } = await runVerifyMain([
      "--provider", "tavily", "investigate", nine, "--verify",
    ]);
    assert.strictEqual(status, 1);
    const envelope = stderrEnvelope(stderr);
    assert.strictEqual(envelopeCode(envelope), "VALIDATION_ERROR");
    assert.ok(/8/.test(envelopeMessage(envelope)), "error names the cap");
  });

  it("json / pretty wrap a verify pack {success, data, timestamp}", async () => {
    for (const mode of ["json", "pretty"]) {
      const { status, stdout, stderr } = await runVerifyMain([
        "--provider", "tavily", "investigate", VSTATEMENT, "--verify", "-O", mode,
      ]);
      assert.strictEqual(status, 0, `${mode}: stderr=${JSON.stringify(stderr)}`);
      const envelope = JSON.parse(stdout[0]);
      assert.strictEqual(envelope.success, true);
      assert.ok(envelope.data.verify, "verify block inside the envelope");
    }
  });

  it("text modes fall back to JSON for a verify pack too", async () => {
    const { status, stdout, stderr } = await runVerifyMain([
      "--provider", "tavily", "investigate", VSTATEMENT, "--verify", "-O", "compact",
    ]);
    assert.strictEqual(status, 0, `stderr=${JSON.stringify(stderr)}`);
    assert.ok(JSON.parse(stdout[0]).verify, "pack prints as JSON with the verify block");
  });

  it("--verify composes with --max-chars (budget over a verify pack)", async (t) => {
    await withTempDir(t, async (artifactsDir) => {
      // Long content so the pack exceeds 900 chars (the crush idiom).
      const LONG = Array.from(
        { length: 8 },
        (_, i) => `alpha evidence sentence ${i} ${"detail ".repeat(12)}`,
      ).join(" ");
      const arm = makeSearchDescriptor("tavily", {
        "Alpha protocol works.": [{ title: "one", url: URLS.s1, summary: "s" }],
        "Beta notes follow.": [{ title: "two", url: URLS.s2, summary: "s" }],
      });
      const reader = makeReaderDescriptor("zai", {
        [URLS.s1]: { content: LONG },
        [URLS.s2]: { content: LONG },
      });
      const { adapter, stdout, stderr } = makeAdapter();
      const status = await main(
        ["--provider", "tavily", "investigate", VSTATEMENT, "--verify", "--max-chars", "900"],
        {
          ...hermeticMainDeps({
            invocation: adapter,
            env: { SCOUTLINE_ARTIFACTS_DIR: artifactsDir },
            providerDescriptors: [arm.descriptor, reader.descriptor],
          }),
        },
      );
      assert.strictEqual(status, 0, `stderr=${JSON.stringify(stderr)}`);
      const data = JSON.parse(stdout[0]);
      assert.ok(data.compaction, "budget fired");
      // Claim text survives every level.
      assert.deepEqual(
        data.verify.claims.map((c) => c.text),
        ["Alpha protocol works.", "Beta notes follow."],
      );
    });
  });

  it("--no-journal composes in verify mode (run succeeds, no journal entries)", async (t) => {
    await withTempDir(t, async (artifactsDir) => {
      const { grid, reader } = verifyGrid();
      const { adapter, stdout } = makeAdapter();
      const status = await main(
        ["--provider", "tavily,exa", "investigate", VSTATEMENT, "--verify", "--no-journal"],
        {
          ...hermeticMainDeps({
            invocation: adapter,
            env: { SCOUTLINE_ARTIFACTS_DIR: artifactsDir },
            providerDescriptors: [grid[0].descriptor, grid[1].descriptor, reader.descriptor],
          }),
        },
      );
      assert.strictEqual(status, 0);
      assert.ok(JSON.parse(stdout[0]).verify);
      if (fs.existsSync(path.join(artifactsDir, "index.json"))) {
        const log = JSON.parse(fs.readFileSync(path.join(artifactsDir, "index.json"), "utf8"));
        assert.deepStrictEqual(
          log.entries.filter((e) => e.kind === "journal"),
          [],
          "no journal entries under --no-journal in verify mode",
        );
      }
    });
  });

  it("--isolated composes in verify mode (cache under isolated/<pid>-<token>)", async (t) => {
    await withTempDir(t, async (cacheRoot) => {
      const { grid, reader } = verifyGrid();
      const { adapter, stdout, stderr } = makeAdapter();
      const deps = hermeticMainDeps({
        invocation: adapter,
        env: { SCOUTLINE_CACHE_DIR: cacheRoot },
        providerDescriptors: [grid[0].descriptor, grid[1].descriptor, reader.descriptor],
      });
      delete deps.searchCache;
      delete deps.readerCache;
      delete deps.repositoryCache;
      const status = await main(
        ["--isolated", "--provider", "tavily,exa", "investigate", VSTATEMENT, "--verify"],
        deps,
      );
      assert.strictEqual(status, 0, `stderr=${JSON.stringify(stderr)}`);
      assert.ok(JSON.parse(stdout[0]).verify);
      const isolatedDir = isolatedStoreDir(path.join(cacheRoot, "cache"));
      assert.ok(fs.existsSync(isolatedDir), "isolated cache dir exists");
    });
  });

  it("--save writes a verify-pack artifact + log entry", async (t) => {
    await withTempDir(t, async (artifactsDir) => {
      const { grid, reader } = verifyGrid();
      const { adapter, stdout, stderr } = makeAdapter();
      const status = await main(
        ["--provider", "tavily,exa", "investigate", VSTATEMENT, "--verify", "--save"],
        {
          ...hermeticMainDeps({
            invocation: adapter,
            env: { SCOUTLINE_ARTIFACTS_DIR: artifactsDir },
            providerDescriptors: [grid[0].descriptor, grid[1].descriptor, reader.descriptor],
          }),
        },
      );
      assert.strictEqual(status, 0, `stderr=${JSON.stringify(stderr)}`);
      const pack = JSON.parse(stdout[0]);
      const log = JSON.parse(fs.readFileSync(path.join(artifactsDir, "index.json"), "utf8"));
      const entry = log.entries.find((e) => e.kind === "save" && e.command === "investigate");
      assert.ok(entry, "save log entry present");
      const master = JSON.parse(fs.readFileSync(path.join(artifactsDir, entry.masterPath), "utf8"));
      assert.deepStrictEqual(master.result, pack);
      assert.ok(master.result.verify, "the saved artifact carries the verify block");
    });
  });
});
