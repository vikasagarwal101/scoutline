/**
 * Issue #475: Non-interactive agent registration (`scoutline init --register <agents>`)
 * and headless setup documentation.
 *
 * Hermetic: every test runs against synthetic temp home/config roots with
 * scrubbed env and `useTempConfigDir()` — real homes and `~/.scoutline` are
 * never touched.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { main } from "../dist/index.js";
import { INIT_HELP, SUPPORTED_AGENT_TARGETS, createDefaultConfigStore } from "../dist/commands/init.js";
import { AGENT_TOOLS, RULE_TEXT } from "../dist/lib/agent-registration/registry.js";
import { readAgentRegistrationStamp, withAgentRegistrationLock } from "../dist/lib/agent-registration/deploy.js";
import { isTestIsolationViolation } from "../dist/lib/test-isolation.js";
import { inspectConfig, writeConfig } from "../dist/lib/config-store.js";
import { runProcess } from "./helpers/run-process.js";
import { useTempConfigDir } from "./helpers/config-dir-pin.js";

useTempConfigDir();

async function mkTemp(t, prefix) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });
  return dir;
}

function makeInvocation({ stdinIsTTY = false } = {}) {
  const stdout = [];
  const stderr = [];
  return {
    stdout,
    stderr,
    invocation: {
      stdoutIsTTY: false,
      stdinIsTTY,
      environmentOutputMode: "data",
      readStdin: async () => "",
      writeStdout: (v) => stdout.push(v),
      writeStderr: (v) => stderr.push(v),
      runQuietly: async (op) => op(),
      setExitCode: () => {},
    },
  };
}

describe("init --register non-interactive agent registration (#475)", () => {
  it("registers all supported owners from the registry without a TTY via built CLI", async (t) => {
    const home = await mkTemp(t, "scoutline-475-all-home-");
    const configRoot = path.join(home, ".scoutline");

    const targets = SUPPORTED_AGENT_TARGETS.join(",");
    assert.deepEqual(
      [...SUPPORTED_AGENT_TARGETS],
      ["claude", "opencode", "codex", "gemini", "qwen", "copilot"],
    );

    const res = await runProcess(["init", "--register", targets], {
      configDir: configRoot,
      env: {
        HOME: home,
        USERPROFILE: home,
        SCOUTLINE_CONFIG_DIR: configRoot,
      },
    });

    assert.equal(res.code, 0, `expected exit 0, stderr=${res.stderr}`);
    assert.match(res.stdout, /registered agent tools:/i);

    // Verify rules/pointers/skills for every supported owner
    const claudeRules = await fs.readFile(path.join(home, ".claude", "rules", "scoutline.md"), "utf8");
    assert.equal(claudeRules, RULE_TEXT);
    const claudeMd = await fs.readFile(path.join(home, ".claude", "CLAUDE.md"), "utf8");
    assert.match(claudeMd, /@rules\/scoutline\.md/);
    await fs.stat(path.join(home, ".claude", "skills", "scoutline", "SKILL.md"));
    await fs.stat(path.join(home, ".claude", "skills", "scoutline", "references", "setup.md"));

    const opencodeJson = JSON.parse(
      await fs.readFile(path.join(home, ".config", "opencode", "opencode.json"), "utf8"),
    );
    assert.ok(Array.isArray(opencodeJson.instructions));
    assert.ok(
      opencodeJson.instructions.some((entry) =>
        entry.endsWith(path.join("skills", "scoutline", "SKILL.md")),
      ),
    );

    const codexMd = await fs.readFile(path.join(home, ".codex", "AGENTS.md"), "utf8");
    assert.ok(codexMd.includes(RULE_TEXT));
    await fs.stat(path.join(home, ".codex", "skills", "scoutline", "SKILL.md"));

    const geminiMd = await fs.readFile(path.join(home, ".gemini", "GEMINI.md"), "utf8");
    assert.match(geminiMd, /@~\/\.gemini\/rules\/scoutline\.md/);
    await fs.stat(path.join(home, ".gemini", "config", "skills", "scoutline", "SKILL.md"));
    // #471 policy preserved: legacy antigravity dir is not created
    await assert.rejects(fs.stat(path.join(home, ".gemini", "antigravity", "skills")));

    const qwenMd = await fs.readFile(path.join(home, ".qwen", "QWEN.md"), "utf8");
    assert.ok(qwenMd.includes(RULE_TEXT));
    await fs.stat(path.join(home, ".qwen", "skills", "scoutline", "SKILL.md"));

    const copilotRules = await fs.readFile(
      path.join(home, ".copilot", "instructions", "scoutline.instructions.md"),
      "utf8",
    );
    assert.equal(copilotRules, RULE_TEXT);
    await fs.stat(path.join(home, ".copilot", "skills", "scoutline", "SKILL.md"));

    const stamp = await readAgentRegistrationStamp(configRoot);
    assert.ok(stamp);
    assert.deepEqual(stamp.tools, [...SUPPORTED_AGENT_TARGETS]);

    const cfg = await inspectConfig({ filePath: path.join(configRoot, "config.json") });
    assert.equal(cfg.status, "valid");
    for (const id of SUPPORTED_AGENT_TARGETS) {
      assert.equal(cfg.config.agentRules?.[id], true);
    }
  });

  it("preserves existing rules, judge settings/consent, providers, and unrelated agentRules across repeated invocations", async (t) => {
    const home = await mkTemp(t, "scoutline-475-preserve-home-");
    const configRoot = path.join(home, ".scoutline");
    const configPath = path.join(configRoot, "config.json");

    // Pre-seed user rules files
    await fs.mkdir(path.join(home, ".claude"), { recursive: true });
    await fs.mkdir(path.join(home, ".codex"), { recursive: true });
    const preClaudeMd = "# User Claude Rules\n@rules/custom.md\n";
    const preAgentsMd = "# User Codex Notes\nKeep this untouched.\n";
    await fs.writeFile(path.join(home, ".claude", "CLAUDE.md"), preClaudeMd);
    await fs.writeFile(path.join(home, ".codex", "AGENTS.md"), preAgentsMd);

    // Pre-seed config with judge settings/consent, providers, and unrelated agentRules
    await writeConfig(
      {
        version: 1,
        fallbackEnabled: false,
        journal: false,
        providers: {
          tavily: { apiKey: "tvly-test-key" },
        },
        judge: {
          route: "openrouter",
          openrouter: {
            model: "typesafe/jev-1.14",
            transmitConsent: true,
          },
          typesafe: {
            model: "jev-1.14.0",
            transmitConsent: false,
          },
        },
        agentRules: {
          opencode: false,
          qwen: true,
        },
      },
      { filePath: configPath },
    );

    // First invocation: --register=claude
    const io1 = makeInvocation({ stdinIsTTY: false });
    const exit1 = await main(["init", "--register=claude"], {
      invocation: io1.invocation,
      env: {},
      agentRegistrationRoots: { home, configRoot },
      agentRegistrationCheck: async () => ({ refreshed: false }),
    });
    assert.equal(exit1, 0, io1.stderr.join(""));

    // Second invocation (repeat + additional tool): --register claude --register codex
    const io2 = makeInvocation({ stdinIsTTY: false });
    const exit2 = await main(["init", "--register", "claude", "--register", "codex"], {
      invocation: io2.invocation,
      env: {},
      agentRegistrationRoots: { home, configRoot },
      agentRegistrationCheck: async () => ({ refreshed: false }),
    });
    assert.equal(exit2, 0, io2.stderr.join(""));

    // Verify user rules preserved and pointer not duplicated
    const claudeMd = await fs.readFile(path.join(home, ".claude", "CLAUDE.md"), "utf8");
    assert.ok(claudeMd.includes("# User Claude Rules"));
    assert.ok(claudeMd.includes("@rules/custom.md"));
    assert.equal(claudeMd.match(/@rules\/scoutline\.md/g)?.length, 1);

    const agentsMd = await fs.readFile(path.join(home, ".codex", "AGENTS.md"), "utf8");
    assert.ok(agentsMd.includes("# User Codex Notes"));
    assert.ok(agentsMd.includes("Keep this untouched."));

    // Verify config preserved
    const cfg = await inspectConfig({ filePath: configPath });
    assert.equal(cfg.status, "valid");
    assert.equal(cfg.config.fallbackEnabled, false);
    assert.equal(cfg.config.journal, false);
    assert.equal(cfg.config.providers.tavily?.apiKey, "tvly-test-key");
    assert.deepEqual(cfg.config.judge, {
      route: "openrouter",
      openrouter: { model: "typesafe/jev-1.14", transmitConsent: true },
      typesafe: { model: "jev-1.14.0", transmitConsent: false },
    });
    assert.deepEqual(cfg.config.agentRules, {
      opencode: false,
      qwen: true,
      claude: true,
      codex: true,
    });

    const stamp = await readAgentRegistrationStamp(configRoot);
    assert.deepEqual(stamp?.tools, ["claude", "codex"]);
  });

  it("rejects unknown, missing, detect-only, conflicting, and positional inputs before any side effects or lazy refresh", async (t) => {
    const invalidCases = [
      ["init", "--register"],
      ["init", "--register="],
      ["init", "--register", ""],
      ["init", "--register=--help"],
      ["init", "--register=-h"],
      ["init", "--register", "claude,"],
      ["init", "--register", ",claude"],
      ["init", "--register", "claude,,codex"],
      ["init", "--register", "unknown-agent"],
      ["init", "--register", "cursor"],
      ["init", "--register", "claude", "codex"],
      ["init", "--register", "claude", "--unregister"],
    ];

    for (const argv of invalidCases) {
      const home = await mkTemp(t, "scoutline-475-invalid-home-");
      const configRoot = path.join(home, ".scoutline");
      let refreshCalled = false;
      const io = makeInvocation({ stdinIsTTY: false });

      const exit = await main(argv, {
        invocation: io.invocation,
        env: {},
        agentRegistrationRoots: { home, configRoot },
        agentRegistrationCheck: async () => {
          refreshCalled = true;
          return { refreshed: false };
        },
      });

      assert.equal(exit, 1, `expected exit 1 for ${JSON.stringify(argv)}`);
      assert.equal(refreshCalled, false, `lazy refresh must not run for ${JSON.stringify(argv)}`);
      assert.deepEqual(io.stdout, [], `stdout must be empty for ${JSON.stringify(argv)}`);
      assert.match(io.stderr.join(""), /VALIDATION_ERROR/, `expected VALIDATION_ERROR for ${JSON.stringify(argv)}`);
      const entries = await fs.readdir(home);
      assert.deepEqual(entries, [], `home must remain untouched for ${JSON.stringify(argv)}`);
    }
  });

  it("refuses before side effects when config.json is corrupt", async (t) => {
    const home = await mkTemp(t, "scoutline-475-corrupt-home-");
    const configRoot = path.join(home, ".scoutline");
    const configPath = path.join(configRoot, "config.json");
    await fs.mkdir(configRoot, { recursive: true });
    await fs.writeFile(configPath, "{not valid json");

    let refreshCalled = false;
    const io = makeInvocation({ stdinIsTTY: false });
    const exit = await main(["init", "--register", "claude"], {
      invocation: io.invocation,
      env: {},
      agentRegistrationRoots: { home, configRoot },
      agentRegistrationCheck: async () => {
        refreshCalled = true;
        return { refreshed: false };
      },
    });

    assert.equal(exit, 1);
    assert.equal(refreshCalled, false, "lazy refresh must not run when config.json is corrupt");
    assert.match(io.stderr.join(""), /corrupt/i);
    assert.equal(await fs.readFile(configPath, "utf8"), "{not valid json");
    await assert.rejects(fs.stat(path.join(home, ".claude")));
  });

  it("preserves help precedence and bare init non-TTY refuse + TTY wizard control", async (t) => {
    const home = await mkTemp(t, "scoutline-475-ctrl-home-");
    const configRoot = path.join(home, ".scoutline");

    // 1. Help precedence: init --register claude --help prints INIT_HELP and does not register
    const helpIo = makeInvocation({ stdinIsTTY: false });
    const helpExit = await main(["init", "--register", "claude", "--help"], {
      invocation: helpIo.invocation,
      env: {},
      agentRegistrationRoots: { home, configRoot },
      agentRegistrationCheck: async () => ({ refreshed: false }),
    });
    assert.equal(helpExit, 0);
    assert.ok(helpIo.stdout.join("").includes("--register <agents>"));
    await assert.rejects(fs.stat(path.join(home, ".claude")));

    // 2. Bare init without TTY still refuses
    const nonTtyIo = makeInvocation({ stdinIsTTY: false });
    const nonTtyExit = await main(["init"], {
      invocation: nonTtyIo.invocation,
      env: {},
      agentRegistrationRoots: { home, configRoot },
      agentRegistrationCheck: async () => ({ refreshed: false }),
    });
    assert.equal(nonTtyExit, 1);
    assert.match(nonTtyIo.stderr.join(""), /requires an interactive terminal/);

    // 3. Interactive control: TTY init still reaches the wizard prompts
    let promptCount = 0;
    const ttyIo = makeInvocation({ stdinIsTTY: true });
    const ttyExit = await main(["init"], {
      invocation: ttyIo.invocation,
      env: {},
      agentRegistrationRoots: { home, configRoot },
      agentRegistrationCheck: async () => ({ refreshed: false }),
      initPrompts: {
        async checkbox() {
          promptCount += 1;
          throw new Error("cancelled");
        },
        async confirm() {
          promptCount += 1;
          throw new Error("cancelled");
        },
        async select() {
          promptCount += 1;
          throw new Error("cancelled");
        },
        async password() {
          promptCount += 1;
          throw new Error("cancelled");
        },
        async input() {
          promptCount += 1;
          throw new Error("cancelled");
        },
      },
    });
    assert.equal(ttyExit, 1);
    assert.ok(promptCount >= 1, "TTY init must enter the interactive prompt wizard");
  });

  it("serializes concurrent init --register calls and competing config writers without lost updates", async (t) => {
    const home = await mkTemp(t, "scoutline-475-conc-home-");
    const configRoot = path.join(home, ".scoutline");
    const configPath = path.join(configRoot, "config.json");

    await writeConfig(
      {
        version: 1,
        fallbackEnabled: true,
        providers: {},
        judge: {
          route: "openrouter",
          openrouter: { model: "typesafe/jev-1.14", transmitConsent: true },
        },
        agentRules: { gemini: false },
      },
      { filePath: configPath },
    );

    const env = { HOME: home, USERPROFILE: home, SCOUTLINE_CONFIG_DIR: configRoot };
    const [resClaude, resCodex, resConfig] = await Promise.all([
      runProcess(["init", "--register", "claude"], { configDir: configRoot, env }),
      runProcess(["init", "--register", "codex"], { configDir: configRoot, env }),
      runProcess(["config", "set", "journal", "false"], { configDir: configRoot, env }),
    ]);

    assert.equal(resClaude.code, 0, `claude stderr=${resClaude.stderr}`);
    assert.equal(resCodex.code, 0, `codex stderr=${resCodex.stderr}`);
    assert.equal(resConfig.code, 0, `config set stderr=${resConfig.stderr}`);

    await fs.stat(path.join(home, ".claude", "skills", "scoutline", "SKILL.md"));
    await fs.stat(path.join(home, ".codex", "skills", "scoutline", "SKILL.md"));

    const stamp = await readAgentRegistrationStamp(configRoot);
    assert.ok(stamp);
    assert.deepEqual([...stamp.tools].sort(), ["claude", "codex"]);

    const cfg = await inspectConfig({ filePath: configPath });
    assert.equal(cfg.status, "valid");
    assert.equal(cfg.config.journal, false);
    assert.equal(cfg.config.judge?.openrouter?.transmitConsent, true);
    assert.deepEqual(cfg.config.agentRules, {
      gemini: false,
      claude: true,
      codex: true,
    });
  });

  it("rolls back only the newly added agentRules key if deployment fails, without touching existing user files", async (t) => {
    const home = await mkTemp(t, "scoutline-475-rollback-home-");
    const configRoot = path.join(home, ".scoutline");
    const configPath = path.join(configRoot, "config.json");

    await writeConfig(
      {
        version: 1,
        fallbackEnabled: true,
        providers: {},
        agentRules: { gemini: false },
      },
      { filePath: configPath },
    );
    // Block ~/.claude/rules creation with a regular file at ~/.claude
    await fs.writeFile(path.join(home, ".claude"), "user-file");

    const io = makeInvocation({ stdinIsTTY: false });
    const exit = await main(["init", "--register", "claude"], {
      invocation: io.invocation,
      env: {},
      agentRegistrationRoots: { home, configRoot },
      agentRegistrationCheck: async () => ({ refreshed: false }),
    });

    assert.notEqual(exit, 0);
    assert.equal(await fs.readFile(path.join(home, ".claude"), "utf8"), "user-file");
    const cfg = await inspectConfig({ filePath: configPath });
    assert.equal(cfg.status, "valid");
    assert.deepEqual(cfg.config.agentRules, { gemini: false });
  });

  it("holds agent-registration lock across register merge+deploy+rollback so unregister cannot split-brain state", async (t) => {
    const home = await mkTemp(t, "scoutline-475-order-home-");
    const configRoot = path.join(home, ".scoutline");
    const configPath = path.join(configRoot, "config.json");

    await writeConfig(
      {
        version: 1,
        fallbackEnabled: true,
        providers: {},
        judge: {
          route: "openrouter",
          openrouter: { model: "typesafe/jev-1.14", transmitConsent: true },
        },
        agentRules: { gemini: false },
      },
      { filePath: configPath },
    );

    // Barrier inside mergeAgentRules: forces register to yield after config merge
    // while holding agent-registration lock; unregister must wait until register
    // finishes deploy before it can run.
    let releaseAfterMerge;
    let enteredMerge;
    const enteredPromise = new Promise((resolve) => {
      enteredMerge = resolve;
    });
    const baseStore = createDefaultConfigStore({ filePath: configPath });
    const barrierStore = {
      ...baseStore,
      async mergeAgentRules(tools, opts) {
        const prev = await baseStore.mergeAgentRules(tools, opts);
        enteredMerge();
        await new Promise((resolve) => {
          releaseAfterMerge = resolve;
        });
        return prev;
      },
    };

    const ioReg = makeInvocation({ stdinIsTTY: false });
    const regPromise = main(["init", "--register", "codex"], {
      invocation: ioReg.invocation,
      env: {},
      agentRegistrationRoots: { home, configRoot },
      initConfigStore: barrierStore,
      agentRegistrationCheck: async () => ({ refreshed: false }),
    });

    await enteredPromise;
    let unregCompleted = false;
    let markUnregStarted;
    const unregStartedPromise = new Promise((resolve) => {
      markUnregStarted = resolve;
    });
    const ioUnreg = makeInvocation({ stdinIsTTY: false });
    const unregPromise = main(["init", "--unregister"], {
      invocation: ioUnreg.invocation,
      env: {},
      agentRegistrationRoots: { home, configRoot },
      agentRegistrationCheck: async () => {
        markUnregStarted();
        return { refreshed: false };
      },
    }).then((code) => {
      unregCompleted = true;
      return code;
    });
    await unregStartedPromise;
    await Promise.resolve();
    assert.equal(unregCompleted, false, "unregister must block while register holds agent-registration lock");
    releaseAfterMerge();

    const [regExit, unregExit] = await Promise.all([regPromise, unregPromise]);
    assert.equal(regExit, 0, ioReg.stderr.join(""));
    assert.equal(unregExit, 0, ioUnreg.stderr.join(""));

    // Since register acquired the lock first, unregister ran strictly after register
    // completed deploy — neither skill, stamp, nor agentRules may remain split-brain.
    await assert.rejects(fs.stat(path.join(home, ".codex", "skills", "scoutline", "SKILL.md")));
    assert.equal(await readAgentRegistrationStamp(configRoot), undefined);
    const cfg = await inspectConfig({ filePath: configPath });
    assert.equal(cfg.status, "valid");
    assert.equal(cfg.config.agentRules, undefined);
    assert.equal(cfg.config.judge?.openrouter?.transmitConsent, true);
  });

  it("serializes production init --unregister config clear with competing config writers and preserves injected store doubles", async (t) => {
    const home = await mkTemp(t, "scoutline-475-unreg-conc-home-");
    const configRoot = path.join(home, ".scoutline");
    const configPath = path.join(configRoot, "config.json");

    await writeConfig(
      {
        version: 1,
        fallbackEnabled: true,
        journal: true,
        providers: {},
        agentRules: { codex: true },
      },
      { filePath: configPath },
    );
    await fs.mkdir(path.join(home, ".codex"), { recursive: true });

    const env = { HOME: home, USERPROFILE: home, SCOUTLINE_CONFIG_DIR: configRoot };
    const [resUnreg, resConfig] = await Promise.all([
      runProcess(["init", "--unregister"], { configDir: configRoot, env }),
      runProcess(["config", "set", "journal", "false"], { configDir: configRoot, env }),
    ]);

    assert.equal(resUnreg.code, 0, resUnreg.stderr);
    assert.equal(resConfig.code, 0, resConfig.stderr);

    const cfg = await inspectConfig({ filePath: configPath });
    assert.equal(cfg.status, "valid");
    assert.equal(cfg.config.agentRules, undefined);
    assert.equal(cfg.config.journal, false);

    // Also verify injected minimal { inspect, write } store (no clearAgentRules) still works
    let customWrites = 0;
    let stored = {
      version: 1,
      fallbackEnabled: true,
      providers: {},
      agentRules: { claude: true },
    };
    const ioCustom = makeInvocation({ stdinIsTTY: false });
    const customExit = await main(["init", "--unregister"], {
      invocation: ioCustom.invocation,
      env: {},
      agentRegistrationRoots: { home, configRoot },
      agentRegistrationCheck: async () => ({ refreshed: false }),
      initConfigStore: {
        async inspect() {
          return { status: "valid", config: stored, filePath: configPath, warnings: [] };
        },
        async write(next) {
          customWrites += 1;
          stored = next;
        },
      },
    });
    assert.equal(customExit, 0, ioCustom.stderr.join(""));
    assert.equal(customWrites, 1);
    assert.equal(stored.agentRules, undefined);
  });

  it("shares agent-registration lock even when configRoot is absent at first-run unregister, while minting nothing on empty unregister", async (t) => {
    // 1. Truly empty non-overlapping unregister with absent configRoot + legacy owned file
    const emptyHome = await mkTemp(t, "scoutline-475-empty-unreg-home-");
    const emptyConfigRoot = path.join(emptyHome, ".scoutline");
    await fs.mkdir(path.join(emptyHome, ".claude", "rules"), { recursive: true });
    await fs.writeFile(path.join(emptyHome, ".claude", "rules", "scoutline.md"), RULE_TEXT);

    const ioEmpty = makeInvocation({ stdinIsTTY: false });
    const emptyExit = await main(["init", "--unregister"], {
      invocation: ioEmpty.invocation,
      env: {},
      agentRegistrationRoots: { home: emptyHome, configRoot: emptyConfigRoot },
      agentRegistrationCheck: async () => ({ refreshed: false }),
    });
    assert.equal(emptyExit, 0, ioEmpty.stderr.join(""));
    await assert.rejects(fs.stat(path.join(emptyHome, ".claude", "rules", "scoutline.md")));
    await assert.rejects(fs.stat(emptyConfigRoot), "empty unregister must not mint configRoot");

    // 2. Absent configRoot + barrier right before clearAgentRules + overlapping register
    const home = await mkTemp(t, "scoutline-475-absent-root-home-");
    const configRoot = path.join(home, ".scoutline");
    const configPath = path.join(configRoot, "config.json");

    let enteredClear;
    const enteredClearPromise = new Promise((resolve) => {
      enteredClear = resolve;
    });
    let releaseClear;
    const baseStore = createDefaultConfigStore({ filePath: configPath });
    const barrierUnregStore = {
      ...baseStore,
      async clearAgentRules(opts) {
        enteredClear();
        await new Promise((resolve) => {
          releaseClear = resolve;
        });
        return baseStore.clearAgentRules(opts);
      },
    };

    const ioUnreg = makeInvocation({ stdinIsTTY: false });
    const unregPromise = main(["init", "--unregister"], {
      invocation: ioUnreg.invocation,
      env: {},
      agentRegistrationRoots: { home, configRoot },
      initConfigStore: barrierUnregStore,
      agentRegistrationCheck: async () => ({ refreshed: false }),
    });

    await enteredClearPromise;
    let regCompleted = false;
    let regStarted;
    const regStartedPromise = new Promise((resolve) => {
      regStarted = resolve;
    });
    const ioReg = makeInvocation({ stdinIsTTY: false });
    const regPromise = main(["init", "--register", "codex"], {
      invocation: ioReg.invocation,
      env: {},
      agentRegistrationRoots: { home, configRoot },
      agentRegistrationCheck: async () => {
        regStarted();
        return { refreshed: false };
      },
    }).then((code) => {
      regCompleted = true;
      return code;
    });

    await regStartedPromise;
    await Promise.resolve();
    assert.equal(regCompleted, false, "register must block while first-run unregister holds lock");
    releaseClear();

    const [unregExit, regExit] = await Promise.all([unregPromise, regPromise]);
    assert.equal(unregExit, 0, ioUnreg.stderr.join(""));
    assert.equal(regExit, 0, ioReg.stderr.join(""));

    await fs.stat(path.join(home, ".codex", "skills", "scoutline", "SKILL.md"));
    const stamp = await readAgentRegistrationStamp(configRoot);
    assert.deepEqual(stamp?.tools, ["codex"]);
    const cfg = await inspectConfig({ filePath: configPath });
    assert.equal(cfg.status, "valid");
    assert.deepEqual(cfg.config.agentRules, { codex: true });
  });

  it("serializes across distinct TMPDIR/TMP/TEMP roots and symlinked configRoot aliases, while rejecting unsafe physical writes", async (t) => {
    // 1. Distinct TMPDIR/TMP/TEMP between main() unregister and compiled CLI register
    const sharedHome = await mkTemp(t, "scoutline-475-distinct-tmp-home-");
    const tmpA = await mkTemp(t, "scoutline-475-tmp-a-");
    const tmpB = await mkTemp(t, "scoutline-475-tmp-b-");
    const configRoot = path.join(sharedHome, ".scoutline");
    const configPath = path.join(configRoot, "config.json");

    // Authorize sharedHome (the synthetic lock parent) via SCOUTLINE_CACHE_DIR
    const prevCacheDir = process.env.SCOUTLINE_CACHE_DIR;
    const prevTmpdir = process.env.TMPDIR;
    process.env.SCOUTLINE_CACHE_DIR = sharedHome;
    process.env.TMPDIR = tmpA;
    t.after(() => {
      if (prevCacheDir === undefined) delete process.env.SCOUTLINE_CACHE_DIR;
      else process.env.SCOUTLINE_CACHE_DIR = prevCacheDir;
      if (prevTmpdir === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = prevTmpdir;
    });

    let enteredClear;
    const enteredClearPromise = new Promise((resolve) => {
      enteredClear = resolve;
    });
    let releaseClear;
    const baseStore = createDefaultConfigStore({ filePath: configPath });
    const barrierStore = {
      ...baseStore,
      async clearAgentRules(opts) {
        enteredClear();
        await new Promise((resolve) => {
          releaseClear = resolve;
        });
        return baseStore.clearAgentRules(opts);
      },
    };

    const ioUnreg = makeInvocation({ stdinIsTTY: false });
    const unregPromise = main(["init", "--unregister"], {
      invocation: ioUnreg.invocation,
      env: {},
      agentRegistrationRoots: { home: sharedHome, configRoot },
      initConfigStore: barrierStore,
      agentRegistrationCheck: async () => ({ refreshed: false }),
    });

    await enteredClearPromise;
    let regDone = false;
    const binUrl = new URL("../bin/scoutline.js", import.meta.url).href;
    const childScript = [
      `process.stdout.write("READY\\n");`,
      `process.argv = [process.execPath, "scoutline", "init", "--register", "codex"];`,
      `await import(${JSON.stringify(binUrl)});`,
    ].join(" ");
    const child = spawn(process.execPath, ["--input-type=module", "-e", childScript], {
      env: {
        ...process.env,
        HOME: sharedHome,
        USERPROFILE: sharedHome,
        SCOUTLINE_CONFIG_DIR: configRoot,
        SCOUTLINE_CACHE_DIR: sharedHome,
        TMPDIR: tmpB,
        TMP: tmpB,
        TEMP: tmpB,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let childStdout = "";
    let childStderr = "";
    let markChildReady;
    let failChildReady;
    const childReadyPromise = new Promise((resolve, reject) => {
      markChildReady = resolve;
      failChildReady = reject;
    });
    const childTimer = setTimeout(() => {
      child.kill("SIGKILL");
      failChildReady(new Error(`child timed out waiting for READY (stderr=${childStderr})`));
    }, 15000);
    t.after(() => {
      clearTimeout(childTimer);
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
      }
    });
    child.stdout.on("data", (chunk) => {
      childStdout += chunk.toString();
      if (childStdout.includes("READY\n")) markChildReady();
    });
    child.stderr.on("data", (chunk) => {
      childStderr += chunk.toString();
    });
    const regProcPromise = new Promise((resolve, reject) => {
      child.on("error", (err) => {
        clearTimeout(childTimer);
        failChildReady(err);
        reject(err);
      });
      child.on("close", (code) => {
        clearTimeout(childTimer);
        regDone = true;
        if (!childStdout.includes("READY\n")) {
          failChildReady(new Error(`child exited (${code}) before READY (stderr=${childStderr})`));
        }
        resolve({ code, stdout: childStdout, stderr: childStderr });
      });
    });

    await childReadyPromise;
    await Promise.resolve();
    assert.equal(regDone, false, "child process with distinct TMPDIR must block on canonical lock");
    releaseClear();

    const [unregExit, regRes] = await Promise.all([unregPromise, regProcPromise]);
    assert.equal(unregExit, 0, ioUnreg.stderr.join(""));
    assert.equal(regRes.code, 0, regRes.stderr);

    await fs.stat(path.join(sharedHome, ".codex", "skills", "scoutline", "SKILL.md"));
    const stamp = await readAgentRegistrationStamp(configRoot);
    assert.deepEqual(stamp?.tools, ["codex"]);
    const cfg = await inspectConfig({ filePath: configPath });
    assert.equal(cfg.status, "valid");
    assert.deepEqual(cfg.config.agentRules, { codex: true });

    // 2. Same canonical config via symlinked alias serializes cleanly
    const aliasParent = await mkTemp(t, "scoutline-475-alias-");
    const aliasHome = path.join(aliasParent, "home-link");
    await fs.symlink(sharedHome, aliasHome);
    const aliasConfigRoot = path.join(aliasHome, ".scoutline", "..", ".scoutline");
    const ioAliasReg = makeInvocation({ stdinIsTTY: false });
    const aliasExit = await main(["init", "--register", "claude"], {
      invocation: ioAliasReg.invocation,
      env: {},
      agentRegistrationRoots: { home: aliasHome, configRoot: aliasConfigRoot },
      agentRegistrationCheck: async () => ({ refreshed: false }),
    });
    assert.equal(aliasExit, 0, ioAliasReg.stderr.join(""));
    const cfgAfterAlias = await inspectConfig({ filePath: configPath });
    assert.equal(cfgAfterAlias.status, "valid");
    assert.deepEqual(cfgAfterAlias.config.agentRules, { codex: true, claude: true });

    // 3. Unintended physical path outside all isolation roots is still rejected
    await assert.rejects(
      withAgentRegistrationLock(path.join(os.homedir(), ".scoutline-unintended-475"), async () => {}),
      (err) => isTestIsolationViolation(err),
    );
  });

  it("keeps one immutable immediate-parent lock across missing nested parents and waiter-to-new-operation handoff", async (t) => {
    const nestedHome = await mkTemp(t, "scoutline-475-nested-parent-home-");
    const nestedConfigRoot = path.join(nestedHome, ".config", "scoutline");
    const nestedConfigPath = path.join(nestedConfigRoot, "config.json");

    let enteredInitialLock;
    const enteredInitialLockPromise = new Promise((resolve) => {
      enteredInitialLock = resolve;
    });
    let releaseInitialLock;
    t.after(() => {
      releaseInitialLock?.();
    });
    const initialLockPromise = withAgentRegistrationLock(nestedConfigRoot, async () => {
      enteredInitialLock();
      await new Promise((resolve) => {
        releaseInitialLock = resolve;
      });
    });

    await enteredInitialLockPromise;
    // Parent exists solely for the lock; configRoot and config.json are not minted.
    await fs.stat(path.dirname(nestedConfigRoot));
    await assert.rejects(fs.stat(nestedConfigRoot));

    let unregReachedPreLock;
    const unregReachedPreLockPromise = new Promise((resolve) => {
      unregReachedPreLock = resolve;
    });
    let unregEnteredClear = false;
    let markEnteredClear;
    const enteredClearPromise = new Promise((resolve) => {
      markEnteredClear = resolve;
    });
    let releaseClear;
    t.after(() => {
      releaseClear?.();
    });
    const baseStore = createDefaultConfigStore({ filePath: nestedConfigPath });
    const barrierUnregStore = {
      ...baseStore,
      async clearAgentRules(opts) {
        unregEnteredClear = true;
        markEnteredClear();
        await new Promise((resolve) => {
          releaseClear = resolve;
        });
        return baseStore.clearAgentRules(opts);
      },
    };

    const ioUnreg = makeInvocation({ stdinIsTTY: false });
    const unregPromise = main(["init", "--unregister"], {
      invocation: ioUnreg.invocation,
      env: {},
      agentRegistrationRoots: { home: nestedHome, configRoot: nestedConfigRoot },
      initConfigStore: barrierUnregStore,
      agentRegistrationCheck: async () => {
        unregReachedPreLock();
        return { refreshed: false };
      },
    });

    await unregReachedPreLockPromise;
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(unregEnteredClear, false, "unregister waiter must block on initial canonical lock");
    releaseInitialLock();
    await initialLockPromise;

    await enteredClearPromise;
    let regReachedPreLock;
    const regReachedPreLockPromise = new Promise((resolve) => {
      regReachedPreLock = resolve;
    });
    let regEnteredCriticalSection = false;
    let markRegEnteredCriticalSection;
    const regEnteredCriticalSectionPromise = new Promise((resolve) => {
      markRegEnteredCriticalSection = resolve;
    });
    const regStore = {
      ...baseStore,
      async mergeAgentRules(updates, opts) {
        regEnteredCriticalSection = true;
        markRegEnteredCriticalSection();
        return baseStore.mergeAgentRules(updates, opts);
      },
    };
    const ioReg = makeInvocation({ stdinIsTTY: false });
    const regPromise = main(["init", "--register", "codex"], {
      invocation: ioReg.invocation,
      env: {},
      agentRegistrationRoots: { home: nestedHome, configRoot: nestedConfigRoot },
      initConfigStore: regStore,
      agentRegistrationCheck: async () => {
        regReachedPreLock();
        return { refreshed: false };
      },
    });

    await regReachedPreLockPromise;
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(
      regEnteredCriticalSection,
      false,
      "register must not enter its critical section while the former waiter holds the canonical lock",
    );
    releaseClear();

    await regEnteredCriticalSectionPromise;
    const [unregExit, regExit] = await Promise.all([unregPromise, regPromise]);
    assert.equal(unregExit, 0, ioUnreg.stderr.join(""));
    assert.equal(regExit, 0, ioReg.stderr.join(""));

    await fs.stat(path.join(nestedHome, ".codex", "skills", "scoutline", "SKILL.md"));
    const stamp = await readAgentRegistrationStamp(nestedConfigRoot);
    assert.deepEqual(stamp?.tools, ["codex"]);
    const cfg = await inspectConfig({ filePath: nestedConfigPath });
    assert.equal(cfg.status, "valid");
    assert.deepEqual(cfg.config.agentRules, { codex: true });
  });

  it("documents --register and headless setup in help, setup.md, README, configuration.md, and CHANGELOG", async () => {
    assert.match(INIT_HELP, /--register <agents>/);

    const setupMd = await fs.readFile(
      new URL("../skills/scoutline/references/setup.md", import.meta.url),
      "utf8",
    );
    assert.match(setupMd, /scoutline init --register/);
    assert.match(setupMd, /judge\.openrouter\.transmitConsent true/);

    const readme = await fs.readFile(new URL("../README.md", import.meta.url), "utf8");
    assert.match(readme, /scoutline init --register/);

    const configDoc = await fs.readFile(
      new URL("../../../docs/configuration.md", import.meta.url),
      "utf8",
    );
    assert.match(configDoc, /scoutline init --register/);

    const changelog = await fs.readFile(new URL("../../../CHANGELOG.md", import.meta.url), "utf8");
    // Newest NON-EMPTY section: [Unreleased] pre-release; the new version
    // heading after a release (its successor [Unreleased] stub is blank).
    const newest = changelog
      .split(/^## \[/m)
      .slice(1)
      .find((section) => section.slice(section.indexOf("\n") + 1).trim().length > 0) ?? "";
    assert.match(newest, /--register/);
    assert.match(newest, /#475/);
  });
});
