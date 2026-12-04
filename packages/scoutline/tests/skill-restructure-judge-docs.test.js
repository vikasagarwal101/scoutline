/**
 * Bundled skill restructure (#476) + operational judge guidance (#478).
 *
 * Verifies:
 *   - Lean SKILL.md budget (<300 lines, <15 KB), command map, invocation
 *     essentials, examples, and on-demand pointers to references/*.md.
 *   - Reference layout: references/{setup,providers,investigation,commands}.md
 *     (and legacy references/advanced.md retired), packed in npm tarball and
 *     deployed byte-identically under a synthetic $HOME.
 *   - Stable setup reference path and headings for queued #475.
 *   - Complete operational judge guidance (#478): env vars, config commands,
 *     init judge step, workflow consent gating, structured exit-1 partials,
 *     experimental labels, no-fallback rule, and preserved #477/#479 links.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { deploySkills } from "../dist/lib/agent-registration/deploy.js";
import { AGENT_TOOLS } from "../dist/lib/agent-registration/registry.js";
import { JUDGE_ROUTE_MODELS } from "../dist/lib/judge-config.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PACKAGE_ROOT = path.resolve(__dirname, "..");
const SKILL_DIR = path.join(PACKAGE_ROOT, "skills", "scoutline");
const REFS_DIR = path.join(SKILL_DIR, "references");

const EXPECTED_REFS = ["setup.md", "providers.md", "investigation.md", "commands.md"];

const readSkill = (rel) => fs.readFile(path.join(SKILL_DIR, rel), "utf8");

function runNpmPackDryRun() {
  return new Promise((resolve, reject) => {
    const proc = spawn("npm", ["pack", "--dry-run", "--json"], {
      cwd: PACKAGE_ROOT,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    proc.stdout.on("data", (d) => (stdout += d.toString()));
    proc.stderr.on("data", (d) => (stderr += d.toString()));
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(`npm pack --dry-run exited ${code}: ${stderr}`));
        return;
      }
      const parsed = JSON.parse(stdout);
      const entry = Array.isArray(parsed) ? parsed[0] : Object.values(parsed)[0];
      resolve(entry.files.map((f) => f.path));
    });
  });
}

describe("bundled skill layer contract (#476)", () => {
  it("keeps SKILL.md lean (<300 lines and <15 KB) with no embedded matrices or key lists", async () => {
    const text = await readSkill("SKILL.md");
    const lines = text.split("\n").length;
    const bytes = Buffer.byteLength(text, "utf8");
    assert.ok(lines < 300, `SKILL.md must be under 300 lines (got ${lines})`);
    assert.ok(bytes < 15 * 1024, `SKILL.md must be under 15 KB (got ${bytes} bytes)`);
    assert.ok(!text.includes("| Capability | Z.AI |"), "SKILL.md must move the Capability Matrix to references/providers.md");
    assert.ok(!text.includes("https://z.ai/manage-apikey/apikey-list"), "SKILL.md must move API signup lists to references/setup.md");
  });

  it("indexes the CLI command surface, exit/error contracts, and examples", async () => {
    const text = await readSkill("SKILL.md");
    for (const marker of ["## References", "## Commands", "## Invocation Essentials", "## Examples"]) {
      assert.ok(text.includes(marker), `SKILL.md must contain ${marker}`);
    }
    for (const cmd of [
      "search", "read", "science", "fetch", "archive", "watch", "crawl", "map",
      "research", "investigate", "repo", "vision", "batch", "quota", "doctor",
      "tools", "tool", "call", "code", "history", "cache", "usage", "config", "init",
    ]) {
      assert.match(text, new RegExp(`\\|\\s*\`${cmd}\`\\s*\\|`), `Commands table must index \`${cmd}\``);
    }
    assert.match(text, /-O data/);
    assert.match(text, /VALIDATION_ERROR/);
  });

  it("ships references/{setup,providers,investigation,commands}.md and retires advanced.md", async () => {
    const entries = (await fs.readdir(REFS_DIR)).sort();
    assert.deepEqual(entries, [...EXPECTED_REFS].sort());
    const entryText = await readSkill("SKILL.md");
    for (const ref of EXPECTED_REFS) {
      assert.ok(entryText.includes(`references/${ref}`), `SKILL.md must point to references/${ref}`);
    }
  });

  it("ships all four reference files in npm pack and deploys them under synthetic HOME", async (t) => {
    const packed = await runNpmPackDryRun();
    for (const ref of EXPECTED_REFS) {
      assert.ok(
        packed.includes(`skills/scoutline/references/${ref}`),
        `npm pack must include skills/scoutline/references/${ref}`,
      );
    }
    assert.ok(!packed.includes("skills/scoutline/references/advanced.md"), "legacy advanced.md must not ship");

    const home = await fs.mkdtemp(path.join(os.tmpdir(), "scoutline-skill-layout-"));
    t.after(() => fs.rm(home, { recursive: true, force: true }));
    const skillTools = AGENT_TOOLS.filter((tool) => tool.skillHome).map((tool) => tool.id);
    await deploySkills({ home, tools: skillTools });

    for (const id of skillTools) {
      const base = id === "gemini"
        ? path.join(home, ".gemini", "config", "skills", "scoutline")
        : id === "copilot"
          ? path.join(home, ".copilot", "skills", "scoutline")
          : id === "opencode"
            ? path.join(home, ".config", "opencode", "skills", "scoutline")
            : path.join(home, `.${id}`, "skills", "scoutline");
      await fs.stat(path.join(base, "SKILL.md"));
      for (const ref of EXPECTED_REFS) {
        await fs.stat(path.join(base, "references", ref));
      }
      await assert.rejects(fs.stat(path.join(base, "references", "advanced.md")));
    }
  });

  it("keeps references/setup.md stable with expected headings for #475", async () => {
    const setup = await readSkill("references/setup.md");
    for (const heading of [
      "## Provider API Keys",
      "## Interactive Onboarding (`scoutline init`)",
      "## Headless Setup (`scoutline config`)",
      "## Investigation Judge Setup",
    ]) {
      assert.ok(setup.includes(heading), `references/setup.md must carry ${heading}`);
    }
  });
});

describe("operational judge guidance, gating, partials & labels (#478 + #479)", () => {
  it("documents concrete judge env vars, config commands, routes, models, and init step", async () => {
    const skill = await readSkill("SKILL.md");
    const setup = await readSkill("references/setup.md");
    for (const token of [
      "OPENROUTER_API_KEY",
      "TYPESAFE_API_KEY",
      "SCOUTLINE_JUDGE",
      "SCOUTLINE_JUDGE_MODEL",
      "SCOUTLINE_JUDGE_TRANSMIT",
      "judge.route",
      "transmitConsent",
    ]) {
      assert.ok(skill.includes(token), `SKILL.md must surface ${token}`);
      assert.ok(setup.includes(token), `references/setup.md must document ${token}`);
    }
    assert.ok(setup.includes("scoutline config set judge.openrouter.model"));
    assert.ok(setup.includes("scoutline config set judge.openrouter.transmitConsent true"));
    assert.ok(setup.includes("scoutline config get judge"));
    assert.match(setup, /saved, not live-verified/i, "references/setup.md must document init judge step behavior");

    for (const model of [...JUDGE_ROUTE_MODELS.openrouter, ...JUDGE_ROUTE_MODELS.typesafe]) {
      assert.ok(setup.includes(model), `references/setup.md must list judge model ${model}`);
    }
  });

  it("documents workflow consent gating, structured exit-1 partials, experimental labels, and no-fallback", async () => {
    const skill = await readSkill("SKILL.md");
    const investigation = await readSkill("references/investigation.md");

    for (const mode of ["comparison", "extraction", "resolution", "audit", "monitor"]) {
      assert.ok(skill.includes(`\`${mode}\``), `SKILL.md must name workflow kind \`${mode}\``);
      assert.ok(investigation.includes(`\`${mode}\``), `references/investigation.md must document workflow kind \`${mode}\``);
    }
    assert.match(skill, /consent-gated/i);
    assert.match(investigation, /consent-gated/i);
    assert.match(skill, /structured partial/i);
    assert.match(investigation, /structured partial/i);
    assert.match(skill, /do not blindly retry/i);
    assert.match(investigation, /do not blindly retry/i);
    assert.match(skill, /EXPERIMENTAL/);
    assert.match(investigation, /EXPERIMENTAL/);
    assert.match(skill, /no judge fallback/i);
    assert.match(investigation, /allowFallbacks:\s*false/);
  });

  it("preserves #477 repo doc links and #479 dated compatibility evidence", async () => {
    const setup = await readSkill("references/setup.md");
    const investigation = await readSkill("references/investigation.md");
    const judgeGuide = "https://github.com/vikasagarwal101/scoutline/blob/main/docs/configuration.md#investigation-judge";
    const compatGuide = "https://github.com/vikasagarwal101/scoutline/blob/main/docs/configuration.md#observed-judge-operation-compatibility-2026-12-03";
    assert.ok(setup.includes(judgeGuide));
    assert.ok(setup.includes(compatGuide));
    assert.ok(investigation.includes(judgeGuide));
    assert.ok(investigation.includes(compatGuide));
    assert.ok(investigation.includes("2026-12-03"));
    assert.ok(investigation.includes("support_unknown"));
  });

  it("documents Z_AI_VISION_MCP, --vision/--no-vision precedence, and the five specialized vision subcommands (#535)", async () => {
    const commands = await readSkill("references/commands.md");
    const providers = await readSkill("references/providers.md");

    assert.match(commands, /`Z_AI_VISION_MCP`\s*\(default enabled;\s*`0`\/`false`\s+disables/i);
    assert.match(commands, /`--no-vision`\s+is the per-run equivalent on `tools`\/`tool`\/`call`/i);
    assert.match(commands, /explicit `--vision` overrides it on non-TypeScript `tools`, `tool`, and `call`/i);
    assert.ok(
      commands.includes("https://github.com/vikasagarwal101/scoutline/blob/main/docs/configuration.md#vision-mcp"),
    );
    assert.doesNotMatch(commands, /doctor\s+--no-vision/);

    for (const subcommand of [
      "vision ui-to-code",
      "vision extract-text",
      "vision diagnose-error",
      "vision diagram",
      "vision chart",
    ]) {
      assert.ok(providers.includes(subcommand), `references/providers.md must document ${subcommand}`);
    }
  });
});
