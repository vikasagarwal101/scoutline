/**
 * Issue #358: Reject valued `init --unregister` before any registration mutation,
 * lazy refresh, reversal, or prompt.
 *
 * Verifies:
 *   - Both valued spellings (`--unregister=false` and `--unregister false`)
 *     and other nonempty malformed values (`true`, `yes`, `0`, `bogus`)
 *     produce a structured `VALIDATION_ERROR` (exit 1), including under
 *     `SCOUTLINE_STRICT_FLAGS=1`.
 *   - Repeated occurrences where last-value `parseArgs` would mask a malformed
 *     option (e.g. `--unregister=false --unregister`) also reject.
 *   - Registered synthetic roots (skill copy, rules/shared file with user
 *     edits, `agent-registration.json` stamp, `config.json` `agentRules`, and
 *     `.scoutline-bak` recovery backup) stay preserved byte-for-byte.
 *   - Validation fires in the dispatcher BEFORE `agentRegistrationCheck` (the
 *     lazy registration refresh boundary), reversal, and wizard prompts.
 *   - Bare `init --unregister`, empty-equals `init --unregister=` (global #263
 *     equals-form policy), and help precedence (`--help` / `-h`) are preserved.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { main, normalizeEqualsFormFlags } from "../dist/index.js";
import { createDefaultConfigStore } from "../dist/commands/init.js";
import { CLI_VERSION } from "../dist/lib/artifacts.js";
import {
  computeRuleTextHash,
  registerAgentTools,
} from "../dist/lib/agent-registration/deploy.js";
import { runProcess } from "./helpers/run-process.js";
import { useTempConfigDir } from "./helpers/config-dir-pin.js";

useTempConfigDir();

const STAMP_NAME = "agent-registration.json";

async function mkTemp(t, prefix) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });
  return dir;
}

async function listFilesRecursive(root) {
  const files = [];
  async function walk(dir) {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else {
        files.push(full);
      }
    }
  }
  await walk(root);
  return files.sort();
}

async function snapshotBytes(paths) {
  const out = new Map();
  for (const p of paths) {
    const [bytes, stat] = await Promise.all([fs.readFile(p), fs.stat(p)]);
    out.set(p, { bytes, ino: stat.ino, mtimeMs: stat.mtimeMs });
  }
  return out;
}

async function assertSnapshotByteIdentical(snapshot, label) {
  for (const [filePath, expected] of snapshot.entries()) {
    const [actualBytes, actualStat] = await Promise.all([fs.readFile(filePath), fs.stat(filePath)]);
    assert.deepEqual(
      actualBytes,
      expected.bytes,
      `${label}: ${filePath} must remain preserved byte-for-byte`,
    );
    assert.equal(
      actualStat.ino,
      expected.ino,
      `${label}: ${filePath} inode must stay unchanged (no rewrite)`,
    );
    assert.equal(
      actualStat.mtimeMs,
      expected.mtimeMs,
      `${label}: ${filePath} mtime must stay unchanged (no rewrite)`,
    );
  }
}

/**
 * Provision genuinely registered synthetic Codex + Claude roots, with a
 * post-registration edit on `.codex/AGENTS.md` so the `.scoutline-bak`
 * recovery backup holds the sole remaining copy of the original bytes.
 */
