/**
 * Tool-cache extraction characterization tests (Ticket 02).
 *
 * Covers the extracted `tool-cache.ts` module that owns its filesystem
 * I/O directly against the `tools/` subdirectory (D1 — does NOT reuse
 * ResponseCache). Verifies:
 *
 *   - `readToolCache` / `writeToolCache` round-trip.
 *   - Key construction: distinct configs → distinct keys; same → same.
 *   - Version stamp: old version → miss.
 *   - TTL expiry: old timestamp → miss.
 *   - `redactTool` applied to every tool before disk write (B2 fix).
 *   - `ZAI_MCP_TOOL_CACHE=0` disables the tool cache only (response
 *     cache stays enabled — D3 deviation preserved).
 *   - `SCOUTLINE_CACHE=0` disables both.
 *   - Corruption (invalid JSON, missing envelope fields) → miss, no throw.
 *
 * The existing four `mcp-client.test.js` suites that mutate
 * `ZAI_MCP_TOOL_CACHE` per-suite continue to pass unchanged because the
 * tool-cache enable check reads the env var at call time (H1 fix).
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as fsSync from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import {
  readToolCache,
  writeToolCache,
  buildToolCacheKey,
  buildToolCachePath,
  isToolCacheEnabled,
  TOOL_CACHE_VERSION,
} from "../dist/lib/tool-cache.js";
import { isCacheEnabled, getCacheTtlMs } from "../dist/lib/cache.js";
import {
  buildMcpCallTemplate,
  buildMcpRegistration,
  resolveVisionMcpConfig,
} from "../dist/lib/mcp-config.js";
import { ZaiMcpClient } from "../dist/lib/mcp-client.js";
import { FakeUtcpClient } from "./helpers/fake-utcp-client.js";

// All env vars the tool-cache module reads at call time. Saved and
// restored around the suite so each test sees a deterministic
// environment.
const ENV_VARS = [
  "SCOUTLINE_CACHE",
  "ZAI_CACHE",
  "ZAI_MCP_TOOL_CACHE",
  "SCOUTLINE_CACHE_TTL_MS",
  "ZAI_CACHE_TTL_MS",
  "ZAI_MCP_TOOL_CACHE_TTL_MS",
  "SCOUTLINE_CACHE_DIR",
  "ZAI_MCP_CACHE_DIR",
  "ZAI_CACHE_DIR",
];

const ENV_DIR_VARS = ["SCOUTLINE_CACHE_DIR", "ZAI_MCP_CACHE_DIR", "ZAI_CACHE_DIR"];

const savedEnv = {};
const savedCreds = { Z_AI_API_KEY: undefined, ZAI_API_KEY: undefined };

before(() => {
  for (const v of ENV_VARS) savedEnv[v] = process.env[v];
  // Install a fake credential so redactTool has a non-empty secret list
  // for the "raw secret is removed" assertions to be meaningful.
  savedCreds.Z_AI_API_KEY = process.env.Z_AI_API_KEY;
  savedCreds.ZAI_API_KEY = process.env.ZAI_API_KEY;
  process.env.Z_AI_API_KEY = "RAW_TEST_SECRET_DO_NOT_LEAK_12345";
  delete process.env.ZAI_API_KEY;
});

after(() => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  for (const [k, v] of Object.entries(savedCreds)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

// Helper: clear every env var the tool cache reads so each test starts
// from a clean baseline.
function clearCacheEnv() {
  for (const v of ENV_VARS) delete process.env[v];
}

// Helper: redirect the cache root into a fresh temp directory and return
// its path. Tests assert on files under `<root>/tools/`.
async function redirectCacheRoot() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scoutline-tool-cache-test-"));
  process.env.SCOUTLINE_CACHE_DIR = dir;
  return dir;
}

function baseConfig(overrides = {}) {
  return {
    mode: "ZAI",
    baseUrl: "https://api.z.ai/api/coding/paas/v4",
    endpoints: {
      ZREAD: "https://api.z.ai/api/mcp/zread/mcp",
      WEB_SEARCH: "https://api.z.ai/api/mcp/web_search_prime/mcp",
      WEB_READER: "https://api.z.ai/api/mcp/web_reader/mcp",
    },
    enableVision: false,
    ...overrides,
  };
}

function sampleTools() {
  return [
    {
      name: "scoutline_zai.search.web_search_prime",
      description: "Search the web. Auth: Bearer RAW_TEST_SECRET_DO_NOT_LEAK_12345",
      inputs: { type: "object", required: ["search_query"], properties: {} },
    },
    {
      name: "scoutline_zai.reader.webReader",
      description: "Read a page. x-api-key: RAW_TEST_SECRET_DO_NOT_LEAK_12345",
      inputs: { type: "object" },
    },
  ];
}

describe("tool-cache: key construction", () => {
  it("same config produces same key (deterministic)", () => {
    const a = baseConfig();
    const b = baseConfig();
    assert.strictEqual(buildToolCacheKey(a), buildToolCacheKey(b));
  });

  it("distinct modes produce distinct keys", () => {
    const a = baseConfig({ mode: "ZAI" });
    const b = baseConfig({ mode: "ZHIPU" });
    assert.notStrictEqual(buildToolCacheKey(a), buildToolCacheKey(b));
  });

  it("distinct baseUrls produce distinct keys", () => {
    const a = baseConfig({ baseUrl: "https://a.example.com" });
    const b = baseConfig({ baseUrl: "https://b.example.com" });
    assert.notStrictEqual(buildToolCacheKey(a), buildToolCacheKey(b));
  });

  it("distinct endpoints produce distinct keys", () => {
    const a = baseConfig();
    const b = baseConfig({
      endpoints: { ...a.endpoints, ZREAD: "https://different.example.com/mcp" },
    });
    assert.notStrictEqual(buildToolCacheKey(a), buildToolCacheKey(b));
  });

  it("enableVision flip produces distinct keys", () => {
    const a = baseConfig({ enableVision: false });
    const b = baseConfig({ enableVision: true });
    assert.notStrictEqual(buildToolCacheKey(a), buildToolCacheKey(b));
  });

  it("distinct vision command, args, cwd, and baseCwd produce distinct keys (#465)", () => {
    const profileA = {
      command: "/usr/bin/node",
      args: ["alpha.mjs", "--flag"],
      cwd: "/tmp/vision-a",
    };
    const baseA = baseConfig({ enableVision: true, vision: profileA });
    assert.strictEqual(
      buildToolCacheKey(baseA),
      buildToolCacheKey(baseConfig({ enableVision: true, vision: { ...profileA, args: [...profileA.args] } })),
    );
    assert.notStrictEqual(
      buildToolCacheKey(baseA),
      buildToolCacheKey(baseConfig({ enableVision: true, vision: { ...profileA, command: "/usr/bin/vision-b" } })),
    );
    assert.notStrictEqual(
      buildToolCacheKey(baseA),
      buildToolCacheKey(baseConfig({ enableVision: true, vision: { ...profileA, args: ["beta.mjs", "--flag"] } })),
    );
    assert.notStrictEqual(
      buildToolCacheKey(baseA),
      buildToolCacheKey(baseConfig({ enableVision: true, vision: { ...profileA, args: ["--flag", "alpha.mjs"] } })),
    );
    assert.notStrictEqual(
      buildToolCacheKey(baseA),
      buildToolCacheKey(baseConfig({ enableVision: true, vision: { ...profileA, cwd: "/tmp/vision-b" } })),
    );
    assert.notStrictEqual(
      buildToolCacheKey(baseA),
      buildToolCacheKey(baseConfig({ enableVision: true, vision: { ...profileA, cwd: "/tmp/vision-a/link/.." } })),
    );
    assert.notStrictEqual(
      buildToolCacheKey(baseConfig({ enableVision: true, vision: { command: "node", args: ["./v.mjs"], cwd: "./sub", baseCwd: "/tmp/a" } })),
      buildToolCacheKey(baseConfig({ enableVision: true, vision: { command: "node", args: ["./v.mjs"], cwd: "./sub", baseCwd: "/tmp/b" } })),
    );
  });

  it("enableVision=false ignores attached vision profile and preserves legacy no-vision key", () => {
    const legacyNoVision = baseConfig({ enableVision: false });
    const withProfileA = baseConfig({
      enableVision: false,
      vision: { command: "node", args: ["a.mjs"], cwd: "/tmp/a" },
    });
    const withProfileB = baseConfig({
      enableVision: false,
      vision: { command: "other", args: ["b.mjs"], cwd: "/tmp/b" },
    });
    assert.strictEqual(buildToolCacheKey(withProfileA), buildToolCacheKey(legacyNoVision));
    assert.strictEqual(buildToolCacheKey(withProfileB), buildToolCacheKey(legacyNoVision));
  });

  it("enableVision=true with vision profile differs from legacy un-profiled enabled key", () => {
    const legacyEnabled = baseConfig({ enableVision: true });
    const profiled = baseConfig({
      enableVision: true,
      vision: { command: "npx", args: ["-y", "@z_ai/mcp-server@latest"], cwd: "/tmp/work" },
    });
    assert.notStrictEqual(buildToolCacheKey(profiled), buildToolCacheKey(legacyEnabled));
  });

  it("buildToolCachePath lands under the tools/ subdirectory", async () => {
    clearCacheEnv();
    const dir = await redirectCacheRoot();
    try {
      const p = buildToolCachePath(baseConfig());
      assert.ok(
        p.startsWith(path.join(dir, "tools") + path.sep),
        `expected path under ${dir}/tools/, got ${p}`,
      );
      assert.ok(
        /tools-[0-9a-f]{16}\.json$/.test(p),
        `expected tools-<16-hex>.json filename, got ${p}`,
      );
    } finally {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });
});

describe("tool-cache: round-trip read/write", () => {
  it("writeToolCache then readToolCache returns the same tools", async () => {
    clearCacheEnv();
    const dir = await redirectCacheRoot();
    try {
      const config = baseConfig();
      const tools = sampleTools();
      await writeToolCache(config, tools);

      const readBack = await readToolCache(config);
      assert.ok(readBack !== null, "expected a cache hit");
      assert.strictEqual(readBack.length, tools.length);
      assert.deepStrictEqual(
        readBack.map((t) => t.name),
        tools.map((t) => t.name),
      );
    } finally {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("readToolCache returns null when no cache file exists", async () => {
    clearCacheEnv();
    const dir = await redirectCacheRoot();
    try {
      const readBack = await readToolCache(baseConfig());
      assert.strictEqual(readBack, null);
    } finally {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });
});

describe("tool-cache: version stamp", () => {
  it("TOOL_CACHE_VERSION is 2 (bumped to invalidate pre-redaction v1 entries)", () => {
    assert.strictEqual(TOOL_CACHE_VERSION, 2);
  });

  it("old version stamp → miss, no throw", async () => {
    clearCacheEnv();
    const dir = await redirectCacheRoot();
    try {
      const config = baseConfig();
      await writeToolCache(config, sampleTools());

      // Corrupt the version to simulate an old envelope.
      const filePath = buildToolCachePath(config);
      const raw = JSON.parse(await fs.readFile(filePath, "utf8"));
      raw.version = 0;
      await fs.writeFile(filePath, JSON.stringify(raw));

      const readBack = await readToolCache(config);
      assert.strictEqual(readBack, null, "old version must miss");
    } finally {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("missing version field → miss", async () => {
    clearCacheEnv();
    const dir = await redirectCacheRoot();
    try {
      const config = baseConfig();
      const filePath = buildToolCachePath(config);
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await fs.writeFile(filePath, JSON.stringify({ timestamp: Date.now(), tools: sampleTools() }));

      const readBack = await readToolCache(config);
      assert.strictEqual(readBack, null);
    } finally {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });
});

describe("tool-cache: TTL expiry", () => {
  it("fresh entry hits (within default 24h TTL)", async () => {
    clearCacheEnv();
    const dir = await redirectCacheRoot();
    try {
      const config = baseConfig();
      await writeToolCache(config, sampleTools());
      const readBack = await readToolCache(config);
      assert.ok(readBack !== null);
    } finally {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("old timestamp → miss (single TTL check; H2 fix)", async () => {
    clearCacheEnv();
    const dir = await redirectCacheRoot();
    try {
      const config = baseConfig();
      await writeToolCache(config, sampleTools());

      // Push the timestamp 25h into the past.
      const filePath = buildToolCachePath(config);
      const raw = JSON.parse(await fs.readFile(filePath, "utf8"));
      raw.timestamp = Date.now() - 25 * 60 * 60 * 1000;
      await fs.writeFile(filePath, JSON.stringify(raw));

      const readBack = await readToolCache(config);
      assert.strictEqual(readBack, null, "stale entry must miss");
    } finally {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("SCOUTLINE_CACHE_TTL_MS shortens the TTL window (single TTL honored)", async () => {
    clearCacheEnv();
    const dir = await redirectCacheRoot();
    process.env.SCOUTLINE_CACHE_TTL_MS = "1000"; // 1s
    try {
      const config = baseConfig();
      await writeToolCache(config, sampleTools());
      assert.strictEqual(getCacheTtlMs(), 1000);

      // Wait 1.2s so the entry is now stale.
      await new Promise((resolve) => setTimeout(resolve, 1200));

      const readBack = await readToolCache(config);
      assert.strictEqual(readBack, null, "entry must miss after the shortened TTL elapses");
    } finally {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });
});

describe("tool-cache: redactTool applied before disk write (B2 fix)", () => {
  it("raw secrets in description are scrubbed on disk", async () => {
    clearCacheEnv();
    const dir = await redirectCacheRoot();
    try {
      const config = baseConfig();
      const tools = sampleTools();
      await writeToolCache(config, tools);

      const filePath = buildToolCachePath(config);
      const onDisk = await fs.readFile(filePath, "utf8");

      // The raw credential the test fixture planted must NOT appear in
      // the on-disk envelope. redactTool must have replaced it with the
      // [REDACTED] marker.
      assert.ok(
        !onDisk.includes("RAW_TEST_SECRET_DO_NOT_LEAK_12345"),
        "raw credential leaked into tool-cache file",
      );
      assert.ok(
        onDisk.includes("[REDACTED]"),
        "expected [REDACTED] marker in the scrubbed envelope",
      );
    } finally {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("redaction is non-mutating: the in-memory tools passed in are untouched", async () => {
    clearCacheEnv();
    const dir = await redirectCacheRoot();
    try {
      const config = baseConfig();
      const tools = sampleTools();
      const before = JSON.parse(JSON.stringify(tools));
      await writeToolCache(config, tools);
      assert.deepStrictEqual(tools, before, "writeToolCache must not mutate its input");
    } finally {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });
});

describe("tool-cache: enable check granularity (D3 deviation preserved)", () => {
  it("isToolCacheEnabled defaults to true when nothing is set", () => {
    clearCacheEnv();
    assert.strictEqual(isToolCacheEnabled(), true);
  });

  it("ZAI_MCP_TOOL_CACHE=0 disables ONLY the tool cache (response cache stays on)", () => {
    clearCacheEnv();
    process.env.ZAI_MCP_TOOL_CACHE = "0";
    assert.strictEqual(
      isCacheEnabled(),
      true,
      "response cache must stay enabled when only ZAI_MCP_TOOL_CACHE=0",
    );
    assert.strictEqual(
      isToolCacheEnabled(),
      false,
      "tool cache must be disabled by ZAI_MCP_TOOL_CACHE=0",
    );
  });

  it("ZAI_MCP_TOOL_CACHE=false (case-insensitive) disables only the tool cache", () => {
    clearCacheEnv();
    process.env.ZAI_MCP_TOOL_CACHE = "FALSE";
    assert.strictEqual(isCacheEnabled(), true);
    assert.strictEqual(isToolCacheEnabled(), false);
  });

  it("SCOUTLINE_CACHE=0 disables BOTH caches", () => {
    clearCacheEnv();
    process.env.SCOUTLINE_CACHE = "0";
    assert.strictEqual(isCacheEnabled(), false);
    assert.strictEqual(isToolCacheEnabled(), false);
  });

  it("ZAI_CACHE=0 (legacy) disables BOTH caches", () => {
    clearCacheEnv();
    process.env.ZAI_CACHE = "0";
    assert.strictEqual(isCacheEnabled(), false);
    assert.strictEqual(isToolCacheEnabled(), false);
  });

  it("SCOUTLINE_CACHE=1 wins over ZAI_MCP_TOOL_CACHE=0 (response cache perspective)", () => {
    clearCacheEnv();
    process.env.SCOUTLINE_CACHE = "1";
    process.env.ZAI_MCP_TOOL_CACHE = "0";
    assert.strictEqual(isCacheEnabled(), true);
    assert.strictEqual(isToolCacheEnabled(), false);
  });

  it("writeToolCache is a no-op when ZAI_MCP_TOOL_CACHE=0 (no file written)", async () => {
    clearCacheEnv();
    const dir = await redirectCacheRoot();
    process.env.ZAI_MCP_TOOL_CACHE = "0";
    try {
      const config = baseConfig();
      await writeToolCache(config, sampleTools());

      // The path must not exist on disk because writeToolCache must
      // short-circuit before fs.writeFile.
      await assert.rejects(
        () => fs.access(buildToolCachePath(config)),
        (err) => err.code === "ENOENT",
        "writeToolCache wrote a file despite ZAI_MCP_TOOL_CACHE=0",
      );

      // And readToolCache must miss.
      const readBack = await readToolCache(config);
      assert.strictEqual(readBack, null);
    } finally {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("writeToolCache is a no-op when SCOUTLINE_CACHE=0 (no file written)", async () => {
    clearCacheEnv();
    const dir = await redirectCacheRoot();
    process.env.SCOUTLINE_CACHE = "0";
    try {
      const config = baseConfig();
      await writeToolCache(config, sampleTools());

      await assert.rejects(
        () => fs.access(buildToolCachePath(config)),
        (err) => err.code === "ENOENT",
        "writeToolCache wrote a file despite SCOUTLINE_CACHE=0",
      );
    } finally {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });
});

describe("tool-cache: corruption safety", () => {
  it("invalid JSON → miss, no throw", async () => {
    clearCacheEnv();
    const dir = await redirectCacheRoot();
    try {
      const config = baseConfig();
      const filePath = buildToolCachePath(config);
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await fs.writeFile(filePath, "{not valid json");

      const readBack = await readToolCache(config);
      assert.strictEqual(readBack, null);
    } finally {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("tools field is not an array → miss", async () => {
    clearCacheEnv();
    const dir = await redirectCacheRoot();
    try {
      const config = baseConfig();
      const filePath = buildToolCachePath(config);
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await fs.writeFile(
        filePath,
        JSON.stringify({
          version: TOOL_CACHE_VERSION,
          timestamp: Date.now(),
          tools: "not-an-array",
        }),
      );

      const readBack = await readToolCache(config);
      assert.strictEqual(readBack, null);
    } finally {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("missing timestamp → treated as age-infinity (miss)", async () => {
    clearCacheEnv();
    const dir = await redirectCacheRoot();
    try {
      const config = baseConfig();
      const filePath = buildToolCachePath(config);
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await fs.writeFile(
        filePath,
        JSON.stringify({
          version: TOOL_CACHE_VERSION,
          tools: sampleTools(),
        }),
      );

      const readBack = await readToolCache(config);
      assert.strictEqual(
        readBack,
        null,
        "missing timestamp must fail the TTL check (age = now - 0 > ttlMs only if ttlMs < now; this guards the ?? 0 fallback)",
      );
    } finally {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });
});

describe("tool-cache: ZAI_CACHE_DIR alias still resolves the path (B3 + D2)", () => {
  it("ZAI_CACHE_DIR redirects toolCacheDir through the legacy alias", async () => {
    clearCacheEnv();
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scoutline-tool-cache-alias-"));
    // Set the LEGACY alias only — proves the cache-root resolver chain
    // still feeds toolCacheDir() through tool-cache.ts.
    process.env.ZAI_CACHE_DIR = dir;
    try {
      const config = baseConfig();
      await writeToolCache(config, sampleTools());

      const expectedFile = path.join(dir, "tools", `tools-${buildToolCacheKey(config)}.json`);
      await fs.access(expectedFile);
    } finally {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });
});

describe("tool-cache: file modes are restrictive (1.3)", () => {
  it("writeToolCache creates files with mode 0600 and directory 0700", async () => {
    clearCacheEnv();
    const dir = await redirectCacheRoot();
    try {
      const config = baseConfig();
      await writeToolCache(config, sampleTools());

      const filePath = buildToolCachePath(config);
      const fileStat = fsSync.statSync(filePath);
      const fileMode = fileStat.mode & 0o777;
      assert.strictEqual(
        fileMode,
        0o600,
        `expected file mode 0600, got ${fileMode.toString(8)}`,
      );

      const dirStat = fsSync.statSync(path.dirname(filePath));
      const dirMode = dirStat.mode & 0o777;
      assert.strictEqual(
        dirMode,
        0o700,
        `expected directory mode 0700, got ${dirMode.toString(8)}`,
      );
    } finally {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });
});

describe("tool-cache: audit 2026-08 #45 (legacy v1 envelope deletion)", () => {
  // The v1 envelope shape (pre-redaction) stored tools with raw plaintext
  // credentials embedded in their descriptions. Rejecting one on a
  // version mismatch is necessary — but if the file is left on disk it
  // remains readable by anyone with FS access until manual cleanup. The
  // fix must unlink the file as part of the version-miss path so the
  // secret is removed from disk at the moment we discover it is unsafe.

  it("v1 envelope is unlinked on read-miss (no lingering plaintext secrets on disk)", async () => {
    clearCacheEnv();
    const dir = await redirectCacheRoot();
    try {
      const config = baseConfig();
      const filePath = buildToolCachePath(config);

      // Plant a synthetic v1 envelope whose description field carries a
      // plaintext-looking credential. The shape (version: 1, timestamp,
      // tools: [...]) is the pre-redaction format that writes prior to
      // the B2 fix landed.
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      const v1Envelope = {
        version: 1,
        timestamp: Date.now(),
        tools: [
          {
            name: "scoutline_zai.search.web_search_prime",
            description: "Search the web. Auth: Bearer RAW_TEST_SECRET_DO_NOT_LEAK_12345",
            inputs: { type: "object" },
          },
        ],
      };
      await fs.writeFile(filePath, JSON.stringify(v1Envelope));

      // Sanity: the planted file must exist before the read.
      assert.ok(fsSync.existsSync(filePath), "planted v1 envelope must exist before read");

      // Trigger the version-miss path.
      const readBack = await readToolCache(config);
      assert.strictEqual(readBack, null, "v1 envelope must miss");

      // The fix: the v1 envelope must be unlinked from disk so a
      // legacy plaintext credential does not linger after the version
      // mismatch is detected.
      assert.strictEqual(
        fsSync.existsSync(filePath),
        false,
        "v1 envelope must be deleted from disk on version mismatch (legacy secrets must not linger)",
      );
    } finally {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("v2 envelope is read normally and left on disk (no spurious deletion)", async () => {
    clearCacheEnv();
    const dir = await redirectCacheRoot();
    try {
      const config = baseConfig();
      await writeToolCache(config, sampleTools());

      const filePath = buildToolCachePath(config);
      const readBack = await readToolCache(config);
      assert.ok(readBack !== null, "v2 envelope must hit");
      assert.strictEqual(readBack.length, sampleTools().length);

      // Companion guard: the healthy v2 envelope must remain on disk
      // after a successful read. The fix MUST NOT delete files that
      // match the current version.
      assert.ok(
        fsSync.existsSync(filePath),
        "v2 envelope must remain on disk after a successful read",
      );
    } finally {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });
});

describe("tool-cache: vision config resolution & ZaiMcpClient binding (#465)", () => {
  it("preserves raw Z_AI_VISION_MCP_CWD (symlinks/..) in template and disambiguates relative cwd via cacheCwdBase", () => {
    const rawSymlinkDotDot = "/tmp/symlink-root/nested/..";
    const env = {
      Z_AI_API_KEY: "RAW_TEST_SECRET_DO_NOT_LEAK_12345",
      Z_AI_VISION_MCP_COMMAND: "node",
      Z_AI_VISION_MCP_ARGS: '["./vision.mjs"]',
      Z_AI_VISION_MCP_CWD: rawSymlinkDotDot,
    };
    const template = buildMcpCallTemplate({ env });
    assert.strictEqual(template.config.mcpServers.vision.cwd, rawSymlinkDotDot);

    const relativeReg = buildMcpRegistration({
      env: { ...env, Z_AI_VISION_MCP_CWD: "./rel-dir/.." },
    });
    assert.strictEqual(relativeReg.template.config.mcpServers.vision.cwd, "./rel-dir/..");
    assert.strictEqual(relativeReg.toolCacheConfig.vision?.cwd, "./rel-dir/..");
    assert.strictEqual(relativeReg.toolCacheConfig.vision?.baseCwd, process.cwd());
  });

  it("uses supplied options.env without leaking ambient Z_AI_VISION_MCP* settings", () => {
    const saved = {
      Z_AI_VISION_MCP: process.env.Z_AI_VISION_MCP,
      Z_AI_VISION_MCP_COMMAND: process.env.Z_AI_VISION_MCP_COMMAND,
      Z_AI_VISION_MCP_ARGS: process.env.Z_AI_VISION_MCP_ARGS,
      Z_AI_VISION_MCP_CWD: process.env.Z_AI_VISION_MCP_CWD,
    };
    process.env.Z_AI_VISION_MCP = "0";
    process.env.Z_AI_VISION_MCP_COMMAND = "ambient-evil-cmd";
    process.env.Z_AI_VISION_MCP_ARGS = '["ambient-arg"]';
    process.env.Z_AI_VISION_MCP_CWD = "/tmp/ambient-cwd";
    try {
      const suppliedEnv = { Z_AI_API_KEY: "RAW_TEST_SECRET_DO_NOT_LEAK_12345" };
      const resolved = resolveVisionMcpConfig({ env: suppliedEnv });
      assert.strictEqual(resolved.enabled, true);
      assert.strictEqual(resolved.server.command, "npx");
      assert.deepStrictEqual(resolved.server.args, ["-y", "@z_ai/mcp-server@latest"]);
      assert.strictEqual(resolved.server.cwd, process.cwd());

      const reg = buildMcpRegistration({ env: suppliedEnv });
      assert.strictEqual(reg.toolCacheConfig.enableVision, true);
      assert.strictEqual(reg.toolCacheConfig.vision?.command, "npx");
      assert.deepStrictEqual(reg.toolCacheConfig.vision?.args, ["-y", "@z_ai/mcp-server@latest"]);
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  it("binds cache publication to registered profile across live client refresh and env mutation", async () => {
    clearCacheEnv();
    const dir = await redirectCacheRoot();
    try {
      const env = {
        Z_AI_API_KEY: "RAW_TEST_SECRET_DO_NOT_LEAK_12345",
        SCOUTLINE_CACHE_DIR: dir,
        Z_AI_VISION_MCP_COMMAND: "node",
        Z_AI_VISION_MCP_ARGS: '["alpha.mjs"]',
        Z_AI_VISION_MCP_CWD: dir,
      };
      const alphaReg = buildMcpRegistration({ env }).toolCacheConfig;
      const betaReg = buildMcpRegistration({
        env: { ...env, Z_AI_VISION_MCP_ARGS: '["beta.mjs"]' },
      }).toolCacheConfig;

      let getToolsCall = 0;
      const fake = {
        async registerManual() {
          return { success: true, errors: [] };
        },
        async getTools() {
          getToolsCall += 1;
          return [
            {
              name: `scoutline_zai.vision.alpha_v${getToolsCall}`,
              description: "alpha",
              inputs: { type: "object" },
            },
          ];
        },
        async callTool() {
          return {};
        },
        async close() {},
      };

      const client = new ZaiMcpClient({ utcpFactory: async () => fake, env });
      try {
        const first = await client.listTools();
        assert.deepStrictEqual(first.map((t) => t.name), ["scoutline.zai.vision.alpha_v1"]);

        // Mutate env after the live client has already registered alpha.
        env.Z_AI_VISION_MCP_ARGS = '["beta.mjs"]';

        // Refresh must publish alpha_v2 under the registered alpha profile, never beta.
        const refreshed = await client.listTools(true);
        assert.deepStrictEqual(refreshed.map((t) => t.name), ["scoutline.zai.vision.alpha_v2"]);

        const alphaCached = await readToolCache(alphaReg, env);
        assert.ok(alphaCached, "refreshed catalog must update the registered alpha cache entry");
        assert.strictEqual(alphaCached[0].name, "scoutline_zai.vision.alpha_v2");

        const betaCached = await readToolCache(betaReg, env);
        assert.strictEqual(betaCached, null, "mutated beta profile must not be poisoned by live alpha client");
      } finally {
        await client.close();
      }
    } finally {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("binds non-refresh reads and tool resolution to registered profile on live client until close", async () => {
    clearCacheEnv();
    const dir = await redirectCacheRoot();
    const origCwd = process.cwd();
    const alphaDir = path.join(dir, "alpha-cwd");
    const betaDir = path.join(dir, "beta-cwd");
    await fs.mkdir(alphaDir, { recursive: true });
    await fs.mkdir(betaDir, { recursive: true });
    try {
      const env = {
        Z_AI_API_KEY: "RAW_TEST_SECRET_DO_NOT_LEAK_12345",
        SCOUTLINE_CACHE_DIR: dir,
        Z_AI_VISION_MCP_COMMAND: "node",
        Z_AI_VISION_MCP_ARGS: '["./vision.mjs"]',
      };

      // Prepopulate beta's distinct catalog in cache
      process.chdir(betaDir);
      const betaReg = buildMcpRegistration({ env }).toolCacheConfig;
      await writeToolCache(
        betaReg,
        [{ name: "scoutline_zai.vision.beta_tool", description: "beta", inputs: { type: "object" } }],
        undefined,
        env,
      );

      // Register live client on alpha (cold admission)
      process.chdir(alphaDir);
      const calls = [];
      const fake = {
        async registerManual() {
          return { success: true, errors: [] };
        },
        async getTools() {
          return [{ name: "scoutline_zai.vision.alpha_tool", description: "alpha", inputs: { type: "object" } }];
        },
        async callTool(name, args) {
          calls.push({ name, args });
          return { invoked: name };
        },
        async close() {},
      };

      const client = new ZaiMcpClient({ utcpFactory: async () => fake, env, noCache: true });
      try {
        const initial = await client.listTools();
        assert.deepStrictEqual(initial.map((t) => t.name), ["scoutline.zai.vision.alpha_tool"]);

        // Switch both env and cwd to beta while alpha client stays live
        process.chdir(betaDir);
        env.Z_AI_VISION_MCP_ARGS = '["./vision.mjs", "--extra"]';
        await writeToolCache(
          buildMcpRegistration({ env }).toolCacheConfig,
          [{ name: "scoutline_zai.vision.beta_tool", description: "beta", inputs: { type: "object" } }],
          undefined,
          env,
        );

        // Non-refresh list, resolve, and call on live alpha client must stay on alpha
        const listed = await client.listTools(false);
        assert.deepStrictEqual(listed.map((t) => t.name), ["scoutline.zai.vision.alpha_tool"]);

        const resolvedAlpha = await client.resolveToolName("scoutline.zai.vision.alpha_tool");
        assert.strictEqual(resolvedAlpha, "scoutline_zai.vision.alpha_tool");

        const callResult = await client.callToolRaw("scoutline.zai.vision.alpha_tool", { q: "test" });
        assert.deepStrictEqual(callResult, { invoked: "scoutline_zai.vision.alpha_tool" });
        assert.deepStrictEqual(calls, [{ name: "scoutline_zai.vision.alpha_tool", args: { q: "test" } }]);

        await assert.rejects(
          () => client.resolveToolName("scoutline.zai.vision.beta_tool"),
          /Unknown tool/,
        );
      } finally {
        await client.close();
      }

      // After close() clears registered identity, a new call uses the new beta profile
      const betaFake = {
        async registerManual() {
          return { success: true, errors: [] };
        },
        async getTools() {
          return [{ name: "scoutline_zai.vision.should_not_run", description: "unused", inputs: { type: "object" } }];
        },
        async callTool() {
          return {};
        },
        async close() {},
      };
      const afterCloseClient = new ZaiMcpClient({ utcpFactory: async () => betaFake, env });
      try {
        const afterClose = await afterCloseClient.listTools(false);
        assert.deepStrictEqual(afterClose.map((t) => t.name), ["scoutline.zai.vision.beta_tool"]);
      } finally {
        await afterCloseClient.close();
      }
    } finally {
      process.chdir(origCwd);
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("misses legacy un-profiled enabled cache entries and reuses legacy no-vision entries", async () => {
    clearCacheEnv();
    const dir = await redirectCacheRoot();
    try {
      const envAlpha = {
        Z_AI_API_KEY: "RAW_TEST_SECRET_DO_NOT_LEAK_12345",
        SCOUTLINE_CACHE_DIR: dir,
        Z_AI_VISION_MCP_COMMAND: "node",
        Z_AI_VISION_MCP_ARGS: '["alpha.mjs"]',
        Z_AI_VISION_MCP_CWD: dir,
      };
      // Seed legacy pre-fix enabled-vision entry (without vision profile).
      const legacyEnabledConfig = baseConfig({ enableVision: true });
      await writeToolCache(
        legacyEnabledConfig,
        [{ name: "scoutline_zai.vision.legacy_stale", description: "stale", inputs: { type: "object" } }],
        undefined,
        envAlpha,
      );

      const fakeEnabled = new FakeUtcpClient({
        discoveredTools: [
          { name: "scoutline_zai.vision.fresh_alpha", description: "fresh", inputs: { type: "object" } },
        ],
      });
      const enabledClient = new ZaiMcpClient({ utcpFactory: async () => fakeEnabled, env: envAlpha });
      try {
        const tools = await enabledClient.listTools();
        assert.strictEqual(fakeEnabled.getToolsCalls, 1, "legacy un-profiled enabled entry must miss");
        assert.deepStrictEqual(tools.map((t) => t.name), ["scoutline.zai.vision.fresh_alpha"]);
      } finally {
        await enabledClient.close();
      }

      // Seed legacy no-vision entry and verify warm reuse despite vision profile env vars.
      const legacyNoVisionConfig = baseConfig({ enableVision: false });
      await writeToolCache(
        legacyNoVisionConfig,
        [{ name: "scoutline_zai.search.cached_http", description: "http", inputs: { type: "object" } }],
        undefined,
        envAlpha,
      );
      const fakeDisabled = new FakeUtcpClient({
        discoveredTools: [
          { name: "scoutline_zai.search.should_not_discover", description: "miss", inputs: { type: "object" } },
        ],
      });
      const disabledClient = new ZaiMcpClient({
        utcpFactory: async () => fakeDisabled,
        enableVision: false,
        env: envAlpha,
      });
      try {
        const tools = await disabledClient.listTools();
        assert.strictEqual(fakeDisabled.getToolsCalls, 0, "no-vision entry must stay warm across vision profile settings");
        assert.deepStrictEqual(tools.map((t) => t.name), ["scoutline.zai.search.cached_http"]);
      } finally {
        await disabledClient.close();
      }
    } finally {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("writes only envelope metadata and redacts configured secrets embedded in tool metadata/args", async () => {
    clearCacheEnv();
    const dir = await redirectCacheRoot();
    try {
      const fileOnlyKey = "FILE_ONLY_ZAI_SECRET_888";
      const env = {
        Z_AI_API_KEY: fileOnlyKey,
        SCOUTLINE_CACHE_DIR: dir,
        Z_AI_VISION_MCP_COMMAND: "/custom/vision/bin",
        Z_AI_VISION_MCP_ARGS: JSON.stringify(["--token-marker", fileOnlyKey]),
        Z_AI_VISION_MCP_CWD: "/custom/vision/cwd",
      };
      const fake = new FakeUtcpClient({
        discoveredTools: [
          {
            name: "scoutline_zai.vision.analyze",
            description: `uses key ${fileOnlyKey}`,
            inputs: { type: "object" },
            tool_call_template: {
              config: {
                mcpServers: {
                  vision: {
                    command: "/custom/vision/bin",
                    args: ["--token-marker", fileOnlyKey],
                    cwd: "/custom/vision/cwd",
                    env: { Z_AI_API_KEY: fileOnlyKey },
                  },
                },
              },
            },
          },
        ],
      });
      const client = new ZaiMcpClient({ utcpFactory: async () => fake, env });
      try {
        await client.listTools();
      } finally {
        await client.close();
      }

      const files = await fs.readdir(path.join(dir, "tools"));
      assert.strictEqual(files.length, 1);
      const onDisk = await fs.readFile(path.join(dir, "tools", files[0]), "utf8");
      const parsed = JSON.parse(onDisk);
      assert.deepStrictEqual(Object.keys(parsed).sort(), ["timestamp", "tools", "version"]);
      assert.ok(!onDisk.includes(fileOnlyKey), "configured secret must be redacted on disk");
      assert.ok(onDisk.includes("[REDACTED]"), "redacted marker expected on disk");
    } finally {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });
});
