/**
 * Focused tests for the `github-release` public npm visibility gate in
 * `.github/workflows/publish.yml` and its operational notes in `RELEASING.md`.
 *
 * Extracts the exact `run` block from `.github/workflows/publish.yml` and runs
 * it with `bash` using `PATH`-stubbed `curl`, `date`, `sleep`, `gh`, and `npm`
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
const METADATA_URL = `https://registry.npmjs.org/scoutline/${TEST_VERSION}`;
const TARBALL_URL = `https://registry.npmjs.org/scoutline/-/scoutline-${TEST_VERSION}.tgz`;
const INITIAL_EPOCH = 1_796_760_000;

function runCmd(cmd, args, options = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, options, (err, stdout, stderr) => {
      resolve({
        code: !err ? 0 : (typeof err.code === "number" ? err.code : null),
        signal: err?.signal ?? null,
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

const DATE_STUB_SOURCE = `#!/usr/bin/env bash
if [[ "\${1:-}" == "+%s" && $# -eq 1 ]]; then
  cat "$WORKFLOW_CLOCK_FILE"
  exit 0
fi
exec /usr/bin/date "$@"
`;

const SLEEP_STUB_SOURCE = `#!/usr/bin/env bash
set -euo pipefail
sec="\${1:-0}"
cur=$(cat "$WORKFLOW_CLOCK_FILE")
next=$((cur + sec))
printf '%s\\n' "$next" > "$WORKFLOW_CLOCK_FILE"
printf '{"kind":"cmd","cmd":"sleep","args":["%s"],"tBefore":%s,"tAfter":%s}\\n' "$sec" "$cur" "$next" >> "$WORKFLOW_CALL_LOG"
`;

const NPM_STUB_SOURCE = `#!/usr/bin/env bash
printf '{"kind":"cmd","cmd":"npm","args":[]}\\n' >> "$WORKFLOW_CALL_LOG"
echo "unexpected npm invocation in github-release job" >&2
exit 99
`;

const GH_STUB_SOURCE = `#!/usr/bin/env node
import * as fs from "node:fs";

const args = process.argv.slice(2);
const state = JSON.parse(fs.readFileSync(process.env.WORKFLOW_GH_STATE, "utf8"));
const now = Number(fs.readFileSync(process.env.WORKFLOW_CLOCK_FILE, "utf8").trim());
fs.appendFileSync(
  process.env.WORKFLOW_CALL_LOG,
  JSON.stringify({ kind: "cmd", cmd: "gh", args, t: now }) + "\\n",
);

if (args[0] === "api") {
  if (state.apiExit && state.apiExit !== 0) {
    process.stderr.write(state.apiError || "gh api failed\\n");
    process.exit(state.apiExit);
  }
  process.stdout.write((state.tagSha ?? "") + "\\n");
  process.exit(0);
}

if (args[0] === "release" && args[1] === "create") {
  if (state.releaseExit && state.releaseExit !== 0) {
    process.stderr.write(state.releaseError || "gh release create failed\\n");
    process.exit(state.releaseExit);
  }
  process.stdout.write("https://github.com/example/releases/tag/" + args[2] + "\\n");
  process.exit(0);
}

process.stderr.write("unexpected gh invocation: " + JSON.stringify(args) + "\\n");
process.exit(98);
`;

const CURL_STUB_SOURCE = `#!/usr/bin/env node
import * as fs from "node:fs";

const args = process.argv.slice(2);
const statePath = process.env.WORKFLOW_CURL_STATE;
const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
const clockPath = process.env.WORKFLOW_CLOCK_FILE;
const startEpoch = Number(process.env.WORKFLOW_START_EPOCH);
const now = Number(fs.readFileSync(clockPath, "utf8").trim());
const elapsed = now - startEpoch;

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

state.calls = (state.calls || 0) + 1;
const callIndex = state.calls;
fs.writeFileSync(statePath, JSON.stringify(state), "utf8");

fs.appendFileSync(
  process.env.WORKFLOW_CALL_LOG,
  JSON.stringify({
    kind: "curl",
    callIndex,
    method: isHead ? "HEAD" : "GET",
    url,
    headers,
    args,
    elapsed,
  }) + "\\n",
);

const rules = state.rules || [];
let reply = state.defaultReply || { status: 404, body: '{"error":"Not found"}' };
for (const rule of rules) {
  if (rule.url && rule.url !== url) continue;
  if (rule.method && rule.method !== (isHead ? "HEAD" : "GET")) continue;
  if (rule.minElapsed !== undefined && elapsed < rule.minElapsed) continue;
  if (rule.maxElapsed !== undefined && elapsed >= rule.maxElapsed) continue;
  if (rule.call !== undefined && rule.call !== callIndex) continue;
  if (rule.once) {
    const usedKey = "used_" + rules.indexOf(rule);
    if (state[usedKey]) continue;
    state[usedKey] = true;
    fs.writeFileSync(statePath, JSON.stringify(state), "utf8");
  }
  reply = rule;
  break;
}

if (reply.advanceSeconds) {
  fs.writeFileSync(clockPath, String(now + reply.advanceSeconds), "utf8");
}

if (reply.exitCode && reply.exitCode !== 0) {
  if (writeFmt === "%{http_code}") process.stdout.write(String(reply.httpCode ?? "000"));
  if (reply.stderr) process.stderr.write(reply.stderr);
  process.exit(reply.exitCode);
}

if (outFile && outFile !== "/dev/null" && reply.body !== undefined) {
  const text = typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body);
  fs.writeFileSync(outFile, text, "utf8");
}
if (writeFmt === "%{http_code}") {
  process.stdout.write(String(reply.status ?? 200));
}
`;

function validMetadata(version = TEST_VERSION, tarball = TARBALL_URL) {
  return { name: "scoutline", version, dist: { tarball } };
}

async function createWorkflowFixture(curlState, options = {}) {
  const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), "scoutline-publish-wf-"));
  const binDir = path.join(baseDir, "bin");
  const runnerTemp = path.join(baseDir, "runner-temp");
  const artifactDir = path.join(runnerTemp, "scoutline-release");
  const homeDir = path.join(baseDir, "home");
  const tmpDir = path.join(baseDir, "tmp");
  const clockFile = path.join(baseDir, "clock.txt");
  const logFile = path.join(baseDir, "calls.jsonl");
  const ghStateFile = path.join(baseDir, "gh-state.json");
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
  await fs.writeFile(
    ghStateFile,
    JSON.stringify({
      tagSha: options.tagSha !== undefined ? options.tagSha : TEST_SHA,
      apiExit: options.apiExit ?? 0,
      releaseExit: options.releaseExit ?? 0,
    }),
    "utf8",
  );
  await fs.writeFile(curlStateFile, JSON.stringify(curlState), "utf8");

  const nodeShebang = `#!${process.execPath}\n`;
  for (const [name, src] of [
    ["date", DATE_STUB_SOURCE],
    ["sleep", SLEEP_STUB_SOURCE],
    ["npm", NPM_STUB_SOURCE],
    ["gh", GH_STUB_SOURCE.replace("#!/usr/bin/env node\n", nodeShebang)],
    ["curl", CURL_STUB_SOURCE.replace("#!/usr/bin/env node\n", nodeShebang)],
  ]) {
    await fs.writeFile(path.join(binDir, name), src, "utf8");
    await fs.chmod(path.join(binDir, name), 0o755);
  }

  const env = {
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
    WORKFLOW_START_EPOCH: String(INITIAL_EPOCH),
    WORKFLOW_CLOCK_FILE: clockFile,
    WORKFLOW_CALL_LOG: logFile,
    WORKFLOW_GH_STATE: ghStateFile,
    WORKFLOW_CURL_STATE: curlStateFile,
  };

  return {
    env,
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
  it("preserves workflow structure (no checkout, exact permissions) and passes bash -n", async () => {
    const { raw, jobBlock, script } = await extractGithubReleaseScript();
    assert.ok(raw.includes("package:"), "package job must remain");
    assert.ok(raw.includes("npm:"), "npm job must remain");
    assert.match(jobBlock, /^\s*needs:\s*npm$/m);
    assert.match(jobBlock, /^\s*contents:\s*write$/m);
    assert.equal(jobBlock.includes("actions/checkout"), false, "github-release must stay checkout-free");
    assert.equal(jobBlock.includes("actions/setup-node"), false, "github-release should not require setup-node");
    assert.equal(script.includes("NPM_REGISTRY_URL"), false, "no alternate/staging registry knob");

    const syntax = await runCmd("bash", ["-n", "-c", script], { env: { PATH: "/usr/bin:/bin" } });
    assert.equal(syntax.code, 0, syntax.stderr);
  });

  it("succeeds on exact readiness, sends cache-freshness and TLS flags, ignores latest, and never sleeps or calls npm", async () => {
    const { script } = await extractGithubReleaseScript();
    const fx = await createWorkflowFixture({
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
        assert.ok(call.args.includes("--connect-timeout") && call.args.includes("--max-time"));
        assert.equal(call.headers.some((h) => /^authorization:/i.test(h)), false);
      }

      assert.equal(log.filter((e) => e.kind === "cmd" && e.cmd === "sleep").length, 0);
      assert.equal(log.filter((e) => e.kind === "cmd" && e.cmd === "npm").length, 0);

      const ghCalls = log.filter((e) => e.kind === "cmd" && e.cmd === "gh");
      assert.equal(ghCalls.length, 2);
      assert.equal(ghCalls[0].args[0], "api");
      assert.equal(ghCalls[0].args[1], `repos/${TEST_REPO}/git/ref/tags/${TEST_TAG}`);
      assert.equal(ghCalls[1].args[0], "release");
      assert.equal(ghCalls[1].args[1], "create");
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

  it("handles >50s delayed 404 then metadata before tarball, and models the pre-change 50s window failing on that delay", async () => {
    const { script } = await extractGithubReleaseScript();
    const scenario = {
      rules: [
        { url: METADATA_URL, maxElapsed: 60, status: 404, body: '{"error":"Not found"}' },
        { url: METADATA_URL, minElapsed: 60, status: 200, body: validMetadata() },
        { url: TARBALL_URL, maxElapsed: 75, status: 404 },
        { url: TARBALL_URL, minElapsed: 75, status: 200 },
      ],
    };

    // Model the pre-change 6-attempt / 10s-sleep (~50s) loop directly rather than reading git history
    // so the test stays independent of shallow CI checkouts.
    const oldFx = await createWorkflowFixture(scenario);
    try {
      const oldGateScript = `
        set -euo pipefail
        version=\${GITHUB_REF_NAME#v}
        for attempt in {1..6}; do
          code=$(curl -sS -o /dev/null -w '%{http_code}' "https://registry.npmjs.org/scoutline/$version")
          if [[ "$code" == "200" ]]; then
            gh release create "$GITHUB_REF_NAME" --repo "$GITHUB_REPOSITORY" --verify-tag \
              --title "$version" --notes-file "$RUNNER_TEMP/scoutline-release/notes.md"
            exit 0
          fi
          if (( attempt < 6 )); then sleep 10; fi
        done
        exit 1
      `;
      const oldRes = await runCmd("bash", ["-c", oldGateScript], { env: oldFx.env, timeout: 15_000 });
      assert.equal(oldRes.code, 1, "old 50s window must fail when visibility takes >50s");
      assert.equal(await oldFx.elapsed(), 50);
      assert.equal((await oldFx.readLog()).filter((e) => e.kind === "cmd" && e.cmd === "gh").length, 0);
    } finally {
      await oldFx.close();
    }

    const fx = await createWorkflowFixture(scenario);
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
      assert.equal(ghCalls[1].t, INITIAL_EPOCH + 75);
      assert.equal(log.filter((e) => e.kind === "cmd" && e.cmd === "npm").length, 0);
    } finally {
      await fx.close();
    }
  });

  it("exhausts the bounded ~20m deadline cleanly without calling gh or npm", async () => {
    const { script } = await extractGithubReleaseScript();
    const fx = await createWorkflowFixture({
      defaultReply: { status: 404, body: '{"error":"Not found"}', advanceSeconds: 10 },
    });

    try {
      const res = await runCmd("bash", ["-euo", "pipefail", "-c", script], { env: fx.env, timeout: 25_000 });
      assert.equal(res.code, 1);
      const elapsed = await fx.elapsed();
      assert.ok(elapsed >= 1185 && elapsed <= 1200, `expected ~20m bounded deadline, got ${elapsed}s`);
      assert.match(res.stderr, /Timed out after \d+s/);
      assert.match(res.stderr, /upload already completed/i);
      assert.match(res.stderr, /only rerun failed jobs/i);

      const log = await fx.readLog();
      assert.equal(log.filter((e) => e.kind === "cmd" && e.cmd === "gh").length, 0);
      assert.equal(log.filter((e) => e.kind === "cmd" && e.cmd === "npm").length, 0);
    } finally {
      await fx.close();
    }
  });

  it("retries 408/429/5xx and transient transport curl failures (7, 28, 56) then succeeds", async () => {
    const { script } = await extractGithubReleaseScript();
    const fx = await createWorkflowFixture({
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
      const sleeps = log.filter((e) => e.kind === "cmd" && e.cmd === "sleep");
      assert.equal(sleeps.length, 7);
      assert.equal(log.filter((e) => e.kind === "cmd" && e.cmd === "gh").length, 2);
      assert.equal(log.filter((e) => e.kind === "cmd" && e.cmd === "npm").length, 0);
    } finally {
      await fx.close();
    }
  });

  const terminalCases = [
    {
      name: "HTTP 401 authorization failure on metadata",
      rules: [{ url: METADATA_URL, status: 401 }],
      msg: /metadata authorization failed \(HTTP 401\)/,
    },
    {
      name: "HTTP 403 authorization failure on tarball",
      rules: [
        { url: METADATA_URL, status: 200, body: validMetadata() },
        { url: TARBALL_URL, status: 403 },
      ],
      msg: /tarball authorization failed \(HTTP 403\)/,
    },
    {
      name: "HTTP 410 terminal client error",
      rules: [{ url: METADATA_URL, status: 410 }],
      msg: /metadata returned terminal HTTP 410/,
    },
    {
      name: "HTTP 302 redirect on metadata",
      rules: [{ url: METADATA_URL, status: 302 }],
      msg: /metadata returned terminal HTTP 302/,
    },
    {
      name: "curl exit 60 TLS verification error",
      rules: [{ url: METADATA_URL, exitCode: 60 }],
      msg: /metadata terminal transport error \(curl exit 60\)/,
    },
    {
      name: "invalid JSON body on HTTP 200",
      rules: [{ url: METADATA_URL, status: 200, body: "<html>login</html>" }],
      msg: /Malformed or unexpected npm metadata/,
    },
    {
      name: "unexpected package name in metadata",
      rules: [{ url: METADATA_URL, status: 200, body: { ...validMetadata(), name: "other-pkg" } }],
      msg: /Malformed or unexpected npm metadata/,
    },
    {
      name: "unexpected version in metadata",
      rules: [{ url: METADATA_URL, status: 200, body: validMetadata("0.26.0", TARBALL_URL) }],
      msg: /Malformed or unexpected npm metadata/,
    },
    {
      name: "non-canonical tarball URL in metadata",
      rules: [
        {
          url: METADATA_URL,
          status: 200,
          body: validMetadata(TEST_VERSION, "https://staging.registry.npmjs.org/scoutline/-/scoutline-0.27.1.tgz"),
        },
      ],
      msg: /Malformed or unexpected npm metadata/,
    },
  ];

  for (const tc of terminalCases) {
    it(`fails immediately without retrying on terminal case: ${tc.name}`, async () => {
      const { script } = await extractGithubReleaseScript();
      const fx = await createWorkflowFixture({ rules: tc.rules });
      try {
        const res = await runCmd("bash", ["-euo", "pipefail", "-c", script], { env: fx.env, timeout: 15_000 });
        assert.equal(res.code, 1, `expected failure for ${tc.name}; stdout=${res.stdout}`);
        assert.match(res.stderr, tc.msg);
        assert.match(res.stderr, /upload already completed/i);
        assert.match(res.stderr, /only rerun failed jobs/i);

        const log = await fx.readLog();
        assert.equal(log.filter((e) => e.kind === "cmd" && e.cmd === "sleep").length, 0);
        assert.equal(log.filter((e) => e.kind === "cmd" && e.cmd === "gh").length, 0);
        assert.equal(log.filter((e) => e.kind === "cmd" && e.cmd === "npm").length, 0);
      } finally {
        await fx.close();
      }
    });
  }

  it("aborts before gh release create when the tag SHA check detects a mismatch", async () => {
    const { script } = await extractGithubReleaseScript();
    const fx = await createWorkflowFixture(
      {
        rules: [
          { url: METADATA_URL, status: 200, body: validMetadata() },
          { url: TARBALL_URL, status: 200 },
        ],
      },
      { tagSha: OTHER_SHA },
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

  it("reports upload-completed recovery when gh api or gh release create fails", async () => {
    const { script } = await extractGithubReleaseScript();
    const readyScenario = {
      rules: [
        { url: METADATA_URL, status: 200, body: validMetadata() },
        { url: TARBALL_URL, status: 200 },
      ],
    };

    const apiFailFx = await createWorkflowFixture(readyScenario, { apiExit: 1 });
    try {
      const res = await runCmd("bash", ["-euo", "pipefail", "-c", script], { env: apiFailFx.env, timeout: 15_000 });
      assert.equal(res.code, 1);
      assert.match(res.stderr, /Failed to query release tag/);
      assert.match(res.stderr, /upload already completed/i);
      const ghCalls = (await apiFailFx.readLog()).filter((e) => e.kind === "cmd" && e.cmd === "gh");
      assert.equal(ghCalls.length, 1);
      assert.equal(ghCalls[0].args[0], "api");
    } finally {
      await apiFailFx.close();
    }

    const relFailFx = await createWorkflowFixture(readyScenario, { releaseExit: 1 });
    try {
      const res = await runCmd("bash", ["-euo", "pipefail", "-c", script], { env: relFailFx.env, timeout: 15_000 });
      assert.equal(res.code, 1);
      assert.match(res.stderr, /Failed to create GitHub release/);
      assert.match(res.stderr, /upload already completed/i);
      const ghCalls = (await relFailFx.readLog()).filter((e) => e.kind === "cmd" && e.cmd === "gh");
      assert.equal(ghCalls.length, 2);
      assert.equal(ghCalls[1].args[0], "release");
    } finally {
      await relFailFx.close();
    }
  });

  it("RELEASING.md documents the 20m npm visibility wait, exact-version/tarball gating, and rerunning only failed jobs", async () => {
    const doc = await fs.readFile(RELEASING_MD_PATH, "utf8");
    assert.match(doc, /20 minutes/);
    assert.match(doc, /https:\/\/registry\.npmjs\.org\/scoutline\/<version>/);
    assert.match(doc, /https:\/\/registry\.npmjs\.org\/scoutline\/-\/scoutline-<version>\.tgz/);
    assert.match(doc, /dist-tags\.latest/);
    assert.match(doc, /Re-run failed jobs/);
    assert.match(doc, /\*\*do not\*\* re-run `npm`/i);
  });
});
