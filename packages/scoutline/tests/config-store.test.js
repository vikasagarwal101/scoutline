import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as path from "node:path";
import * as fs from "node:fs/promises";
import { withTempDir } from "./helpers/temp-dir.js";
import { ConfigurationError } from "../dist/lib/errors.js";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";

describe("resolveConfigRootPure", () => {
  it("uses only SCOUTLINE_CONFIG_DIR and otherwise defaults to homedir/.scoutline", async () => {
    const { resolveConfigRootPure } = await import("../dist/lib/config-store.js");

    assert.strictEqual(
      resolveConfigRootPure(
        {
          SCOUTLINE_CONFIG_DIR: "/explicit/config",
          SCOUTLINE_CACHE_DIR: "/ignored/cache",
          ZAI_MCP_CACHE_DIR: "/ignored/tool-cache",
          ZAI_CACHE_DIR: "/ignored/response-cache",
        },
        { homedir: "/home/u" },
      ),
      "/explicit/config",
    );
    assert.strictEqual(
      resolveConfigRootPure(
        {
          SCOUTLINE_CACHE_DIR: "/ignored/cache",
          ZAI_MCP_CACHE_DIR: "/ignored/tool-cache",
          ZAI_CACHE_DIR: "/ignored/response-cache",
        },
        { homedir: "/home/u" },
      ),
      path.join("/home/u", ".scoutline"),
    );
  });
});

describe("judge config persistence", () => {
  it("round-trips both profiles without discarding unrelated settings", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      const { writeConfig, readConfig } = await import("../dist/lib/config-store.js");
      const config = { version: 1, providers: {}, journal: false, judge: { route: "typesafe", openrouter: { model: "typesafe/jev-1.14", transmitConsent: false, apiKey: "or-secret" }, typesafe: { model: "jev-1.14.0", transmitConsent: true, apiKey: "ts-secret" } } };
      await writeConfig(config, { filePath });
      const saved = await readConfig({ filePath });
      assert.deepStrictEqual(saved, config);
    });
  });
});

describe("readConfig", () => {
  it("treats an absent injected config file as an empty env-only configuration", async (t) => {
    await withTempDir(t, async (dir) => {
      const { readConfig } = await import("../dist/lib/config-store.js");

      const config = await readConfig({ filePath: path.join(dir, "config.json") });

      assert.deepStrictEqual(config, { version: 1, providers: {} });
    });
  });

  it("loads the versioned provider schema including verification and hintShown", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      await fs.writeFile(
        filePath,
        JSON.stringify({
          version: 1,
          fallbackEnabled: true,
          hintShown: true,
          providers: {
            zai: {
              apiKey: "zai-key",
              onboarded: true,
              verification: { status: "verified", checkedAt: 1786000060000 },
            },
          },
        }),
      );
      const { readConfig } = await import("../dist/lib/config-store.js");

      const config = await readConfig({ filePath });

      assert.deepStrictEqual(config, {
        version: 1,
        fallbackEnabled: true,
        hintShown: true,
        providers: {
          zai: {
            apiKey: "zai-key",
            onboarded: true,
            verification: { status: "verified", checkedAt: 1786000060000 },
          },
        },
      });
    });
  });

  it("classifies malformed JSON as a structured corrupt-config error", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      await fs.writeFile(filePath, "{not-json");
      const { readConfig } = await import("../dist/lib/config-store.js");

      await assert.rejects(readConfig({ filePath }), (error) => {
        assert.ok(error instanceof ConfigurationError);
        assert.strictEqual(error.code, "CONFIGURATION_ERROR");
        assert.strictEqual(error.exitCode, 3);
        assert.match(error.message, /config\.json is corrupt/i);
        assert.match(error.help, /scoutline init/i);
        return true;
      });
    });
  });

  it("classifies an unsupported version as an upgrade error", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      await fs.writeFile(filePath, JSON.stringify({ version: 2, providers: {} }));
      const { readConfig } = await import("../dist/lib/config-store.js");

      await assert.rejects(readConfig({ filePath }), (error) => {
        assert.ok(error instanceof ConfigurationError);
        assert.match(error.message, /unsupported config version 2/i);
        assert.match(error.help, /upgrade scoutline/i);
        return true;
      });
    });
  });

  it("ignores unknown providers with a warning and treats blank keys as absent", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      await fs.writeFile(
        filePath,
        JSON.stringify({
          version: 1,
          providers: {
            zai: { apiKey: "   ", onboarded: true },
            exa: { apiKey: "exa-key" },
            future_provider: { apiKey: "future-key" },
          },
        }),
      );
      const warnings = [];
      const { readConfig } = await import("../dist/lib/config-store.js");

      const config = await readConfig({ filePath, onWarning: (warning) => warnings.push(warning) });

      assert.deepStrictEqual(config, {
        version: 1,
        providers: { zai: { onboarded: true }, exa: { apiKey: "exa-key" } },
      });
      assert.deepStrictEqual(warnings, [
        {
          code: "UNKNOWN_PROVIDER",
          providerId: "future_provider",
          message: 'Ignoring unknown provider "future_provider" in config.json.',
        },
      ]);
    });
  });

  it("preserves a nonblank API key byte-for-byte", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      await fs.writeFile(
        filePath,
        JSON.stringify({ version: 1, providers: { brave: { apiKey: "  raw-key  " } } }),
      );
      const { readConfig } = await import("../dist/lib/config-store.js");

      const config = await readConfig({ filePath });

      assert.strictEqual(config.providers.brave.apiKey, "  raw-key  ");
    });
  });

  it("classifies an unreadable config path separately from absent and malformed files", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      await fs.mkdir(filePath);
      const { readConfig } = await import("../dist/lib/config-store.js");

      await assert.rejects(readConfig({ filePath }), (error) => {
        assert.ok(error instanceof ConfigurationError);
        assert.match(error.message, /unable to read config\.json/i);
        assert.match(error.help, /scoutline init/i);
        return true;
      });
    });
  });
});

describe("inspectConfig", () => {
  it("preserves absent, valid, and corrupt states for the repair flow", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      const { inspectConfig } = await import("../dist/lib/config-store.js");

      assert.deepStrictEqual(await inspectConfig({ filePath }), { status: "absent", filePath });

      await fs.writeFile(
        filePath,
        JSON.stringify({ version: 1, providers: { exa: { apiKey: "key" }, future: {} } }),
      );
      assert.deepStrictEqual(await inspectConfig({ filePath }), {
        status: "valid",
        filePath,
        config: { version: 1, providers: { exa: { apiKey: "key" } } },
        warnings: [
          {
            code: "UNKNOWN_PROVIDER",
            providerId: "future",
            message: 'Ignoring unknown provider "future" in config.json.',
          },
        ],
      });

      await fs.writeFile(filePath, "broken");
      const corrupt = await inspectConfig({ filePath });
      assert.strictEqual(corrupt.status, "corrupt");
      assert.strictEqual(corrupt.filePath, filePath);
      assert.ok(corrupt.error instanceof ConfigurationError);
    });
  });
});

