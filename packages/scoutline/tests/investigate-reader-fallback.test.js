/**
 * Compiled-CLI dispatch regression for Reader fallback opt-outs in
 * `investigate` (#437).
 *
 * Spawns the built `bin/scoutline.js` with a synthetic `globalThis.fetch`
 * preload, isolated sibling HOME / TMPDIR / config / cache / artifacts
 * directories, and Brave Search + Tavily + Firecrawl credentials (Z.AI
 * intentionally unconfigured).
 *
 * The preload appends every HTTP request to a structured JSONL ledger,
 * distinguishing `search:*`, `reader:*`, and background `quota:*` probes
 * so assertions inspect Reader traffic separately from due quota refreshes.
 */
import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileP = promisify(execFile);
const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BIN = join(PACKAGE_ROOT, "bin", "scoutline.js");

const SOURCE_A = "https://offline.test/source-a";
const SOURCE_B = "https://offline.test/source-b";

const SCRATCH = await mkdtemp(join(tmpdir(), "scoutline-437-reader-fallback-"));
after(() => rm(SCRATCH, { recursive: true, force: true }));

const PRELOAD_PATH = join(SCRATCH, "synthetic-transport.mjs");
await writeFile(
  PRELOAD_PATH,
  `import { appendFileSync } from "node:fs";

const ledgerPath = process.env.SCOUTLINE_TEST_LEDGER;
const mode = process.env.SCOUTLINE_TEST_MODE ?? "tavily-401";
const searchSources = process.env.SCOUTLINE_TEST_SOURCES ?? "one";
const record = (entry) => appendFileSync(ledgerPath, JSON.stringify(entry) + "\\n");
const tavilyAttempts = new Map();

globalThis.fetch = async (rawUrl, init) => {
  const target = new URL(String(rawUrl));
  const key = target.host + target.pathname;

  // Background quota probes (kept separate from Reader calls in assertions).
  if (key === "api.search.brave.com/res/v1/web/search" && target.searchParams.get("q") === "scoutline-quota-probe") {
    record({ kind: "quota", provider: "brave", endpoint: key });
    return new Response("{}", {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "X-RateLimit-Remaining": "99,999",
        "X-RateLimit-Reset": "60,3600",
        "X-RateLimit-Limit": "100,1000",
      },
    });
  }
  if (key === "api.tavily.com/usage") {
    record({ kind: "quota", provider: "tavily", endpoint: key });
    return Response.json({
      key: { usage: 1, limit: 1000 },
      account: { current_plan: "free", plan_usage: 1, plan_limit: 1000 },
    });
  }
  if (key === "api.firecrawl.dev/v2/team/credit-usage") {
    record({ kind: "quota", provider: "firecrawl", endpoint: key });
    return Response.json({ success: true, data: { remainingCredits: 500, planCredits: 1000 } });
  }
  if (target.host === "s.jina.ai") {
    record({ kind: "quota", provider: "jina", endpoint: key });
    return new Response("", {
      status: 200,
      headers: { "X-RateLimit-Remaining-Requests": "499", "X-RateLimit-Remaining-Tokens": "999000" },
    });
  }

  // Search transport (Brave).
  if (key === "api.search.brave.com/res/v1/web/search") {
    const q = target.searchParams.get("q") ?? "";
    record({ kind: "search", provider: "brave", query: q });
    const results =
      searchSources === "two"
        ? [
            { title: "Source A alpha", url: ${JSON.stringify(SOURCE_A)}, description: "alpha source a" },
            { title: "Source B beta", url: ${JSON.stringify(SOURCE_B)}, description: "beta source b" },
          ]
        : [{ title: "Source A alpha", url: ${JSON.stringify(SOURCE_A)}, description: "alpha source a" }];
    return Response.json({ web: { results } });
  }

  // Reader transports: Tavily (/extract), Firecrawl (/v2/scrape), Jina (r.jina.ai).
  if (key === "api.tavily.com/extract") {
    const body = JSON.parse(String(init?.body ?? "{}"));
    const url = Array.isArray(body.urls) ? body.urls[0] : undefined;
    const attempt = (tavilyAttempts.get(url) ?? 0) + 1;
    tavilyAttempts.set(url, attempt);
    record({ kind: "reader", provider: "tavily", url, attempt });

    if (url === ${JSON.stringify(SOURCE_A)}) {
      if (mode === "tavily-401") {
        return new Response(JSON.stringify({ detail: { error: "Unauthorized" } }), { status: 401 });
      }
      if (mode === "tavily-500-recover" && attempt === 1) {
        return new Response(JSON.stringify({ error: "transient" }), { status: 500 });
      }
      if (mode === "tavily-500-fail") {
        return new Response(JSON.stringify({ error: "persistent" }), { status: 500 });
      }
    }
    return Response.json({
      results: [
        {
          url,
          raw_content: "Tavily content for alpha evidence. Beta notes follow cleanly.",
        },
      ],
    });
  }

  if (key === "api.firecrawl.dev/v2/scrape") {
    const body = JSON.parse(String(init?.body ?? "{}"));
    const url = body.url;
    record({ kind: "reader", provider: "firecrawl", url });
    return Response.json({
      success: true,
      data: {
        markdown: "Firecrawl content for alpha evidence. Beta notes follow cleanly.",
        metadata: { title: "Firecrawl fallback title", sourceURL: url },
      },
    });
  }

  if (target.host === "r.jina.ai") {
    record({ kind: "reader", provider: "jina", url: String(rawUrl) });
    return Response.json({
      data: {
        title: "Jina fallback title",
        url: String(rawUrl),
        content: "Jina content for alpha evidence.",
      },
    });
  }

  record({ kind: "unexpected", url: String(rawUrl) });
  throw new Error("Unexpected synthetic transport request: " + rawUrl);
};
`,
  "utf8",
);

