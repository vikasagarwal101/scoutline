/**
 * Shipped skill and package README — every link resolves where those files
 * are read (#477).
 *
 * GROUND (#477): the judge-guide links were repository-relative
 * (`../../docs/configuration.md#investigation-judge` and two deeper
 * copies). The tarball has no `docs/` and `deploySkills` copies only
 * `skills/scoutline/`, so they dead-ended in a consumer's
 * `node_modules/scoutline/` and in every agent home while resolving inside
 * the checkout — which is why checkout-based doc pins missed them.
 *
 * Two layouts, each built fresh so a relative link that leaves the shipped
 * tree has nothing to land on:
 *   - packed: the files `npm pack` ships (dry-run manifest, the source
 *     tests/skill-shipping.test.js reads) copied into
 *     <consumer>/node_modules/scoutline/;
 *   - deployed: the real deploySkills, into every documented agent home.
 *
 * Every Markdown file in the layout is scanned and no URL is ever opened:
 *   - path — a relative target stays inside the shipped tree and exists
 *     in the layout it is read from;
 *   - fragment — the id names a heading (GitHub anchor rule: lowercase,
 *     punctuation dropped but `-` and `_` kept, spaces become hyphens, a
 *     repeat gets `-1`, `-2`, …), an explicit `<a name|id>`, or a `#L<n>`
 *     line of the target file;
 *   - repository reference — a blob/tree URL into this repository at
 *     `main` names a path that exists in the checkout, and a fragment
 *     that resolves there.
 * Other absolute URLs do not depend on the layout and are not checked.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { deploySkills } from "../dist/lib/agent-registration/deploy.js";
import { AGENT_TOOLS } from "../dist/lib/agent-registration/registry.js";

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO_ROOT = path.resolve(PACKAGE_ROOT, "..", "..");
const REPOSITORY_FILE = /^https:\/\/github\.com\/vikasagarwal101\/scoutline\/(blob|tree)\/([^/]+)\/(.+)$/;
const INLINE_LINK = /\]\(\s*(<[^>]*>|[^)\s]+)(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/g;
const HTML_LINK = /\b(?:href|src)=["']([^"']*)["']/g;
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const HEADING = /^ {0,3}#{1,6}[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/gm;

const inside = (root, target) => target === root || target.startsWith(root + path.sep);
const at = (entry) => path.join(entry.parentPath, entry.name);

/** The Markdown outside frontmatter and code fences, line numbers preserved. */
function prose(markdown) {
  const lines = markdown
    .replace(/\r\n?/g, "\n")
    .replace(/^---\n[\s\S]*?\n---\n/, (front) => front.replace(/[^\n]/g, ""))
    .split("\n");
  let open = "";
  const kept = lines.map((line) => {
    const marker = FENCE.exec(line);
    if (open) {
      if (marker && marker[1][0] === open[0] && marker[1].length >= open.length && !marker[2].trim()) open = "";
      return "";
    }
    if (marker) open = marker[1];
    return marker ? "" : line;
  });
  assert.equal(open, "", "unclosed code fence");
  return kept.join("\n");
}

/** Anchor ids GitHub gives a Markdown file: heading slugs plus explicit `<a name|id>`. */
function anchorIds(markdown) {
  const text = prose(markdown);
  const ids = new Set([...text.matchAll(/<a\s[^>]*?\b(?:name|id)=["']([^"']*)["']/g)].map((m) => m[1]));
  const seen = new Map();
  for (const [, heading] of text.matchAll(HEADING)) {
    const slug = heading
      .toLowerCase()
      .replace(/<[^>]*>/g, "")
      .replace(/[^\p{L}\p{M}\p{N} _-]/gu, "")
      .replace(/ /g, "-");
    const count = seen.get(slug) || 0;
    seen.set(slug, count + 1);
    ids.add(count ? `${slug}-${count}` : slug);
  }
  return ids;
}

function hasAnchor(file, fragment) {
  const text = fs.readFileSync(file, "utf8");
  const line = /^L(\d+)(?:-L?(\d+))?$/.exec(fragment);
  return line ? Number(line[2] ?? line[1]) <= text.split("\n").length : anchorIds(text).has(fragment);
}