describe("writeConfig", () => {
  it("atomically writes formatted config with private file and root permissions", async (t) => {
    await withTempDir(t, async (dir) => {
      const root = path.join(dir, "config-root");
      const filePath = path.join(root, "config.json");
      await fs.mkdir(root, { mode: 0o777 });
      await fs.chmod(root, 0o777);
      const { writeConfig, readConfig } = await import("../dist/lib/config-store.js");

      await writeConfig(
        {
          version: 1,
          fallbackEnabled: false,
          hintShown: true,
          providers: { tavily: { apiKey: "tvly-key", onboarded: true } },
        },
        { filePath },
      );

      assert.deepStrictEqual(await readConfig({ filePath }), {
        version: 1,
        fallbackEnabled: false,
        hintShown: true,
        providers: { tavily: { apiKey: "tvly-key", onboarded: true } },
      });
      assert.match(await fs.readFile(filePath, "utf8"), /\n  "providers":/);
      assert.strictEqual((await fs.stat(filePath)).mode & 0o777, 0o600);
      if (process.platform !== "win32") {
        assert.strictEqual((await fs.stat(root)).mode & 0o777, 0o700);
      }
      assert.deepStrictEqual(await fs.readdir(root), ["config.json"]);
    });
  });

  it("preserves the prior target and cleans the orphan temp when replacement fails", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      await fs.writeFile(filePath, "previous");
      const { atomicReplaceFile } = await import("../dist/lib/config-store.js");

      await assert.rejects(
        atomicReplaceFile(filePath, "next", {
          rename: async () => {
            const error = new Error("simulated interruption before rename");
            error.code = "EIO";
            throw error;
          },
        }),
        /simulated interruption/,
      );

      assert.strictEqual(await fs.readFile(filePath, "utf8"), "previous");
      assert.deepStrictEqual(await fs.readdir(dir), ["config.json"]);
    });
  });

  it("uses collision-free temp names across concurrent replacements", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      const tempPaths = [];
      const { atomicReplaceFile } = await import("../dist/lib/config-store.js");
      const rename = async (source, target) => {
        tempPaths.push(source);
        await fs.rename(source, target);
      };

      await Promise.all(
        Array.from({ length: 16 }, (_, index) =>
          atomicReplaceFile(filePath, `value-${index}`, { rename }),
        ),
      );

      assert.strictEqual(new Set(tempPaths).size, 16);
      assert.match(await fs.readFile(filePath, "utf8"), /^value-\d+$/);
      assert.deepStrictEqual(await fs.readdir(dir), ["config.json"]);
    });
  });

  it("uses replacing rename on the narrowed Windows path without deleting the live target", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      await fs.writeFile(filePath, "old");
      const { atomicReplaceFile } = await import("../dist/lib/config-store.js");
      let renameCalls = 0;

      await atomicReplaceFile(filePath, "new", {
        platform: "win32",
        rename: async (source, target) => {
          renameCalls += 1;
          assert.strictEqual(await fs.readFile(target, "utf8"), "old");
          await fs.rename(source, target);
        },
      });

      assert.strictEqual(renameCalls, 1);
      assert.strictEqual(await fs.readFile(filePath, "utf8"), "new");
      assert.deepStrictEqual(await fs.readdir(dir), ["config.json"]);
    });
  });
});

// ===========================================================================
// Routing key (routing-table plan, Ticket 2) — additive optional key,
// lenient load-time validation: warn and drop, never a load failure.
// ===========================================================================