let runCounter = 0;

async function runCompiledInvestigate({
  args,
  mode = "tavily-401",
  sources = "one",
  config,
  extraEnv = {},
}) {
  const root = join(SCRATCH, `run-${runCounter++}`);
  const home = join(root, "home");
  const tmp = join(root, "tmp");
  const configDir = join(root, "config");
  const cacheDir = join(root, "cache");
  const artifactsDir = join(root, "artifacts");
  const ledger = join(root, "ledger.jsonl");

  await Promise.all([
    mkdir(home, { recursive: true }),
    mkdir(tmp, { recursive: true }),
    mkdir(configDir, { recursive: true }),
    mkdir(cacheDir, { recursive: true }),
    mkdir(artifactsDir, { recursive: true }),
  ]);
  await writeFile(ledger, "", "utf8");
  if (config !== undefined) {
    await writeFile(join(configDir, "config.json"), JSON.stringify(config), "utf8");
  }

  const env = {
    PATH: process.env.PATH,
    HOME: home,
    TMPDIR: tmp,
    TEMP: tmp,
    TMP: tmp,
    SCOUTLINE_CONFIG_DIR: configDir,
    SCOUTLINE_CACHE_DIR: cacheDir,
    SCOUTLINE_ARTIFACTS_DIR: artifactsDir,
    BRAVE_SEARCH_API_KEY: "synthetic-brave-key",
    TAVILY_API_KEY: "synthetic-tavily-key",
    FIRECRAWL_API_KEY: "synthetic-firecrawl-key",
    SCOUTLINE_TEST_LEDGER: ledger,
    SCOUTLINE_TEST_MODE: mode,
    SCOUTLINE_TEST_SOURCES: sources,
    ...extraEnv,
  };

  let exitCode = 0;
  let stdout = "";
  let stderr = "";
  try {
    const res = await execFileP(
      process.execPath,
      ["--import", PRELOAD_PATH, BIN, ...args],
      { cwd: PACKAGE_ROOT, env, timeout: 30_000 },
    );
    stdout = res.stdout;
    stderr = res.stderr;
  } catch (error) {
    exitCode = typeof error.code === "number" ? error.code : 1;
    stdout = error.stdout ?? "";
    stderr = error.stderr ?? "";
  }

  const lines = (await readFile(ledger, "utf8"))
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line));

  return {
    exitCode,
    stdout,
    stderr,
    pack: stdout.trim().startsWith("{") ? JSON.parse(stdout) : undefined,
    ledger: lines,
    searchCalls: lines.filter((e) => e.kind === "search"),
    readerCalls: lines.filter((e) => e.kind === "reader"),
    quotaCalls: lines.filter((e) => e.kind === "quota"),
    unexpectedCalls: lines.filter((e) => e.kind === "unexpected"),
  };
}

