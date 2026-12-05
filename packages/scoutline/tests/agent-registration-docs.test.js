/**
 * Agent registration — docs pass: rule-copy audit, SKILL frontmatter,
 * help, README, architecture.md, CHANGELOG.
 *
 * Grounds: TASKS T6 bullets (RULE_TEXT audit against AC-9; SKILL.md
 * frontmatter description tightened, content otherwise untouched —
 * diff pin; help (init family), README section, architecture.md local
 * surfaces, CHANGELOG `[Unreleased]` APPEND — section exists, never a
 * new block); PRD AC-9 (owner-approved rule text), AC-10
 * (progressive-disclosure budget — codex/qwen load name+description
 * first), AC-12 (docs complete); DESIGN D5 (stamp file
 * `agent-registration.json` under the config root), D2 routed advice
 * from the init/unregister ticket: docs must state the
 * `.scoutline-bak` backups are a DISASTER-RECOVERY-ONLY escape hatch
 * (marker-strip always, restore never — backup is not an uninstall
 * mechanic).
 *
 * Docs assertions read repo files relative to this test file
 * (precedent: tests/context-docs.test.js; tests never ship in the npm
 * tarball — tests/package.test.js). Help assertions import the
 * compiled `INIT_HELP` constant. No behavior under test — this file
 * regression-guards the documentation the way any behavior change is
 * guarded.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";

import { INIT_HELP } from "../dist/commands/init.js";
import { RULE_TEXT } from "../dist/lib/agent-registration/registry.js";

// AC-9 verbatim (owner-approved 2026-09-08); em-dashes and backticks
// are load-bearing — the T6 audit re-checks the shipped constant
// against this block byte-for-byte.
const AC9_RULE_TEXT =
  "scoutline is installed — an agent-first CLI for web research\n" +
  "with provider routing, caching, and provenance built in.\n" +
  "Prefer it over raw curl/browser tools so results are\n" +
  "reproducible and quotable. Reach for it whenever the task\n" +
  "needs: web search (multi-provider, comparable), reading pages\n" +
  "or PDFs, fetching with content digests, site crawls,\n" +
  "multi-step research synthesis, archived/temporal lookups\n" +
  "(Wayback), or page-change monitoring. `scoutline --help`\n" +
  "lists the command surface; for flags, usage, and workflows,\n" +
  "load the `scoutline` agent skill — it is the working guide.";

const readme = fs.readFile(new URL("../README.md", import.meta.url), "utf8");
const architecture = fs.readFile(new URL("../../../docs/architecture.md", import.meta.url), "utf8");
const skill = fs.readFile(new URL("../skills/scoutline/SKILL.md", import.meta.url), "utf8");
const setupReference = fs.readFile(
  new URL("../skills/scoutline/references/setup.md", import.meta.url),
  "utf8",
);
const configuration = fs.readFile(new URL("../../../docs/configuration.md", import.meta.url), "utf8");
const registrationAdr = fs.readFile(
  new URL("../../../docs/adr/0010-agent-registration-deployment-model.md", import.meta.url),
  "utf8",
);
const changelog = fs.readFile(new URL("../../../CHANGELOG.md", import.meta.url), "utf8");

// Body of SKILL.md after the frontmatter fence, byte-pinned. The
// frontmatter tightening (AC-10) must be a frontmatter-only diff;
// this is the diff pin that catches any body edit.
// Rebaselined at the journaling integration (merge of origin/main
// 6898a8e into feat/agent-registration): the journaling stream's
// body edits (history/journal documentation) are absorbed here —
// verified the integrated body is byte-identical to origin/main's
// body, i.e. the agent stream still contributes zero body delta.
// Rebaselined again at the science seat registration: the capability
// matrix gained five provider COLUMNS (data columns, registry-derived —
// the T2 same-commit docs edit). No agent-facing body copy changed.
// Rebaselined at the science docs pass: SKILL.md gained a Science
// section (usage, controls, keyless posture) and the matrix gained the
// Science ROW (the sanctioned per-ticket docs edit; see the science
// docs tests).
// Rebaselined at the science review round 3: the Commands index table
// gained its missing `science` row (cubic finding — every top-level
// command must be indexed). No other body copy changed.
// Rebaselined at the ruling round: the journal paragraph's capability
// list gained `science`, and the Which-provider-when table gained the
// five-supplier science row (owner ruling text edits).
// Rebaselined at #140 T6: the Science section gained the cache/retry
// blurb — 24h response cache, --no-cache bypass, one transient retry,
// journal warm-repeat markers (the sanctioned per-ticket docs edit).
// Rebaselined at #140 fix-round follow-up: the Science blurb's retry
// clause reworded to the honest 429 form (supplier 429s surface as
// terminal quota errors — they are never retried).
// Rebaselined at the #183+... integration merge (PR #182 into
// post-#183 main): SKILL.md now carries BOTH the science cache/retry
// blurb and the Watch-section --isolated contract sentence — hash
// recomputed over the merged body.
// Rebaselined at #184: all npx@version invocations replaced with the
// installed `scoutline` CLI (the agent-registration deployment model
// version-locks skill to binary; the npx pin fought the refresh system).
// Rebaselined at the bocha×searchapi integration merge: SKILL.md's
// capability matrix now carries BOTH the Bocha AI and SearchApi columns
// (registry-derived provider columns). No agent-facing body copy changed.
// Rebaselined again for #211: the "Search result count" note now scopes
// the never-sent claim to every Provider except Bocha, whose Adapter
// forwards the requested count to its native wire parameter.
// Rebaselined at the kagi integration: SKILL.md's capability matrix
// gains the Kagi column and the Which-provider-when table gains the Kagi
// row (search + diagnostics only; reader/research/crawl/map/vision/quota
// are NOT available). No unrelated agent-facing copy changed.
// Rebaselined again after the adversarial-review fixes (diagnostics cell
// parenthetical corrected, search cell names the domain -> site: control).
// Union rebaseline at the kagi (#215) × fix-lane (#208/#210/#211/#212)
// integration merge: SKILL.md carries BOTH the Kagi column/rows AND the
// Bocha count-exception sentence; hash recomputed once over the merged
// body.
// Rebaselined at #225 (skill registry truth): the body's stale
// 12-provider enumerations (intro list, --provider enum, registry-order
// brackets, capability-coverage bullets, Which-provider-when rows,
// Quick Start blocks, Bocha/SearchApi matrix cells) widened to the
// 15-shared registry (bocha, searchapi, kagi); references/advanced.md
// enums fixed in kind. No unrelated copy changed.
// Rebaselined at the #225 adversarial-review fix round: the same sweep
// caught two further stale lists (the Reader-section supplier list,
// widened to the nine reader suppliers, and the quota no-capability
// set, extended with Bocha AI and Kagi) plus the every-Provider
// --topic claim, now scoped for Firecrawl's `finance` rejection.
// Rebaselined at fusion-lane T6 (seed-24): one compact "Fusion ranking
// (merged search)" section inserted after the Search fan-out section —
// config key + env + default rrf, occurrence escape hatch, rrf/fusion
// semantics, near-dup clustering, www/apex identity collapse. No other
// body copy changed.
// Rebaselined at fusion PR #240 review round 1: the Search fan-out
// section header now cites ADR-0012 (0004 superseded) and its merge
// description states fusion ranking + near-dup clustering + occurrence
// escape hatch (was: occurrence ranking). No other body copy changed.
// Rebaselined at the unified-investigation requirements mode: the
// Investigation section gained an "Requirements mode" subsection
// (--requirements/--requirements-json, judge consent pairing, result
// envelope) — the sanctioned per-ticket docs edit. Rebaselined again
// at the correction round: the subsection's supplier list narrowed to
// the executable subset (tavily/exa/firecrawl/linkup/spider) and the
// selection sentence now states the full established resolver chain.
// Rebaselined at the seven-CLI-correction round for that selection
// sentence only, and again at the consolidated follow-up for the
// snapshot-sensitive selection + shared-ceiling sentences. No other
// body copy changed.
// Rebaselined at the caller-assisted compiled interface: the Investigation
// section gained the sanctioned "Caller-assisted Investigation"
// subsection (five closed operations, judge/runtime and retained-evidence
// boundaries, bounded paging/redaction). No other body copy changed.
// Rebaselined at the package-route-boundary correction: the requirements
// subsection gained the official-route verification-scope sentence
// (fake-HTTP fixtures only, not live-attested). No other body copy changed.
// Rebaselined at #295: the requirements subsection gained the after-result
// due-quota-refresh disclosure. No other body copy changed.
// Current-prefix merge preserves provider/docs additions and settled caller response/paging rules.
// Rebaselined at #326 for watch output-failure and stalled-consumer guidance.
// Doctor verification documentation now describes credential matching and isolation.
// Cache-clear documentation now describes best-effort removal and counts.
// Rebaselined at #437: Investigation section documents per-source Reader selection and fallback opt-outs.
// Also covers served archive capture identity and cutoff, save-force aliases,
// and whole-second timeout operands for Reader and Research.
// Rebaselined at #477: the judge-guide link in the requirements-mode paragraph
// became an absolute repository URL, because the relative path left the
// shipped skill tree. No other body copy changed.
// Rebaselined at #458 for web and science fan-out and pinned journal repeat eligibility.
// Rebaselined at #459 to document science fan-out supplier metadata on saved artifacts.
// Rebaselined at #444 for the archive `--raw` decoded-text/newline note.
// No other body copy changed.
// Rebaselined at #447: the Batch section states that fallback stays on by
// default with the assignment as its first candidate and defines
// `resolvedProvider` as the initial assignment. No other body copy changed.
// Rebaselined at #476 + #478: SKILL.md restructured into a lean invocation
// guide (<300 lines / <15 KB) with on-demand references/{setup,providers,
// investigation,commands}.md covering operational judge setup, consent and
// workflow gating, structured exit-1 partials, and experimental labels.
const SKILL_BODY_SHA256 = "0cf7c0375934aa916088a4f945e051e4ad9a1df5abc58d297f2ffd22ba7cb2a0";

// AC-10 budget: codex/qwen load name+description before any body
// byte; the old enumeration (~1500 chars) blows the disclosure
// budget. 1024 is the skill-description ceiling agents document.
const DESCRIPTION_BUDGET_CHARS = 1024;

/**
 * Tolerant frontmatter description extractor (no YAML dependency):
 * inline scalar `description: X` or block scalar `description: |`
 * with indented continuation lines.
 */