describe("config routing key", () => {
  async function inspect(contents) {
    const { inspectConfig } = await import("../dist/lib/config-store.js");
    return withTempFileContents(contents, (filePath) => inspectConfig({ filePath }));
  }

  // Helper: write raw JSON contents to a temp config file and run the
  // given async callback against its path. Reuses the suite's temp-dir
  // discipline so no test touches the real ~/.scoutline/config.json.
  async function withTempFileContents(contents, run) {
    const { mkdtemp, writeFile, rm } = await import("node:fs/promises");
    const os = await import("node:os");
    const pathMod = await import("node:path");
    const dir = await mkdtemp(pathMod.join(os.tmpdir(), "scoutline-routing-"));
    try {
      const filePath = pathMod.join(dir, "config.json");
      await writeFile(filePath, typeof contents === "string" ? contents : JSON.stringify(contents));
      return await run(filePath);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  it("parses a valid routing table", async () => {
    const result = await inspect({
      version: 1,
      providers: {},
      routing: { search: ["tavily", "brave"], crawl: ["firecrawl"] },
    });
    assert.strictEqual(result.status, "valid");
    assert.deepStrictEqual(result.config.routing, {
      search: ["tavily", "brave"],
      crawl: ["firecrawl"],
    });
    assert.deepStrictEqual(result.warnings, []);
  });

  it("unknown provider id is warned and dropped; the rest of the list is kept", async () => {
    const result = await inspect({
      version: 1,
      providers: {},
      routing: { search: ["tavlly", "brave"] },
    });
    assert.strictEqual(result.status, "valid");
    assert.deepStrictEqual(result.config.routing, { search: ["brave"] });
    assert.strictEqual(result.warnings.length, 1);
    assert.strictEqual(result.warnings[0].code, "UNKNOWN_PROVIDER");
    assert.ok(result.warnings[0].message.includes("tavlly"));
  });

  it("unknown capability key is warned and dropped (UNKNOWN_CAPABILITY)", async () => {
    const result = await inspect({
      version: 1,
      providers: {},
      routing: { serch: ["tavily"], crawl: ["firecrawl"] },
    });
    assert.strictEqual(result.status, "valid");
    assert.deepStrictEqual(result.config.routing, { crawl: ["firecrawl"] });
    assert.strictEqual(result.warnings.length, 1);
    assert.strictEqual(result.warnings[0].code, "UNKNOWN_CAPABILITY");
    assert.ok(result.warnings[0].message.includes("serch"));
  });

  it("duplicate ids deduplicate preserving first occurrence", async () => {
    const result = await inspect({
      version: 1,
      providers: {},
      routing: { search: ["tavily", "tavily", "brave"] },
    });
    assert.deepStrictEqual(result.config.routing, { search: ["tavily", "brave"] });
  });

  it("empty list is treated as absent (key omitted from parsed config)", async () => {
    const result = await inspect({
      version: 1,
      providers: {},
      routing: { search: [] },
    });
    assert.strictEqual(result.config.routing, undefined);
  });

  it("malformed routing value (not a record) warns and drops, never fails the load", async () => {
    const result = await inspect({
      version: 1,
      providers: {},
      routing: "tavily",
    });
    assert.strictEqual(result.status, "valid");
    assert.strictEqual(result.config.routing, undefined);
    assert.ok(result.warnings.length >= 1);
  });

  it("malformed list entries (non-strings) warn and drop the key", async () => {
    const result = await inspect({
      version: 1,
      providers: {},
      routing: { search: ["tavily", 42] },
    });
    assert.strictEqual(result.status, "valid");
    assert.strictEqual(result.config.routing, undefined);
    assert.ok(result.warnings.length >= 1);
  });

  it("writeConfig round-trips the routing key", async (t) => {
    await withTempDir(t, async (dir) => {
      const pathMod = await import("node:path");
      const fsMod = await import("node:fs/promises");
      const { writeConfig, readConfig } = await import("../dist/lib/config-store.js");
      const filePath = pathMod.join(dir, "config.json");
      await writeConfig(
        { version: 1, providers: {}, routing: { search: ["tavily", "brave"] } },
        { filePath, onWarning: () => {} },
      );
      const onDisk = JSON.parse(await fsMod.readFile(filePath, "utf8"));
      assert.deepStrictEqual(onDisk.routing, { search: ["tavily", "brave"] });
      const reread = await readConfig({ filePath, onWarning: () => {} });
      assert.deepStrictEqual(reread.routing, { search: ["tavily", "brave"] });
    });
  });

  it("config without a routing key parses with no warnings and no routing field", async () => {
    const result = await inspect({ version: 1, providers: {} });
    assert.strictEqual(result.config.routing, undefined);
    assert.deepStrictEqual(result.warnings, []);
  });

  // Science routing dead letter (DESIGN D5 ruling) — routing.science.* is
  // an unknown capability on purpose: lenient load warn-drops it; strict
  // set rejects it (covered separately below); the science executor
  // never reads routing.
  it("routing.science.search is warn-dropped by lenient load, not stored (science routing dead letter)", async () => {
    const result = await inspect({
      version: 1,
      providers: {},
      routing: { "science.search": ["openalex"], search: ["tavily"] },
    });
    assert.strictEqual(result.status, "valid");
    assert.strictEqual(result.config.routing["science.search"], undefined);
    assert.deepStrictEqual(result.config.routing.search, ["tavily"]);
    const dropped = result.warnings.some(
      (w) => w.code === "UNKNOWN_CAPABILITY" && /science\.search/.test(w.message),
    );
    assert.ok(dropped, "load must warn about the dropped science.search routing key");
  });

  it("routing.science.get in config.json is warn-dropped by lenient load (science routing dead letter)", async () => {
    const result = await inspect({
      version: 1,
      providers: {},
      routing: { "science.get": ["openalex"], search: ["tavily"] },
    });
    assert.strictEqual(result.status, "valid");
    // The science entry is gone; the valid search entry survives.
    assert.strictEqual(result.config.routing["science.get"], undefined);
    assert.deepStrictEqual(result.config.routing.search, ["tavily"]);
    const dropped = result.warnings.some(
      (w) => w.code === "UNKNOWN_CAPABILITY" && /science\.get/.test(w.message),
    );
    assert.ok(dropped, "load must warn about the dropped science routing key");
  });
});

// ===========================================================================
// Typed key registry (routing-table plan, Ticket 3) — strict set/unset
// helpers over atomic read-modify-write. Set is STRICT (explicit
// command must not silently store a different value than typed);
// credential-bearing paths refuse set outright (API keys never ride
// argv).
// ===========================================================================

describe("config key registry", () => {
  // The registry helpers take explicit filePath options; every test
  // builds its own temp config so nothing touches the real store.
  async function withConfig(t, initial, run) {
    const { writeConfig } = await import("../dist/lib/config-store.js");
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      await writeConfig(initial, { filePath, onWarning: () => {} });
      await run(filePath);
    });
  }

  it("resolveConfigKey matches exact and parameterized paths", async () => {
    const { resolveConfigKey } = await import("../dist/lib/config-store.js");
    assert.ok(resolveConfigKey("fallbackEnabled")?.settable);
    const routing = resolveConfigKey("routing.search");
    assert.ok(routing?.settable);
    assert.strictEqual(resolveConfigKey("routing")?.path, "routing");
    const provider = resolveConfigKey("providers.tavily");
    assert.ok(provider?.gettable && !provider?.settable && provider?.credential);
    assert.strictEqual(resolveConfigKey("version"), null);
    assert.strictEqual(resolveConfigKey("hintShown"), null);
    assert.strictEqual(resolveConfigKey("nope.nope"), null);
  });

  it("judge-only editing cannot empty a populated provider config", async (t) => {
    const { setConfigValue, readConfig } = await import("../dist/lib/config-store.js");
    await withConfig(t, { version: 1, providers: { zai: { apiKey: "zai-key" } } }, async (filePath) => {
      await setConfigValue("judge.route", "typesafe", { filePath });
      const saved = await readConfig({ filePath });
      assert.deepStrictEqual(saved.providers, { zai: { apiKey: "zai-key" } });
      assert.strictEqual(saved.judge.route, "typesafe");
    });
  });

  it("unrelated config writers preserve both judge profiles", async (t) => {
    const { createDefaultVerificationPromoter, createDefaultHintShownStore } = await import("../dist/lib/config-store.js");
    await withConfig(t, {
      version: 1,
      providers: { zai: { apiKey: "zai-key", verification: { status: "unverified", checkedAt: 1 } } },
      judge: { route: "typesafe", openrouter: { model: "typesafe/jev-1.14", transmitConsent: true, apiKey: "or-secret" }, typesafe: { model: "jev-1.13.0", transmitConsent: false } },
    }, async (filePath) => {
      await createDefaultVerificationPromoter({ filePath }).promote("zai", 1_700_000_000_000, "zai-key");
      await createDefaultHintShownStore({ filePath }).setHintShown(true);
      const { readConfig } = await import("../dist/lib/config-store.js");
      const saved = await readConfig({ filePath });
      assert.deepStrictEqual(saved.judge, {
        route: "typesafe",
        openrouter: { model: "typesafe/jev-1.14", transmitConsent: true, apiKey: "or-secret" },
        typesafe: { model: "jev-1.13.0", transmitConsent: false },
      });
      assert.strictEqual(saved.providers.zai.verification.status, "verified");
      assert.strictEqual(saved.hintShown, true);
    });
  });


  it("scoped SystemOne model settings round-trip without changing route or consent", async (t) => {
    const { setConfigValue, readConfig } = await import("../dist/lib/config-store.js");
    const inactive = { model: "jev-1.13.0", apiKey: "inactive-synthetic-key", transmitConsent: false };
    await withConfig(t, { version: 1, providers: {}, judge: { route: "typesafe", typesafe: inactive } }, async (filePath) => {
      for (const model of ["liquid/d1","liquid/d1.1","liquid/d1.2","liquid/d1-ultra","baseten/joey-1","baseten/elephant-1","baseten/mammoth-1","nace-ai/drex-v1.5","nace-ai/drex-v2.0","nace-ai/drex-max","nace-ai/drex-max-finance","perplexity/pplx-decider-v1.2","perplexity/pplx-decider-flash-v1.2","perplexity/pplx-decider-v1.3:free","perplexity/pplx-decider-flash-v1.3:free"]) {
        await setConfigValue("judge.openrouter.model", model, { filePath });
        const saved = await readConfig({ filePath });
        assert.equal(saved.judge.openrouter.model, model);
        assert.equal(saved.judge.openrouter.transmitConsent, undefined);
        assert.equal(saved.judge.route, "typesafe");
        assert.deepEqual(saved.judge.typesafe, inactive);
      }
    });
  });

  it("registers judge settings keys and refuses credential paths", async (t) => {
    const { resolveConfigKey, setConfigValue, unsetConfigValue } = await import("../dist/lib/config-store.js");
    assert.ok(resolveConfigKey("judge")?.gettable);
    assert.ok(resolveConfigKey("judge.route")?.settable);
    assert.ok(resolveConfigKey("judge.openrouter.model")?.settable);
    assert.ok(resolveConfigKey("judge.typesafe.transmitConsent")?.settable);
    assert.strictEqual(resolveConfigKey("judge.openrouter.apiKey")?.credential, true);
    assert.strictEqual(resolveConfigKey("judge.nope"), null);
    await withConfig(t, { version: 1, providers: {} }, async (filePath) => {
      await assert.rejects(
        () => setConfigValue("judge.openrouter.apiKey", "secret", { filePath }),
        (error) => error.name === "ValidationError" && !error.message.includes("secret"),
      );
      await setConfigValue("judge.route", "typesafe", { filePath });
      await setConfigValue("judge.typesafe.model", "jev-1.14.0", { filePath });
      await setConfigValue("judge.typesafe.transmitConsent", "true", { filePath });
      await assert.rejects(
        () => setConfigValue("judge.route", "bogus", { filePath }),
        (error) => error.name === "ValidationError" && !error.message.includes("bogus"),
      );
      await assert.rejects(
        () => setConfigValue("judge.typesafe.model", "jev-9.9.9", { filePath }),
        (error) => error.name === "ValidationError" && !error.message.includes("jev-9.9.9"),
      );
      await assert.rejects(
        () => setConfigValue("judge.typesafe.transmitConsent", "maybe", { filePath }),
        (error) => error.name === "ValidationError",
      );
      await unsetConfigValue("judge.typesafe.transmitConsent", { filePath });
      const { readConfig } = await import("../dist/lib/config-store.js");
      const saved = await readConfig({ filePath });
      assert.strictEqual(saved.judge.route, "typesafe");
      assert.strictEqual(saved.judge.typesafe.model, "jev-1.14.0");
      assert.strictEqual(saved.judge.typesafe.transmitConsent, undefined);
    });
  });

  it("unsetting the only judge route removes the empty section", async (t) => {
    const { unsetConfigValue, readConfig } = await import("../dist/lib/config-store.js");
    await withConfig(t, { version: 1, providers: {}, judge: { route: "typesafe" } }, async (filePath) => {
      const result = await unsetConfigValue("judge.route", { filePath });
      assert.equal(Object.hasOwn(result, "judge"), false);
      assert.equal(Object.hasOwn(await readConfig({ filePath }), "judge"), false);
    });
  });

  it("unsetting a route preserves inactive profile credentials and consent", async (t) => {
    const { unsetConfigValue, readConfig } = await import("../dist/lib/config-store.js");
    const judge = { openrouter: { model: "typesafe/jev-1.13", apiKey: "or-secret", transmitConsent: true }, typesafe: { apiKey: "ts-secret", transmitConsent: false } };
    await withConfig(t, { version: 1, providers: {}, judge: { route: "typesafe", ...judge } }, async (filePath) => {
      assert.deepEqual((await unsetConfigValue("judge.route", { filePath })).judge, judge);
      assert.deepEqual((await readConfig({ filePath })).judge, judge);
    });
  });

  it("route notice describes consent without claiming runtime readiness", async () => {
    const { resolveConfigKey } = await import("../dist/lib/config-store.js");
    const notice = resolveConfigKey("judge.route").setNotice({ version: 1, providers: {}, judge: { route: "typesafe", typesafe: { transmitConsent: true } } });
    assert.match(notice, /consent/i);
    assert.match(notice, /credential/i);
    assert.match(notice, /runtime/i);
    assert.doesNotMatch(notice, /judging is enabled/i);
  });

  it("derives the static consent notice from the registry descriptor", async (t) => {
    const { resolveConfigKey, setConfigValue } = await import("../dist/lib/config-store.js");
    await withConfig(t, { version: 1, providers: {} }, async (filePath) => {
      const key = resolveConfigKey("judge.typesafe.transmitConsent");
      await setConfigValue("judge.typesafe.transmitConsent", "true", { filePath });
      const { readConfig } = await import("../dist/lib/config-store.js");
      const updated = await readConfig({ filePath });
      const notice = key?.setNotice?.(updated);
      assert.ok(notice);
      assert.ok(notice.includes("TypeSafe"));
      assert.ok(notice.includes("billed"));
      assert.ok(notice.includes("not live-verified"));
      assert.ok(!notice.includes("secret"));
    });
  });

  it("credential refusal echoes the full typed field path", async (t) => {
    await withConfig(t, { version: 1, providers: {} }, async (filePath) => {
      const { setConfigValue } = await import("../dist/lib/config-store.js");
      await assert.rejects(
        () => setConfigValue("providers.zai.apiKey", "x", { filePath }),
        (error) =>
          error.name === "ValidationError" && error.message.includes('"providers.zai.apiKey"'),
      );
    });
  });

  it("lock-create failures surface as ConfigurationError with permission advice; run errors pass through", async (t) => {
    await withTempDir(t, async (dir) => {
      const blocker = path.join(dir, "blocker");
      await fs.writeFile(blocker, "not a directory");
      const { setConfigValue } = await import("../dist/lib/config-store.js");
      // dirname(filePath) is a regular file, so the lock create fails
      // with ENOTDIR (a non-EEXIST open error): an environment failure
      // that must land in the writeConfig ConfigurationError contract
      // with permission advice, NOT the contention/try-again advice.
      const filePath = path.join(blocker, "config.json");
      await assert.rejects(
        () => setConfigValue("fallbackEnabled", "true", { filePath }),
        (error) => error.name === "ConfigurationError" && error.help.includes("permissions"),
      );
      // A validation failure inside the locked section stays a
      // ValidationError, never the lock/ConfigurationError wrap.
      const good = path.join(dir, "config.json");
      await fs.writeFile(good, JSON.stringify({ version: 1, providers: {} }));
      await assert.rejects(
        () => setConfigValue("fallbackEnabled", "maybe", { filePath: good }),
        (error) => error.name === "ValidationError",
      );
    });
  });

  it("lock timeout vs environment failure get distinct advice", async () => {
    const { lockFailureToConfigurationError } = await import("../dist/lib/config-store.js");
    const timeout = lockFailureToConfigurationError(
      new Error("Config write create-lock timed out"),
    );
    assert.strictEqual(timeout.name, "ConfigurationError");
    assert.ok(timeout.help.includes("holds the config-write lock"), timeout.help);
    assert.ok(!timeout.help.includes("permissions"), timeout.help);
    const eacces = Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
    const environment = lockFailureToConfigurationError(eacces);
    assert.ok(environment.help.includes("permissions"), environment.help);
    assert.ok(!environment.help.includes("holds the config-write lock"), environment.help);
  });

  it("resolveConfigKey validates provider ids and splits field paths", async () => {
    const { resolveConfigKey } = await import("../dist/lib/config-store.js");
    const view = resolveConfigKey("providers.tavily");
    assert.ok(view?.gettable && !view?.settable && view?.credential);
    const field = resolveConfigKey("providers.tavily.apiKey");
    assert.ok(field && !field.gettable && !field.settable && field.credential);
    assert.strictEqual(resolveConfigKey("providers.tylvy"), null);
    assert.strictEqual(resolveConfigKey("providers.tylvy.apiKey"), null);
    assert.strictEqual(resolveConfigKey("providers."), null);
  });

  it("resolveConfigKey rejects unknown capabilities", async () => {
    const { resolveConfigKey } = await import("../dist/lib/config-store.js");
    assert.strictEqual(resolveConfigKey("routing.serch"), null);
    assert.strictEqual(resolveConfigKey("routing."), null);
    assert.notStrictEqual(resolveConfigKey("routing.search"), null);
  });

  it("routing set on the table path itself is refused (not settable)", async (t) => {
    await withConfig(t, { version: 1, providers: {} }, async (filePath) => {
      const { setConfigValue } = await import("../dist/lib/config-store.js");
      await assert.rejects(
        () => setConfigValue("routing", "search:tavily", { filePath }),
        (error) => error.name === "ValidationError" && error.message.includes("not settable"),
      );
    });
  });

  it("unset routing removes the whole table; absent table fails", async (t) => {
    await withConfig(
      t,
      { version: 1, providers: {}, routing: { search: ["tavily"] } },
      async (filePath) => {
        const { unsetConfigValue, readConfig } = await import("../dist/lib/config-store.js");
        const updated = await unsetConfigValue("routing", { filePath });
        assert.strictEqual(updated.routing, undefined);
        const reread = await readConfig({ filePath, onWarning: () => {} });
        assert.strictEqual(reread.routing, undefined);
        await assert.rejects(
          () => unsetConfigValue("routing", { filePath }),
          (error) => error.name === "ValidationError" && error.message.includes("not set"),
        );
      },
    );
  });

  it("unset fallbackEnabled removes the switch; absent switch fails", async (t) => {
    await withConfig(t, { version: 1, providers: {}, fallbackEnabled: false }, async (filePath) => {
      const { unsetConfigValue, readConfig } = await import("../dist/lib/config-store.js");
      const updated = await unsetConfigValue("fallbackEnabled", { filePath });
      assert.strictEqual(updated.fallbackEnabled, undefined);
      const reread = await readConfig({ filePath, onWarning: () => {} });
      assert.strictEqual(reread.fallbackEnabled, undefined);
      await assert.rejects(
        () => unsetConfigValue("fallbackEnabled", { filePath }),
        (error) => error.name === "ValidationError" && error.message.includes("not set"),
      );
    });
  });

  it("routing set parses a strict comma list and persists", async (t) => {
    await withConfig(t, { version: 1, providers: {} }, async (filePath) => {
      const { setConfigValue, readConfig } = await import("../dist/lib/config-store.js");
      const updated = await setConfigValue("routing.search", "tavily, brave", { filePath });
      assert.deepStrictEqual(updated.routing, { search: ["tavily", "brave"] });
      const reread = await readConfig({ filePath, onWarning: () => {} });
      assert.deepStrictEqual(reread.routing, { search: ["tavily", "brave"] });
    });
  });

  it("routing set with a typo'd provider id fails strictly, naming the id", async (t) => {
    await withConfig(t, { version: 1, providers: {} }, async (filePath) => {
      const { setConfigValue } = await import("../dist/lib/config-store.js");
      await assert.rejects(
        () => setConfigValue("routing.search", "tavlly,brave", { filePath }),
        (error) => {
          assert.strictEqual(error.name, "ValidationError");
          assert.ok(error.message.includes("tavlly"));
          assert.ok(error.message.includes("tavily"));
          return true;
        },
      );
    });
  });

  it("routing set with an unknown capability fails strictly", async (t) => {
    await withConfig(t, { version: 1, providers: {} }, async (filePath) => {
      const { setConfigValue } = await import("../dist/lib/config-store.js");
      await assert.rejects(
        () => setConfigValue("routing.serch", "tavily", { filePath }),
        (error) => error.name === "ValidationError",
      );
    });
  });

  // GROUND: T2 dead-letter pin (DESIGN D5) — config set rejects
  // routing.science.* as an unknown capability.
  it("routing set rejects routing.science.search as an unknown capability (science routing dead letter)", async (t) => {
    await withConfig(t, { version: 1, providers: {} }, async (filePath) => {
      const { setConfigValue } = await import("../dist/lib/config-store.js");
      await assert.rejects(
        () => setConfigValue("routing.science.search", "openalex", { filePath }),
        (error) => {
          assert.strictEqual(error.name, "ValidationError");
          assert.match(error.message, /science\.search|Use one of/i);
          return true;
        },
      );
    });
  });

  it("routing set with an empty list fails (not silently absent)", async (t) => {
    await withConfig(t, { version: 1, providers: {} }, async (filePath) => {
      const { setConfigValue } = await import("../dist/lib/config-store.js");
      await assert.rejects(
        () => setConfigValue("routing.search", " , ", { filePath }),
        (error) => error.name === "ValidationError",
      );
    });
  });

  it("fallbackEnabled set accepts true/false and round-trips", async (t) => {
    await withConfig(t, { version: 1, providers: {} }, async (filePath) => {
      const { setConfigValue, readConfig } = await import("../dist/lib/config-store.js");
      const updated = await setConfigValue("fallbackEnabled", "false", { filePath });
      assert.strictEqual(updated.fallbackEnabled, false);
      const reread = await readConfig({ filePath, onWarning: () => {} });
      assert.strictEqual(reread.fallbackEnabled, false);
    });
  });

  it("fallbackEnabled set rejects non-boolean strings", async (t) => {
    await withConfig(t, { version: 1, providers: {} }, async (filePath) => {
      const { setConfigValue } = await import("../dist/lib/config-store.js");
      await assert.rejects(
        () => setConfigValue("fallbackEnabled", "maybe", { filePath }),
        (error) => error.name === "ValidationError",
      );
    });
  });

  it("credential-bearing paths refuse set with a pointer to init/env", async (t) => {
    await withConfig(t, { version: 1, providers: {} }, async (filePath) => {
      const { setConfigValue } = await import("../dist/lib/config-store.js");
      await assert.rejects(
        () => setConfigValue("providers.zai.apiKey", "sk-secret", { filePath }),
        (error) => {
          assert.strictEqual(error.name, "ValidationError");
          assert.ok(error.help.includes("init"));
          return true;
        },
      );
    });
  });

  it("unset removes a routing capability, then the whole table when last", async (t) => {
    await withConfig(
      t,
      { version: 1, providers: {}, routing: { search: ["tavily"], crawl: ["firecrawl"] } },
      async (filePath) => {
        const { unsetConfigValue, readConfig } = await import("../dist/lib/config-store.js");
        let updated = await unsetConfigValue("routing.search", { filePath });
        assert.deepStrictEqual(updated.routing, { crawl: ["firecrawl"] });
        updated = await unsetConfigValue("routing.crawl", { filePath });
        assert.strictEqual(updated.routing, undefined);
        const reread = await readConfig({ filePath, onWarning: () => {} });
        assert.strictEqual(reread.routing, undefined);
      },
    );
  });

  it("unset of a nonexistent path fails", async (t) => {
    await withConfig(t, { version: 1, providers: {} }, async (filePath) => {
      const { unsetConfigValue } = await import("../dist/lib/config-store.js");
      await assert.rejects(
        () => unsetConfigValue("routing.search", { filePath }),
        (error) => error.name === "ValidationError",
      );
    });
  });

  it("set preserves unrelated keys (read-modify-write isolation)", async (t) => {
    await withConfig(
      t,
      { version: 1, providers: {}, fallbackEnabled: true, hintShown: true },
      async (filePath) => {
        const { setConfigValue, readConfig } = await import("../dist/lib/config-store.js");
        await setConfigValue("routing.search", "brave", { filePath });
        const reread = await readConfig({ filePath, onWarning: () => {} });
        assert.strictEqual(reread.fallbackEnabled, true);
        assert.strictEqual(reread.hintShown, true);
        assert.deepStrictEqual(reread.routing, { search: ["brave"] });
      },
    );
  });
});