async function setupRegisteredFixture(t, { stampVersion = CLI_VERSION } = {}) {
  const home = await mkTemp(t, "scoutline-358-home-");
  const configRoot = await mkTemp(t, "scoutline-358-cfg-");

  const codexDir = path.join(home, ".codex");
  const claudeDir = path.join(home, ".claude");
  await fs.mkdir(codexDir, { recursive: true });
  await fs.mkdir(claudeDir, { recursive: true });

  const originalAgentsMd = "# my codex notes\nKeep original line.\n";
  const originalClaudeMd = "# my claude notes\nUse @rules/other.md.\n";
  const agentsPath = path.join(codexDir, "AGENTS.md");
  const claudePath = path.join(claudeDir, "CLAUDE.md");
  await fs.writeFile(agentsPath, originalAgentsMd);
  await fs.writeFile(claudePath, originalClaudeMd);

  await registerAgentTools({
    home,
    configRoot,
    tools: ["codex", "claude"],
    version: stampVersion,
  });

  // Simulate post-registration user edit to the shared Codex rules file so
  // AGENTS.md.scoutline-bak is the sole copy of originalAgentsMd.
  const registeredAgents = await fs.readFile(agentsPath, "utf8");
  await fs.writeFile(
    agentsPath,
    registeredAgents.replace("Keep original line.", "Post-registration edit."),
  );

  const configPath = path.join(configRoot, "config.json");
  await fs.writeFile(
    configPath,
    JSON.stringify({
      version: 1,
      providers: {},
      agentRules: { codex: true, claude: true },
    }),
  );

  // Rewrite stamp explicitly if a drifted version was requested (so the test
  // can verify lazy-refresh does not run before validation rejects).
  const stampPath = path.join(configRoot, STAMP_NAME);
  if (stampVersion !== CLI_VERSION) {
    await fs.writeFile(
      stampPath,
      JSON.stringify({
        version: stampVersion,
        tools: ["codex", "claude"],
        ruleTextHash: computeRuleTextHash(),
      }),
    );
  }

  const codexSkillFiles = await listFilesRecursive(path.join(codexDir, "skills", "scoutline"));
  const claudeSkillFiles = await listFilesRecursive(path.join(claudeDir, "skills", "scoutline"));
  const trackedFiles = [
    agentsPath,
    `${agentsPath}.scoutline-bak`,
    claudePath,
    `${claudePath}.scoutline-bak`,
    path.join(claudeDir, "rules", "scoutline.md"),
    ...codexSkillFiles,
    ...claudeSkillFiles,
    stampPath,
    configPath,
  ];
  const snapshot = await snapshotBytes(trackedFiles);

  return {
    home,
    configRoot,
    configPath,
    stampPath,
    agentsPath,
    agentsBakPath: `${agentsPath}.scoutline-bak`,
    claudeRulesPath: path.join(claudeDir, "rules", "scoutline.md"),
    codexSkillDir: path.join(codexDir, "skills", "scoutline"),
    claudeSkillDir: path.join(claudeDir, "skills", "scoutline"),
    originalAgentsMd,
    originalClaudeMd,
    snapshot,
  };
}