function extractDescription(frontmatter) {
  // Block scalar first: `description: |` must not be read as the
  // inline value "|" — that would gut every check below.
  const block = frontmatter.match(
    /^description:([ \t]*[|>][^\n]*)\n((?:[ \t]+[^\n]*\n|[ \t]*\n)*)/m,
  );
  if (block) {
    return block[2]
      .split("\n")
      .map((line) => line.replace(/^[ \t]+/, ""))
      .join("\n")
      .trim();
  }
  const inline = frontmatter.match(/^description:[ \t]+(\S.*)$/m);
  assert.ok(inline, "SKILL.md frontmatter must carry a description");
  return inline[1].trim();
}

describe("RULE_TEXT audit (TASKS T6 / PRD AC-9)", () => {
  // Audit confirmation: T2 introduced and first-pinned this constant
  // (tests/agent-registration.test.js); the T6 audit re-asserts it.
  it("shipped RULE_TEXT equals the AC-9 approved block byte-for-byte", () => {
    assert.equal(RULE_TEXT, AC9_RULE_TEXT);
  });
});

describe("SKILL.md frontmatter (PRD AC-10)", () => {
  it("tightens the description to the progressive-disclosure budget", async () => {
    const text = await skill;
    const fence = text.match(/^---\n([\s\S]*?)\n---\n/);
    assert.ok(fence, "SKILL.md must open with a frontmatter fence");
    const description = extractDescription(fence[1]);
    assert.ok(
      description.length <= DESCRIPTION_BUDGET_CHARS,
      `description must fit ${DESCRIPTION_BUDGET_CHARS} chars for progressive disclosure (codex/qwen load it before the body); got ${description.length}`,
    );
  });

  it("keeps a usable one-line capability surface (not gutted)", async () => {
    const text = await skill;
    const fence = text.match(/^---\n([\s\S]*?)\n---\n/);
    const description = extractDescription(fence[1]);
    assert.ok(description.length >= 40, "description must stay informative");
    assert.match(
      description,
      /search|web research/i,
      "tightened description must still surface the core capability",
    );
    assert.match(fence[1], /^name:[ \t]*scoutline[ \t]*$/m, "name stays `scoutline`");
  });

  it("pins the approved skill body after the frontmatter fence", async () => {
    // Workflow documentation intentionally updates the canonical body.
    const text = await skill;
    const fence = text.match(/^---\n([\s\S]*?)\n---\n/);
    const body = text.slice(fence[0].length);
    const digest = createHash("sha256").update(body).digest("hex");
    assert.equal(
      digest,
      SKILL_BODY_SHA256,
      "SKILL.md body must match the approved canonical content",
    );
  });
});