// ===========================================================================
// Fan-out cost notice (search-fanout DESIGN D7) — the `config set fanout
// true` cost sentence must be built from the SAME eligible arm set
// `resolveFanoutPlan` computes for tier 3: routing.search ∩ (configured ∩
// search-capable). Naming raw routing entries overstates the billable set
// whenever a routed provider lacks credentials or the search capability
// (review fix, PR #36).
// ===========================================================================

describe("fanoutCostNotice", () => {
  /**
   * Descriptor double mirroring the eligibility gate
   * `eligibleSearchArms` applies: isConfigured(env, "search") plus the
   * capabilities() "search" membership.
   */
  function descriptorDouble(id, { envVar, capabilityId = "search", capabilities = ["search"] }) {
    return {
      id,
      isConfigured: (env) => Boolean(envVar && env[envVar]),
      capabilities: () => new Set(capabilities),
      credentialEnvVars: envVar ? [envVar] : undefined,
    };
  }

  const TAVILY = descriptorDouble("tavily", { envVar: "TAVILY_API_KEY" });
  const BRAVE = descriptorDouble("brave", { envVar: "BRAVE_SEARCH_API_KEY" });
  const ZAI = descriptorDouble("zai", { envVar: "Z_AI_API_KEY" });

  it("no routing.search → the blanket D7 sentence, unchanged", async () => {
    const { fanoutCostNotice, FANOUT_COST_SENTENCE } = await import("../dist/lib/config-store.js");
    assert.strictEqual(
      fanoutCostNotice(
        { version: 1, providers: {} },
        { env: { TAVILY_API_KEY: "k" }, descriptors: [TAVILY, BRAVE] },
      ),
      FANOUT_COST_SENTENCE,
    );
  });

  it("names only the ELIGIBLE routed arms — an unconfigured routed provider is never named", async () => {
    const { fanoutCostNotice } = await import("../dist/lib/config-store.js");
    const notice = fanoutCostNotice(
      { version: 1, providers: {}, routing: { search: ["tavily", "brave"] } },
      { env: { TAVILY_API_KEY: "k" }, descriptors: [TAVILY, BRAVE] },
    );
    assert.ok(notice.includes("routing.search (tavily)"), notice);
    assert.ok(!notice.includes("brave"), `unconfigured routed arm must not be named: ${notice}`);
    assert.ok(notice.includes("N arms = N billable calls"), notice);
  });

  it("a file-configured API key counts as eligible (same env merge as search)", async () => {
    const { fanoutCostNotice } = await import("../dist/lib/config-store.js");
    // No env credentials at all; tavily's key lives in the config file.
    // resolveFanoutPlan sees it through resolveEnvFromConfig, so the
    // notice must too — otherwise it would falsely exclude the arm.
    const notice = fanoutCostNotice(
      {
        version: 1,
        providers: { tavily: { apiKey: "file-key" } },
        routing: { search: ["tavily"] },
      },
      { env: {}, descriptors: [TAVILY, BRAVE] },
    );
    assert.ok(notice.includes("routing.search (tavily)"), notice);
  });

  it("a configured provider without the search capability is not eligible", async () => {
    const { fanoutCostNotice } = await import("../dist/lib/config-store.js");
    const readerOnly = descriptorDouble("jina", {
      envVar: "JINA_API_KEY",
      capabilities: ["reader"],
    });
    const notice = fanoutCostNotice(
      { version: 1, providers: {}, routing: { search: ["jina"] } },
      { env: { JINA_API_KEY: "k" }, descriptors: [readerOnly, TAVILY] },
    );
    assert.ok(!notice.includes("(jina)"), `non-search arm must not be named: ${notice}`);
    assert.ok(notice.includes("zero arms"), notice);
  });

  it("no eligible routed arm → zero-arms sentence that names no provider", async () => {
    const { fanoutCostNotice } = await import("../dist/lib/config-store.js");
    const notice = fanoutCostNotice(
      { version: 1, providers: {}, routing: { search: ["brave"] } },
      { env: { TAVILY_API_KEY: "k" }, descriptors: [TAVILY, BRAVE] },
    );
    assert.ok(notice.includes("routing.search"), notice);
    assert.ok(notice.includes("zero arms"), notice);
    assert.ok(!notice.includes("brave"), `ineligible arm must not be named: ${notice}`);
    assert.ok(!notice.includes("tavily"), `unrouted configured arm must not be named: ${notice}`);
    assert.ok(!notice.includes("billable calls"), `nothing bills at zero arms: ${notice}`);
  });

  it("without an eligibility context it never names raw routing entries (blanket fallback)", async () => {
    const { fanoutCostNotice, FANOUT_COST_SENTENCE } = await import("../dist/lib/config-store.js");
    // Minimal command doubles may not thread env/descriptors; the
    // notice then falls back to the blanket sentence rather than
    // asserting a billable set it cannot verify.
    assert.strictEqual(
      fanoutCostNotice({ version: 1, providers: {}, routing: { search: ["tavily"] } }),
      FANOUT_COST_SENTENCE,
    );
  });
});