function brokenReason(target, file, root) {
  const decode = (part) => {
    try {
      return decodeURIComponent(part);
    } catch {
      return part;
    }
  };
  const hash = target.indexOf("#");
  const location = decode(hash < 0 ? target : target.slice(0, hash));
  const fragment = hash < 0 ? "" : decode(target.slice(hash + 1));
  let resolved;
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(location)) {
    const reference = REPOSITORY_FILE.exec(location);
    if (!reference) return undefined;
    if (reference[2] !== "main") return `repository reference at ${reference[2]}; only main is checked`;
    resolved = path.join(REPO_ROOT, reference[3]);
    assert.ok(inside(REPO_ROOT, resolved), `${target} leaves the checkout`);
    const stat = fs.statSync(resolved, { throwIfNoEntry: false });
    if (!stat) return "missing from the repository";
    if ((reference[1] === "blob") !== stat.isFile()) return `is not a ${reference[1]}`;
  } else {
    resolved = location ? path.resolve(path.dirname(file), location) : file;
    if (!inside(root, resolved)) return "leaves the shipped tree";
    if (!fs.statSync(resolved, { throwIfNoEntry: false })) return "not in this layout";
  }
  return fragment && !hasAnchor(resolved, fragment) ? `no anchor #${fragment}` : undefined;
}

/** Each broken link in `file`, as `line: target (reason)`. */
function brokenLinks(file, root) {
  const text = prose(fs.readFileSync(file, "utf8"));
  const links = [...text.matchAll(INLINE_LINK)];
  // Both shapes below would otherwise be skipped silently.
  assert.equal(links.length, [...text.matchAll(/\]\(/g)].length, `${file}: inline links this scanner cannot parse`);
  assert.doesNotMatch(text, /^[ \t]*\[[^\]]+\]:[ \t]+\S/m, `${file}: reference-style links are not scanned`);
  const problems = [];
  for (const [index, target] of [...links, ...text.matchAll(HTML_LINK)].map((m) => [m.index, m[1]])) {
    const reason = brokenReason(target.replace(/^<|>$/g, ""), file, root);
    if (reason) problems.push(`${text.slice(0, index).split("\n").length}: ${target} (${reason})`);
  }
  return problems;
}

/** `<file>: <problem>` for every broken link in the Markdown files under `root`. */
async function brokenLinksUnder(root, base = root) {
  const files = (await fs.promises.readdir(root, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
    .map(at);
  return files.flatMap((file) => brokenLinks(file, root).map((problem) => `${path.relative(base, file)}:${problem}`));
}

/** The paths `npm pack` would ship. */
function packedFiles() {
  return new Promise((resolve, reject) => {
    const child = spawn("npm", ["pack", "--dry-run", "--json"], {
      cwd: PACKAGE_ROOT,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(`npm pack --dry-run exited ${code}`));
        return;
      }
      // npm <=11 emits an array; npm 12 a name-keyed object.
      const manifest = JSON.parse(stdout);
      resolve((Array.isArray(manifest) ? manifest[0] : Object.values(manifest)[0]).files.map((entry) => entry.path));
    });
  });
}

async function tempDir(t, prefix) {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => fs.promises.rm(dir, { recursive: true, force: true }));
  return dir;
}