describe("init help (PRD AC-12 — init family)", () => {
  it("documents the agent-registration wizard step", () => {
    assert.match(INIT_HELP, /agent/i, "INIT_HELP must mention the agent step");
    assert.match(
      INIT_HELP,
      /regist/i,
      "INIT_HELP must describe registering with detected agent tools",
    );
  });

  it("documents --unregister in the Options block", () => {
    assert.match(INIT_HELP, /--unregister/, "INIT_HELP must list --unregister");
    assert.ok(
      /Options:[\s\S]*--unregister/.test(INIT_HELP),
      "--unregister must appear inside the Options block",
    );
  });
});

describe("Antigravity compatibility documentation (#471)", () => {
  const savedGeminiChoice = /(?<![./])\bgemini\b(?!\/)/;

  it("names the stable gemini choice and exact Antigravity skill destination everywhere it is configured", async () => {
    const surfaces = {
      "init help": INIT_HELP,
      README: await readme,
      configuration: await configuration,
      "shipped setup reference": await setupReference,
      "deployment ADR": await registrationAdr,
      architecture: await architecture,
    };
    for (const [name, text] of Object.entries(surfaces)) {
      assert.match(text, /Antigravity/, `${name} must name Antigravity`);
      assert.ok(
        text.includes("~/.gemini/config/skills/scoutline"),
        `${name} must give the exact Antigravity skill destination`,
      );
      assert.match(text, savedGeminiChoice, `${name} must preserve the saved gemini ID`);
    }
    assert.doesNotMatch(
      "~/.gemini/config/skills/scoutline",
      savedGeminiChoice,
      "the destination alone must not satisfy the saved-choice assertion",
    );
    assert.doesNotMatch(
      "Gemini CLI context/rules",
      savedGeminiChoice,
      "the capitalized product name must not satisfy the lowercase saved-ID assertion",
    );
  });

  it("separates Gemini CLI skill discovery and discloses detection and dual-harness behavior", async () => {
    for (const text of [INIT_HELP, await readme, await setupReference]) {
      assert.match(text, /Gemini CLI/);
      assert.ok(text.includes("~/.gemini/skills"));
      assert.ok(text.includes("~/.agents/skills"));
    }
    assert.match(await readme, /one (?:real-copy |real )?(?:skill )?copy|no duplicate/i);
    assert.match(await setupReference, /without[^\n]*~\/\.gemini|~\/\.gemini[^\n]*without/i);
    // Read the newest NON-EMPTY section: pre-release that is [Unreleased];
    // after a release the retitle leaves a blank successor stub and the entry
    // moves under the new version heading.
    const changelogText = await changelog;
    const newest = changelogText
      .split(/^## \[/m)
      .slice(1)
      .find((section) => section.slice(section.indexOf("\n") + 1).trim().length > 0) ?? "";
    assert.match(newest, /#471/);
    assert.match(newest, /Antigravity/);
  });
});

describe("README section (PRD AC-12)", () => {
  it("documents agent registration and reversal", async () => {
    const text = await readme;
    assert.match(text, /agent registration/i, "README needs an agent-registration section");
    assert.ok(text.includes("--unregister"), "README must document init --unregister");
  });

  it("states backups are a disaster-recovery-only escape hatch (routed from init ticket)", async () => {
    // DESIGN D2: NEVER restore from the .scoutline-bak — the backup
    // is the user's manual escape hatch after an engine bug, not an
    // uninstall mechanic. Docs must say so.
    const text = await readme;
    assert.match(text, /disaster recovery/i, "README must label backups disaster-recovery-only");
    assert.ok(text.includes(".scoutline-bak"), "README must name the .scoutline-bak backup suffix");
  });
});

describe("architecture.md local surfaces (PRD AC-12)", () => {
  it("documents the agent-registration local surfaces", async () => {
    const text = await architecture;
    assert.match(text, /agent-registration/, "architecture.md must cover agent registration");
    assert.ok(
      text.includes("agent-registration.json"),
      "architecture.md must name the agent-registration.json stamp file (D5)",
    );
    assert.ok(text.includes("--unregister"), "architecture.md must document init --unregister");
  });

  it("states the disaster-recovery-only backup contract", async () => {
    const text = await architecture;
    assert.match(text, /disaster recovery/i);
  });
});

describe("CHANGELOG newest section (PRD AC-12 — APPEND; release-lock relaxed to newest-section form)", () => {
  it("the agent-registration entry lives in the newest CHANGELOG section", async () => {
    const text = await changelog;
    // Release-lock form (0.21.1 cut): pin to the entry's SHIPPING section
    // (the you-docs 0.18.0 precedent) — the newest-section extraction
    // reddened at the 0.21.1 cut because the entry shipped in 0.21.0.
    const start = text.indexOf("## [0.21.0]");
    assert.ok(
      start > 0,
      "CHANGELOG must have the ## [0.21.0] section that shipped agent registration",
    );
    const next = text.indexOf("## [", start + 1);
    const section = text.slice(start, next === -1 ? text.length : next);
    assert.match(section, /agent/i, "Unreleased must carry the agent-registration entry");
    assert.match(section, /--unregister/, "entry must document init --unregister");
    assert.match(section, /skill/i, "entry must document the deployed agent skill");
  });
});