// ---------------------------------------------------------------------------
// Review fix (PR #36): keyless-capability postures must not suppress
// file-configured search credentials.
// ---------------------------------------------------------------------------

describe("resolveEnvFromConfig: keyless capability postures", () => {
  /**
   * Mirrors the real Jina descriptor: capability-LESS isConfigured is
   * the keyless Reader posture (always true); the SEARCH capability
   * requires JINA_API_KEY.
   */
  const JINA = {
    id: "jina",
    isConfigured: (env, capabilityId) =>
      capabilityId === undefined ? true : Boolean(env.JINA_API_KEY),
    capabilities: () => new Set(["search", "reader", "research", "diagnostics"]),
    credentialEnvVars: ["JINA_API_KEY"],
  };

  it("a file-only Jina key merges into the resolved env despite the keyless Reader posture", async () => {
    const { resolveEnvFromConfig } = await import("../dist/lib/config-store.js");
    const resolved = resolveEnvFromConfig(
      {},
      { version: 1, providers: { jina: { apiKey: "file-key" } } },
      [JINA],
    );
    assert.strictEqual(resolved.JINA_API_KEY, "file-key");
  });

  it("an env-supplied credential still wins over the file key (primary or alias)", async () => {
    const { resolveEnvFromConfig } = await import("../dist/lib/config-store.js");
    for (const env of [{ JINA_API_KEY: "env-key" }, { JINA_API_KEY: " " }]) {
      const resolved = resolveEnvFromConfig(
        { ...env },
        { version: 1, providers: { jina: { apiKey: "file-key" } } },
        [JINA],
      );
      // Non-empty env value (or a blank one that the file fills in).
      if (env.JINA_API_KEY.trim()) {
        assert.strictEqual(resolved.JINA_API_KEY, "env-key");
      } else {
        assert.strictEqual(resolved.JINA_API_KEY, "file-key");
      }
    }
  });
});