describe("investigate compiled dispatch: Reader fallback opt-outs (#437)", () => {
  for (const optOut of [
    {
      name: "--no-fallback flag",
      args: ["--no-fallback", "--provider", "brave", "investigate", "alpha | beta", "--no-cache", "--no-journal"],
      extraEnv: {},
      config: undefined,
    },
    {
      name: "SCOUTLINE_NO_FALLBACK=1 env var",
      args: ["--provider", "brave", "investigate", "alpha | beta", "--no-cache", "--no-journal"],
      extraEnv: { SCOUTLINE_NO_FALLBACK: "1" },
      config: undefined,
    },
    {
      name: "persisted config.fallbackEnabled: false",
      args: ["--provider", "brave", "investigate", "alpha | beta", "--no-cache", "--no-journal"],
      extraEnv: {},
      config: { version: 1, fallbackEnabled: false, providers: {} },
    },
  ]) {
    it(`${optOut.name} stops after failed initial Reader (Tavily 401) and records source in coverage.unread`, async () => {
      const run = await runCompiledInvestigate({
        args: optOut.args,
        mode: "tavily-401",
        config: optOut.config,
        extraEnv: optOut.extraEnv,
      });

      assert.strictEqual(run.exitCode, 0, `stderr=${run.stderr}`);
      assert.deepStrictEqual(run.unexpectedCalls, []);
      assert.deepStrictEqual(
        run.readerCalls.map((c) => c.provider),
        ["tavily"],
        `expected only initial Reader tavily, got readerCalls=${JSON.stringify(run.readerCalls)} (quotaCalls=${JSON.stringify(run.quotaCalls)})`,
      );
      assert.strictEqual(run.pack.coverage.sourcesConsidered, 1);
      assert.strictEqual(run.pack.coverage.sourcesRead, 0);
      assert.deepStrictEqual(run.pack.sources, []);
      assert.deepStrictEqual(run.pack.coverage.unread, [
        { url: SOURCE_A, reason: "reader-failed:AUTH_ERROR" },
      ]);
    });
  }

  it("investigate --verify --no-fallback also stops after failed initial Reader and records coverage.unread", async () => {
    const run = await runCompiledInvestigate({
      args: [
        "--no-fallback",
        "--provider",
        "brave",
        "investigate",
        "Alpha protocol works.",
        "--verify",
        "--no-cache",
        "--no-journal",
      ],
      mode: "tavily-401",
    });

    assert.strictEqual(run.exitCode, 0, `stderr=${run.stderr}`);
    assert.deepStrictEqual(run.unexpectedCalls, []);
    assert.deepStrictEqual(
      run.readerCalls.map((c) => c.provider),
      ["tavily"],
    );
    assert.deepStrictEqual(run.pack.coverage.unread, [
      { url: SOURCE_A, reason: "reader-failed:AUTH_ERROR" },
    ]);
    assert.strictEqual(run.pack.verify.claims[0].verdict, "unresolved");
  });

  it("preserves initial Reader selection independently of search provider (healthy Tavily after Brave search)", async () => {
    const run = await runCompiledInvestigate({
      args: ["--no-fallback", "--provider", "brave", "investigate", "alpha | beta", "--no-cache", "--no-journal"],
      mode: "tavily-healthy",
    });

    assert.strictEqual(run.exitCode, 0, `stderr=${run.stderr}`);
    assert.deepStrictEqual(run.unexpectedCalls, []);
    assert.ok(run.searchCalls.every((c) => c.provider === "brave"));
    assert.deepStrictEqual(
      run.readerCalls.map((c) => c.provider),
      ["tavily"],
    );
    assert.strictEqual(run.pack.coverage.sourcesRead, 1);
    assert.deepStrictEqual(run.pack.coverage.unread, []);
    assert.strictEqual(run.pack.sources[0].provider, "brave");
  });

  it("preserves default cross-provider fallback when no opt-out is set (Tavily 401 -> Firecrawl 200)", async () => {
    const run = await runCompiledInvestigate({
      args: ["--provider", "brave", "investigate", "alpha | beta", "--no-cache", "--no-journal"],
      mode: "tavily-401",
    });

    assert.strictEqual(run.exitCode, 0, `stderr=${run.stderr}`);
    assert.deepStrictEqual(run.unexpectedCalls, []);
    assert.deepStrictEqual(
      run.readerCalls.map((c) => c.provider),
      ["tavily", "firecrawl"],
    );
    assert.strictEqual(run.pack.coverage.sourcesRead, 1);
    assert.deepStrictEqual(run.pack.coverage.unread, []);
    assert.strictEqual(run.pack.sources[0].title, "Firecrawl fallback title");
    assert.strictEqual(run.pack.sources[0].provider, "brave");
  });

  it("preserves same-provider retry under --no-fallback without falling back to Firecrawl", async () => {
    const recovered = await runCompiledInvestigate({
      args: ["--no-fallback", "--provider", "brave", "investigate", "alpha | beta", "--no-cache", "--no-journal"],
      mode: "tavily-500-recover",
    });

    assert.strictEqual(recovered.exitCode, 0, `stderr=${recovered.stderr}`);
    assert.deepStrictEqual(recovered.unexpectedCalls, []);
    assert.deepStrictEqual(
      recovered.readerCalls.map((c) => `${c.provider}#${c.attempt}`),
      ["tavily#1", "tavily#2"],
    );
    assert.strictEqual(recovered.pack.coverage.sourcesRead, 1);
    assert.deepStrictEqual(recovered.pack.coverage.unread, []);

    const exhausted = await runCompiledInvestigate({
      args: ["--no-fallback", "--provider", "brave", "investigate", "alpha | beta", "--no-cache", "--no-journal"],
      mode: "tavily-500-fail",
    });

    assert.strictEqual(exhausted.exitCode, 0, `stderr=${exhausted.stderr}`);
    assert.deepStrictEqual(exhausted.unexpectedCalls, []);
    assert.deepStrictEqual(
      exhausted.readerCalls.map((c) => `${c.provider}#${c.attempt}`),
      ["tavily#1", "tavily#2"],
    );
    assert.strictEqual(exhausted.pack.coverage.sourcesRead, 0);
    assert.deepStrictEqual(exhausted.pack.coverage.unread, [
      { url: SOURCE_A, reason: "reader-failed:API_ERROR" },
    ]);
  });

  it("preserves the remaining EvidencePack when one source fails initial Reader under --no-fallback", async () => {
    const run = await runCompiledInvestigate({
      args: ["--no-fallback", "--provider", "brave", "investigate", "alpha | beta", "--no-cache", "--no-journal"],
      mode: "tavily-401",
      sources: "two",
    });

    assert.strictEqual(run.exitCode, 0, `stderr=${run.stderr}`);
    assert.deepStrictEqual(run.unexpectedCalls, []);
    assert.ok(
      run.readerCalls.every((c) => c.provider === "tavily"),
      `only tavily Reader calls permitted, got ${JSON.stringify(run.readerCalls)}`,
    );
    assert.strictEqual(run.pack.coverage.sourcesConsidered, 2);
    assert.strictEqual(run.pack.coverage.sourcesRead, 1);
    assert.strictEqual(run.pack.sources.length, 1);
    assert.strictEqual(run.pack.sources[0].url, SOURCE_B);
    assert.strictEqual(run.pack.sources[0].provider, "brave");
    assert.ok(run.pack.sources[0].passages.length >= 1);
    assert.deepStrictEqual(run.pack.coverage.unread, [
      { url: SOURCE_A, reason: "reader-failed:AUTH_ERROR" },
    ]);
  });
});