describe("shipped skill and README links (#477)", () => {
  async function scan(t, markdown, siblings = {}) {
    const root = await tempDir(t, "scoutline-links-fixture-");
    const file = path.join(root, "doc.md");
    await fs.promises.writeFile(file, markdown);
    for (const [name, content] of Object.entries(siblings)) {
      await fs.promises.writeFile(path.join(root, name), content);
    }
    return brokenLinks(file, root);
  }

  it("packed layout: every link in what npm ships resolves inside a consumer's node_modules", async (t) => {
    const shipped = await packedFiles();
    assert.ok(
      ["README.md", "skills/scoutline/SKILL.md"].every((rel) => shipped.includes(rel)),
      "the shipped README and entry skill must both be scanned",
    );
    const installed = path.join(await tempDir(t, "scoutline-links-packed-"), "node_modules", "scoutline");
    await Promise.all(
      shipped.map(async (rel) => {
        const target = path.join(installed, rel);
        await fs.promises.mkdir(path.dirname(target), { recursive: true });
        await fs.promises.copyFile(path.join(PACKAGE_ROOT, rel), target);
      }),
    );
    assert.deepEqual(await brokenLinksUnder(installed), []);
  });

  it("deployed layout: every link in the skill resolves inside each documented agent home", async (t) => {
    const home = await tempDir(t, "scoutline-links-home-");
    await deploySkills({ home, tools: AGENT_TOOLS.map((tool) => tool.id) });
    const skillDirs = (await fs.promises.readdir(home, { recursive: true, withFileTypes: true }))
      .filter((entry) => entry.name === "SKILL.md")
      .map((entry) => path.dirname(at(entry)));
    assert.equal(skillDirs.length, AGENT_TOOLS.filter((tool) => tool.skillHome).length, "each documented agent home must be scanned");
    assert.deepEqual((await Promise.all(skillDirs.map((dir) => brokenLinksUnder(dir, home)))).flat(), []);
  });

  it("path: a relative target that leaves, or is missing from, the shipped tree is reported", async (t) => {
    assert.deepEqual(
      await scan(t, "[guide](missing.md)\n[judge](../docs/configuration.md#investigation-judge)\n"),
      ["1: missing.md (not in this layout)", "2: ../docs/configuration.md#investigation-judge (leaves the shipped tree)"],
    );
  });

  it("fragment: an id no heading carries is reported; a `#` line in a code fence is not a heading", async (t) => {
    assert.deepEqual(
      await scan(t, "[a](guide.md#absent)\n[b](guide.md#1-flag-wins-over-everything)\n", {
        "guide.md": "# Guide\n\n## Setup\n\n```bash\n# 1. Flag wins over everything\n```\n",
      }),
      ["1: guide.md#absent (no anchor #absent)", "2: guide.md#1-flag-wins-over-everything (no anchor #1-flag-wins-over-everything)"],
    );
  });

  it("repository reference: a missing path, or a ref other than main, is reported", async (t) => {
    assert.deepEqual(
      await scan(
        t,
        "[a](https://github.com/vikasagarwal101/scoutline/blob/main/nowhere.md)\n" +
          "[b](https://github.com/vikasagarwal101/scoutline/blob/v0.25.0/README.md)\n",
      ),
      [
        "1: https://github.com/vikasagarwal101/scoutline/blob/main/nowhere.md (missing from the repository)",
        "2: https://github.com/vikasagarwal101/scoutline/blob/v0.25.0/README.md (repository reference at v0.25.0; only main is checked)",
      ],
    );
  });

  it("html: an href or src attribute is scanned like a link", async (t) => {
    assert.deepEqual(
      await scan(t, "<a href=\"doc.md\">self</a> <img src=\"missing.png\">\n"),
      ["1: missing.png (not in this layout)"],
    );
  });

  it("scanner: an inline link it cannot parse fails the scan instead of being skipped", async (t) => {
    await assert.rejects(scan(t, "[empty]()\n"), /cannot parse/);
  });

  it("scanner: a reference-style link fails the scan instead of being skipped", async (t) => {
    await assert.rejects(scan(t, "[guide][id]\n\n[id]: missing.md\n"), /reference-style/);
  });

  it("control: a link of every supported form resolves, and code fences are not scanned", async (t) => {
    assert.deepEqual(
      await scan(
        t,
        "# Doc\n\n## Process Isolation (`--isolated`)\n\n## Repeat\n\n### Repeat\n\n<a id=\"named\"></a>\n\n" +
          "[same](#process-isolation---isolated) [repeat](#repeat-1) [named](#named) [html](<guide.md>) [self](doc.md)\n" +
          "[guide](guide.md#setup---x) [line](guide.md#L2-L3) <a href=\"guide.md\">guide</a>\n" +
          "[tree](https://github.com/vikasagarwal101/scoutline/tree/main/docs) " +
          "[repo](https://github.com/vikasagarwal101/scoutline/blob/main/docs/configuration.md#investigation-judge)\n" +
          "[site](https://example.dev/a_(b)) [mail](mailto:a@example.dev)\n\n```bash\n# Not a heading\n[in](nowhere.md)\n```\n",
        { "guide.md": "# Guide\n\n## Setup (`--x`)\n\n```bash\n# 2. Comment\n```\n" },
      ),
      [],
    );
  });
});
