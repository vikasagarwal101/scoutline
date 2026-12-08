/**
 * Tests for the `github-release` public npm visibility gate in
 * `.github/workflows/publish.yml` and its operational notes in `RELEASING.md`.
 *
 * Extracts the `run` block from `.github/workflows/publish.yml` and runs it
 * with `bash` using `PATH`-stubbed `curl`, `date`, `sleep`, `gh`, and `npm`
 * (plus real `jq`). Never contacts live npm or GitHub.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..", "..", "..");
const PUBLISH_YML_PATH = path.join(REPO_ROOT, ".github", "workflows", "publish.yml");
const RELEASING_MD_PATH = path.join(REPO_ROOT, "RELEASING.md");

const TEST_VERSION = "0.27.1";
const TEST_TAG = `v${TEST_VERSION}`;
const TEST_SHA = "141cac5cb699884492cc3ef277bd5d93ca2459a1";
const OTHER_SHA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const TEST_REPO = "vikasagarwal101/scoutline";
const TEST_RUN_ID = "48146418046";
const METADATA_URL = `https://registry.npmjs.org/scoutline/${TEST_VERSION}`;
const TARBALL_URL = `https://registry.npmjs.org/scoutline/-/scoutline-${TEST_VERSION}.tgz`;
const INITIAL_EPOCH = 1_796_760_000;

function runCmd(cmd, args, options = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, options, (err, stdout, stderr) => {
      resolve({
        code: !err ? 0 : (typeof err.code === "number" ? err.code : null),
        stdout: String(stdout),
        stderr: String(stderr),
      });
    });
  });
}

async function extractGithubReleaseScript() {
  const raw = await fs.readFile(PUBLISH_YML_PATH, "utf8");
  const lines = raw.split(/\r?\n/);

  const jobIdx = lines.findIndex((line) => /^  github-release:\s*$/.test(line));
  assert.ok(jobIdx >= 0, "github-release job must exist in publish.yml");

  let jobEnd = lines.length;
  for (let i = jobIdx + 1; i < lines.length; i += 1) {
    if (/^  [a-zA-Z0-9_-]+:\s*$/.test(lines[i])) {
      jobEnd = i;
      break;
    }
  }
  const jobBlock = lines.slice(jobIdx, jobEnd).join("\n");

  const stepIdx = lines.findIndex(
    (line, idx) =>
      idx > jobIdx &&
      idx < jobEnd &&
      /^      - name:\s*Verify registry availability and create the GitHub release\s*$/.test(line),
  );
  assert.ok(stepIdx >= 0, "github-release verification step must exist");

  const runIdx = lines.findIndex((line, idx) => idx > stepIdx && idx < jobEnd && /^        run:\s*\|\s*$/.test(line));
  assert.ok(runIdx >= 0, "github-release verification step must have a multiline run block");

  const bodyLines = [];
  for (let i = runIdx + 1; i < jobEnd; i += 1) {
    const line = lines[i];
    if (line.trim() === "") {
      bodyLines.push("");
      continue;
    }
    if (!line.startsWith("          ")) break;
    bodyLines.push(line.slice(10));
  }
  return { raw, jobBlock, script: `${bodyLines.join("\n")}\n` };
}

const DATE_STUB = `#!/usr/bin/env bash
if [[ "\${1:-}" == "+%s" && $# -eq 1 ]]; then
  cat "$WORKFLOW_CLOCK_FILE"
  exit 0
fi
exec /usr/bin/date "$@"
`;

const SLEEP_STUB = `#!/usr/bin/env bash
set -euo pipefail
sec="\${1:-0}"
cur=$(cat "$WORKFLOW_CLOCK_FILE")
next=$((cur + sec))
printf '%s\\n' "$next" > "$WORKFLOW_CLOCK_FILE"
printf '{"kind":"cmd","cmd":"sleep","args":["%s"]}\\n' "$sec" >> "$WORKFLOW_CALL_LOG"
`;

const NPM_STUB = `#!/usr/bin/env bash
printf '{"kind":"cmd","cmd":"npm","args":[]}\\n' >> "$WORKFLOW_CALL_LOG"
echo "unexpected npm invocation in github-release job" >&2
exit 99
`;

const GH_STUB = `#!/usr/bin/env node
import * as fs from "node:fs";
const args = process.argv.slice(2);
const now = Number(fs.readFileSync(process.env.WORKFLOW_CLOCK_FILE, "utf8").trim());
fs.appendFileSync(process.env.WORKFLOW_CALL_LOG, JSON.stringify({ kind: "cmd", cmd: "gh", args, t: now }) + "\\n");
if (args[0] === "api") {
  process.stdout.write((process.env.WORKFLOW_TAG_SHA ?? "") + "\\n");
  process.exit(0);
}
if (args[0] === "release" && args[1] === "create") {
  process.stdout.write("https://github.com/example/releases/tag/" + args[2] + "\\n");
  process.exit(0);
}
process.exit(98);
`;

const CURL_STUB = `#!/usr/bin/env node
import * as fs from "node:fs";
const args = process.argv.slice(2);
const statePath = process.env.WORKFLOW_CURL_STATE;
const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
const clockPath = process.env.WORKFLOW_CLOCK_FILE;
const now = Number(fs.readFileSync(clockPath, "utf8").trim());
const elapsed = now - Number(process.env.WORKFLOW_START_EPOCH);

let isHead = false;
let outFile = "";
let writeFmt = "";
const headers = [];
let url = "";
for (let i = 0; i < args.length; i += 1) {
  const a = args[i];
  if (a === "--head") isHead = true;
  else if (a === "-o") outFile = args[++i];
  else if (a === "-w") writeFmt = args[++i];
  else if (a === "-H") headers.push(args[++i]);
  else if (a === "--proto" || a === "--connect-timeout" || a === "--max-time") i += 1;
  else if (!a.startsWith("-")) url = a;
}

fs.appendFileSync(
  process.env.WORKFLOW_CALL_LOG,
  JSON.stringify({ kind: "curl", method: isHead ? "HEAD" : "GET", url, headers, args, elapsed }) + "\\n",
);

let reply = state.defaultReply || { status: 404, body: '{"error":"Not found"}' };
for (const [idx, rule] of (state.rules || []).entries()) {
  if (rule.url && rule.url !== url) continue;
  if (rule.method && rule.method !== (isHead ? "HEAD" : "GET")) continue;
  if (rule.minElapsed !== undefined && elapsed < rule.minElapsed) continue;
  if (rule.maxElapsed !== undefined && elapsed >= rule.maxElapsed) continue;
  if (rule.once) {
    const usedKey = "used_" + idx;
    if (state[usedKey]) continue;
    state[usedKey] = true;
    fs.writeFileSync(statePath, JSON.stringify(state), "utf8");
  }
  reply = rule;
  break;
}

if (reply.advanceSeconds) fs.writeFileSync(clockPath, String(now + reply.advanceSeconds), "utf8");
if (reply.exitCode) {
  if (writeFmt === "%{http_code}") process.stdout.write("000");
  process.exit(reply.exitCode);
}
if (outFile && outFile !== "/dev/null" && reply.body !== undefined) {
  fs.writeFileSync(outFile, typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body), "utf8");
}
if (writeFmt === "%{http_code}") process.stdout.write(String(reply.status ?? 200));
`;

function validMetadata(version = TEST_VERSION, tarball = TARBALL_URL) {
  return { name: "scoutline", version, dist: { tarball } };
}

async function createFixture(curlState, tagSha = TEST_SHA) {
  const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), "scoutline-publish-wf-"));
  const binDir = path.join(baseDir, "bin");
  const runnerTemp = path.join(baseDir, "runner-temp");
  const artifactDir = path.join(runnerTemp, "scoutline-release");
  const homeDir = path.join(baseDir, "home");
  const tmpDir = path.join(baseDir, "tmp");
  const clockFile = path.join(baseDir, "clock.txt");
  const logFile = path.join(baseDir, "calls.jsonl");
  const curlStateFile = path.join(baseDir, "curl-state.json");

  await Promise.all([
    fs.mkdir(binDir, { recursive: true }),
    fs.mkdir(artifactDir, { recursive: true }),
    fs.mkdir(homeDir, { recursive: true }),
    fs.mkdir(tmpDir, { recursive: true }),
  ]);
  await fs.writeFile(path.join(artifactDir, "notes.md"), "- Fix npm visibility wait.\n", "utf8");
  await fs.writeFile(clockFile, String(INITIAL_EPOCH), "utf8");
  await fs.writeFile(logFile, "", "utf8");
  await fs.writeFile(curlStateFile, JSON.stringify(curlState), "utf8");

  const nodeShebang = `#!${process.execPath}\n`;
  for (const [name, src] of [
    ["date", DATE_STUB],
    ["sleep", SLEEP_STUB],
    ["npm", NPM_STUB],
    ["gh", GH_STUB.replace("#!/usr/bin/env node\n", nodeShebang)],
    ["curl", CURL_STUB.replace("#!/usr/bin/env node\n", nodeShebang)],
  ]) {
    await fs.writeFile(path.join(binDir, name), src, "utf8");
    await fs.chmod(path.join(binDir, name), 0o755);
  }

  return {
    env: {
      PATH: `${binDir}:/usr/bin:/bin`,
      HOME: homeDir,
      TMPDIR: tmpDir,
      RUNNER_TEMP: runnerTemp,
      SCOUTLINE_CONFIG_DIR: path.join(baseDir, "scoutline-config"),
      SCOUTLINE_ARTIFACTS_DIR: path.join(baseDir, "scoutline-artifacts"),
      GH_TOKEN: "stub-gh-token",
      GITHUB_REF: `refs/tags/${TEST_TAG}`,
      GITHUB_REF_NAME: TEST_TAG,
      GITHUB_SHA: TEST_SHA,
      GITHUB_REPOSITORY: TEST_REPO,
      GITHUB_RUN_ID: TEST_RUN_ID,
      WORKFLOW_START_EPOCH: String(INITIAL_EPOCH),
      WORKFLOW_CLOCK_FILE: clockFile,
      WORKFLOW_CALL_LOG: logFile,
      WORKFLOW_CURL_STATE: curlStateFile,
      WORKFLOW_TAG_SHA: tagSha,
    },
    async readLog() {
      const text = await fs.readFile(logFile, "utf8");
      return text.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
    },
    async elapsed() {
      return Number((await fs.readFile(clockFile, "utf8")).trim()) - INITIAL_EPOCH;
    },
    async close() {
      await fs.rm(baseDir, { recursive: true, force: true });
    },
  };
}

describe("publish.yml github-release npm visibility gate", () => {
  it("preserves workflow structure, syntax, docs, and immediate exact-version readiness", async () => {
    const { raw, jobBlock, script } = await extractGithubReleaseScript();
    assert.ok(raw.includes("package:") && raw.includes("npm:"));
    assert.match(jobBlock, /^\s*needs:\s*npm$/m);
    assert.match(jobBlock, /^\s*contents:\s*write$/m);
    assert.equal(jobBlock.includes("actions/checkout"), false);
    assert.equal(jobBlock.includes("actions/setup-node"), false);
    assert.equal(script.includes("NPM_REGISTRY_URL"), false);

    const syntax = await runCmd("bash", ["-n", "-c", script], { env: { PATH: "/usr/bin:/bin" } });
    assert.equal(syntax.code, 0, syntax.stderr);

    const doc = await fs.readFile(RELEASING_MD_PATH, "utf8");
    assert.match(doc, /20 minutes/);
    assert.match(doc, /https:\/\/registry\.npmjs\.org\/scoutline\/<version>/);
    assert.match(doc, /https:\/\/registry\.npmjs\.org\/scoutline\/-\/scoutline-<version>\.tgz/);
    assert.match(doc, /dist-tags\.latest/);
    assert.match(doc, /Re-run failed jobs/);

    const fx = await createFixture({
      rules: [
        { url: METADATA_URL, method: "GET", status: 200, body: validMetadata() },
        { url: TARBALL_URL, method: "HEAD", status: 200 },
      ],
    });
    try {
      const res = await runCmd("bash", ["-euo", "pipefail", "-c", script], { env: fx.env, timeout: 15_000 });
      assert.equal(res.code, 0, res.stderr);

      const log = await fx.readLog();
      const curlCalls = log.filter((e) => e.kind === "curl");
      assert.deepEqual(
        curlCalls.map((c) => `${c.method} ${c.url}`),
        [`GET ${METADATA_URL}`, `HEAD ${TARBALL_URL}`],
      );
      for (const call of curlCalls) {
        assert.ok(call.headers.includes("Cache-Control: no-cache"));
        assert.ok(call.headers.includes("Pragma: no-cache"));
        assert.ok(call.args.includes("--proto") && call.args.includes("=https"));
        assert.ok(call.args.includes("--tlsv1.2"));
      }
      assert.equal(log.filter((e) => e.kind === "cmd" && e.cmd === "sleep").length, 0);
      assert.equal(log.filter((e) => e.kind === "cmd" && e.cmd === "npm").length, 0);

      const ghCalls = log.filter((e) => e.kind === "cmd" && e.cmd === "gh");
      assert.equal(ghCalls.length, 2);
      assert.equal(ghCalls[0].args[0], "api");
      assert.equal(ghCalls[1].args[0], "release");
      assert.ok(ghCalls[1].args.includes("--verify-tag"));

      const idxMeta = log.findIndex((e) => e.kind === "curl" && e.url === METADATA_URL);
      const idxTarball = log.findIndex((e) => e.kind === "curl" && e.url === TARBALL_URL);
      const idxApi = log.findIndex((e) => e.kind === "cmd" && e.cmd === "gh" && e.args[0] === "api");
      const idxRel = log.findIndex((e) => e.kind === "cmd" && e.cmd === "gh" && e.args[0] === "release");
      assert.ok(idxMeta < idxTarball && idxTarball < idxApi && idxApi < idxRel);
    } finally {
      await fx.close();
    }
  });

  it("waits >50s through delayed 404 then metadata-before-tarball (where the pre-change 50s model fails)", async () => {
    const { script } = await extractGithubReleaseScript();
    const scenario = {
      rules: [
        { url: METADATA_URL, maxElapsed: 60, status: 404 },
        { url: METADATA_URL, minElapsed: 60, status: 200, body: validMetadata() },
        { url: TARBALL_URL, maxElapsed: 75, status: 404 },
        { url: TARBALL_URL, minElapsed: 75, status: 200 },
      ],
    };

    const oldFx = await createFixture(scenario);
    try {
      const oldModel = `
        set -euo pipefail
        version=\${GITHUB_REF_NAME#v}
        for attempt in {1..6}; do
          code=$(curl -sS -o /dev/null -w '%{http_code}' "https://registry.npmjs.org/scoutline/$version")
          if [[ "$code" == "200" ]]; then
            gh release create "$GITHUB_REF_NAME" --repo "$GITHUB_REPOSITORY" --verify-tag --title "$version" --notes-file "$RUNNER_TEMP/scoutline-release/notes.md"
            exit 0
          fi
          if (( attempt < 6 )); then sleep 10; fi
        done
        exit 1
      `;
      const oldRes = await runCmd("bash", ["-c", oldModel], { env: oldFx.env, timeout: 15_000 });
      assert.equal(oldRes.code, 1);
      assert.equal(await oldFx.elapsed(), 50);
    } finally {
      await oldFx.close();
    }

    const fx = await createFixture(scenario);
    try {
      const res = await runCmd("bash", ["-euo", "pipefail", "-c", script], { env: fx.env, timeout: 15_000 });
      assert.equal(res.code, 0, res.stderr);
      assert.equal(await fx.elapsed(), 75);

      const log = await fx.readLog();
      assert.deepEqual(
        log.filter((e) => e.kind === "cmd" && e.cmd === "sleep").map((s) => s.args[0]),
        ["15", "15", "15", "15", "15"],
      );
      const ghCalls = log.filter((e) => e.kind === "cmd" && e.cmd === "gh");
      assert.equal(ghCalls.length, 2);
      assert.equal(ghCalls[0].t, INITIAL_EPOCH + 75);
      assert.equal(log.filter((e) => e.kind === "cmd" && e.cmd === "npm").length, 0);
    } finally {
      await fx.close();
    }
  });

  it("retries 408/429/5xx and transient curl transport failures (7, 28, 56) then succeeds", async () => {
    const { script } = await extractGithubReleaseScript();
    const fx = await createFixture({
      rules: [
        { url: METADATA_URL, once: true, status: 429 },
        { url: METADATA_URL, once: true, status: 408 },
        { url: METADATA_URL, once: true, status: 503 },
        { url: METADATA_URL, once: true, exitCode: 28, advanceSeconds: 10 },
        { url: METADATA_URL, once: true, exitCode: 7 },
        { url: METADATA_URL, status: 200, body: validMetadata() },
        { url: TARBALL_URL, once: true, status: 502 },
        { url: TARBALL_URL, once: true, exitCode: 56 },
        { url: TARBALL_URL, status: 200 },
      ],
    });
    try {
      const res = await runCmd("bash", ["-euo", "pipefail", "-c", script], { env: fx.env, timeout: 15_000 });
      assert.equal(res.code, 0, res.stderr);
      const log = await fx.readLog();
      assert.equal(log.filter((e) => e.kind === "cmd" && e.cmd === "sleep").length, 7);
      assert.equal(log.filter((e) => e.kind === "cmd" && e.cmd === "gh").length, 2);
      assert.equal(log.filter((e) => e.kind === "cmd" && e.cmd === "npm").length, 0);
    } finally {
      await fx.close();
    }
  });

  it("exhausts the bounded ~20m deadline cleanly without calling gh or npm", async () => {
    const { script } = await extractGithubReleaseScript();
    const fx = await createFixture({ defaultReply: { status: 404, advanceSeconds: 10 } });
    try {
      const res = await runCmd("bash", ["-euo", "pipefail", "-c", script], { env: fx.env, timeout: 25_000 });
      assert.equal(res.code, 1);
      const elapsed = await fx.elapsed();
      assert.ok(elapsed >= 1185 && elapsed <= 1200, `expected ~20m deadline, got ${elapsed}s`);
      assert.match(res.stderr, /Timed out after \d+s/);
      assert.match(res.stderr, new RegExp(`Tag ${TEST_TAG} at ${TEST_SHA}`));
      assert.match(res.stderr, new RegExp(`${TEST_REPO}/actions/runs/${TEST_RUN_ID}`));
      assert.match(res.stderr, /upload already completed/i);
      assert.match(res.stderr, /only rerun failed jobs/i);

      const log = await fx.readLog();
      assert.equal(log.filter((e) => e.kind === "cmd" && e.cmd === "gh").length, 0);
      assert.equal(log.filter((e) => e.kind === "cmd" && e.cmd === "npm").length, 0);
    } finally {
      await fx.close();
    }
  });

  it("fails immediately without retrying on terminal auth, transport, or invalid metadata", async () => {
    const { script } = await extractGithubReleaseScript();
    const cases = [
      [{ url: METADATA_URL, status: 401 }, /metadata authorization failed \(HTTP 401\)/],
      [
        { url: METADATA_URL, status: 200, body: validMetadata() },
        { url: TARBALL_URL, status: 403 },
        /tarball authorization failed \(HTTP 403\)/,
      ],
      [{ url: METADATA_URL, status: 410 }, /metadata returned terminal HTTP 410/],
      [{ url: METADATA_URL, exitCode: 60 }, /metadata terminal transport error \(curl exit 60\)/],
      [{ url: METADATA_URL, status: 200, body: "<html>login</html>" }, /Malformed or unexpected npm metadata/],
      [
        { url: METADATA_URL, status: 200, body: { ...validMetadata(), name: "other-pkg" } },
        /Malformed or unexpected npm metadata/,
      ],
      [
        { url: METADATA_URL, status: 200, body: validMetadata("0.26.0", TARBALL_URL) },
        /Malformed or unexpected npm metadata/,
      ],
      [
        {
          url: METADATA_URL,
          status: 200,
          body: validMetadata(TEST_VERSION, "https://staging.registry.npmjs.org/scoutline/-/scoutline-0.27.1.tgz"),
        },
        /Malformed or unexpected npm metadata/,
      ],
    ];

    for (const entry of cases) {
      const msg = entry.at(-1);
      const rules = entry.slice(0, -1);
      const fx = await createFixture({ rules });
      try {
        const res = await runCmd("bash", ["-euo", "pipefail", "-c", script], { env: fx.env, timeout: 15_000 });
        assert.equal(res.code, 1);
        assert.match(res.stderr, msg);
        assert.match(res.stderr, /upload already completed/i);

        const log = await fx.readLog();
        assert.equal(log.filter((e) => e.kind === "cmd" && e.cmd === "sleep").length, 0);
        assert.equal(log.filter((e) => e.kind === "cmd" && e.cmd === "gh").length, 0);
        assert.equal(log.filter((e) => e.kind === "cmd" && e.cmd === "npm").length, 0);
      } finally {
        await fx.close();
      }
    }
  });

  it("aborts before gh release create when the tag SHA check detects a mismatch", async () => {
    const { script } = await extractGithubReleaseScript();
    const fx = await createFixture(
      {
        rules: [
          { url: METADATA_URL, status: 200, body: validMetadata() },
          { url: TARBALL_URL, status: 200 },
        ],
      },
      OTHER_SHA,
    );
    try {
      const res = await runCmd("bash", ["-euo", "pipefail", "-c", script], { env: fx.env, timeout: 15_000 });
      assert.equal(res.code, 1);
      assert.match(res.stderr, new RegExp(`SHA '${OTHER_SHA}' does not match '${TEST_SHA}'`));
      assert.match(res.stderr, /upload already completed/i);

      const log = await fx.readLog();
      const ghCalls = log.filter((e) => e.kind === "cmd" && e.cmd === "gh");
      assert.equal(ghCalls.length, 1);
      assert.equal(ghCalls[0].args[0], "api");
      assert.equal(log.filter((e) => e.kind === "cmd" && e.cmd === "npm").length, 0);
    } finally {
      await fx.close();
    }
  });
});
