/**
 * Issue #471 — explicit Antigravity delivery through the stable `gemini` ID.
 *
 * These are filesystem/CLI compatibility controls for the existing delivery
 * contract. They use the real built CLI with disposable HOME/config roots;
 * neither Gemini CLI nor Antigravity is launched.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { CLI_VERSION } from "../dist/lib/artifacts.js";
import {
  computeRuleTextHash,
  readAgentRegistrationStamp,
} from "../dist/lib/agent-registration/deploy.js";
import { RULE_TEXT } from "../dist/lib/agent-registration/registry.js";
import { resolveSkillSourceDir } from "../dist/lib/skill-source.js";
import { inspectConfig } from "../dist/lib/config-store.js";
import { runProcess } from "./helpers/run-process.js";

const SKILL_DEST = [".gemini", "config", "skills", "scoutline"];
const STAMP_NAME = "agent-registration.json";

async function mkHome(t) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "scoutline-471-home-"));
  t.after(async () => fs.rm(home, { recursive: true, force: true }));
  return home;
}

function configRoot(home) {
  return path.join(home, ".scoutline");
}

function skillDest(home) {
  return path.join(home, ...SKILL_DEST);
}

function runCli(home, args) {
  const root = configRoot(home);
  return runProcess(args, {
    configDir: root,
    env: {
      HOME: home,
      USERPROFILE: home,
      SCOUTLINE_CONFIG_DIR: root,
      SCOUTLINE_CACHE_DIR: path.join(home, "cache"),
      SCOUTLINE_ARTIFACTS_DIR: path.join(home, "artifacts"),
    },
  });
}

async function assertAbsent(target) {
  await assert.rejects(fs.lstat(target), { code: "ENOENT" }, `${target} must not exist`);
}

async function realCopyFiles(root) {
  const files = new Map();
  async function visit(dir, relative = "") {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const rel = relative === "" ? entry.name : path.join(relative, entry.name);
      const full = path.join(dir, entry.name);
      assert.equal(entry.isSymbolicLink(), false, `${rel} must be a real copy, not a symlink`);
      if (entry.isDirectory()) await visit(full, rel);
      else files.set(rel, await fs.readFile(full));
    }
  }
  await visit(root);
  return files;
}

async function assertSkillMatchesPackage(home) {
  const expected = await realCopyFiles(resolveSkillSourceDir());
  const actual = await realCopyFiles(skillDest(home));
  assert.deepEqual([...actual.keys()].sort(), [...expected.keys()].sort());
  for (const [relative, bytes] of expected) {
    assert.deepEqual(actual.get(relative), bytes, `${relative} must match the packaged skill`);
  }
}

async function seedUnrelatedHarnessContent(home) {
  const geminiUserSkill = path.join(home, ".gemini", "skills", "user-owned", "SKILL.md");
  const aliasUserSkill = path.join(home, ".agents", "skills", "user-owned", "SKILL.md");
  await fs.mkdir(path.dirname(geminiUserSkill), { recursive: true });
  await fs.mkdir(path.dirname(aliasUserSkill), { recursive: true });
  await fs.writeFile(geminiUserSkill, "Gemini CLI user skill\n");
  await fs.writeFile(aliasUserSkill, "Gemini CLI alias user skill\n");

  const managedSource = path.join(home, "skill-sync-source");
  const managedLink = path.join(home, ".gemini", "config", "skills", "skill-sync-managed");
  await fs.mkdir(managedSource, { recursive: true });
  await fs.writeFile(path.join(managedSource, "SKILL.md"), "third-party bytes\n");
  await fs.mkdir(path.dirname(managedLink), { recursive: true });
  await fs.symlink(managedSource, managedLink, "dir");
  return { geminiUserSkill, aliasUserSkill, managedSource, managedLink };
}

async function assertUnrelatedHarnessContentIntact(fixtures) {
  assert.equal(await fs.readFile(fixtures.geminiUserSkill, "utf8"), "Gemini CLI user skill\n");
  assert.equal(
    await fs.readFile(fixtures.aliasUserSkill, "utf8"),
    "Gemini CLI alias user skill\n",
  );
  assert.equal((await fs.lstat(fixtures.managedLink)).isSymbolicLink(), true);
  assert.equal(
    await fs.readFile(path.join(fixtures.managedSource, "SKILL.md"), "utf8"),
    "third-party bytes\n",
  );
}

describe("Antigravity registration compatibility (#471)", () => {
  it("registers one real Antigravity copy in a dual-harness home without duplicate Gemini CLI skill writes", async (t) => {
    const home = await mkHome(t);
    const fixtures = await seedUnrelatedHarnessContent(home);
    const originalGeminiMd = "# user-owned global context\n";
    await fs.writeFile(path.join(home, ".gemini", "GEMINI.md"), originalGeminiMd);

    const result = await runCli(home, ["init", "--register", "gemini"]);

    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /registered agent tools: gemini/i);
    await assertSkillMatchesPackage(home);
    assert.equal(
      await fs.readFile(path.join(home, ".gemini", "rules", "scoutline.md"), "utf8"),
      RULE_TEXT,
    );
    const geminiMd = await fs.readFile(path.join(home, ".gemini", "GEMINI.md"), "utf8");
    assert.ok(geminiMd.startsWith(originalGeminiMd));
    assert.equal(geminiMd.match(/@~\/\.gemini\/rules\/scoutline\.md/g)?.length, 1);

    // Gemini CLI documents these as its user-skill locations. The stable
    // gemini row must not create a second Scoutline copy in either one.
    await assertAbsent(path.join(home, ".gemini", "skills", "scoutline"));
    await assertAbsent(path.join(home, ".agents", "skills", "scoutline"));
    await assertAbsent(path.join(home, ".gemini", "antigravity", "skills"));
    await assertUnrelatedHarnessContentIntact(fixtures);

    const stamp = await readAgentRegistrationStamp(configRoot(home));
    assert.deepEqual(stamp?.tools, ["gemini"]);
    const config = await inspectConfig({ filePath: path.join(configRoot(home), "config.json") });
    assert.equal(config.status, "valid");
    assert.deepEqual(config.config.agentRules, { gemini: true });
    assert.equal(config.config.agentRules.antigravity, undefined);
  });

  it("refreshes an old gemini choice/stamp during real startup and unregisters without touching unrelated skills", async (t) => {
    const home = await mkHome(t);
    const fixtures = await seedUnrelatedHarnessContent(home);
    const originalGeminiMd = "# keep these user bytes\n";
    const geminiMdPath = path.join(home, ".gemini", "GEMINI.md");
    await fs.writeFile(geminiMdPath, originalGeminiMd);
    const registered = await runCli(home, ["init", "--register", "gemini"]);
    assert.equal(registered.code, 0, registered.stderr);

    // Simulate a pre-#471 installation: the same saved ID and destination,
    // an older stamp, no newer config keys, and stale deployed skill bytes.
    const legacyConfig = {
      version: 1,
      providers: { zai: { apiKey: "old-key" } },
      agentRules: { gemini: true },
    };
    const root = configRoot(home);
    await fs.writeFile(path.join(root, "config.json"), JSON.stringify(legacyConfig));
    await fs.writeFile(
      path.join(root, STAMP_NAME),
      JSON.stringify({
        version: "0.24.0",
        tools: ["gemini"],
        ruleTextHash: computeRuleTextHash(),
      }),
    );
    await fs.writeFile(path.join(skillDest(home), "SKILL.md"), "stale skill bytes\n");
    await fs.writeFile(path.join(skillDest(home), "stale-extra.md"), "remove on mirror refresh\n");
    const rulesPath = path.join(home, ".gemini", "rules", "scoutline.md");
    const rulesBefore = await fs.readFile(rulesPath, "utf8");
    const geminiMdBefore = await fs.readFile(geminiMdPath, "utf8");

    // `history` is provider-free, but still passes through main()'s production
    // pre-dispatch registration check and therefore proves the upgrade path.
    const startup = await runCli(home, ["history"]);

    assert.equal(startup.code, 0, startup.stderr);
    await assertSkillMatchesPackage(home);
    await assertAbsent(path.join(skillDest(home), "stale-extra.md"));
    assert.equal(await fs.readFile(rulesPath, "utf8"), rulesBefore);
    assert.equal(await fs.readFile(geminiMdPath, "utf8"), geminiMdBefore);
    const refreshedConfig = await inspectConfig({ filePath: path.join(root, "config.json") });
    assert.equal(refreshedConfig.status, "valid");
    assert.deepEqual(refreshedConfig.config, legacyConfig);
    const refreshedStamp = await readAgentRegistrationStamp(root);
    assert.equal(refreshedStamp?.version, CLI_VERSION);
    assert.deepEqual(refreshedStamp?.tools, ["gemini"]);
    await assertUnrelatedHarnessContentIntact(fixtures);

    const unregistered = await runCli(home, ["init", "--unregister"]);

    assert.equal(unregistered.code, 0, unregistered.stderr);
    await assertAbsent(skillDest(home));
    await assertAbsent(rulesPath);
    await assertAbsent(path.join(root, STAMP_NAME));
    assert.equal(await fs.readFile(geminiMdPath, "utf8"), originalGeminiMd);
    const config = await inspectConfig({ filePath: path.join(root, "config.json") });
    assert.equal(config.status, "valid");
    assert.equal(config.config.agentRules, undefined);
    assert.equal(config.config.providers.zai?.apiKey, "old-key");
    await assertUnrelatedHarnessContentIntact(fixtures);
  });
});