describe("#358 init --unregister valued-flag rejection (compiled CLI)", () => {
  const malformedCases = [
    ["equals false", ["--unregister=false"]],
    ["space false", ["--unregister", "false"]],
    ["equals true", ["--unregister=true"]],
    ["space true", ["--unregister", "true"]],
    ["equals dash-prefixed -1", ["--unregister=-1"]],
    ["equals dash-prefixed -false", ["--unregister=-false"]],
    ["equals attached help --help", ["--unregister=--help"]],
    ["equals attached help -h", ["--unregister=-h"]],
    ["equals yes", ["--unregister=yes"]],
    ["equals 0", ["--unregister=0"]],
    ["space bogus", ["--unregister", "bogus"]],
    ["repeated malformed then bare (equals)", ["--unregister=false", "--unregister"]],
    ["repeated dash-prefixed then bare (equals)", ["--unregister=-1", "--unregister"]],
    ["repeated attached help then bare (equals)", ["--unregister=--help", "--unregister"]],
    ["repeated malformed then bare (space)", ["--unregister", "false", "--unregister"]],
    ["repeated bare then malformed (equals)", ["--unregister", "--unregister=false"]],
    ["repeated bare then malformed (space)", ["--unregister", "--unregister", "false"]],
  ];

  for (const [label, flagArgs] of malformedCases) {
    it(`rejects ${label} and preserves skill, rules, stamp, config, and recovery backup byte-for-byte`, async (t) => {
      const fixture = await setupRegisteredFixture(t);
      const { stdout, stderr, code } = await runProcess(["init", ...flagArgs], {
        configDir: fixture.configRoot,
        env: { HOME: fixture.home },
      });

      assert.equal(code, 1, `${label} must exit 1`);
      assert.equal(stdout, "", `${label} must write nothing to stdout`);
      const err = JSON.parse(stderr);
      assert.equal(err.success, false);
      assert.equal(err.code, "VALIDATION_ERROR");
      assert.match(err.error, /--unregister/);
      assert.match(err.error, /boolean flag|takes no value/i);

      await assertSnapshotByteIdentical(fixture.snapshot, label);
    });
  }

  it("rejects both valued spellings and attached help under SCOUTLINE_STRICT_FLAGS=1 without mutating registered bytes", async (t) => {
    for (const flagArgs of [["--unregister=false"], ["--unregister", "false"], ["--unregister=--help"]]) {
      const fixture = await setupRegisteredFixture(t);
      const { stdout, stderr, code } = await runProcess(["init", ...flagArgs], {
        configDir: fixture.configRoot,
        env: {
          HOME: fixture.home,
          SCOUTLINE_STRICT_FLAGS: "1",
        },
      });

      assert.equal(code, 1);
      assert.equal(stdout, "");
      const err = JSON.parse(stderr);
      assert.equal(err.success, false);
      assert.equal(err.code, "VALIDATION_ERROR");
      assert.match(err.error, /--unregister/);

      await assertSnapshotByteIdentical(fixture.snapshot, `strict ${flagArgs.join(" ")}`);
    }
  });

  it("rejects before lazy registration refresh fires when stamp has drifted", async (t) => {
    for (const flagArgs of [
      ["--unregister=false"],
      ["--unregister", "false"],
      ["--unregister=-1"],
      ["--unregister=--help"],
      ["--unregister=-h"],
    ]) {
      const fixture = await setupRegisteredFixture(t, { stampVersion: "0.0.1" });
      const { stdout, stderr, code } = await runProcess(["init", ...flagArgs], {
        configDir: fixture.configRoot,
        env: { HOME: fixture.home },
      });

      assert.equal(code, 1);
      assert.equal(stdout, "");
      const err = JSON.parse(stderr);
      assert.equal(err.code, "VALIDATION_ERROR");
      assert.doesNotMatch(stderr, /refreshed/i);

      const stampAfter = JSON.parse(await fs.readFile(fixture.stampPath, "utf8"));
      assert.equal(
        stampAfter.version,
        "0.0.1",
        "drifted stamp must not be refreshed when valued --unregister rejects",
      );
      await assertSnapshotByteIdentical(fixture.snapshot, `drifted-stamp ${flagArgs.join(" ")}`);
    }
  });

  it("does not allow a detached --unregister=init value to masquerade as init or reach reversal", async (t) => {
    for (const argv of [
      ["--output-format", "--unregister=init", "--output-format", "json", "--unregister=false"],
      ["--output-format", "--unregister=init", "--output-format", "json", "--unregister"],
    ]) {
      const fixture = await setupRegisteredFixture(t);
      const { stdout, stderr, code } = await runProcess(argv, {
        configDir: fixture.configRoot,
        env: { HOME: fixture.home },
      });

      assert.equal(code, 1, `${argv.join(" ")} must exit 1`);
      assert.equal(stdout, "", `${argv.join(" ")} must not print agent registration removed`);
      const err = JSON.parse(stderr);
      assert.equal(err.code, "VALIDATION_ERROR");
      assert.match(err.error, /--output-format requires a value/);

      await assertSnapshotByteIdentical(fixture.snapshot, argv.join(" "));
    }

    const helpFixture = await setupRegisteredFixture(t);
    const helpRun = await runProcess(
      ["--output-format", "--unregister=init", "--output-format", "json"],
      {
        configDir: helpFixture.configRoot,
        env: { HOME: helpFixture.home },
      },
    );
    assert.equal(helpRun.code, 1);
    assert.equal(helpRun.stdout, "");
    assert.match(JSON.parse(helpRun.stderr).error, /--output-format requires a value/);
    assert.doesNotMatch(helpRun.stdout, /agent registration removed/);
    await assertSnapshotByteIdentical(helpFixture.snapshot, "detached init without command");

    const realInitFixture = await setupRegisteredFixture(t);
    const realInitRun = await runProcess(
      ["--output-format", "pretty", "--output-format", "json", "init", "--unregister"],
      {
        configDir: realInitFixture.configRoot,
        env: { HOME: realInitFixture.home },
      },
    );
    assert.equal(realInitRun.code, 0, `genuine init after global override must succeed (stderr=${realInitRun.stderr})`);
    assert.match(realInitRun.stdout, /agent registration removed/);
  });

  it("handles malformed global options alongside --unregister= without uncaught rejections or breaking top-level help", async (t) => {
    const errFixture = await setupRegisteredFixture(t);
    const errRun = await runProcess(
      ["init", "--output-format", "--unregister=--output-format", "--provider"],
      {
        configDir: errFixture.configRoot,
        env: { HOME: errFixture.home },
      },
    );
    assert.equal(errRun.code, 1);
    assert.equal(errRun.stdout, "");
    const err = JSON.parse(errRun.stderr);
    assert.equal(err.code, "VALIDATION_ERROR");
    assert.notEqual(err.code, "LOAD_ERROR");
    await assertSnapshotByteIdentical(errFixture.snapshot, "aligned extraction error boundary");

    const topHelpFixture = await setupRegisteredFixture(t);
    const topHelpRun = await runProcess(
      ["--help", "--unregister=--output-format", "--provider", "--output-format", "json"],
      {
        configDir: topHelpFixture.configRoot,
        env: { HOME: topHelpFixture.home },
      },
    );
    assert.equal(topHelpRun.code, 0, `top-level help must succeed (stderr=${topHelpRun.stderr})`);
    assert.equal(topHelpRun.stderr, "");
    assert.match(topHelpRun.stdout, /Usage:/);
    await assertSnapshotByteIdentical(topHelpFixture.snapshot, "top-level help with attached unregister");

    const searchHelpFixture = await setupRegisteredFixture(t);
    const searchHelpRun = await runProcess(
      ["search", "--unregister=--output-format", "--provider", "--output-format", "json", "--help"],
      {
        configDir: searchHelpFixture.configRoot,
        env: { HOME: searchHelpFixture.home },
      },
    );
    assert.equal(searchHelpRun.code, 0, `search help must succeed (stderr=${searchHelpRun.stderr})`);
    assert.equal(searchHelpRun.stderr, "");
    assert.match(searchHelpRun.stdout, /--count/);
    await assertSnapshotByteIdentical(searchHelpFixture.snapshot, "non-init command help with attached unregister");
  });

  it("preserves bare init --unregister reversal and empty-equals init --unregister= normalization", async (t) => {
    for (const flagArgs of [["--unregister"], ["--unregister="]]) {
      const fixture = await setupRegisteredFixture(t);
      const { stdout, stderr, code } = await runProcess(["init", ...flagArgs], {
        configDir: fixture.configRoot,
        env: { HOME: fixture.home },
      });

      assert.equal(code, 0, `${flagArgs.join(" ")} must exit 0 (stderr=${stderr})`);
      assert.match(stdout, /agent registration removed/);
      assert.equal(stderr, "");

      await assert.rejects(fs.stat(fixture.codexSkillDir), { code: "ENOENT" });
      await assert.rejects(fs.stat(fixture.claudeSkillDir), { code: "ENOENT" });
      await assert.rejects(fs.stat(fixture.claudeRulesPath), { code: "ENOENT" });
      await assert.rejects(fs.stat(fixture.stampPath), { code: "ENOENT" });
      await assert.rejects(fs.stat(fixture.agentsBakPath), { code: "ENOENT" });

      const agentsAfter = await fs.readFile(fixture.agentsPath, "utf8");
      assert.ok(agentsAfter.includes("Post-registration edit."));
      assert.ok(!agentsAfter.includes("scoutline:start"));

      const cfgAfter = JSON.parse(await fs.readFile(fixture.configPath, "utf8"));
      assert.equal(cfgAfter.agentRules, undefined);
    }
  });

  it("preserves help precedence for init --unregister --help, init --unregister -h, init --help --unregister, and init --unregister=false --help", async (t) => {
    for (const flagArgs of [
      ["--unregister", "--help"],
      ["--unregister", "-h"],
      ["--help", "--unregister"],
      ["--unregister=false", "--help"],
    ]) {
      const fixture = await setupRegisteredFixture(t);
      const { stdout, stderr, code } = await runProcess(["init", ...flagArgs], {
        configDir: fixture.configRoot,
        env: { HOME: fixture.home },
      });

      assert.equal(code, 0, `${flagArgs.join(" ")} must exit 0`);
      assert.equal(stderr, "");
      assert.match(stdout, /--unregister\s+Reverse agent registration/);
      assert.doesNotMatch(stdout, /agent registration removed/);

      await assertSnapshotByteIdentical(fixture.snapshot, `help ${flagArgs.join(" ")}`);
    }
  });
});