describe("fanoutCostNotice: keyless postures", () => {
  const JINA = {
    id: "jina",
    isConfigured: (env, capabilityId) =>
      capabilityId === undefined ? true : Boolean(env.JINA_API_KEY),
    capabilities: () => new Set(["search", "reader", "research", "diagnostics"]),
    credentialEnvVars: ["JINA_API_KEY"],
  };

  it("file-only Jina key in routing.search is named as a billable arm (not zero-arms)", async () => {
    const { fanoutCostNotice } = await import("../dist/lib/config-store.js");
    const notice = fanoutCostNotice(
      {
        version: 1,
        providers: { jina: { apiKey: "file-key" } },
        routing: { search: ["jina"] },
      },
      { env: {}, descriptors: [JINA] },
    );
    assert.ok(notice.includes("routing.search (jina)"), notice);
    assert.ok(notice.includes("N arms = N billable calls"), notice);
    assert.ok(!notice.toLowerCase().includes("no provider bills"), notice);
  });
});

// ---------------------------------------------------------------------------
// Review round 3 (PR #111): `journal` load behavior is LENIENT — a
// non-boolean value is ignored (field dropped, load falls back to the
// enabled default), matching the documented contract and the lenient
// providers idiom, NOT a whole-file corruption.
// ---------------------------------------------------------------------------

describe("review r3: config journal leniency (cubic P2/P3)", () => {
  it("non-boolean journal value is IGNORED at load: no corruption, field omitted → default-on", async (t) => {
    await withTempDir(t, async (dir) => {
      const { readConfig } = await import("../dist/lib/config-store.js");
      const filePath = path.join(dir, "config.json");
      await fs.writeFile(
        filePath,
        JSON.stringify({ version: 1, providers: {}, journal: "yes" }, null, 2),
        "utf8",
      );
      const config = await readConfig({ filePath });
      assert.strictEqual(config.journal, undefined, "non-boolean dropped, no corruption thrown");
    });
  });

  it("boolean journal values survive load verbatim (true and false)", async (t) => {
    await withTempDir(t, async (dir) => {
      const { readConfig } = await import("../dist/lib/config-store.js");
      for (const journal of [true, false]) {
        const filePath = path.join(dir, `config-${String(journal)}.json`);
        await fs.writeFile(
          filePath,
          JSON.stringify({ version: 1, providers: {}, journal }, null, 2),
          "utf8",
        );
        const config = await readConfig({ filePath });
        assert.strictEqual(config.journal, journal);
      }
    });
  });
});

// ---------------------------------------------------------------------------
// T1: writeConfig refuse-to-empty guard (#168)
// ---------------------------------------------------------------------------

