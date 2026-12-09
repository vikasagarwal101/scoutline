/**
 * Offline tests for the `github-release` npm visibility gate in
 * `.github/workflows/publish.yml` and its notes in `RELEASING.md`.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const PUBLISH_YML_PATH = path.join(REPO_ROOT, ".github", "workflows", "publish.yml");
const CI_YML_PATH = path.join(REPO_ROOT, ".github", "workflows", "ci.yml");
const RELEASING_MD_PATH = path.join(REPO_ROOT, "RELEASING.md");

const VER = "0.27.1";
const TAG = `v${VER}`;
const SHA = "141cac5cb699884492cc3ef277bd5d93ca2459a1";
const REPO = "vikasagarwal101/scoutline";
const RUN_ID = "48146418046";
const META_URL = `https://registry.npmjs.org/scoutline/${VER}`;
const TGZ_URL = `https://registry.npmjs.org/scoutline/-/scoutline-${VER}.tgz`;
const EPOCH0 = 1_796_760_000;
const VALID_META = { name: "scoutline", version: VER, dist: { tarball: TGZ_URL } };

const runCmd = (cmd, args, options = {}) =>
  new Promise((resolve) =>
    execFile(cmd, args, options, (err, stdout, stderr) =>
      resolve({ code: err ? (typeof err.code === "number" ? err.code : null) : 0, stdout: String(stdout), stderr: String(stderr) }),
    ),
  );

function shellStep(workflow, name) {
  const lines = workflow.split(/\r?\n/);
  const start = lines.indexOf(`      - name: ${name}`);
  assert.notEqual(start, -1, name);
  const end = lines.findIndex((line, index) => index > start && /^      - /.test(line));
  const step = lines.slice(start, end === -1 ? undefined : end);
  const run = step.indexOf("        run: |");
  assert.notEqual(run, -1, name);
  const script = [];
  for (const line of step.slice(run + 1)) {
    if (line && !line.startsWith("          ")) break;
    script.push(line.slice(10));
  }
  return script.join("\n");
}

async function artifactFixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "scoutline-ci-artifact-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const pkg = path.join(root, "packages", "scoutline");
  const tmp = path.join(root, "runner");
  const bin = path.join(root, "bin");
  const home = path.join(root, "home");
  const output = path.join(root, "output");
  await Promise.all([fs.mkdir(pkg, { recursive: true }), fs.mkdir(tmp), fs.mkdir(bin), fs.mkdir(home)]);
  const env = {
    PATH: [bin, path.dirname(process.execPath), "/usr/bin", "/bin"].join(path.delimiter),
    HOME: home, GITHUB_WORKSPACE: root, RUNNER_TEMP: tmp, GITHUB_OUTPUT: output,
    GITHUB_REPOSITORY: REPO, GITHUB_REF_NAME: TAG, GITHUB_REF: `refs/tags/${TAG}`,
    GITHUB_RUN_ID: RUN_ID, GITHUB_RUN_ATTEMPT: "2", CI_RUN_ID: RUN_ID, CI_RUN_ATTEMPT: "2",
    npm_config_userconfig: "/dev/null", RELEASE_VERSION: VER,
  };
  const git = async (...args) => {
    const result = await runCmd("git", args, { cwd: root, env });
    assert.equal(result.code, 0, result.stderr);
    return result.stdout.trim();
  };
  const manifest = path.join(pkg, "package.json");
  const metadata = {
    name: "scoutline", version: "0.27.0", type: "module",
    bin: { scoutline: "bin/scoutline.js" }, main: "./dist/index.js", files: ["bin", "dist"],
  };
  await Promise.all([fs.mkdir(path.join(pkg, "bin")), fs.mkdir(path.join(pkg, "dist"))]);
  await fs.writeFile(path.join(pkg, "bin", "scoutline.js"), "#!/usr/bin/env node\nimport '../dist/index.js';\n", { mode: 0o755 });
  await fs.writeFile(path.join(pkg, "dist", "index.js"), "console.log('Synthetic Scoutline CLI');\n");
  await fs.writeFile(manifest, JSON.stringify(metadata));
  await git("init", "-q");
  await git("config", "user.name", "Synthetic release CI");
  await git("config", "user.email", "release@example.test");
  await git("add", ".");
  await git("commit", "-qm", "Previous version");
  await fs.writeFile(manifest, JSON.stringify({ ...metadata, version: VER }));
  await fs.writeFile(path.join(root, "CHANGELOG.md"), `## [Unreleased]\n\n## [${VER}] - 2026-12-09\n\n- Synthetic release.\n`);
  await git("add", "packages", "CHANGELOG.md");
  await git("commit", "-qm", "Version bump");
  env.GITHUB_SHA = await git("rev-parse", "HEAD");
  await git("update-ref", "refs/remotes/origin/main", env.GITHUB_SHA);
  await git("tag", TAG);
  const shell = (script, extra = {}) =>
    runCmd("bash", ["-euo", "pipefail", "-c", script], { cwd: pkg, env: { ...env, ...extra }, timeout: 15_000 });
  return { tmp, bin, output, env, git, shell, manifest };
}

describe("handoff of the tested release tarball", () => {
  it("builds once in CI and selects main version bumps with release notes", async (t) => {
    const ci = await fs.readFile(CI_YML_PATH, "utf8");
    assert.equal(ci.match(/run: npm run build\b/g)?.length, 1);
    assert.match(ci, /if: github\.event_name == 'push' && github\.ref == 'refs\/heads\/main'/);
    assert.match(ci, /run: node scripts\/store-census\.mjs/);
    assert.match(ci, /if: steps\.release\.outputs\.version != ''\n\s+run: node --test tests\/\*\.test\.js/);
    const identify = shellStep(ci, "Identify a release version");
    const fx = await artifactFixture(t);
    assert.equal((await fx.shell(identify)).code, 0);
    assert.equal(await fs.readFile(fx.output, "utf8"), `version=${VER}\n`);
    await fx.git("commit", "--allow-empty", "-qm", "Ordinary main commit");
    await fs.writeFile(fx.output, "");
    assert.equal((await fx.shell(identify)).code, 0);
    assert.equal(await fs.readFile(fx.output, "utf8"), "");
    await fs.writeFile(fx.manifest, JSON.stringify({ name: "scoutline", version: "0.27.3" }));
    await fx.git("add", "packages");
    await fx.git("commit", "-qm", "Version bump without release notes");
    assert.equal((await fx.shell(identify)).code, 0);
    assert.equal(await fs.readFile(fx.output, "utf8"), "");
  });

  it("selects a unique successful main push run for the exact tagged SHA", async (t) => {
    const publish = await fs.readFile(PUBLISH_YML_PATH, "utf8");
    assert.match(publish, /run-id: \$\{\{ steps\.ci\.outputs\.run-id \}\}/);
    assert.match(publish, /name: scoutline-release-\$\{\{ github\.sha \}\}-\$\{\{ steps\.ci\.outputs\.run-attempt \}\}/);
    assert.doesNotMatch(publish, /npm ci|npm run test:offline|node --test|npm pack/);
    const select = shellStep(publish, "Verify the exact release commit and CI result");
    const fx = await artifactFixture(t);
    await fs.writeFile(path.join(fx.bin, "gh"), '#!/bin/sh\ncase "$*" in *"--commit $GITHUB_SHA"*) printf "%s\\n" "$TEST_RUNS" ;; *) exit 88 ;; esac\n', { mode: 0o755 });
    const success = {
      databaseId: Number(RUN_ID), attempt: 2, headSha: fx.env.GITHUB_SHA, headBranch: "main",
      event: "push", workflowName: "ci", status: "completed", conclusion: "success",
    };
    const result = await fx.shell(select, { TEST_RUNS: JSON.stringify([success]) });
    assert.equal(result.code, 0, result.stderr);
    assert.equal(await fs.readFile(fx.output, "utf8"), `run-id=${RUN_ID}\nrun-attempt=2\n`);
    for (const [runs, diagnostic] of [
      [[], /No main CI push run found/],
      [[success, success], /Multiple main CI push runs found/],
      [[{ ...success, status: "in_progress", conclusion: "" }], /is still "in_progress"/],
      [[{ ...success, conclusion: "failure" }], /concluded "failure"/],
      [[{ ...success, conclusion: "cancelled" }], /concluded "cancelled"/],
      [[{ ...success, headSha: SHA }], /does not match the release commit/],
      [[{ ...success, event: "pull_request" }], /does not match the release commit/],
      [[{ ...success, headBranch: "other" }], /does not match the release commit/],
      [[{ ...success, databaseId: "old-run" }], /invalid run metadata/],
      [[{ ...success, attempt: 0 }], /invalid run metadata/],
      [{}, /expected a CI run list/],
    ]) {
      await fs.writeFile(fx.output, "");
      const refused = await fx.shell(select, { TEST_RUNS: JSON.stringify(runs) });
      assert.equal(refused.code, 1, refused.stderr);
      assert.match(refused.stderr, diagnostic);
      assert.equal(await fs.readFile(fx.output, "utf8"), "");
    }
  });

  it("verifies the tested tarball's contents, package identity, and CI manifest independently", async (t) => {
    const [ci, publish] = await Promise.all([fs.readFile(CI_YML_PATH, "utf8"), fs.readFile(PUBLISH_YML_PATH, "utf8")]);
    const pack = shellStep(ci, "Pack the tested release");
    const verify = shellStep(publish, "Verify the CI release artifact");
    const fx = await artifactFixture(t);
    const result = await fx.shell(pack);
    assert.equal(result.code, 0, result.stderr);
    const dir = path.join(fx.tmp, "scoutline-release");
    const tarball = path.join(dir, `scoutline-${VER}.tgz`);
    const notes = path.join(dir, "notes.md");
    const manifest = path.join(dir, "manifest.json");
    const metadata = JSON.parse(await fs.readFile(manifest, "utf8"));
    const unpacked = path.join(fx.tmp, "unpacked");
    const packageDir = path.join(unpacked, "package");
    const packageJson = path.join(packageDir, "package.json");
    await fs.mkdir(unpacked);
    const extract = await runCmd("tar", ["-xzf", tarball, "-C", unpacked]);
    assert.equal(extract.code, 0, extract.stderr);
    await fs.access(path.join(packageDir, "bin/scoutline.js"), fs.constants.X_OK);
    assert.match(await fs.readFile(path.join(packageDir, "dist/index.js"), "utf8"), /Synthetic Scoutline CLI/);

    assert.equal((await fx.shell(verify)).code, 0);
    for (const change of [
      { schemaVersion: 2 }, { name: "different-package" }, { version: "0.0.0" },
      { commit: SHA }, { runId: "1" }, { runAttempt: "1" },
    ]) {
      await fs.writeFile(manifest, JSON.stringify({ ...metadata, ...change }));
      assert.equal((await fx.shell(verify)).code, 1, JSON.stringify(change));
    }
    await fs.writeFile(manifest, JSON.stringify(metadata));

    const original = await fs.readFile(tarball);
    await fs.appendFile(tarball, "unexpected bytes");
    assert.equal((await fx.shell(verify)).code, 1, "changed tarball bytes");
    await fs.writeFile(tarball, original);
    const originalNotes = await fs.readFile(notes);
    await fs.appendFile(notes, "unexpected note");
    assert.equal((await fx.shell(verify)).code, 1, "changed notes bytes");
    await fs.writeFile(notes, originalNotes);

    const repack = async () => {
      const result = await runCmd("tar", ["-czf", tarball, "-C", unpacked, "package"]);
      assert.equal(result.code, 0, result.stderr);
      const tarballSha256 = createHash("sha256").update(await fs.readFile(tarball)).digest("hex");
      await fs.writeFile(manifest, JSON.stringify({ ...metadata, tarballSha256 }));
    };
    await repack();
    assert.equal((await fx.shell(verify)).code, 0, "repacked control with matching checksums");
    const packageMetadata = JSON.parse(await fs.readFile(packageJson, "utf8"));
    for (const change of [{ name: "different-package" }, { version: "0.0.0" }, { bin: {} }]) {
      await fs.writeFile(packageJson, JSON.stringify({ ...packageMetadata, ...change }));
      await repack();
      assert.equal((await fx.shell(verify)).code, 1, JSON.stringify(change));
    }
    await fs.writeFile(packageJson, JSON.stringify(packageMetadata));
    for (const file of ["bin/scoutline.js", "dist/index.js"]) {
      const entry = path.join(packageDir, file);
      const bytes = await fs.readFile(entry);
      const { mode } = await fs.stat(entry);
      await fs.unlink(entry);
      await repack();
      assert.notEqual((await fx.shell(verify)).code, 0, `missing ${file} with matching checksums`);
      await fs.writeFile(entry, bytes, { mode });
    }
  });
});

async function extractReleaseGate() {
  const raw = await fs.readFile(PUBLISH_YML_PATH, "utf8");
  const lines = raw.split(/\r?\n/);
  const jobStart = lines.findIndex((l) => /^  github-release:\s*$/.test(l));
  const nextJob = lines.findIndex((l, i) => i > jobStart && /^  [a-zA-Z0-9_-]+:\s*$/.test(l));
  const jobLines = lines.slice(jobStart, nextJob === -1 ? lines.length : nextJob);
  const runIdx = jobLines.findIndex((l) => /^        run:\s*\|\s*$/.test(l));
  const body = [];
  for (let i = runIdx + 1; i < jobLines.length; i += 1) {
    if (jobLines[i].trim() === "") { body.push(""); continue; }
    if (!jobLines[i].startsWith("          ")) break;
    body.push(jobLines[i].slice(10));
  }
  return { raw, jobBlock: jobLines.join("\n"), script: `${body.join("\n")}\n` };
}

const DATE_STUB = `#!/usr/bin/env bash\n[[ "\${1:-}" == "+%s" && $# -eq 1 ]] && exec cat "$WF_CLOCK"\nexec /usr/bin/date "$@"\n`;
const SLEEP_STUB = `#!/usr/bin/env bash\nset -euo pipefail\ncur=$(cat "$WF_CLOCK"); echo $((cur + \${1:-0})) > "$WF_CLOCK"\nprintf '{"k":"sleep","s":"%s"}\\n' "\${1:-0}" >> "$WF_LOG"\n`;
const NPM_STUB = `#!/usr/bin/env bash\necho '{"k":"npm"}' >> "$WF_LOG"; exit 99\n`;
const GH_STUB = `#!/usr/bin/env node
import * as fs from "node:fs";
const args = process.argv.slice(2);
fs.appendFileSync(process.env.WF_LOG, JSON.stringify({ k: "gh", args, t: Number(fs.readFileSync(process.env.WF_CLOCK, "utf8")) }) + "\\n");
if (args[0] === "api") { console.log(process.env.WF_TAG_SHA ?? ""); process.exit(0); }
if (args[0] === "release" && args[1] === "create") { process.exit(0); }
process.exit(98);
`;
const CURL_STUB = `#!/usr/bin/env node
import * as fs from "node:fs";
const args = process.argv.slice(2);
const state = JSON.parse(fs.readFileSync(process.env.WF_CURL, "utf8"));
const now = Number(fs.readFileSync(process.env.WF_CLOCK, "utf8"));
const elapsed = now - Number(process.env.WF_EPOCH0);
let isHead = false, outFile = "", writeFmt = "", url = "";
const headers = [];
for (let i = 0; i < args.length; i += 1) {
  const a = args[i];
  if (a === "--head") isHead = true;
  else if (a === "-o") outFile = args[++i];
  else if (a === "-w") writeFmt = args[++i];
  else if (a === "-H") headers.push(args[++i]);
  else if (a === "--proto" || a === "--connect-timeout" || a === "--max-time") i += 1;
  else if (!a.startsWith("-")) url = a;
}
fs.appendFileSync(process.env.WF_LOG, JSON.stringify({ k: "curl", m: isHead ? "HEAD" : "GET", url, headers, args, elapsed }) + "\\n");
let reply = state.queue?.length ? state.queue.shift() : (state.fallback || { status: 404 });
if (state.byTime) reply = state.byTime.find((r) => (!r.url || r.url === url) && (r.min === undefined || elapsed >= r.min) && (r.max === undefined || elapsed < r.max)) || reply;
fs.writeFileSync(process.env.WF_CURL, JSON.stringify(state));
if (reply.advance) fs.writeFileSync(process.env.WF_CLOCK, String(now + reply.advance));
if (reply.exit) { if (writeFmt === "%{http_code}") process.stdout.write("000"); process.exit(reply.exit); }
if (outFile && outFile !== "/dev/null" && reply.body !== undefined) {
  fs.writeFileSync(outFile, typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body));
}
if (writeFmt === "%{http_code}") process.stdout.write(String(reply.status ?? 200));
`;

async function createFixture(curlState, tagSha = SHA) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scoutline-pw-"));
  const bin = path.join(dir, "bin"), rt = path.join(dir, "rt"), art = path.join(rt, "scoutline-release");
  const clock = path.join(dir, "clock"), log = path.join(dir, "log"), curl = path.join(dir, "curl.json");
  await Promise.all([fs.mkdir(bin), fs.mkdir(art, { recursive: true }), fs.mkdir(path.join(dir, "h")), fs.mkdir(path.join(dir, "t"))]);
  await fs.writeFile(path.join(art, "notes.md"), "- Fix npm visibility wait.\n");
  await fs.writeFile(clock, String(EPOCH0));
  await fs.writeFile(log, "");
  await fs.writeFile(curl, JSON.stringify(curlState));
  const shebang = `#!${process.execPath}\n`;
  for (const [n, s] of [["date", DATE_STUB], ["sleep", SLEEP_STUB], ["npm", NPM_STUB], ["gh", GH_STUB], ["curl", CURL_STUB]]) {
    const p = path.join(bin, n);
    await fs.writeFile(p, s.replace("#!/usr/bin/env node\n", shebang));
    await fs.chmod(p, 0o755);
  }
  return {
    env: {
      PATH: `${bin}:/usr/bin:/bin`, HOME: path.join(dir, "h"), TMPDIR: path.join(dir, "t"), RUNNER_TEMP: rt,
      SCOUTLINE_CONFIG_DIR: path.join(dir, "cfg"), SCOUTLINE_ARTIFACTS_DIR: path.join(dir, "art"),
      GH_TOKEN: "stub", GITHUB_REF: `refs/tags/${TAG}`, GITHUB_REF_NAME: TAG, GITHUB_SHA: SHA,
      GITHUB_REPOSITORY: REPO, GITHUB_RUN_ID: RUN_ID,
      WF_EPOCH0: String(EPOCH0), WF_CLOCK: clock, WF_LOG: log, WF_CURL: curl, WF_TAG_SHA: tagSha,
    },
    readLog: async () => (await fs.readFile(log, "utf8")).trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)),
    elapsed: async () => Number((await fs.readFile(clock, "utf8")).trim()) - EPOCH0,
    close: () => fs.rm(dir, { recursive: true, force: true }),
  };
}

describe("publish.yml github-release npm visibility gate", () => {
  it("preserves workflow structure, passes bash -n, documents behavior, and succeeds on immediate readiness", async () => {
    const { raw, jobBlock, script } = await extractReleaseGate();
    assert.ok(raw.includes("package:") && raw.includes("npm:"));
    assert.match(jobBlock, /^\s*needs:\s*npm$/m);
    assert.match(jobBlock, /^\s*contents:\s*write$/m);
    assert.equal(jobBlock.includes("actions/checkout"), false);
    assert.equal(jobBlock.includes("actions/setup-node"), false);
    assert.equal((await runCmd("bash", ["-n", "-c", script], { env: { PATH: "/usr/bin:/bin" } })).code, 0);

    const doc = await fs.readFile(RELEASING_MD_PATH, "utf8");
    assert.match(doc, /20 minutes/);
    assert.match(doc, /dist-tags\.latest/);
    assert.match(doc, /Re-run failed jobs/);
    assert.match(doc, /existing CI run for the tagged commit/);
    assert.match(doc, /gh run rerun <ci-run-id>/);

    const fx = await createFixture({ queue: [{ status: 200, body: VALID_META }, { status: 200 }] });
    try {
      const res = await runCmd("bash", ["-euo", "pipefail", "-c", script], { env: fx.env, timeout: 15_000 });
      assert.equal(res.code, 0, res.stderr);
      const log = await fx.readLog();
      const curls = log.filter((e) => e.k === "curl");
      assert.deepEqual(curls.map((c) => `${c.m} ${c.url}`), [`GET ${META_URL}`, `HEAD ${TGZ_URL}`]);
      for (const c of curls) {
        assert.ok(c.headers.includes("Cache-Control: no-cache") && c.headers.includes("Pragma: no-cache"));
        assert.ok(c.args.includes("--proto") && c.args.includes("=https") && c.args.includes("--tlsv1.2"));
      }
      assert.equal(log.filter((e) => e.k === "sleep" || e.k === "npm").length, 0);
      assert.deepEqual(log.filter((e) => e.k === "gh").map((g) => g.args[0]), ["api", "release"]);
      assert.ok(log.findLastIndex((e) => e.k === "curl") < log.findIndex((e) => e.k === "gh"));
    } finally {
      await fx.close();
    }
  });

  it("handles >50s delayed 404 + metadata-before-tarball (where 50s model fails) and transient retries", async () => {
    const { script } = await extractReleaseGate();
    const byTime = [
      { url: META_URL, max: 60, status: 404 },
      { url: META_URL, min: 60, status: 200, body: VALID_META },
      { url: TGZ_URL, max: 75, status: 404 },
      { url: TGZ_URL, min: 75, status: 200 },
    ];

    const oldFx = await createFixture({ byTime });
    try {
      const oldModel = `for a in {1..6}; do [[ $(curl -sS -o /dev/null -w '%{http_code}' ${META_URL}) == 200 ]] && exit 0; ((a<6)) && sleep 10; done; exit 1`;
      assert.equal((await runCmd("bash", ["-c", oldModel], { env: oldFx.env })).code, 1);
      assert.equal(await oldFx.elapsed(), 50);
    } finally {
      await oldFx.close();
    }

    const delayedFx = await createFixture({ byTime });
    try {
      const res = await runCmd("bash", ["-euo", "pipefail", "-c", script], { env: delayedFx.env, timeout: 15_000 });
      assert.equal(res.code, 0, res.stderr);
      assert.equal(await delayedFx.elapsed(), 75);
      const log = await delayedFx.readLog();
      assert.equal(log.filter((e) => e.k === "sleep").length, 5);
      const ghCalls = log.filter((e) => e.k === "gh");
      assert.deepEqual(ghCalls.map((g) => g.args[0]), ["api", "release"]);
      assert.equal(ghCalls[0].t, EPOCH0 + 75);
      assert.equal(log.filter((e) => e.k === "npm").length, 0);
    } finally {
      await delayedFx.close();
    }

    const retryFx = await createFixture({
      queue: [
        { status: 429 }, { status: 408 }, { status: 503 }, { exit: 28, advance: 10 }, { exit: 7 },
        { status: 200, body: VALID_META }, { status: 502 },
        { status: 200, body: VALID_META }, { exit: 56 },
        { status: 200, body: VALID_META }, { status: 200 },
      ],
    });
    try {
      const res = await runCmd("bash", ["-euo", "pipefail", "-c", script], { env: retryFx.env, timeout: 15_000 });
      assert.equal(res.code, 0, res.stderr);
      const log = await retryFx.readLog();
      assert.equal(log.filter((e) => e.k === "sleep").length, 7);
      assert.equal(log.filter((e) => e.k === "gh").length, 2);
      assert.equal(log.filter((e) => e.k === "npm").length, 0);
    } finally {
      await retryFx.close();
    }
  });

  it("exhausts the bounded ~20m deadline cleanly with tag, SHA, and run link", async () => {
    const { script } = await extractReleaseGate();
    const fx = await createFixture({ fallback: { status: 404, advance: 10 } });
    try {
      const res = await runCmd("bash", ["-euo", "pipefail", "-c", script], { env: fx.env, timeout: 25_000 });
      assert.equal(res.code, 1);
      const elapsed = await fx.elapsed();
      assert.ok(elapsed >= 1185 && elapsed <= 1200, `expected ~20m bound, got ${elapsed}s`);
      assert.match(res.stderr, /Timed out after \d+s/);
      assert.match(res.stderr, new RegExp(`Tag ${TAG} at ${SHA}.*${REPO}/actions/runs/${RUN_ID}`));
      assert.match(res.stderr, /upload already completed.*only rerun failed jobs/i);
      const log = await fx.readLog();
      assert.equal(log.filter((e) => e.k === "gh" || e.k === "npm").length, 0);
    } finally {
      await fx.close();
    }
  });

  it("fails immediately on terminal auth, transport, or invalid metadata", async () => {
    const { script } = await extractReleaseGate();
    const cases = [
      [{ status: 401 }, /authorization failed \(HTTP 401\)/],
      [{ status: 200, body: VALID_META }, { status: 403 }, /authorization failed \(HTTP 403\)/],
      [{ status: 410 }, /terminal HTTP 410/],
      [{ exit: 60 }, /terminal transport error \(curl exit 60\)/],
      [{ status: 200, body: "<html>" }, /Malformed or unexpected npm metadata/],
      [{ status: 200, body: { ...VALID_META, name: "other" } }, /Malformed or unexpected npm metadata/],
      [{ status: 200, body: { ...VALID_META, version: "0.26.0" } }, /Malformed or unexpected npm metadata/],
      [{ status: 200, body: { ...VALID_META, dist: { tarball: "https://staging.registry.npmjs.org/x.tgz" } } }, /Malformed or unexpected npm metadata/],
    ];
    for (const c of cases) {
      const msg = c.at(-1);
      const fx = await createFixture({ queue: c.slice(0, -1) });
      try {
        const res = await runCmd("bash", ["-euo", "pipefail", "-c", script], { env: fx.env, timeout: 15_000 });
        assert.equal(res.code, 1);
        assert.match(res.stderr, msg);
        assert.match(res.stderr, /upload already completed/i);
        const log = await fx.readLog();
        assert.equal(log.filter((e) => e.k === "sleep" || e.k === "gh" || e.k === "npm").length, 0);
      } finally {
        await fx.close();
      }
    }
  });

  it("aborts before gh release create when the tag SHA check mismatches", async () => {
    const { script } = await extractReleaseGate();
    const fx = await createFixture({ queue: [{ status: 200, body: VALID_META }, { status: 200 }] }, "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    try {
      const res = await runCmd("bash", ["-euo", "pipefail", "-c", script], { env: fx.env, timeout: 15_000 });
      assert.equal(res.code, 1);
      assert.match(res.stderr, new RegExp(`SHA 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' does not match '${SHA}'`));
      assert.match(res.stderr, /upload already completed/i);
      const log = await fx.readLog();
      assert.deepEqual(log.filter((e) => e.k === "gh").map((g) => g.args[0]), ["api"]);
      assert.equal(log.filter((e) => e.k === "npm").length, 0);
    } finally {
      await fx.close();
    }
  });
});