describe("#358 init --unregister dispatcher boundary (in-process main())", () => {
  it("rejects before agentRegistrationCheck, reversal, or wizard prompt", async (t) => {
    for (const argv of [
      ["init", "--unregister=false"],
      ["init", "--unregister", "false"],
      ["init", "--unregister=-1"],
      ["init", "--unregister=--help"],
      ["init", "--unregister=-h"],
      ["--provider=zai", "init", "--unregister=--help"],
      ["init", "--unregister=false", "--unregister"],
      ["init", "--unregister", "false", "--unregister"],
      ["init", "--unregister=-1", "--unregister"],
      ["init", "--unregister=--help", "--unregister"],
      ["--output-format", "--unregister=search", "--output-format", "json", "init", "--unregister=false"],
    ]) {
      const fixture = await setupRegisteredFixture(t, { stampVersion: "0.0.1" });
      const stdout = [];
      const stderr = [];
      let checkCalls = 0;
      let promptCalls = 0;
      let storeCalls = 0;

      const failPrompt = () => {
        promptCalls += 1;
        throw new Error("prompt must not run");
      };

      const baseStore = createDefaultConfigStore({ filePath: fixture.configPath });
      const code = await main(argv, {
        invocation: {
          stdoutIsTTY: false,
          stdinIsTTY: true,
          environmentOutputMode: "data",
          readStdin: async () => "",
          writeStdout: (v) => stdout.push(v),
          writeStderr: (v) => stderr.push(v),
          runQuietly: async (op) => op(),
          setExitCode: () => {},
        },
        env: {},
        loadScoutlineConfig: () => {
          throw new Error("Should not be called!");
        },
        agentRegistrationCheck: async () => {
          checkCalls += 1;
          return { refreshed: false };
        },
        agentRegistrationRoots: { home: fixture.home, configRoot: fixture.configRoot },
        initPrompts: {
          checkbox: failPrompt,
          select: failPrompt,
          confirm: failPrompt,
          password: failPrompt,
          input: failPrompt,
        },
        initConfigStore: {
          async inspect() {
            storeCalls += 1;
            return baseStore.inspect();
          },
          async write(config) {
            storeCalls += 1;
            return baseStore.write(config);
          },
        },
      });

      assert.equal(code, 1, `${argv.join(" ")} must exit 1`);
      assert.equal(stdout.join(""), "");
      assert.equal(checkCalls, 0, "agentRegistrationCheck must not fire before validation");
      assert.equal(promptCalls, 0, "wizard prompts must not fire");
      assert.equal(storeCalls, 0, "config store must not be touched");

      const err = JSON.parse(stderr.join(""));
      assert.equal(err.code, "VALIDATION_ERROR");
      assert.match(err.error, argv[0] === "--output-format" ? /--output-format requires a value/ : /--unregister/);

      await assertSnapshotByteIdentical(fixture.snapshot, `main() ${argv.join(" ")}`);
    }
  });

  it("honors requested --output-format when rejecting valued --unregister", async (t) => {
    const fixture = await setupRegisteredFixture(t);
    const stdout = [];
    const stderr = [];
    let checkCalls = 0;

    const code = await main(["--output-format", "pretty", "init", "--unregister=false"], {
      invocation: {
        stdoutIsTTY: false,
        stdinIsTTY: false,
        environmentOutputMode: "data",
        readStdin: async () => "",
        writeStdout: (v) => stdout.push(v),
        writeStderr: (v) => stderr.push(v),
        runQuietly: async (op) => op(),
        setExitCode: () => {},
      },
      env: {},
      agentRegistrationCheck: async () => {
        checkCalls += 1;
        return { refreshed: false };
      },
      agentRegistrationRoots: { home: fixture.home, configRoot: fixture.configRoot },
    });

    const rawStderr = stderr.join("");
    assert.equal(code, 1);
    assert.equal(checkCalls, 0);
    assert.match(rawStderr, /\n  "code": "VALIDATION_ERROR"/, "pretty mode emits 2-space indented JSON");
    const err = JSON.parse(rawStderr);
    assert.equal(err.code, "VALIDATION_ERROR");
    assert.match(err.error, /--unregister/);
  });

  it("preserves existing global equals-form normalization contract", () => {
    assert.deepStrictEqual(
      normalizeEqualsFormFlags(["init", "--unregister=false"]),
      ["init", "--unregister", "false"],
    );
    assert.deepStrictEqual(
      normalizeEqualsFormFlags(["init", "--unregister="]),
      ["init", "--unregister", ""],
    );
  });
});