describe("writeConfig refuse-to-empty guard (#168)", () => {
  it("empty payload over populated file + populated .bak throws ConfigurationError naming .bak; file not replaced", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      const bakPath = path.join(dir, "config.json.bak");
      const populated = {
        version: 1,
        providers: { tavily: { apiKey: "tvly-test", onboarded: true } },
      };
      const populatedContent = JSON.stringify(populated, null, 2);
      await fs.writeFile(filePath, populatedContent, "utf8");
      await fs.writeFile(bakPath, populatedContent, "utf8");

      const { writeConfig } = await import("../dist/lib/config-store.js");
      await assert.rejects(
        () => writeConfig({ version: 1, providers: {} }, { filePath }),
        (error) => {
          assert.strictEqual(error.name, "ConfigurationError");
          assert.ok(
            error.help && error.help.includes(".bak"),
            `advice must name .bak: ${error.help}`,
          );
          return true;
        },
      );

      const contentsAfter = await fs.readFile(filePath, "utf8");
      assert.strictEqual(contentsAfter, populatedContent);
    });
  });

  it("empty payload over empty file and over absent prior file are allowed", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      const { writeConfig, readConfig } = await import("../dist/lib/config-store.js");

      // Empty over absent prior file
      await writeConfig({ version: 1, providers: {} }, { filePath });
      let read = await readConfig({ filePath });
      assert.deepStrictEqual(read.providers, {});

      // Empty over empty prior file
      await writeConfig({ version: 1, providers: {} }, { filePath });
      read = await readConfig({ filePath });
      assert.deepStrictEqual(read.providers, {});
    });
  });

  it("allowEmpty: true over populated file is allowed", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      const populated = {
        version: 1,
        providers: { tavily: { apiKey: "tvly-test", onboarded: true } },
      };
      await fs.writeFile(filePath, JSON.stringify(populated, null, 2), "utf8");
      const { writeConfig, readConfig } = await import("../dist/lib/config-store.js");

      await writeConfig({ version: 1, providers: {} }, { filePath, allowEmpty: true });
      const read = await readConfig({ filePath });
      assert.deepStrictEqual(read.providers, {});
    });
  });

  it("empty payload over populated file with absent .bak throws ConfigurationError naming .bak", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      const populated = {
        version: 1,
        providers: { tavily: { apiKey: "tvly-test", onboarded: true } },
      };
      await fs.writeFile(filePath, JSON.stringify(populated, null, 2), "utf8");

      const { writeConfig } = await import("../dist/lib/config-store.js");
      await assert.rejects(
        () => writeConfig({ version: 1, providers: {} }, { filePath }),
        (error) => {
          assert.strictEqual(error.name, "ConfigurationError");
          assert.ok(
            error.help && error.help.includes(".bak"),
            `advice must name .bak: ${error.help}`,
          );
          return true;
        },
      );
    });
  });

  it("empty payload over empty file with populated .bak is allowed (.bak is history, not state)", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      const bakPath = path.join(dir, "config.json.bak");
      const empty = { version: 1, providers: {} };
      const populated = {
        version: 1,
        providers: { tavily: { apiKey: "tvly-test", onboarded: true } },
      };
      await fs.writeFile(filePath, JSON.stringify(empty, null, 2), "utf8");
      await fs.writeFile(bakPath, JSON.stringify(populated, null, 2), "utf8");

      const { writeConfig, readConfig } = await import("../dist/lib/config-store.js");
      await writeConfig({ version: 1, providers: {} }, { filePath });
      const read = await readConfig({ filePath });
      assert.deepStrictEqual(read.providers, {});
    });
  });

  it("empty payload over corrupt file is allowed (fail-open classification)", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      await fs.writeFile(filePath, "{not-json", "utf8");

      const { writeConfig, readConfig } = await import("../dist/lib/config-store.js");
      await writeConfig({ version: 1, providers: {} }, { filePath });
      const read = await readConfig({ filePath });
      assert.deepStrictEqual(read.providers, {});
    });
  });

  it("hint-store creates minimal config when config is absent or empty with populated .bak and does not repeat", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      const bakPath = path.join(dir, "config.json.bak");
      const populated = {
        version: 1,
        providers: { tavily: { apiKey: "tvly-test", onboarded: true } },
      };
      await fs.writeFile(bakPath, JSON.stringify(populated, null, 2), "utf8");

      const { createDefaultHintShownStore, readConfig } = await import("../dist/lib/config-store.js");
      const store = createDefaultHintShownStore({ filePath });

      await store.setHintShown();
      const firstRead = await readConfig({ filePath });
      assert.strictEqual(firstRead.hintShown, true);
      assert.deepStrictEqual(firstRead.providers, {});

      await store.setHintShown();
      const secondRead = await readConfig({ filePath });
      assert.strictEqual(secondRead.hintShown, true);
      assert.deepStrictEqual(secondRead.providers, {});
    });
  });

  it("config set on torn-down config (empty file + populated .bak) succeeds", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      const bakPath = path.join(dir, "config.json.bak");
      const empty = { version: 1, providers: {} };
      const populated = {
        version: 1,
        providers: { tavily: { apiKey: "tvly-test", onboarded: true } },
      };
      await fs.writeFile(filePath, JSON.stringify(empty, null, 2), "utf8");
      await fs.writeFile(bakPath, JSON.stringify(populated, null, 2), "utf8");

      const { setConfigValue, readConfig } = await import("../dist/lib/config-store.js");
      const updated = await setConfigValue("fallbackEnabled", "false", { filePath });
      assert.strictEqual(updated.fallbackEnabled, false);
      assert.deepStrictEqual(updated.providers, {});

      const reread = await readConfig({ filePath, onWarning: () => {} });
      assert.strictEqual(reread.fallbackEnabled, false);
      assert.deepStrictEqual(reread.providers, {});
    });
  });
});

describe("sandbox-run wrapper (#168)", () => {
  it("isolates HOME and announces sandbox directory matching child os.homedir()", async () => {
    const { spawn } = await import("node:child_process");
    const os = await import("node:os");
    const scriptPath = fileURLToPath(new URL("../scripts/sandbox-run.mjs", import.meta.url));

    const realHome = os.homedir();
    let stdout = "";
    let stderr = "";

    const exitCode = await new Promise((resolve, reject) => {
      const child = spawn(
        process.execPath,
        [scriptPath, process.execPath, "-e", "console.log(os.homedir())"],
        {
          stdio: ["ignore", "pipe", "pipe"],
          env: { ...process.env },
        },
      );
      child.stdout.on("data", (d) => {
        stdout += d.toString();
      });
      child.stderr.on("data", (d) => {
        stderr += d.toString();
      });
      child.on("error", reject);
      child.on("close", resolve);
    });

    assert.strictEqual(exitCode, 0);
    const childHome = stdout.trim();
    assert.notStrictEqual(childHome, realHome);
    assert.ok(childHome.startsWith("/var/tmp/scoutline-sandbox-home-"), `childHome: ${childHome}`);
    assert.ok(stderr.includes(childHome), `announced dir in stderr must match childHome: ${stderr}`);
  });

  it("refuses to run when SCOUTLINE_NO_TEST_GUARD is set", async () => {
    const { spawn } = await import("node:child_process");
    const scriptPath = fileURLToPath(new URL("../scripts/sandbox-run.mjs", import.meta.url));

    let stderr = "";
    const exitCode = await new Promise((resolve, reject) => {
      const child = spawn(
        process.execPath,
        [scriptPath, process.execPath, "-e", "console.log('should not run')"],
        {
          stdio: ["ignore", "pipe", "pipe"],
          env: { ...process.env, SCOUTLINE_NO_TEST_GUARD: "1" },
        },
      );
      child.stderr.on("data", (d) => {
        stderr += d.toString();
      });
      child.on("error", reject);
      child.on("close", resolve);
    });

    assert.notStrictEqual(exitCode, 0);
    assert.ok(stderr.includes("SCOUTLINE_NO_TEST_GUARD"), stderr);
  });

  it("does not refuse SCOUTLINE_NO_TEST_GUARD=0 (strict =1 contract)", async () => {
    const { spawn } = await import("node:child_process");
    const scriptPath = fileURLToPath(new URL("../scripts/sandbox-run.mjs", import.meta.url));

    let stdout = "";
    const exitCode = await new Promise((resolve, reject) => {
      const child = spawn(
        process.execPath,
        [scriptPath, process.execPath, "-e", "console.log('RAN')"],
        {
          stdio: ["ignore", "pipe", "pipe"],
          env: { ...process.env, SCOUTLINE_NO_TEST_GUARD: "0" },
        },
      );
      child.stdout.on("data", (d) => {
        stdout += d.toString();
      });
      child.on("error", reject);
      child.on("close", resolve);
    });

    assert.strictEqual(exitCode, 0);
    assert.ok(stdout.includes("RAN"), stdout);
  });

  it("carries NONE of the caller's six guard roots — each is a fresh sandbox dir", async () => {
    const { spawn } = await import("node:child_process");
    const scriptPath = fileURLToPath(new URL("../scripts/sandbox-run.mjs", import.meta.url));

    const callerRoots = {
      SCOUTLINE_CONFIG_DIR: "/var/tmp/pin-REAL-config",
      SCOUTLINE_ARTIFACTS_DIR: "/var/tmp/pin-REAL-artifacts",
      SCOUTLINE_CACHE_DIR: "/var/tmp/pin-REAL-cache",
      SCOUTLINE_WATCH_DIR: "/var/tmp/pin-REAL-watch",
      ZAI_MCP_CACHE_DIR: "/var/tmp/pin-REAL-zaimcp",
      ZAI_CACHE_DIR: "/var/tmp/pin-REAL-zai",
    };
    const probeKeys = {
      CONFIG: "SCOUTLINE_CONFIG_DIR",
      ARTIFACTS: "SCOUTLINE_ARTIFACTS_DIR",
      CACHE: "SCOUTLINE_CACHE_DIR",
      WATCH: "SCOUTLINE_WATCH_DIR",
      ZAIMCP: "ZAI_MCP_CACHE_DIR",
      ZAI: "ZAI_CACHE_DIR",
    };
    const probe = `console.log("PROBE:" + JSON.stringify({${Object.entries(probeKeys)
      .map(([short, name]) => `${short}: process.env.${name}`)
      .join(",")}}))`;

    let stdout = "";
    const exitCode = await new Promise((resolve, reject) => {
      const child = spawn(
        process.execPath,
        [scriptPath, process.execPath, "--input-type=commonjs", "-e", probe],
        {
          stdio: ["ignore", "pipe", "pipe"],
          env: { ...process.env, ...callerRoots },
        },
      );
      child.stdout.on("data", (d) => {
        stdout += d.toString();
      });
      child.on("error", reject);
      child.on("close", resolve);
    });

    assert.strictEqual(exitCode, 0);
    const childRoots = JSON.parse(stdout.match(/PROBE:(\{.*\})/)[1]);
    for (const [short, name] of Object.entries(probeKeys)) {
      assert.notStrictEqual(
        childRoots[short],
        callerRoots[name],
        `${name} must not be forwarded from the caller`,
      );
      assert.ok(
        childRoots[short].startsWith("/var/tmp/scoutline-sandbox-"),
        `${name} must be a fresh sandbox dir, got ${childRoots[short]}`,
      );
    }
  });

  it("relative-path writes land in the sandbox cwd, not the repo", async () => {
    const { spawn } = await import("node:child_process");
    const scriptPath = fileURLToPath(new URL("../scripts/sandbox-run.mjs", import.meta.url));

    // The wrapper removes the sandbox on close, so the child self-verifies the
    // marker landed in its cwd; the parent verifies the repo stayed clean.
    const probe =
      'const fs = require("node:fs");' +
      'fs.writeFileSync("./probe-marker", "x", "utf8");' +
      'console.log("PROBE:" + JSON.stringify({ cwd: process.cwd(), marker: fs.existsSync("./probe-marker") }))';

    let stdout = "";
    const exitCode = await new Promise((resolve, reject) => {
      const child = spawn(
        process.execPath,
        [scriptPath, process.execPath, "--input-type=commonjs", "-e", probe],
        {
          stdio: ["ignore", "pipe", "pipe"],
          env: { ...process.env },
        },
      );
      child.stdout.on("data", (d) => {
        stdout += d.toString();
      });
      child.on("error", reject);
      child.on("close", resolve);
    });

    assert.strictEqual(exitCode, 0);
    const result = JSON.parse(stdout.match(/PROBE:(\{.*\})/)[1]);
    assert.ok(result.marker, "child must see its own relative write");
    assert.ok(
      result.cwd.startsWith("/var/tmp/scoutline-sandbox-cwd-"),
      `child cwd must be the sandbox scratch, got ${result.cwd}`,
    );
    assert.ok(
      !existsSync(path.join(process.cwd(), "probe-marker")),
      "repo working tree must stay clean",
    );
  });

  it("wrapper-directed SIGTERM forwards to the child and still cleans the sandbox (#176)", async () => {
    const { spawn } = await import("node:child_process");
    const scriptPath = fileURLToPath(new URL("../scripts/sandbox-run.mjs", import.meta.url));

    // Pen lives OUTSIDE the sandbox: the wrapper deletes its scratch dirs
    // on cleanup, so markers the child leaves for this pin must not land there.
    const pen = await fs.mkdtemp(path.join(path.join("/var/tmp"), "scoutline-sigpin-pen-"));
    const readyMarker = path.join(pen, "child-ready");
    const sigMarker = path.join(pen, "child-got-sigterm");
    try {
      // Child announces readiness (SIGTERM handler installed), then idles.
      // On SIGTERM it leaves a marker and exits with a signal-specific code.
      const childScript =
        'const fs = require("node:fs");' +
        `fs.writeFileSync(${JSON.stringify(readyMarker)}, "1");` +
        'process.on("SIGTERM", () => {' +
        `fs.writeFileSync(${JSON.stringify(sigMarker)}, "1");` +
        'process.exit(7);});' +
        "setTimeout(() => process.exit(0), 5000);";

      let stderr = "";
      const wrapper = spawn(
        process.execPath,
        [scriptPath, process.execPath, "--input-type=commonjs", "-e", childScript],
        { stdio: ["ignore", "ignore", "pipe"], env: { ...process.env } },
      );
      wrapper.stderr.on("data", (d) => {
        stderr += d.toString();
      });
      const wrapperClosed = new Promise((resolve) => wrapper.on("close", resolve));

      for (let i = 0; i < 100 && !existsSync(readyMarker); i++) {
        await new Promise((r) => setTimeout(r, 50));
      }
      assert.ok(existsSync(readyMarker), "child never became ready");

      wrapper.kill("SIGTERM"); // directed at the WRAPPER, not the child
      await wrapperClosed;

      // Census-style: every sandbox dir the wrapper announced must be gone.
      const dirs = [
        ...stderr.matchAll(/(?:HOME|[A-Z_]+)=(\/var\/tmp\/scoutline-sandbox-\S+)/g),
      ].map((m) => m[1]);
      assert.ok(dirs.length >= 7, `expected 7 announced sandbox dirs: ${stderr}`);
      const leaked = dirs.filter((d) => existsSync(d));
      assert.deepEqual(leaked, [], `wrapper-directed SIGTERM leaked sandbox dirs: ${leaked}`);
      assert.ok(existsSync(sigMarker), "child must receive the forwarded SIGTERM");
    } finally {
      await fs.rm(pen, { recursive: true, force: true });
    }
  });
});
