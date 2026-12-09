/**
 * Release preflight, postcondition binding, release-notes selection, CI
 * wait, and manual checklist tests for issues #339, #351, #445, #481, and #482.
 *
 * Uses synthetic command recording in isolated temporary workspaces for
 * precondition/postcondition and dry-run verification, plus real local Git
 * and disposable bare targets for manual push dry-run verification. Never
 * touches real remotes, GitHub, or npm.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import * as fs from "node:fs/promises";
import * as http from "node:http";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..", "..", "..");
const REAL_RELEASE_SH = path.join(REPO_ROOT, "scripts", "release.sh");
const REAL_RELEASING_MD = path.join(REPO_ROOT, "RELEASING.md");

const INITIAL_CHANGELOG = `# Changelog

## [Unreleased]

### Fixed

- Fix release preflight checks.

## [0.24.2] - 2026-11-01

- Previous release.
`;

const INITIAL_PACKAGE_JSON = JSON.stringify(
  {
    name: "scoutline",
    version: "0.24.2",
  },
  null,
  2,
) + "\n";

const INITIAL_PACKAGE_LOCK = JSON.stringify(
  {
    name: "scoutline",
    version: "0.24.2",
    lockfileVersion: 3,
  },
  null,
  2,
) + "\n";

function runCmd(cmd, args, options = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, options, (err, stdout, stderr) => {
      if (!err) {
        resolve({ code: 0, signal: null, error: null, stdout: String(stdout), stderr: String(stderr) });
        return;
      }
      const code = typeof err.code === "number" ? err.code : null;
      const signal = err.signal ?? null;
      const error = code === null && !signal ? err : null;
      resolve({ code, signal, error, stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

function buildStubEnv(baseDir, binDir, statePath, logPath, extra = {}) {
  const env = {
    PATH: `${binDir}:/usr/bin:/bin`,
    HOME: path.join(baseDir, "home"),
    TMPDIR: path.join(baseDir, "tmp"),
    SCOUTLINE_CONFIG_DIR: path.join(baseDir, "scoutline-config"),
    SCOUTLINE_ARTIFACTS_DIR: path.join(baseDir, "scoutline-artifacts"),
    RELEASE_STUB_STATE: statePath,
    RELEASE_STUB_LOG: logPath,
    RELEASE_NOTES_CAPTURE: path.join(baseDir, "notes-captured.bin"),
    RELEASE_FIXTURE_ROOT: path.join(baseDir, "repo"),
    ...extra,
  };
  return env;
}

const GIT_STUB_SOURCE = `#!/usr/bin/env node
import * as fs from "node:fs";
import * as path from "node:path";

const statePath = process.env.RELEASE_STUB_STATE;
const logPath = process.env.RELEASE_STUB_LOG;
const root = process.env.RELEASE_FIXTURE_ROOT;
const cleanDir = path.join(path.dirname(statePath), "clean");

const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
const rawArgs = process.argv.slice(2);
fs.appendFileSync(logPath, JSON.stringify({ cmd: "git", args: rawArgs }) + "\\n");

const args = [...rawArgs];
while (args[0] === "-C") {
  args.splice(0, 2);
}

const sub = args[0] || "";
const failOn = state.failOn || "";

function fail(msg, code = 128) {
  if (msg) process.stderr.write(msg + "\\n");
  process.exit(code);
}

if (sub === "symbolic-ref") {
  if (failOn === "symbolic-ref") fail("fatal: unable to read HEAD");
  if (state.detached) process.exit(1);
  process.stdout.write((state.branch || "main") + "\\n");
  process.exit(0);
}

if (sub === "rev-parse") {
  if (failOn === "rev-parse") fail("fatal: rev-parse failed");
  const target = args[args.length - 1];
  if (target === "HEAD") {
    if (failOn === "rev-parse-head") fail("fatal: HEAD rev-parse failed");
    process.stdout.write(state.headSha + "\\n");
    process.exit(0);
  }
  if (target === "refs/heads/main") {
    if (failOn === "rev-parse-main") fail("fatal: refs/heads/main rev-parse failed");
    process.stdout.write(state.mainSha + "\\n");
    process.exit(0);
  }
  if (target && target.startsWith("refs/tags/")) {
    const isPeel = target.endsWith("^{commit}");
    const tagName = target.slice("refs/tags/".length).replace(/\\^\\{commit\\}$/, "");
    if (!isPeel && state.annotatedTagObjectSha) {
      process.stdout.write(state.annotatedTagObjectSha + "\\n");
      process.exit(0);
    }
    if (state.tags && state.tags[tagName]) {
      process.stdout.write(state.tags[tagName] + "\\n");
      process.exit(0);
    }
    fail("fatal: Needed a single revision");
  }
  fail("fatal: unknown ref " + target);
}

if (sub === "remote") {
  if (args[1] === "get-url") {
    if (failOn === "remote-get-url") fail("error: No such remote 'origin'");
    const urls = state.pushUrls ?? ["https://example.invalid/origin.git"];
    if (urls.length > 0) {
      process.stdout.write(urls.join("\\n") + "\\n");
    }
    process.exit(0);
  }
}

if (sub === "config" && args[1] === "--get-all") {
  process.exit(1);
}

if (sub === "status") {
  if (failOn === "status") fail("fatal: status query failed");
  process.stdout.write(state.statusOutput || "");
  process.exit(0);
}

if (sub === "tag") {
  if (args[1] === "-l") {
    if (failOn === "tag-l") fail("fatal: tag lookup failed");
    const pat = args[2];
    if (state.tags && state.tags[pat]) {
      process.stdout.write(pat + "\\n");
    }
    process.exit(0);
  }
  if (args[1] === "--points-at") {
    if (failOn === "tag-points-at") fail("fatal: tag points-at failed");
    const rawTarget = args[2];
    const target = rawTarget === "HEAD" ? state.headSha : rawTarget;
    const matches = Object.entries(state.tags || {})
      .filter(([, sha]) => sha === target)
      .map(([name]) => name);
    if (matches.length > 0) {
      process.stdout.write(matches.join("\\n") + "\\n");
    }
    process.exit(0);
  }
  if (failOn === "tag-create") fail("fatal: tag creation failed", 1);
  const tagArgs = args[1] === "--no-sign" ? args.slice(2) : args.slice(1);
  const tagName = tagArgs[0];
  const targetSha = state.divergeTagSha || tagArgs[1] || state.headSha;
  state.tags = state.tags || {};
  state.tags[tagName] = targetSha;
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2));
  process.exit(0);
}

if (sub === "ls-remote") {
  if (args[1] === "--get-url") {
    if (failOn === "ls-remote-get-url") fail("fatal: probe URL lookup failed");
    process.stdout.write(process.env["GIT_CONFIG_VALUE_" + (Number(process.env.GIT_CONFIG_COUNT) - 1)] + "\\n");
    process.exit(0);
  }
  if (failOn === "ls-remote") fail("fatal: could not read from remote repository");
  const rawTarget = args[args.length - 2] || "";
  const target =
    rawTarget === "__scoutline_push_probe"
      ? process.env["GIT_CONFIG_VALUE_" + (Number(process.env.GIT_CONFIG_COUNT) - 1)] || ""
      : rawTarget;
  const refArg = args[args.length - 1] || "";
  const table = (state.remoteTagsByTarget && state.remoteTagsByTarget[target]) || state.remoteTags || {};
  const matches = Object.entries(table).filter(([ref]) => {
    const baseRef = ref.replace(/\\^\\{\\}$/, "");
    return ref === refArg || baseRef === refArg;
  });
  for (const [ref, sha] of matches) {
    process.stdout.write(sha + "\\t" + ref + "\\n");
  }
  process.exit(0);
}

if (sub === "add") {
  process.exit(0);
}

if (sub === "commit") {
  if (!state.noAdvanceCommit) {
    state.headSha = state.releaseCommitSha;
    if (state.branch === "main" && !state.detached && !state.divergeMainOnCommit) {
      state.mainSha = state.releaseCommitSha;
    }
    fs.writeFileSync(statePath, JSON.stringify(state, null, 2));
  }
  process.exit(0);
}

if (sub === "push") {
  if (failOn === "push") fail("error: failed to push some refs", 1);
  process.exit(0);
}

if (sub === "checkout") {
  fs.copyFileSync(path.join(cleanDir, "CHANGELOG.md"), path.join(root, "CHANGELOG.md"));
  fs.copyFileSync(
    path.join(cleanDir, "package.json"),
    path.join(root, "packages", "scoutline", "package.json"),
  );
  fs.copyFileSync(
    path.join(cleanDir, "package-lock.json"),
    path.join(root, "packages", "scoutline", "package-lock.json"),
  );
  process.exit(0);
}

fail("unexpected git subcommand in stub: " + rawArgs.join(" "), 2);
`;

const FNM_STUB_SOURCE = `#!/usr/bin/env node
import * as fs from "node:fs";
import * as path from "node:path";

const state = JSON.parse(fs.readFileSync(process.env.RELEASE_STUB_STATE, "utf8"));
const logPath = process.env.RELEASE_STUB_LOG;
const root = process.env.RELEASE_FIXTURE_ROOT;
const args = process.argv.slice(2);
fs.appendFileSync(logPath, JSON.stringify({ cmd: "fnm", args }) + "\\n");

// Expected: fnm exec --using 24 <tool> ...
const idx = args.indexOf("24");
const rest = idx >= 0 ? args.slice(idx + 1) : args;
const tool = rest[0] || "";

if (tool === "npm" && rest[1] === "version") {
  const version = rest[2];
  for (const file of ["package.json", "package-lock.json"]) {
    const filePath = path.join(root, "packages", "scoutline", file);
    const data = JSON.parse(fs.readFileSync(filePath, "utf8"));
    data.version = version;
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + "\\n");
  }
  process.exit(0);
}

if (tool === "npm" && rest[1] === "run" && rest[2] === "test:offline") {
  if (state.failOn === "test:offline") {
    process.stderr.write("offline gate failed\\n");
    process.exit(1);
  }
  process.stdout.write("ℹ tests 1\\nℹ pass 1\\nℹ fail 0\\n");
  process.exit(0);
}

if (tool === "node" && rest[1] === "--test") {
  if (state.failOn === "node-test") {
    process.stderr.write("glob test failed\\n");
    process.exit(1);
  }
  process.stdout.write("ℹ tests 1\\nℹ pass 1\\nℹ fail 0\\n");
  process.exit(0);
}

if (tool === "npm" && rest[1] === "publish") {
  if (state.failOn === "publish") {
    process.stderr.write("publish failed\\n");
    process.exit(1);
  }
  process.exit(0);
}

process.stderr.write("unexpected fnm command: " + args.join(" ") + "\\n");
process.exit(2);
`;

const GENERIC_STUB_SOURCE = (cmdName) => `#!/usr/bin/env node
import * as fs from "node:fs";

const state = JSON.parse(fs.readFileSync(process.env.RELEASE_STUB_STATE, "utf8"));
const logPath = process.env.RELEASE_STUB_LOG;
const args = process.argv.slice(2);
fs.appendFileSync(logPath, JSON.stringify({ cmd: ${JSON.stringify(cmdName)}, args }) + "\\n");

if (${JSON.stringify(cmdName)} === "sleep" && state.ciSleepFailure) {
  const failure = state.ciSleepFailure;
  if (typeof failure === "number") process.exit(failure);
  process.kill(process.ppid, failure);
  process.kill(process.pid, failure);
}
if (${JSON.stringify(cmdName)} === "npm" && args[0] === "view") {
  process.stdout.write((state.registryVersion || "0.25.0") + "\\n");
}
process.exit(0);
`;

// gh stub. `gh run list` answers from a scripted sequence (state.ciRuns; the
// last answer repeats). An array is the JSON answer, { raw } is written
// verbatim (a malformed answer), and { error, exit } fails the lookup.
// Without state.ciRuns the pushed commit has one green run, the ordinary
// outcome. Each answer is appended to <log>.ci so a row can read what the
// driver was told.
const GH_STUB_SOURCE = `#!/usr/bin/env node
import * as fs from "node:fs";
import { execFileSync } from "node:child_process";

const state = JSON.parse(fs.readFileSync(process.env.RELEASE_STUB_STATE, "utf8"));
const logPath = process.env.RELEASE_STUB_LOG;
const args = process.argv.slice(2);
fs.appendFileSync(logPath, JSON.stringify({ cmd: "gh", args }) + "\\n");

if (args[0] === "run" && args[1] === "list") {
  const headSha =
    state.releaseCommitSha ||
    execFileSync("git", ["--git-dir", state.ciMirror, "rev-parse", "refs/heads/main"], { encoding: "utf8" }).trim();
  const green = {
    databaseId: 47172519235,
    headSha,
    headBranch: "main",
    event: "push",
    status: "completed",
    conclusion: "success",
    workflowName: "ci",
    url: "https://github.com/vikasagarwal101/scoutline/actions/runs/47172519235",
  };
  const script = state.ciRuns || [[green]];
  const counter = logPath + ".gh-polls";
  let poll = 0;
  try {
    poll = Number(fs.readFileSync(counter, "utf8")) || 0;
  } catch {
    poll = 0;
  }
  fs.writeFileSync(counter, String(poll + 1));
  const answer = script[Math.min(poll, script.length - 1)];
  fs.appendFileSync(logPath + ".ci", JSON.stringify(answer) + "\\n");
  if (answer?.hang) await new Promise((resolve) => setTimeout(resolve, 120_000));
  if (answer && !Array.isArray(answer) && "error" in answer) {
    process.stderr.write(answer.error + "\\n");
    process.exit(answer.exit ?? 1);
  }
  const raw = answer && !Array.isArray(answer) && "raw" in answer;
  process.stdout.write((raw ? answer.raw : JSON.stringify(answer)) + "\\n");
  process.exit(0);
}

if (args[0] === "release") {
  const i = args.indexOf("--notes-file");
  if (i >= 0 && process.env.RELEASE_NOTES_CAPTURE) {
    fs.copyFileSync(args[i + 1], process.env.RELEASE_NOTES_CAPTURE);
  }
}
process.exit(0);
`;

async function createSyntheticFixture(initialState = {}) {
  const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), "scoutline-rel-synth-"));
  const repoDir = path.join(baseDir, "repo");
  const pkgDir = path.join(repoDir, "packages", "scoutline");
  const binDir = path.join(baseDir, "bin");
  const cleanDir = path.join(baseDir, "clean");
  const statePath = path.join(baseDir, "state.json");
  const logPath = path.join(baseDir, "calls.jsonl");

  await fs.mkdir(path.join(repoDir, "scripts"), { recursive: true });
  await fs.mkdir(path.join(pkgDir, "tests"), { recursive: true });
  await fs.mkdir(binDir, { recursive: true });
  await fs.mkdir(cleanDir, { recursive: true });
  await fs.mkdir(path.join(baseDir, "home"), { recursive: true });
  await fs.mkdir(path.join(baseDir, "tmp"), { recursive: true });

  await fs.copyFile(REAL_RELEASE_SH, path.join(repoDir, "scripts", "release.sh"));
  await fs.chmod(path.join(repoDir, "scripts", "release.sh"), 0o755);

  await fs.writeFile(path.join(repoDir, "CHANGELOG.md"), INITIAL_CHANGELOG, "utf8");
  await fs.writeFile(path.join(pkgDir, "package.json"), INITIAL_PACKAGE_JSON, "utf8");
  await fs.writeFile(path.join(pkgDir, "package-lock.json"), INITIAL_PACKAGE_LOCK, "utf8");
  await fs.writeFile(path.join(pkgDir, "tests", "stub.test.js"), "// stub\n", "utf8");

  await fs.writeFile(path.join(cleanDir, "CHANGELOG.md"), INITIAL_CHANGELOG, "utf8");
  await fs.writeFile(path.join(cleanDir, "package.json"), INITIAL_PACKAGE_JSON, "utf8");
  await fs.writeFile(path.join(cleanDir, "package-lock.json"), INITIAL_PACKAGE_LOCK, "utf8");

  const defaultState = {
    branch: "main",
    detached: false,
    headSha: "1111111111111111111111111111111111111111",
    mainSha: "1111111111111111111111111111111111111111",
    releaseCommitSha: "2222222222222222222222222222222222222222",
    statusOutput: "",
    tags: {},
    remoteTags: {},
    failOn: "",
    registryVersion: "0.25.0",
    ...initialState,
  };
  await fs.writeFile(statePath, JSON.stringify(defaultState, null, 2), "utf8");
  await fs.writeFile(logPath, "", "utf8");

  const writeExecutable = async (name, content) => {
    const target = path.join(binDir, name);
    await fs.writeFile(target, content, "utf8");
    await fs.chmod(target, 0o755);
  };

  // Symlink python3, grep, awk, date, wc, rm, mktemp, dirname, pwd into binDir
  // or write stubs using absolute node binary path so PATH doesn't need system node
  const nodeShebang = `#!${process.execPath}\n`;
  await writeExecutable("git", GIT_STUB_SOURCE.replace("#!/usr/bin/env node\n", nodeShebang));
  await writeExecutable("fnm", FNM_STUB_SOURCE.replace("#!/usr/bin/env node\n", nodeShebang));
  await writeExecutable("gh", GH_STUB_SOURCE.replace("#!/usr/bin/env node\n", nodeShebang));
  await writeExecutable("npm", GENERIC_STUB_SOURCE("npm").replace("#!/usr/bin/env node\n", nodeShebang));
  await writeExecutable("sleep", GENERIC_STUB_SOURCE("sleep").replace("#!/usr/bin/env node\n", nodeShebang));

  // Ensure python3 is reachable in PATH for release.sh's inline python retitle
  const pythonPath = "/usr/bin/python3";
  await fs.symlink(pythonPath, path.join(binDir, "python3"));

  const env = buildStubEnv(baseDir, binDir, statePath, logPath);
  return { baseDir, repoDir, pkgDir, statePath, logPath, env };
}

async function readCalls(logPath) {
  const raw = await fs.readFile(logPath, "utf8");
  return raw
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

async function readRepoFiles(repoDir) {
  const pkgDir = path.join(repoDir, "packages", "scoutline");
  return {
    changelog: await fs.readFile(path.join(repoDir, "CHANGELOG.md"), "utf8"),
    pkgJson: await fs.readFile(path.join(pkgDir, "package.json"), "utf8"),
    pkgLock: await fs.readFile(path.join(pkgDir, "package-lock.json"), "utf8"),
  };
}

// `tag -l` and `tag --points-at` are reads; any other `git tag` creates one.
function createsTag(call) {
  return (
    call.cmd === "git" &&
    call.args.includes("tag") &&
    !call.args.includes("-l") &&
    !call.args.includes("--points-at")
  );
}

function assertNoShip(calls) {
  assert.ok(!calls.some((c) => c.cmd === "gh"), "no GitHub release may run");
  assert.ok(!calls.some(createsTag), "no release tag may be created");
  assert.ok(
    !calls.some((c) => c.cmd === "git" && c.args.some((a) => ["commit", "push"].includes(a))),
    "no commit or push may run",
  );
  assert.ok(
    !calls.some(
      (c) =>
        (c.cmd === "fnm" && c.args.includes("publish")) ||
        (c.cmd === "npm" && c.args[0] === "publish"),
    ),
    "no npm publish may run",
  );
}

function assertNoMutationOrSideEffects(before, after, calls) {
  assert.deepEqual(after, before, "CHANGELOG/package files must stay untouched");
  const forbidden = calls.filter(
    (c) =>
      c.cmd === "fnm" ||
      c.cmd === "gh" ||
      c.cmd === "npm" ||
      (c.cmd === "git" &&
        (c.args.some((a) => ["add", "commit", "push", "checkout"].includes(a)) ||
          createsTag(c))),
  );
  assert.deepEqual(forbidden, [], "no mutation, tag, checkout, push, or publish commands may run");
}

// ---- CI wait helpers (#482) ----

const RELEASE_SHA = "2222222222222222222222222222222222222222";
const CI_REPO = "github.com/vikasagarwal101/scoutline";
const CI_RUN_URL = "https://github.com/vikasagarwal101/scoutline/actions/runs/47172519235";

// The one lookup the driver may trust, and only together with its own check
// of the answer: the ci workflow, a push to main, the pushed commit.
const CI_QUERY_ARGS = [
  "run",
  "list",
  "--workflow",
  "ci.yml",
  "--branch",
  "main",
  "--event",
  "push",
  "--commit",
  RELEASE_SHA,
  "--limit",
  "10",
  "--json",
  "databaseId,headSha,headBranch,event,status,conclusion,workflowName,url",
  "--repo",
  CI_REPO,
];

// One run as `gh run list --json` reports it, green on the pushed commit
// unless a row overrides a field.
function ciRun(overrides = {}) {
  return {
    databaseId: 47172519235,
    headSha: RELEASE_SHA,
    headBranch: "main",
    event: "push",
    status: "completed",
    conclusion: "success",
    workflowName: "ci",
    url: CI_RUN_URL,
    ...overrides,
  };
}

// One answer written verbatim, for shapes the stub cannot build from a run:
// missing or null fields, non-object records.
const rawAnswer = (records) => [{ raw: JSON.stringify(records) }];

const isCiQuery = (c) => c.cmd === "gh" && c.args[0] === "run" && c.args[1] === "list";
const isRelease = (c) => c.cmd === "gh" && c.args[0] === "release";
const isPublish = (c) => c.cmd === "fnm" && c.args.includes("publish");

function assertNothingPublished(calls) {
  assert.deepEqual(
    calls.filter((c) => isRelease(c) || isPublish(c) || (c.cmd === "npm" && c.args[0] === "publish")),
    [],
    "neither gh release create nor npm publish may run",
  );
}

// The state a failed wait must leave and describe: pushed, not published,
// with the commit, the tag, the reason, and where to read about recovery.
function assertPushedNotPublished(res, calls, reason) {
  assert.equal(res.signal, null, `unexpected signal termination: ${res.signal}`);
  assert.equal(res.code, 1, `expected exit 1; stdout=${res.stdout}\nstderr=${res.stderr}`);
  assert.ok(calls.some((c) => c.cmd === "git" && c.args.includes("push")), "the release must already be pushed");
  assert.match(res.stderr, /CI gate failed — release v0\.25\.0 is pushed but NOT published\./);
  assert.ok(
    res.stderr.includes(`commit ${RELEASE_SHA} on refs/heads/main and tag v0.25.0`),
    `the message must name the pushed commit and tag: ${res.stderr}`,
  );
  assert.match(res.stderr, /no GitHub release was created and nothing was published to npm\./);
  assert.match(res.stderr, /Pushed but not published/);
  assert.match(res.stderr, reason);
  assertNothingPublished(calls);
}

describe("scripts/release.sh synthetic preflight and postcondition binding (#339)", () => {
  const rejectCases = [
    {
      name: "non-main feature branch",
      state: { branch: "feat/unreleased-work" },
      args: ["0.25.0"],
      expectedErr: /release must run from main \(current branch: feat\/unreleased-work\)/,
    },
    {
      name: "detached HEAD",
      state: { detached: true },
      args: ["0.25.0"],
      expectedErr: /release must run from main \(detached HEAD or git error\)/,
    },
    {
      name: "failed branch query",
      state: { failOn: "symbolic-ref" },
      args: ["0.25.0"],
      expectedErr: /release must run from main \(detached HEAD or git error\)/,
    },
    {
      name: "dirty working tree (dry-run preserves tree)",
      state: { statusOutput: " M CHANGELOG.md\n" },
      args: ["0.25.0", "--dry-run"],
      expectedErr: /working tree must be clean/,
    },
    {
      name: "failed git status --porcelain query (no stdout)",
      state: { failOn: "status" },
      args: ["0.25.0"],
      expectedErr: /failed to check working tree status/,
    },
    {
      name: "failed push destination resolution",
      state: { failOn: "remote-get-url" },
      args: ["0.25.0"],
      expectedErr: /failed to resolve push destination for origin/,
    },
    {
      name: "failed probe URL resolution",
      state: { failOn: "ls-remote-get-url" },
      args: ["0.25.0"],
      expectedErr: /failed to query remote tags on/,
      failedProbeUrl: true,
    },
    {
      name: "failed git ls-remote --tags query (no stdout)",
      state: { failOn: "ls-remote" },
      args: ["0.25.0"],
      expectedErr: /failed to query remote tags on/,
    },
    {
      name: "existing lightweight remote tag",
      state: {
        remoteTags: {
          "refs/tags/v0.25.0": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        },
      },
      args: ["0.25.0"],
      expectedErr: /tag v0\.25\.0 already exists on/,
    },
    {
      name: "existing annotated remote tag",
      state: {
        remoteTags: {
          "refs/tags/v0.25.0": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "refs/tags/v0.25.0^{}": "1111111111111111111111111111111111111111",
        },
      },
      args: ["0.25.0"],
      expectedErr: /tag v0\.25\.0 already exists on/,
    },
    {
      name: "failed HEAD rev-parse query",
      state: { failOn: "rev-parse-head" },
      args: ["0.25.0"],
      expectedErr: /failed to resolve HEAD commit/,
    },
    {
      name: "failed refs/heads/main rev-parse query",
      state: { failOn: "rev-parse-main" },
      args: ["0.25.0"],
      expectedErr: /failed to resolve refs\/heads\/main/,
    },
    {
      name: "divergent HEAD and refs/heads/main",
      state: {
        headSha: "1111111111111111111111111111111111111111",
        mainSha: "3333333333333333333333333333333333333333",
      },
      args: ["0.25.0"],
      expectedErr: /HEAD .* does not match refs\/heads\/main/,
    },
    {
      name: "existing tag on pushurl distinct from fetch URL (redacts URL userinfo)",
      state: {
        pushUrls: ["https://user:secret-token@example.invalid/push-only.git"],
        remoteTagsByTarget: {
          "https://example.invalid/origin.git": {},
          "https://user:secret-token@example.invalid/push-only.git": {
            "refs/tags/v0.25.0": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          },
        },
      },
      args: ["0.25.0"],
      expectedErr: /tag v0\.25\.0 already exists on origin \(push destination #1\)/,
      forbiddenErr: /secret-token/,
    },
    {
      name: "existing local tag",
      state: {
        tags: {
          "v0.25.0": "1111111111111111111111111111111111111111",
        },
      },
      args: ["0.25.0"],
      expectedErr: /tag v0\.25\.0 already exists locally/,
    },
    {
      name: "failed local tag query",
      state: { failOn: "tag-l" },
      args: ["0.25.0"],
      expectedErr: /failed to query local tags/,
    },
  ];

  for (const tc of rejectCases) {
    it(`refuses ${tc.name} before mutating changelog or version files`, async () => {
      const fx = await createSyntheticFixture(tc.state);
      try {
        const before = await readRepoFiles(fx.repoDir);
        const res = await runCmd("bash", [path.join(fx.repoDir, "scripts", "release.sh"), ...tc.args], {
          cwd: fx.repoDir,
          env: fx.env,
        });
        assert.equal(res.error, null, `unexpected spawn error: ${res.error}`);
        assert.equal(res.signal, null, `unexpected signal termination: ${res.signal}`);
        assert.equal(res.code, 1, `expected exit 1 for ${tc.name}; stdout=${res.stdout}\nstderr=${res.stderr}`);
        assert.match(res.stderr, tc.expectedErr, `expected diagnostic for ${tc.name}`);
        if (tc.forbiddenErr) {
          assert.doesNotMatch(res.stderr, tc.forbiddenErr, `secret must not leak in stderr for ${tc.name}`);
        }
        const after = await readRepoFiles(fx.repoDir);
        const calls = await readCalls(fx.logPath);
        if (tc.failedProbeUrl) {
          assert.ok(calls.some((c) => c.cmd === "git" && c.args.includes("--get-url")));
          assert.ok(!calls.some((c) => c.cmd === "git" && c.args.includes("ls-remote") && c.args.includes("--tags")));
        }
        if (tc.forbiddenErr) {
          for (const c of calls) {
            assert.doesNotMatch(
              c.args.join(" "),
              tc.forbiddenErr,
              `secret must not appear in process args for ${tc.name}`,
            );
          }
        }
        assertNoMutationOrSideEffects(before, after, calls);
      } finally {
        await fs.rm(fx.baseDir, { recursive: true, force: true });
      }
    });
  }

  it("refuses postcondition divergence between main and tag before push/release/publish", async () => {
    const divergeCases = [
      {
        name: "tag points to wrong commit",
        state: { divergeTagSha: "9999999999999999999999999999999999999999" },
        expectedErr: /not a lightweight tag on release commit|does not point to release commit/,
      },
      {
        name: "tag is an annotated tag object rather than lightweight commit ref",
        state: { annotatedTagObjectSha: "8888888888888888888888888888888888888888" },
        expectedErr: /is not a lightweight tag on release commit/,
      },
      {
        name: "main ref did not advance to release commit",
        state: { divergeMainOnCommit: true },
        expectedErr: /refs\/heads\/main .* does not match release commit/,
      },
      {
        name: "git tag --points-at fails",
        state: { failOn: "tag-points-at" },
        expectedErr: /failed to inspect tags on release commit/,
      },
    ];

    for (const tc of divergeCases) {
      const fx = await createSyntheticFixture(tc.state);
      try {
        const res = await runCmd("bash", [path.join(fx.repoDir, "scripts", "release.sh"), "0.25.0"], {
          cwd: fx.repoDir,
          env: fx.env,
        });
        assert.equal(res.error, null, `unexpected spawn error: ${res.error}`);
        assert.equal(res.signal, null, `unexpected signal termination: ${res.signal}`);
        assert.equal(res.code, 1, `expected exit 1 for ${tc.name}`);
        assert.match(res.stderr, tc.expectedErr, `expected diagnostic for ${tc.name}`);
        const calls = await readCalls(fx.logPath);
        const pushedOrPublished = calls.filter(
          (c) =>
            c.cmd === "gh" ||
            (c.cmd === "npm" && c.args[0] === "view") ||
            (c.cmd === "fnm" && c.args.includes("publish")) ||
            (c.cmd === "git" && c.args.includes("push")),
        );
        assert.deepEqual(
          pushedOrPublished,
          [],
          `${tc.name} must abort before git push, gh release, or npm publish`,
        );
      } finally {
        await fs.rm(fx.baseDir, { recursive: true, force: true });
      }
    }
  });

  it("binds pushed main branch and lightweight tag to the same validated release commit", async () => {
    const releaseSha = "2222222222222222222222222222222222222222";
    const fx = await createSyntheticFixture({ releaseCommitSha: releaseSha });
    try {
      const res = await runCmd("bash", [path.join(fx.repoDir, "scripts", "release.sh"), "0.25.0"], {
        cwd: fx.repoDir,
        env: fx.env,
      });
      assert.equal(res.code, 0, `expected success; stderr=${res.stderr}\nstdout=${res.stdout}`);

      const files = await readRepoFiles(fx.repoDir);
      assert.match(files.changelog, /^# Changelog\n\n## \[Unreleased\]\n\n## \[0\.25\.0\] - /);
      assert.equal(JSON.parse(files.pkgJson).version, "0.25.0");

      const calls = await readCalls(fx.logPath);
      const tagCalls = calls.filter(
        (c) => c.cmd === "git" && c.args.includes("tag") && !c.args.includes("-l") && !c.args.includes("--points-at"),
      );
      assert.equal(tagCalls.length, 1);
      assert.ok(tagCalls[0].args.includes("--no-sign"), "git tag must pass --no-sign to keep tag lightweight");

      const pushCalls = calls.filter((c) => c.cmd === "git" && c.args.includes("push"));
      assert.equal(pushCalls.length, 1, "expected one atomic push of main + release tag");
      const pushArgs = pushCalls[0].args.filter((a, i, arr) => a !== "-C" && arr[i - 1] !== "-C");
      assert.deepEqual(pushArgs, [
        "push",
        "--atomic",
        "origin",
        `${releaseSha}:refs/heads/main`,
        `${releaseSha}:refs/tags/v0.25.0`,
      ]);

      const state = JSON.parse(await fs.readFile(fx.statePath, "utf8"));
      assert.equal(state.mainSha, releaseSha);
      assert.equal(state.tags["v0.25.0"], releaseSha);

      const pushIdx = calls.findIndex((c) => c.cmd === "git" && c.args.includes("push"));
      const ghIdx = calls.findIndex((c) => c.cmd === "gh" && c.args[0] === "release");
      const pubIdx = calls.findIndex((c) => c.cmd === "fnm" && c.args.includes("publish"));
      assert.ok(pushIdx >= 0 && ghIdx > pushIdx && pubIdx > ghIdx);
    } finally {
      await fs.rm(fx.baseDir, { recursive: true, force: true });
    }
  });

  it("retitles when the Unreleased body quotes the heading inline", async () => {
    const fx = await createSyntheticFixture();
    try {
      const inline =
        "# Changelog\n\n## [Unreleased]\n\n- The fallback validates the existing `## [Unreleased]` body.\n\n## [0.24.2] - 2026-11-01\n\n- Previous release.\n";
      await fs.writeFile(path.join(fx.repoDir, "CHANGELOG.md"), inline, "utf8");
      const res = await runCmd("bash", [path.join(fx.repoDir, "scripts", "release.sh"), "0.25.0"], {
        cwd: fx.repoDir,
        env: fx.env,
      });
      assert.equal(res.code, 0, `expected success; stderr=${res.stderr}\nstdout=${res.stdout}`);
      const files = await readRepoFiles(fx.repoDir);
      assert.match(files.changelog, /^# Changelog\n\n## \[Unreleased\]\n\n## \[0\.25\.0\] - /);
      assert.match(files.changelog, /`## \[Unreleased\]` body/, "inline mention must be preserved");
    } finally {
      await fs.rm(fx.baseDir, { recursive: true, force: true });
    }
  });

  it("preserves clean-main --dry-run behavior and restores mutated files on success or gate failure", async () => {
    for (const failOn of ["", "test:offline"]) {
      const fx = await createSyntheticFixture({ failOn });
      try {
        const before = await readRepoFiles(fx.repoDir);
        const res = await runCmd(
          "bash",
          [path.join(fx.repoDir, "scripts", "release.sh"), "0.25.0", "--dry-run"],
          { cwd: fx.repoDir, env: fx.env },
        );
        if (failOn === "") {
          assert.equal(res.code, 0, `dry-run should pass: stderr=${res.stderr}`);
        } else {
          assert.notEqual(res.code, 0, "gate failure should fail dry-run");
        }
        const after = await readRepoFiles(fx.repoDir);
        assert.deepEqual(after, before, "dry-run must restore CHANGELOG and package files");

        const calls = await readCalls(fx.logPath);
        const shipped = calls.filter(
          (c) =>
            c.cmd === "gh" ||
            (c.cmd === "fnm" && c.args.includes("publish")) ||
            (c.cmd === "git" && c.args.some((a) => ["commit", "push"].includes(a))),
        );
        assert.deepEqual(shipped, [], "dry-run must never commit, push, or publish");
      } finally {
        await fs.rm(fx.baseDir, { recursive: true, force: true });
      }
    }
  });
});

describe("RELEASING.md and real-git bare target validation (#339, #351)", () => {
  async function createRealGitFixture() {
    const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), "scoutline-rel-git-"));
    const bareDir = path.join(baseDir, "origin.git");
    const workDir = path.join(baseDir, "work");
    const pkgDir = path.join(workDir, "packages", "scoutline");
    const binDir = path.join(baseDir, "bin");
    const statePath = path.join(baseDir, "state.json");
    const logPath = path.join(baseDir, "calls.jsonl");

    await fs.mkdir(binDir, { recursive: true });
    await fs.mkdir(path.join(baseDir, "home"), { recursive: true });
    await fs.mkdir(path.join(baseDir, "tmp"), { recursive: true });

    const gitEnv = {
      ...process.env,
      HOME: path.join(baseDir, "home"),
      TMPDIR: path.join(baseDir, "tmp"),
      GIT_AUTHOR_NAME: "Test Releaser",
      GIT_AUTHOR_EMAIL: "releaser@example.test",
      GIT_COMMITTER_NAME: "Test Releaser",
      GIT_COMMITTER_EMAIL: "releaser@example.test",
    };

    const initRes = await runCmd("git", ["init", "--bare", bareDir], { env: gitEnv });
    assert.equal(initRes.code, 0, initRes.stderr);

    const cloneRes = await runCmd("git", ["clone", bareDir, workDir], { env: gitEnv });
    assert.equal(cloneRes.code, 0, cloneRes.stderr);

    const checkoutRes = await runCmd("git", ["-C", workDir, "checkout", "-b", "main"], { env: gitEnv });
    assert.equal(checkoutRes.code, 0, checkoutRes.stderr);

    await fs.mkdir(path.join(workDir, "scripts"), { recursive: true });
    await fs.mkdir(path.join(pkgDir, "tests"), { recursive: true });
    await fs.copyFile(REAL_RELEASE_SH, path.join(workDir, "scripts", "release.sh"));
    await fs.chmod(path.join(workDir, "scripts", "release.sh"), 0o755);
    await fs.writeFile(path.join(workDir, "CHANGELOG.md"), INITIAL_CHANGELOG, "utf8");
    await fs.writeFile(path.join(pkgDir, "package.json"), INITIAL_PACKAGE_JSON, "utf8");
    await fs.writeFile(path.join(pkgDir, "package-lock.json"), INITIAL_PACKAGE_LOCK, "utf8");
    await fs.writeFile(path.join(pkgDir, "tests", "stub.test.js"), "// stub\n", "utf8");

    for (const args of [
      ["add", "."],
      ["commit", "-m", "initial commit"],
      ["push", "-u", "origin", "main"],
    ]) {
      const r = await runCmd("git", ["-C", workDir, ...args], { env: gitEnv });
      assert.equal(r.code, 0, `${args.join(" ")}: ${r.stderr}`);
    }

    // ciMirror: the gh stub answers `run list` with whatever commit the bare
    // target holds on main, so a full release is checked against the SHA that
    // was really pushed. gh, npm and sleep are stubbed so a full run never
    // reaches GitHub, the registry, or a real wait.
    await fs.writeFile(statePath, JSON.stringify({ failOn: "", ciMirror: bareDir }), "utf8");
    await fs.writeFile(logPath, "", "utf8");
    const nodeShebang = `#!${process.execPath}\n`;
    for (const [name, source] of [
      ["fnm", FNM_STUB_SOURCE],
      ["gh", GH_STUB_SOURCE],
      ["npm", GENERIC_STUB_SOURCE("npm")],
      ["sleep", GENERIC_STUB_SOURCE("sleep")],
    ]) {
      await fs.writeFile(path.join(binDir, name), source.replace("#!/usr/bin/env node\n", nodeShebang), "utf8");
      await fs.chmod(path.join(binDir, name), 0o755);
    }

    const env = {
      ...gitEnv,
      PATH: `${binDir}:${process.env.PATH || "/usr/bin:/bin"}`,
      SCOUTLINE_CONFIG_DIR: path.join(baseDir, "scoutline-config"),
      SCOUTLINE_ARTIFACTS_DIR: path.join(baseDir, "scoutline-artifacts"),
      RELEASE_STUB_STATE: statePath,
      RELEASE_STUB_LOG: logPath,
      RELEASE_FIXTURE_ROOT: workDir,
    };

    return { baseDir, bareDir, workDir, statePath, logPath, env };
  }

  it("RELEASING.md documents lightweight tag creation with an explicit branch+tag push (not --follow-tags)", async () => {
    const doc = await fs.readFile(REAL_RELEASING_MD, "utf8");
    assert.match(doc, /\bmain\b/, "RELEASING.md must require main branch");
    assert.match(doc, /git tag vX\.Y\.Z/, "RELEASING.md must create plain vX.Y.Z tag");
    const pushBlockMatch = doc.match(/```bash\s+([^`]*git push[^`]*)\s+```/);
    assert.ok(pushBlockMatch, "RELEASING.md must contain a git push code block");
    const pushCmd = pushBlockMatch[1].trim();
    assert.ok(!pushCmd.includes("--follow-tags"), `push command must not rely on --follow-tags: ${pushCmd}`);
    assert.match(pushCmd, /\bmain\b/, "documented push must name main");
    assert.match(pushCmd, /vX\.Y\.Z/, "documented push must name vX.Y.Z tag");
  });

  it("preserves caller Git configuration for the probe and rejects a conflicting probe remote before mutation", async () => {
    const fx = await createRealGitFixture();
    try {
      const before = await readRepoFiles(fx.workDir);
      // The environment override is required for the file transport despite the local denial.
      const configured = await runCmd("git", ["-C", fx.workDir, "config", "protocol.file.allow", "never"], { env: fx.env });
      assert.equal(configured.code, 0, configured.stderr);
      const env = { ...fx.env, GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "protocol.file.allow", GIT_CONFIG_VALUE_0: "always" };
      const dry = await runCmd("bash", [path.join(fx.workDir, "scripts", "release.sh"), "0.25.0", "--dry-run"], { cwd: fx.workDir, env });
      assert.equal(dry.code, 0, `${dry.stderr}\n${dry.stdout}`);
      assert.deepEqual(await readRepoFiles(fx.workDir), before);

      const other = path.join(fx.baseDir, "other.git");
      assert.equal((await runCmd("git", ["init", "--bare", other], { env })).code, 0);
      assert.equal((await runCmd("git", ["-C", fx.workDir, "push", fx.bareDir, "HEAD:refs/tags/v0.25.0"], { env })).code, 0);
      assert.equal((await runCmd("git", ["-C", fx.workDir, "remote", "add", "__scoutline_push_probe", other], { env })).code, 0);
      const callsBefore = await readCalls(fx.logPath);
      const collision = await runCmd("bash", [path.join(fx.workDir, "scripts", "release.sh"), "0.25.0"], { cwd: fx.workDir, env });
      assert.equal(collision.error, null);
      assert.equal(collision.signal, null);
      assert.equal(collision.code, 1);
      assert.match(collision.stderr, /release probe remote is already configured/);
      assert.deepEqual(await readRepoFiles(fx.workDir), before);
      assert.deepEqual(await readCalls(fx.logPath), callsBefore);
    } finally {
      await fs.rm(fx.baseDir, { recursive: true, force: true });
    }
  });

  it("rejects a second URL rewrite before mutation when it would probe a different push destination", async () => {
    const fx = await createRealGitFixture();
    try {
      const other = path.join(fx.baseDir, "other.git");
      assert.equal((await runCmd("git", ["init", "--bare", other], { env: fx.env })).code, 0);
      assert.equal((await runCmd("git", ["-C", fx.workDir, "push", fx.bareDir, "HEAD:refs/tags/v0.25.0"], { env: fx.env })).code, 0);
      await fs.writeFile(path.join(fx.workDir, "extra"), "new commit\n");
      assert.equal((await runCmd("git", ["-C", fx.workDir, "add", "extra"], { env: fx.env })).code, 0);
      assert.equal((await runCmd("git", ["-C", fx.workDir, "commit", "-m", "advance"], { env: fx.env })).code, 0);
      for (const args of [
        ["remote", "set-url", "origin", "alias:repo"],
        ["config", `url.${fx.bareDir}.pushInsteadOf`, "alias:repo"],
        ["config", `url.${other}.insteadOf`, fx.bareDir],
      ]) {
        const result = await runCmd("git", ["-C", fx.workDir, ...args], { env: fx.env });
        assert.equal(result.code, 0, result.stderr);
      }
      const pushUrl = await runCmd("git", ["-C", fx.workDir, "remote", "get-url", "--push", "origin"], { env: fx.env });
      assert.equal(pushUrl.stdout.trim(), fx.bareDir);
      const wrongProbe = await runCmd("git", ["-C", fx.workDir, "-c", `remote.probe.url=${fx.bareDir}`, "ls-remote", "--tags", "probe", "refs/tags/v0.25.0"], { env: fx.env });
      assert.equal(wrongProbe.code, 0, wrongProbe.stderr);
      assert.equal(wrongProbe.stdout, "", "a second rewrite would query the empty other repository");
      const pushDry = await runCmd("git", ["-C", fx.workDir, "push", "--dry-run", "origin", "HEAD:refs/tags/v0.25.0"], { env: fx.env });
      assert.notEqual(pushDry.code, 0, "the actual push target already has a different tag");
      assert.match(pushDry.stderr, /already exists/);
      const before = await readRepoFiles(fx.workDir);
      const head = (await runCmd("git", ["-C", fx.workDir, "rev-parse", "HEAD"], { env: fx.env })).stdout;
      const result = await runCmd("bash", [path.join(fx.workDir, "scripts", "release.sh"), "0.25.0"], { cwd: fx.workDir, env: fx.env });
      assert.equal(result.error, null);
      assert.equal(result.signal, null);
      assert.equal(result.code, 1);
      assert.match(result.stderr, /changes when resolved for the release probe/);
      assert.deepEqual(await readRepoFiles(fx.workDir), before);
      assert.equal((await runCmd("git", ["-C", fx.workDir, "rev-parse", "HEAD"], { env: fx.env })).stdout, head);
      assert.deepEqual(await readCalls(fx.logPath), []);
    } finally {
      await fs.rm(fx.baseDir, { recursive: true, force: true });
    }
  });

  it("disposable bare-target dry-run pushes both main and the lightweight vX.Y.Z tag together", async () => {
    const doc = await fs.readFile(REAL_RELEASING_MD, "utf8");
    const pushCmd = doc.match(/```bash\s+([^`]*git push[^`]*)\s+```/)[1].trim();
    const docArgs = pushCmd
      .replace(/^git\s+/, "")
      .replace(/origin/g, "target")
      .replace(/vX\.Y\.Z/g, "v0.25.0")
      .split(/\s+/);

    const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), "scoutline-bare-push-"));
    try {
      const bareDir = path.join(baseDir, "target.git");
      const workDir = path.join(baseDir, "work");
      const gitEnv = {
        ...process.env,
        HOME: path.join(baseDir, "home"),
        TMPDIR: path.join(baseDir, "tmp"),
        GIT_AUTHOR_NAME: "Test Releaser",
        GIT_AUTHOR_EMAIL: "releaser@example.test",
        GIT_COMMITTER_NAME: "Test Releaser",
        GIT_COMMITTER_EMAIL: "releaser@example.test",
      };
      await fs.mkdir(gitEnv.HOME, { recursive: true });
      await fs.mkdir(gitEnv.TMPDIR, { recursive: true });

      assert.equal((await runCmd("git", ["init", "--bare", bareDir], { env: gitEnv })).code, 0);
      assert.equal((await runCmd("git", ["init", "-b", "main", workDir], { env: gitEnv })).code, 0);
      await fs.writeFile(path.join(workDir, "README.md"), "hello\n", "utf8");
      assert.equal((await runCmd("git", ["-C", workDir, "add", "README.md"], { env: gitEnv })).code, 0);
      assert.equal((await runCmd("git", ["-C", workDir, "commit", "-m", "release"], { env: gitEnv })).code, 0);
      assert.equal((await runCmd("git", ["-C", workDir, "tag", "v0.25.0"], { env: gitEnv })).code, 0);
      assert.equal(
        (await runCmd("git", ["-C", workDir, "remote", "add", "target", bareDir], { env: gitEnv })).code,
        0,
      );

      // Control: --follow-tags omits the lightweight tag
      const followDry = await runCmd(
        "git",
        ["-C", workDir, "push", "--dry-run", "--porcelain", "--follow-tags", "target", "main"],
        { env: gitEnv },
      );
      assert.equal(followDry.code, 0, followDry.stderr);
      assert.match(followDry.stdout, /refs\/heads\/main/);
      assert.doesNotMatch(followDry.stdout, /refs\/tags\/v0\.25\.0/);

      // Documented command dry-run: lists both main and lightweight v0.25.0 tag
      const pushIdx = docArgs.indexOf("push");
      assert.notEqual(pushIdx, -1);
      const dryRunArgs = [
        "-C",
        workDir,
        ...docArgs.slice(0, pushIdx + 1),
        "--dry-run",
        "--porcelain",
        ...docArgs.slice(pushIdx + 1),
      ];
      const docDry = await runCmd("git", dryRunArgs, { env: gitEnv });
      assert.equal(docDry.code, 0, docDry.stderr);
      assert.match(docDry.stdout, /refs\/heads\/main:refs\/heads\/main/);
      assert.match(docDry.stdout, /refs\/tags\/v0\.25\.0:refs\/tags\/v0\.25\.0/);

      // Verify bare target remained completely empty
      const bareRefs = await runCmd("git", ["--git-dir", bareDir, "show-ref"], { env: gitEnv });
      assert.equal(bareRefs.stdout.trim(), "");
    } finally {
      await fs.rm(baseDir, { recursive: true, force: true });
    }
  });

  it("real git refuses feature branch, detached HEAD, and unreachable origin, while clean main --dry-run passes", async () => {
    const fx = await createRealGitFixture();
    try {
      const before = await readRepoFiles(fx.workDir);

      // Clean feature branch must fail before mutating
      assert.equal(
        (await runCmd("git", ["-C", fx.workDir, "checkout", "-b", "feat/branch"], { env: fx.env })).code,
        0,
      );
      const featRes = await runCmd(
        "bash",
        [path.join(fx.workDir, "scripts", "release.sh"), "0.25.0", "--dry-run"],
        { cwd: fx.workDir, env: fx.env },
      );
      assert.notEqual(featRes.code, 0);
      assert.deepEqual(await readRepoFiles(fx.workDir), before);

      // Detached HEAD must fail before mutating
      assert.equal(
        (await runCmd("git", ["-C", fx.workDir, "checkout", "--detach", "main"], { env: fx.env })).code,
        0,
      );
      const detachRes = await runCmd(
        "bash",
        [path.join(fx.workDir, "scripts", "release.sh"), "0.25.0", "--dry-run"],
        { cwd: fx.workDir, env: fx.env },
      );
      assert.notEqual(detachRes.code, 0);
      assert.deepEqual(await readRepoFiles(fx.workDir), before);

      // Clean main --dry-run with reachable bare origin must succeed and restore tree
      assert.equal(
        (await runCmd("git", ["-C", fx.workDir, "checkout", "main"], { env: fx.env })).code,
        0,
      );
      const okDry = await runCmd(
        "bash",
        [path.join(fx.workDir, "scripts", "release.sh"), "0.25.0", "--dry-run"],
        { cwd: fx.workDir, env: fx.env },
      );
      assert.equal(okDry.code, 0, `${okDry.stderr}\n${okDry.stdout}`);
      assert.deepEqual(await readRepoFiles(fx.workDir), before);
      // A dry run stops before the CI wait: gh is never asked, even though
      // the stub would answer a green run for this repository.
      assertNoShip(await readCalls(fx.logPath));

      // Unreachable origin causes real git ls-remote failure -> must fail before mutating
      assert.equal(
        (
          await runCmd(
            "git",
            ["-C", fx.workDir, "remote", "set-url", "origin", path.join(fx.baseDir, "missing.git")],
            { env: fx.env },
          )
        ).code,
        0,
      );
      const badRemote = await runCmd(
        "bash",
        [path.join(fx.workDir, "scripts", "release.sh"), "0.25.0"],
        { cwd: fx.workDir, env: fx.env },
      );
      assert.equal(badRemote.error, null);
      assert.equal(badRemote.signal, null);
      assert.equal(badRemote.code, 1);
      assert.match(badRemote.stderr, /failed to query remote tags on/);
      assert.deepEqual(await readRepoFiles(fx.workDir), before);

      // Push URL distinct from fetch URL carrying an existing tag must fail before mutating
      const pushOnlyBare = path.join(fx.baseDir, "push-only.git");
      assert.equal((await runCmd("git", ["init", "--bare", pushOnlyBare], { env: fx.env })).code, 0);
      assert.equal(
        (await runCmd("git", ["-C", fx.workDir, "remote", "set-url", "origin", fx.bareDir], { env: fx.env })).code,
        0,
      );
      assert.equal(
        (await runCmd("git", ["-C", fx.workDir, "remote", "set-url", "--push", "origin", pushOnlyBare], { env: fx.env })).code,
        0,
      );
      assert.equal(
        (await runCmd("git", ["-C", fx.workDir, "push", pushOnlyBare, "HEAD:refs/tags/v0.25.0"], { env: fx.env })).code,
        0,
      );
      const pushUrlConflict = await runCmd(
        "bash",
        [path.join(fx.workDir, "scripts", "release.sh"), "0.25.0"],
        { cwd: fx.workDir, env: fx.env },
      );
      assert.equal(pushUrlConflict.error, null);
      assert.equal(pushUrlConflict.signal, null);
      assert.equal(pushUrlConflict.code, 1);
      assert.match(pushUrlConflict.stderr, /tag v0\.25\.0 already exists on/);
      assert.deepEqual(await readRepoFiles(fx.workDir), before);
    } finally {
      await fs.rm(fx.baseDir, { recursive: true, force: true });
    }
  });

  it("does not leak query-string tokens from Git transport stderr when pushurl ls-remote fails", async () => {
    const canary = "canary-preflight-token-9f8e7d";
    const fx = await createRealGitFixture();
    try {
      const before = await readRepoFiles(fx.workDir);
      const preHead = (await runCmd("git", ["-C", fx.workDir, "rev-parse", "HEAD"], { env: fx.env })).stdout.trim();
      const preBareRefs = (
        await runCmd("git", ["--git-dir", fx.bareDir, "show-ref"], { env: fx.env })
      ).stdout.trim();

      // 1) Closed loopback HTTP port: Git itself emits the full URL with query params on failure
      const closedPort = await new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.on("error", reject);
        srv.listen(0, "127.0.0.1", () => {
          const { port } = srv.address();
          srv.close((err) => (err ? reject(err) : resolve(port)));
        });
      });

      const closedPushUrl = `http://127.0.0.1:${closedPort}/repo.git?access_token=${canary}`;
      assert.equal(
        (await runCmd("git", ["-C", fx.workDir, "remote", "set-url", "--push", "origin", closedPushUrl], { env: fx.env })).code,
        0,
      );

      const closedRes = await runCmd(
        "bash",
        [path.join(fx.workDir, "scripts", "release.sh"), "0.25.0"],
        { cwd: fx.workDir, env: fx.env },
      );
      assert.equal(closedRes.error, null);
      assert.equal(closedRes.signal, null);
      assert.equal(closedRes.code, 1);
      assert.match(closedRes.stderr, /failed to query remote tags on origin \(push destination #1\)/);
      assert.doesNotMatch(closedRes.stderr, new RegExp(canary), "canary token must not leak on stderr");
      assert.doesNotMatch(closedRes.stdout, new RegExp(canary), "canary token must not leak on stdout");
      assert.doesNotMatch(closedRes.stderr, /access_token/, "query credential key must not leak on stderr");
      assert.deepEqual(await readRepoFiles(fx.workDir), before);
      assert.deepEqual(await readCalls(fx.logPath), [], "no fnm/npm publish/version calls may run");

      // 2) Loopback HTTP server returning 500 on read-status (/info/refs): only read GET, no push/publish
      const requests = [];
      const httpServer = http.createServer((req, res) => {
        requests.push({ method: req.method, url: req.url });
        res.statusCode = 500;
        res.end("upstream error");
      });
      await new Promise((resolve, reject) => {
        httpServer.on("error", reject);
        httpServer.listen(0, "127.0.0.1", resolve);
      });

      try {
        const { port: httpPort } = httpServer.address();
        const httpPushUrl = `http://127.0.0.1:${httpPort}/repo.git?access_token=${canary}`;
        assert.equal(
          (await runCmd("git", ["-C", fx.workDir, "remote", "set-url", "--push", "origin", httpPushUrl], { env: fx.env })).code,
          0,
        );

        const httpRes = await runCmd(
          "bash",
          [path.join(fx.workDir, "scripts", "release.sh"), "0.25.0"],
          { cwd: fx.workDir, env: fx.env },
        );
        assert.equal(httpRes.error, null);
        assert.equal(httpRes.signal, null);
        assert.equal(httpRes.code, 1);
        assert.match(httpRes.stderr, /failed to query remote tags on origin \(push destination #1\)/);
        assert.doesNotMatch(httpRes.stderr, new RegExp(canary), "canary token must not leak on stderr");
        assert.doesNotMatch(httpRes.stdout, new RegExp(canary), "canary token must not leak on stdout");
        assert.doesNotMatch(httpRes.stderr, /access_token/, "query credential key must not leak on stderr");
        assert.ok(requests.length >= 1, "expected read-status HTTP probe to loopback server");
        assert.ok(
          requests.every((r) => r.method === "GET" && !r.url.includes("git-receive-pack")),
          `only read-status GET requests allowed, got: ${JSON.stringify(requests)}`,
        );
      } finally {
        await new Promise((resolve) => httpServer.close(resolve));
      }

      // Verify repository, bare fetch origin, tags, and fnm stub remained untouched
      assert.deepEqual(await readRepoFiles(fx.workDir), before);
      assert.equal(
        (await runCmd("git", ["-C", fx.workDir, "rev-parse", "HEAD"], { env: fx.env })).stdout.trim(),
        preHead,
      );
      assert.equal(
        (await runCmd("git", ["-C", fx.workDir, "tag", "-l"], { env: fx.env })).stdout.trim(),
        "",
      );
      assert.equal(
        (await runCmd("git", ["--git-dir", fx.bareDir, "show-ref"], { env: fx.env })).stdout.trim(),
        preBareRefs,
      );
      assert.deepEqual(await readCalls(fx.logPath), []);
    } finally {
      await fs.rm(fx.baseDir, { recursive: true, force: true });
    }
  });

  it("real git: the CI wait checks the commit actually pushed, then the release and the publish follow (#482)", async () => {
    const fx = await createRealGitFixture();
    try {
      const releaseScript = path.join(fx.workDir, "scripts", "release.sh");
      const res = await runCmd("bash", [releaseScript, "0.25.0"], { cwd: fx.workDir, env: fx.env, timeout: 60_000 });
      assert.equal(res.code, 0, `expected success; stderr=${res.stderr}\nstdout=${res.stdout}`);

      const remote = async (ref) =>
        (await runCmd("git", ["--git-dir", fx.bareDir, "rev-parse", "--verify", ref], { env: fx.env })).stdout.trim();
      const pushed = await remote("refs/heads/main");
      assert.match(pushed, /^[0-9a-f]{40}$/);
      assert.equal(await remote("refs/tags/v0.25.0"), pushed, "the tag must sit on the pushed commit");

      const calls = await readCalls(fx.logPath);
      const queries = calls.filter(isCiQuery);
      assert.equal(queries.length, 1);
      assert.equal(queries[0].args[queries[0].args.indexOf("--commit") + 1], pushed, "the lookup must name the pushed commit");
      const answers = (await fs.readFile(`${fx.logPath}.ci`, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
      assert.equal(answers[0][0].headSha, pushed, "the answer must be for the pushed commit");
      const queryAt = calls.indexOf(queries[0]);
      const releaseAt = calls.findIndex(isRelease);
      assert.ok(queryAt < releaseAt && releaseAt < calls.findIndex(isPublish), "lookup, then release, then publish");
    } finally {
      await fs.rm(fx.baseDir, { recursive: true, force: true });
    }
  });

  it("real git: a green run for another commit leaves the release commit and tag on the remote, unpublished (#482)", async () => {
    const fx = await createRealGitFixture();
    try {
      const releaseScript = path.join(fx.workDir, "scripts", "release.sh");
      const previous = (await runCmd("git", ["-C", fx.workDir, "rev-parse", "HEAD"], { env: fx.env })).stdout.trim();
      await fs.writeFile(
        fx.statePath,
        JSON.stringify({ ciMirror: fx.bareDir, ciRuns: [[ciRun({ headSha: previous })]] }),
        "utf8",
      );

      const res = await runCmd("bash", [releaseScript, "0.25.0"], { cwd: fx.workDir, env: fx.env, timeout: 60_000 });
      const remote = async (ref) =>
        (await runCmd("git", ["--git-dir", fx.bareDir, "rev-parse", "--verify", ref], { env: fx.env })).stdout.trim();
      const pushed = await remote("refs/heads/main");
      assert.notEqual(pushed, previous, "the release commit must be on the remote before the wait starts");
      assert.equal(await remote("refs/tags/v0.25.0"), pushed);
      assert.equal(res.signal, null, `unexpected signal termination: ${res.signal}`);
      assert.equal(res.code, 1, `expected exit 1; stdout=${res.stdout}\nstderr=${res.stderr}`);
      assert.match(res.stderr, /CI gate failed — release v0\.25\.0 is pushed but NOT published\./);
      assert.ok(
        res.stderr.includes(`commit ${pushed} on refs/heads/main and tag v0.25.0`),
        `the message must name the pushed commit and tag: ${res.stderr}`,
      );
      assert.match(
        res.stderr,
        new RegExp(`after 30 polls; 1 other run\\(s\\) ignored: #47172519235 ci on main via push for ${previous.slice(0, 12)}`),
        "the reason must say which run was refused",
      );
      const calls = await readCalls(fx.logPath);
      assertNothingPublished(calls);

      // The stopped release cannot publish twice: the same version is
      // refused at preflight, before any stub runs.
      const rerun = await runCmd("bash", [releaseScript, "0.25.0"], { cwd: fx.workDir, env: fx.env, timeout: 60_000 });
      assert.equal(rerun.code, 1);
      assert.match(rerun.stderr, /tag v0\.25\.0 already exists locally/);
      assert.deepEqual(await readCalls(fx.logPath), calls);
    } finally {
      await fs.rm(fx.baseDir, { recursive: true, force: true });
    }
  });
});

describe("release notes selection and meaningful-content gate (#445, #481)", () => {
  const RELEASE_SH_NAME = "scripts/release.sh";

  function releaseScript(fx) {
    return path.join(fx.repoDir, RELEASE_SH_NAME);
  }

  async function listLeftoverNotesTemps(baseDir) {
    let names;
    try {
      names = await fs.readdir(path.join(baseDir, "tmp"));
    } catch (err) {
      // Only a genuinely absent temp dir means "nothing to clean up".
      if (err && err.code === "ENOENT") return [];
      throw err;
    }
    return names.filter((name) => name.startsWith("scoutline-release-notes."));
  }

  async function setChangelog(fx, changelog) {
    // Both the working copy and the clean snapshot: the dry-run restore reads
    // from the snapshot, and the pre-mutation gate reads the working copy.
    await fs.writeFile(path.join(fx.repoDir, "CHANGELOG.md"), changelog, "utf8");
    await fs.writeFile(path.join(fx.baseDir, "clean", "CHANGELOG.md"), changelog, "utf8");
  }

  const blankNotesCases = [
    {
      name: "an ordinary one-blank-line successor",
      changelog: "# Changelog\n\n## [Unreleased]\n\n## [0.24.2] - 2026-11-01\n\n- Previous release.\n",
    },
    {
      name: "a whitespace-only successor",
      changelog: "# Changelog\n\n## [Unreleased]\n   \n\t\n\n## [0.24.2] - 2026-11-01\n\n- Previous release.\n",
    },
    {
      name: "a zero-byte successor",
      changelog: "# Changelog\n\n## [Unreleased]\n## [0.24.2] - 2026-11-01\n",
    },
    {
      name: "a Unicode-whitespace-only successor",
      changelog:
        "# Changelog\n\n## [Unreleased]\n\u00a0\u3000\u2003\n\n## [0.24.2] - 2026-11-01\n",
    },
    {
      name: "a zero-width-format-only successor",
      changelog:
        "# Changelog\n\n## [Unreleased]\n\u200b\u200c\u200d\ufeff\u00ad\n\n## [0.24.2] - 2026-11-01\n",
    },
  ];

  for (const tc of blankNotesCases) {
    it(`rejects ${tc.name} before mutating the tree or shipping`, async () => {
      const fx = await createSyntheticFixture();
      try {
        await setChangelog(fx, tc.changelog);
        const before = await readRepoFiles(fx.repoDir);
        const res = await runCmd("bash", [releaseScript(fx), "0.25.0", "--dry-run"], {
          cwd: fx.repoDir,
          env: fx.env,
        });
        assert.equal(res.error, null);
        assert.equal(res.signal, null);
        assert.equal(res.code, 1, `expected abort; stdout=${res.stdout}\nstderr=${res.stderr}`);
        assert.match(res.stderr, /empty release notes — aborting/);
        const after = await readRepoFiles(fx.repoDir);
        assert.deepEqual(after, before, "blank notes must not mutate CHANGELOG or version files");
        assertNoMutationOrSideEffects(before, after, await readCalls(fx.logPath));
        assert.deepEqual(await listLeftoverNotesTemps(fx.baseDir), [], "driver temp must be removed");
      } finally {
        await fs.rm(fx.baseDir, { recursive: true, force: true });
      }
    });
  }

  it("aborts a real (non-dry-run) release on a blank successor before commit, tag, push, or publish", async () => {
    const fx = await createSyntheticFixture();
    try {
      await setChangelog(
        fx,
        "# Changelog\n\n## [Unreleased]\n\n## [0.24.2] - 2026-11-01\n\n- Previous release.\n",
      );
      const before = await readRepoFiles(fx.repoDir);
      const res = await runCmd("bash", [releaseScript(fx), "0.25.0"], {
        cwd: fx.repoDir,
        env: fx.env,
      });
      assert.equal(res.code, 1);
      assert.match(res.stderr, /empty release notes — aborting/);
      const after = await readRepoFiles(fx.repoDir);
      assert.deepEqual(after, before);
      assertNoMutationOrSideEffects(before, after, await readCalls(fx.logPath));
      assert.deepEqual(await listLeftoverNotesTemps(fx.baseDir), []);
    } finally {
      await fs.rm(fx.baseDir, { recursive: true, force: true });
    }
  });

  it("keeps the extracted CHANGELOG section as release notes, byte for byte", async () => {
    const fx = await createSyntheticFixture();
    try {
      const res = await runCmd("bash", [releaseScript(fx), "0.25.0"], {
        cwd: fx.repoDir,
        env: fx.env,
      });
      assert.equal(res.code, 0, `expected success; stderr=${res.stderr}\nstdout=${res.stdout}`);

      const expectedNotes = "\n### Fixed\n\n- Fix release preflight checks.\n\n";
      const calls = await readCalls(fx.logPath);
      const ghCall = calls.find((c) => c.cmd === "gh" && c.args[0] === "release");
      assert.ok(ghCall, "gh release create must run");
      const notesIdx = ghCall.args.indexOf("--notes-file");
      assert.notEqual(notesIdx, -1, "gh release create must receive --notes-file");
      const captured = await fs.readFile(
        path.join(fx.baseDir, "notes-captured.bin"),
        "utf8",
      );
      assert.equal(captured, expectedNotes, "extracted CHANGELOG section must be passed unchanged");
      assert.equal(
        Buffer.byteLength(expectedNotes),
        Buffer.byteLength(captured),
        "no byte may be added or dropped",
      );
      assert.match(res.stdout, new RegExp(`notes: ${Buffer.byteLength(expectedNotes)} bytes \\(CHANGELOG section\\)`));
      assert.deepEqual(await listLeftoverNotesTemps(fx.baseDir), [], "driver temp must be removed");
    } finally {
      await fs.rm(fx.baseDir, { recursive: true, force: true });
    }
  });

  it("ships --notes-file bytes unchanged and never deletes the caller's file", async () => {
    const fx = await createSyntheticFixture();
    try {
      const notesPath = path.join(fx.baseDir, "curated notes.md");
      // Exact bytes on purpose: internal double spaces, trailing spaces, no
      // final newline, and multibyte UTF-8. Any copy/re-encode/trim would
      // change the buffer.
      const curated = Buffer.from(
        "## What's new\n\n- Curated  note — 日本語  \n- No final newline",
        "utf8",
      );
      await fs.writeFile(notesPath, curated);

      const res = await runCmd("bash", [releaseScript(fx), "0.25.0", "--notes-file", notesPath], {
        cwd: fx.repoDir,
        env: fx.env,
      });
      assert.equal(res.code, 0, `expected success; stderr=${res.stderr}\nstdout=${res.stdout}`);

      const calls = await readCalls(fx.logPath);
      const ghCall = calls.find((c) => c.cmd === "gh" && c.args[0] === "release");
      assert.ok(ghCall, "gh release create must run");
      const notesIdx = ghCall.args.indexOf("--notes-file");
      assert.notEqual(notesIdx, -1);
      const shippedPath = ghCall.args[notesIdx + 1];
      assert.notEqual(shippedPath, notesPath, "gh must read the frozen snapshot, not the caller path");
      assert.match(
        path.basename(shippedPath),
        /^scoutline-release-notes\./,
        "the frozen snapshot must be a driver-owned temporary file",
      );

      const captured = await fs.readFile(path.join(fx.baseDir, "notes-captured.bin"));
      assert.deepEqual(captured, curated, "curated bytes must reach gh unchanged");
      assert.deepEqual(await fs.readFile(notesPath), curated, "caller file must survive the run");
      assert.deepEqual(await listLeftoverNotesTemps(fx.baseDir), []);

      // The curated path replaces the CHANGELOG body; the retitle still ran.
      const files = await readRepoFiles(fx.repoDir);
      assert.match(files.changelog, /^# Changelog\n\n## \[Unreleased\]\n\n## \[0\.25\.0\] - /);
      assert.ok(
        calls.some((c) => c.cmd === "git" && c.args.includes("commit")),
        "curated notes must not block the release commit",
      );
    } finally {
      await fs.rm(fx.baseDir, { recursive: true, force: true });
    }
  });

  it("curated notes override a blank CHANGELOG successor", async () => {
    const fx = await createSyntheticFixture();
    try {
      await setChangelog(
        fx,
        "# Changelog\n\n## [Unreleased]\n\n## [0.24.2] - 2026-11-01\n\n- Previous release.\n",
      );
      const notesPath = path.join(fx.baseDir, "curated.md");
      const curated = "## What's new\n\n- Curated notes for an empty section.\n";
      await fs.writeFile(notesPath, curated, "utf8");

      const res = await runCmd("bash", [releaseScript(fx), "0.25.0", "--notes-file", notesPath], {
        cwd: fx.repoDir,
        env: fx.env,
      });
      assert.equal(res.code, 0, `expected success; stderr=${res.stderr}\nstdout=${res.stdout}`);
      const captured = await fs.readFile(path.join(fx.baseDir, "notes-captured.bin"), "utf8");
      assert.equal(captured, curated);
    } finally {
      await fs.rm(fx.baseDir, { recursive: true, force: true });
    }
  });

  it("leaves the caller's notes file untouched when a gate fails after validation", async () => {
    const fx = await createSyntheticFixture({ failOn: "test:offline" });
    try {
      const notesPath = path.join(fx.baseDir, "curated-notes.md");
      const curated = Buffer.from("## What's new\n\n- Never shipped — gate fails.\n", "utf8");
      await fs.writeFile(notesPath, curated);
      const res = await runCmd("bash", [releaseScript(fx), "0.25.0", "--notes-file", notesPath], {
        cwd: fx.repoDir,
        env: fx.env,
      });
      assert.notEqual(res.code, 0, "a failing gate must abort the release");
      assert.match(
        res.stdout,
        /== gates \(offline \+ glob\) ==/,
        "the run must reach the gate step, not abort earlier",
      );
      assert.doesNotMatch(
        res.stdout,
        /resolve release notes/,
        "the abort must land at the gate, after the notes snapshot",
      );
      assert.deepEqual(
        await fs.readFile(notesPath),
        curated,
        "the caller-owned notes file must survive a failed release",
      );
      assert.deepEqual(await listLeftoverNotesTemps(fx.baseDir), [], "snapshot must be removed");
      assertNoShip(await readCalls(fx.logPath));
    } finally {
      await fs.rm(fx.baseDir, { recursive: true, force: true });
    }
  });

  it("anchors a relative TMPDIR so the snapshot survives the repo-root cd", async () => {
    for (const args of [
      ["0.25.0", "--notes-file", "notes.md", "--dry-run"],
      ["0.25.0", "--dry-run"],
    ]) {
      const fx = await createSyntheticFixture();
      try {
        await fs.mkdir(path.join(fx.baseDir, "reltmp"), { recursive: true });
        await fs.writeFile(
          path.join(fx.baseDir, "notes.md"),
          "## What's new\n\n- Relative TMPDIR note.\n",
          "utf8",
        );
        const env = { ...fx.env, TMPDIR: "reltmp" };
        const res = await runCmd("bash", [releaseScript(fx), ...args], {
          cwd: fx.baseDir,
          env,
        });
        assert.equal(
          res.code,
          0,
          `expected success for ${args.join(" ")}; stderr=${res.stderr}\nstdout=${res.stdout}`,
        );
        const leftovers = (await fs.readdir(path.join(fx.baseDir, "reltmp"))).filter((name) =>
          name.startsWith("scoutline-release-notes."),
        );
        assert.deepEqual(leftovers, [], "the snapshot must be cleaned up under a relative TMPDIR");
      } finally {
        await fs.rm(fx.baseDir, { recursive: true, force: true });
      }
    }
  });

  it("accepts Unicode spaces around text and emoji-only notes", async () => {
    for (const content of [
      "\u00a0\n## What's new\n\u3000\n- Real note.\n",
      "\ud83d\udc68\u200d\ud83d\udc69\u200d\ud83d\udc67\n",
    ]) {
      const fx = await createSyntheticFixture();
      try {
        const notesPath = path.join(fx.baseDir, "unicode-notes.md");
        await fs.writeFile(notesPath, content, "utf8");
        const res = await runCmd(
          "bash",
          [releaseScript(fx), "0.25.0", "--notes-file", notesPath, "--dry-run"],
          { cwd: fx.repoDir, env: fx.env },
        );
        assert.equal(res.code, 0, `expected success; stderr=${res.stderr}\nstdout=${res.stdout}`);
        const calls = await readCalls(fx.logPath);
        assert.ok(!calls.some((c) => c.cmd === "gh"), "dry-run must not create a GitHub release");
      } finally {
        await fs.rm(fx.baseDir, { recursive: true, force: true });
      }
    }
  });

  const aliasCases = [
    {
      name: "direct CHANGELOG.md path",
      alias: (fx) => path.join(fx.repoDir, "CHANGELOG.md"),
    },
    {
      name: "symlink to CHANGELOG.md",
      alias: async (fx, target) => {
        const aliasPath = path.join(fx.baseDir, "notes-symlink.md");
        await fs.symlink(target, aliasPath);
        return aliasPath;
      },
    },
    {
      name: "hard link to CHANGELOG.md",
      alias: async (fx, target) => {
        const aliasPath = path.join(fx.baseDir, "notes-hard.md");
        await fs.link(target, aliasPath);
        return aliasPath;
      },
    },
  ];

  for (const tc of aliasCases) {
    it(`freezes curated bytes when --notes-file aliases a release-rewritten file (${tc.name})`, async () => {
      const fx = await createSyntheticFixture();
      try {
        const changelogPath = path.join(fx.repoDir, "CHANGELOG.md");
        const original = await fs.readFile(changelogPath, "utf8");
        const notesPath = await tc.alias(fx, changelogPath);
        const res = await runCmd("bash", [releaseScript(fx), "0.25.0", "--notes-file", notesPath], {
          cwd: fx.repoDir,
          env: fx.env,
        });
        assert.equal(res.code, 0, `expected success; stderr=${res.stderr}\nstdout=${res.stdout}`);
        const captured = await fs.readFile(path.join(fx.baseDir, "notes-captured.bin"), "utf8");
        assert.equal(captured, original, "gh must receive the bytes validated before the retitle");
        const files = await readRepoFiles(fx.repoDir);
        assert.notEqual(files.changelog, original, "the release must still retitle the CHANGELOG");
        assert.match(files.changelog, /^# Changelog\n\n## \[Unreleased\]\n\n## \[0\.25\.0\] - /);
      } finally {
        await fs.rm(fx.baseDir, { recursive: true, force: true });
      }
    });
  }

  const curatedRejectCases = [
    {
      name: "a missing notes file",
      prepare: async () => ({ path: null, content: null }),
      expectedErr: /release notes file not found/,
    },
    {
      name: "a whitespace-only notes file",
      prepare: async () => ({ content: "  \n\t\n\n" }),
      expectedErr: /no meaningful content \(whitespace-only\)/,
    },
    {
      name: "an empty notes file",
      prepare: async () => ({ content: "" }),
      expectedErr: /no meaningful content \(whitespace-only\)/,
    },
    {
      name: "a Unicode-whitespace-only notes file",
      prepare: async () => ({ content: "\u00a0\u3000\u2003\n\u00a0\u202f\n" }),
      expectedErr: /no meaningful content \(whitespace-only\)/,
    },
    {
      name: "a BOM-and-zero-width-only notes file",
      prepare: async () => ({ content: "\ufeff\u200b\u2060\n" }),
      expectedErr: /no meaningful content \(whitespace-only\)/,
    },
    {
      name: "a zero-width-joiner-and-soft-hyphen-only notes file",
      prepare: async () => ({ content: "\u200d\u200c\u00ad\u180e\n" }),
      expectedErr: /no meaningful content \(whitespace-only\)/,
    },
    {
      name: "a directory instead of a file",
      prepare: async () => ({ directory: true }),
      expectedErr: /not a regular file/,
    },
  ];

  for (const tc of curatedRejectCases) {
    it(`rejects ${tc.name} before any mutation or side effect`, async () => {
      const fx = await createSyntheticFixture();
      try {
        const spec = await tc.prepare();
        const notesPath = path.join(fx.baseDir, "notes.md");
        if (spec.directory) {
          await fs.mkdir(notesPath);
        } else if (spec.content !== null) {
          await fs.writeFile(notesPath, spec.content, "utf8");
        }
        const before = await readRepoFiles(fx.repoDir);
        const res = await runCmd("bash", [releaseScript(fx), "0.25.0", "--notes-file", notesPath], {
          cwd: fx.repoDir,
          env: fx.env,
        });
        assert.equal(res.error, null);
        assert.equal(res.signal, null);
        assert.equal(res.code, 1, `expected abort; stdout=${res.stdout}\nstderr=${res.stderr}`);
        assert.match(res.stderr, tc.expectedErr);
        const after = await readRepoFiles(fx.repoDir);
        assert.deepEqual(after, before, "rejected notes must not mutate CHANGELOG or version files");
        assertNoMutationOrSideEffects(before, after, await readCalls(fx.logPath));
        assert.deepEqual(await listLeftoverNotesTemps(fx.baseDir), []);
      } finally {
        await fs.rm(fx.baseDir, { recursive: true, force: true });
      }
    });
  }

  it("rejects unknown or malformed arguments with a loud usage error", async () => {
    const cases = [
      { args: ["0.25.0", "--nope"], expectedErr: /unknown argument: --nope/ },
      { args: ["0.25.0", "--notes-file"], expectedErr: /--notes-file requires a path/ },
      { args: ["0.25.0", "--notes-file", "--dry-run"], expectedErr: /--notes-file requires a path, got option: --dry-run/ },
      {
        args: ["0.25.0", "--notes-file", "notes.md", "--notes-file", "other.md"],
        expectedErr: /--notes-file may only be given once/,
      },
      { args: ["0.25.0", "--dry-run", "--dry-run"], expectedErr: /--dry-run may only be given once/ },
    ];
    for (const tc of cases) {
      const fx = await createSyntheticFixture();
      try {
        const before = await readRepoFiles(fx.repoDir);
        const res = await runCmd("bash", [releaseScript(fx), ...tc.args], {
          cwd: fx.repoDir,
          env: fx.env,
        });
        assert.equal(res.code, 1, `expected usage rejection for ${tc.args.join(" ")}`);
        assert.match(res.stderr, tc.expectedErr);
        assert.match(res.stderr, /usage: scripts\/release\.sh <X\.Y\.Z> \[--dry-run\] \[--notes-file <path>\]/);
        const after = await readRepoFiles(fx.repoDir);
        assert.deepEqual(after, before);
        assertNoMutationOrSideEffects(before, after, await readCalls(fx.logPath));
      } finally {
        await fs.rm(fx.baseDir, { recursive: true, force: true });
      }
    }
  });

  it("accepts either flag order, resolves a caller-relative notes path, and leaves it intact on dry-run", async () => {
    for (const args of [
      ["0.25.0", "--dry-run", "--notes-file", "relative-notes.md"],
      ["0.25.0", "--notes-file", "relative-notes.md", "--dry-run"],
    ]) {
      const fx = await createSyntheticFixture();
      try {
        const relativePath = path.join(fx.baseDir, "relative-notes.md");
        const curated = "## What's new\n\n- Relative path notes.\n";
        await fs.writeFile(relativePath, curated, "utf8");
        const before = await readRepoFiles(fx.repoDir);
        const res = await runCmd("bash", [releaseScript(fx), ...args], {
          cwd: fx.baseDir,
          env: fx.env,
        });
        assert.equal(
          res.code,
          0,
          `expected dry-run success for ${args.join(" ")}; stderr=${res.stderr}\nstdout=${res.stdout}`,
        );
        assert.deepEqual(await readRepoFiles(fx.repoDir), before, "dry-run must restore the tree");
        assert.equal(
          await fs.readFile(relativePath, "utf8"),
          curated,
          "dry-run must never delete the caller's notes file",
        );
        const calls = await readCalls(fx.logPath);
        assert.ok(!calls.some((c) => c.cmd === "gh"), "dry-run must not create a GitHub release");
        assert.deepEqual(await listLeftoverNotesTemps(fx.baseDir), []);
      } finally {
        await fs.rm(fx.baseDir, { recursive: true, force: true });
      }
    }
  });

  it("removes the driver-owned notes temp when a gate fails after extraction", async () => {
    const fx = await createSyntheticFixture({ failOn: "test:offline" });
    try {
      const res = await runCmd("bash", [releaseScript(fx), "0.25.0"], {
        cwd: fx.repoDir,
        env: fx.env,
      });
      assert.notEqual(res.code, 0, "a failing gate must abort the release");
      assert.match(
        res.stdout,
        /== gates \(offline \+ glob\) ==/,
        "the run must reach the gate step, not abort earlier",
      );
      assert.doesNotMatch(
        res.stdout,
        /resolve release notes/,
        "the abort must land at the gate, after extraction",
      );
      assert.deepEqual(
        await listLeftoverNotesTemps(fx.baseDir),
        [],
        "the driver's mktemp file must be removed even when a gate fails",
      );
      assertNoShip(await readCalls(fx.logPath));
    } finally {
      await fs.rm(fx.baseDir, { recursive: true, force: true });
    }
  });
});

describe("CI wait before publishing (#482)", () => {
  // Hang protection only: with the stubs a bounded wait ends in a few seconds.
  const HANG_LIMIT_MS = 60_000;

  async function runRelease(fx, args = ["0.25.0"]) {
    const res = await runCmd("bash", [path.join(fx.repoDir, "scripts", "release.sh"), ...args], {
      cwd: fx.repoDir,
      env: fx.env,
      timeout: HANG_LIMIT_MS,
    });
    return { res, calls: await readCalls(fx.logPath) };
  }

  const sleepArgs = (calls) => calls.filter((c) => c.cmd === "sleep").map((c) => c.args[0]);

  it("publishes only after one correctly matched green ci run for the pushed commit", async () => {
    const fx = await createSyntheticFixture({ releaseCommitSha: RELEASE_SHA });
    try {
      const { res, calls } = await runRelease(fx);
      assert.equal(res.code, 0, `expected success; stderr=${res.stderr}\nstdout=${res.stdout}`);

      const queries = calls.filter(isCiQuery);
      assert.deepEqual(queries.map((c) => c.args), [CI_QUERY_ARGS], "one lookup, with the exact identity");
      const pushAt = calls.findIndex((c) => c.cmd === "git" && c.args.includes("push"));
      const queryAt = calls.indexOf(queries[0]);
      const releaseAt = calls.findIndex(isRelease);
      const publishAt = calls.findIndex(isPublish);
      assert.ok(
        pushAt >= 0 && pushAt < queryAt && queryAt < releaseAt && releaseAt < publishAt,
        `push < ci lookup < gh release < npm publish; got ${[pushAt, queryAt, releaseAt, publishAt]}`,
      );
      assert.match(res.stdout, /run 47172519235 succeeded/);
      assert.equal(calls[releaseAt].args[calls[releaseAt].args.indexOf("--repo") + 1], CI_REPO);
      assert.ok(calls[releaseAt].args.includes("--verify-tag"));
    } finally {
      await fs.rm(fx.baseDir, { recursive: true, force: true });
    }
  });

  it("waits for the run to be registered and to finish, and publishes only after the success poll", async () => {
    const fx = await createSyntheticFixture({
      releaseCommitSha: RELEASE_SHA,
      ciRuns: [
        [],
        [ciRun({ status: "queued", conclusion: "" })],
        [ciRun({ status: "in_progress", conclusion: "" })],
        [ciRun()],
      ],
    });
    try {
      const { res, calls } = await runRelease(fx);
      assert.equal(res.code, 0, `expected success; stderr=${res.stderr}\nstdout=${res.stdout}`);
      const queries = calls.filter(isCiQuery);
      assert.equal(queries.length, 4, "two registering polls, then queued and in_progress, then success");
      // 10 s between registering polls, 60 s between outcome polls, and the
      // registry check's 20 s after both publications.
      assert.deepEqual(sleepArgs(calls), ["10", "60", "60", "20"]);
      assert.ok(calls.findIndex(isPublish) > calls.indexOf(queries[3]));
    } finally {
      await fs.rm(fx.baseDir, { recursive: true, force: true });
    }
  });

  it("stops at the registration bound when no run is ever registered: pushed, not published", async () => {
    const fx = await createSyntheticFixture({ releaseCommitSha: RELEASE_SHA, ciRuns: [[]] });
    try {
      const { res, calls } = await runRelease(fx);
      assertPushedNotPublished(
        res,
        calls,
        new RegExp(`no ci run for a push to main was registered for ${RELEASE_SHA} after 30 polls`),
      );
      assert.equal(calls.filter(isCiQuery).length, 30);
      const waits = sleepArgs(calls);
      assert.equal(waits.length, 29);
      assert.ok(waits.every((seconds) => seconds === "10"));
    } finally {
      await fs.rm(fx.baseDir, { recursive: true, force: true });
    }
  });

  it("stops at the outcome bound while the run never finishes: pushed, not published", async () => {
    const fx = await createSyntheticFixture({
      releaseCommitSha: RELEASE_SHA,
      ciRuns: [[ciRun({ status: "in_progress", conclusion: "" })]],
    });
    try {
      const { res, calls } = await runRelease(fx);
      assertPushedNotPublished(res, calls, /run 47172519235 is still in_progress after 30 polls/);
      assert.equal(calls.filter(isCiQuery).length, 31, "the registering poll and thirty outcome polls");
      const waits = sleepArgs(calls);
      assert.equal(waits.length, 30);
      assert.ok(waits.every((seconds) => seconds === "60"));
    } finally {
      await fs.rm(fx.baseDir, { recursive: true, force: true });
    }
  });

  it("refuses a run that concluded anything but success, naming the run and its link", async () => {
    for (const conclusion of ["failure", "cancelled", "timed_out", "action_required", ""]) {
      const fx = await createSyntheticFixture({ releaseCommitSha: RELEASE_SHA, ciRuns: [[ciRun({ conclusion })]] });
      try {
        const { res, calls } = await runRelease(fx);
        assertPushedNotPublished(
          res,
          calls,
          new RegExp(`run 47172519235 concluded "${conclusion}", not success\\.`),
        );
        assert.ok(res.stderr.includes(CI_RUN_URL), `the run link must be named for conclusion "${conclusion}"`);
        assert.equal(calls.filter(isCiQuery).length, 1);
      } finally {
        await fs.rm(fx.baseDir, { recursive: true, force: true });
      }
    }
  });

  it("refuses a green run that is not a ci push to main for the pushed commit", async () => {
    const others = [
      {
        name: "another commit",
        run: ciRun({ headSha: "1111111111111111111111111111111111111111" }),
        reason: /ignored: #47172519235 ci on main via push for 111111111111/,
      },
      // Each case differs from the pushed commit's run in one identity field
      // only, so each check is the one that refuses its case.
      {
        name: "a pull request event",
        run: ciRun({ event: "pull_request" }),
        reason: /ignored: #47172519235 ci on main via pull_request for 222222222222/,
      },
      { name: "another branch", run: ciRun({ headBranch: "release" }), reason: /ignored: #47172519235 ci on release via push/ },
      { name: "another workflow", run: ciRun({ workflowName: "deploy" }), reason: /ignored: #47172519235 deploy on main via push/ },
    ];
    for (const tc of others) {
      const fx = await createSyntheticFixture({ releaseCommitSha: RELEASE_SHA, ciRuns: [[tc.run]] });
      try {
        const { res, calls } = await runRelease(fx);
        assertPushedNotPublished(res, calls, new RegExp(`after 30 polls; 1 other run\\(s\\) ${tc.reason.source}`));
      } finally {
        await fs.rm(fx.baseDir, { recursive: true, force: true });
      }
    }
  });

  it("refuses to pick between two matching runs", async () => {
    const fx = await createSyntheticFixture({
      releaseCommitSha: RELEASE_SHA,
      ciRuns: [[ciRun(), ciRun({ databaseId: 47172519236, url: CI_RUN_URL.replace(/5$/, "6") })]],
    });
    try {
      const { res, calls } = await runRelease(fx);
      assertPushedNotPublished(
        res,
        calls,
        new RegExp(`2 runs match commit ${RELEASE_SHA} \\(ci, main, push\\): 47172519235, 47172519236; refusing to pick one`),
      );
      assert.equal(calls.filter(isCiQuery).length, 1);
    } finally {
      await fs.rm(fx.baseDir, { recursive: true, force: true });
    }
  });

  it("refuses an answer it cannot read, without polling", async () => {
    const cases = [
      { name: "non-JSON text", answers: [{ raw: "upstream error" }], reason: /gh run list did not return JSON/ },
      { name: "an empty answer", answers: [{ raw: "" }], reason: /did not return JSON/ },
      { name: "a JSON object instead of an array", answers: [{ raw: "{}" }], reason: /did not return a JSON array/ },
      { name: "a non-object record", answers: [{ raw: "[1]" }], reason: /a run record is malformed/ },
      {
        name: "a record without headSha",
        answers: rawAnswer([ciRun({ headSha: undefined })]),
        reason: /a run record is malformed/,
      },
      {
        name: "a null conclusion",
        answers: rawAnswer([ciRun({ conclusion: null })]),
        reason: /a run record is malformed/,
      },
      {
        name: "a boolean run id",
        answers: rawAnswer([ciRun({ databaseId: true })]),
        reason: /a run record is malformed/,
      },
      {
        name: "an answer at the --limit, which may be truncated",
        answers: rawAnswer(Array.from({ length: 10 }, () => ciRun())),
        reason: /returned 10 runs, the --limit/,
      },
      {
        name: "a run in another repository",
        answers: rawAnswer([ciRun({ url: CI_RUN_URL.replace("/scoutline/", "/other/") })]),
        reason: /a run record is malformed/,
      },
      {
        name: "a control character in the status",
        answers: rawAnswer([ciRun({ status: "completed\x1fsuccess", conclusion: "failure" })]),
        reason: /a run record is malformed/,
      },
    ];
    for (const tc of cases) {
      const fx = await createSyntheticFixture({ releaseCommitSha: RELEASE_SHA, ciRuns: tc.answers });
      try {
        const { res, calls } = await runRelease(fx);
        assertPushedNotPublished(res, calls, tc.reason);
        assert.equal(calls.filter(isCiQuery).length, 1, `${tc.name}: one lookup, no polling`);
      } finally {
        await fs.rm(fx.baseDir, { recursive: true, force: true });
      }
    }
  });

  for (const [phase, answer, interval] of [
    ["registration", [], "10"],
    ["completion", [ciRun({ status: "in_progress", conclusion: "" })], "60"],
  ]) {
    it(`reports recovery if the ${phase} interval fails or is interrupted`, async () => {
      for (const failure of [127, "SIGINT", "SIGTERM", "SIGHUP"]) {
        const fx = await createSyntheticFixture({ ciRuns: [answer], ciSleepFailure: failure });
        try {
          const { res, calls } = await runRelease(fx);
          const reason = failure === 127
            ? new RegExp(`CI ${phase} poll delay failed \\(exit 127\\)`)
            : new RegExp(`CI wait interrupted by ${failure}`);
          assertPushedNotPublished(res, calls, reason);
          assert.deepEqual(sleepArgs(calls), [interval]);
          assert.equal(calls.filter(isCiQuery).length, 1);
          assert.equal(res.stderr.includes(CI_RUN_URL), phase === "completion");
          assert.deepEqual(await fs.readdir(fx.env.TMPDIR), [], "the notes snapshot must be cleaned up");
        } finally {
          await fs.rm(fx.baseDir, { recursive: true, force: true });
        }
      }
    });
  }

  it("stops on a failed lookup, before the run is registered or during the wait", async () => {
    const failure = { error: "HTTP 502: Bad Gateway (https://api.github.example.invalid/repos/o/r/actions/runs)", exit: 1 };
    for (const ciRuns of [[failure], [[ciRun({ status: "in_progress", conclusion: "" })], failure]]) {
      const fx = await createSyntheticFixture({ releaseCommitSha: RELEASE_SHA, ciRuns });
      try {
        const { res, calls } = await runRelease(fx);
        assertPushedNotPublished(res, calls, /gh run list failed \(exit 1\)/);
        assert.match(res.stderr, /HTTP 502: Bad Gateway/, "gh's own message must reach the operator");
        if (ciRuns.length === 2) assert.ok(res.stderr.includes(CI_RUN_URL));
        assert.equal(calls.filter(isCiQuery).length, ciRuns.length, "a failed lookup is not retried");
      } finally {
        await fs.rm(fx.baseDir, { recursive: true, force: true });
      }
    }
  });

  it("stops when the registered run is no longer listed: pushed, not published", async () => {
    const fx = await createSyntheticFixture({
      releaseCommitSha: RELEASE_SHA,
      ciRuns: [[ciRun({ status: "in_progress", conclusion: "" })], []],
    });
    try {
      const { res, calls } = await runRelease(fx);
      assertPushedNotPublished(res, calls, new RegExp(`run 47172519235 is no longer listed for ${RELEASE_SHA}`));
      assert.equal(calls.filter(isCiQuery).length, 2);
    } finally {
      await fs.rm(fx.baseDir, { recursive: true, force: true });
    }
  });

  it("times out a stalled lookup and leaves both publications untouched", async () => {
    const fx = await createSyntheticFixture({ ciRuns: [{ hang: true }] });
    try {
      const { res, calls } = await runRelease(fx);
      assertPushedNotPublished(res, calls, /gh run list timed out after 10 seconds/);
      assert.equal(calls.filter(isCiQuery).length, 1);
    } finally {
      await fs.rm(fx.baseDir, { recursive: true, force: true });
    }
  });

  it("refuses a different green run after the first run is registered", async () => {
    const fx = await createSyntheticFixture({
      ciRuns: [
        [ciRun({ status: "in_progress", conclusion: "" })],
        [ciRun({ databaseId: 47172519236, url: CI_RUN_URL.replace(/5$/, "6") })],
      ],
    });
    try {
      const { res, calls } = await runRelease(fx);
      assertPushedNotPublished(res, calls, /registered run 47172519235 was replaced in the lookup by run 47172519236/);
      assert.ok(res.stderr.includes(CI_RUN_URL));
    } finally {
      await fs.rm(fx.baseDir, { recursive: true, force: true });
    }
  });

  it("--prepare-only pushes the tag and verifies CI without publishing", async () => {
    const fx = await createSyntheticFixture({
      releaseCommitSha: RELEASE_SHA,
      ciRuns: [[ciRun({ status: "completed", conclusion: "success" })]],
    });
    try {
      const { res, calls } = await runRelease(fx, ["0.25.0", "--prepare-only"]);
      assert.equal(res.code, 0, res.stderr);
      assert.ok(calls.some((call) => call.args.includes("--atomic")));
      assert.deepEqual(calls.filter(isCiQuery).map((call) => call.args), [CI_QUERY_ARGS]);
      assert.deepEqual(calls.filter(({ cmd }) => cmd === "fnm").map(({ args }) => args), [
        ["exec", "--using", "24", "npm", "version", "0.25.0", "--no-git-tag-version"],
      ], "prepare-only leaves both test suites to release CI");
      assert.ok(!calls.some(isRelease) && !calls.some(isPublish));
      assert.match(res.stdout, /gh workflow run publish.yml --ref v0.25.0/);
    } finally {
      await fs.rm(fx.baseDir, { recursive: true, force: true });
    }
  });

  for (const [extra, diagnostic] of [
    [["--dry-run"], /--prepare-only cannot be combined with --dry-run/],
    [["--prepare-only"], /--prepare-only may only be given once/],
    [["--skip-ci-wait"], /--prepare-only requires release CI/],
    [["--notes-file", "release-notes.md"], /takes its notes from CHANGELOG.md/],
  ]) {
    it(`rejects --prepare-only with ${extra[0]} before release preconditions`, async () => {
      const fx = await createSyntheticFixture();
      try {
        const before = await readRepoFiles(fx.repoDir);
        const { res, calls } = await runRelease(fx, ["0.25.0", "--prepare-only", ...extra]);
        assert.equal(res.code, 1, res.stdout);
        assert.match(res.stderr, diagnostic);
        assertNoMutationOrSideEffects(before, await readRepoFiles(fx.repoDir), calls);
        assert.deepEqual(calls, []);
      } finally {
        await fs.rm(fx.baseDir, { recursive: true, force: true });
      }
    });
  }

  it("--skip-ci-wait publishes without reading CI and says so", async () => {
    // The scripted answer would stop the release if the opt-out were ignored.
    const fx = await createSyntheticFixture({ releaseCommitSha: RELEASE_SHA, ciRuns: [[]] });
    try {
      const { res, calls } = await runRelease(fx, ["0.25.0", "--skip-ci-wait"]);
      assert.equal(res.code, 0, `expected success; stderr=${res.stderr}\nstdout=${res.stdout}`);
      assert.deepEqual(calls.filter(isCiQuery), [], "the opt-out must not look CI up");
      assert.ok(calls.some(isRelease) && calls.some(isPublish));
      assert.match(res.stdout, /== CI wait skipped \(--skip-ci-wait\) ==/);
      assert.match(res.stdout, new RegExp(`publishing ${RELEASE_SHA} without a successful ci run`));
    } finally {
      await fs.rm(fx.baseDir, { recursive: true, force: true });
    }
  });

  it("accepts --skip-ci-wait once and rejects a second one with the usage", async () => {
    const fx = await createSyntheticFixture();
    try {
      const before = await readRepoFiles(fx.repoDir);
      const res = await runCmd(
        "bash",
        [path.join(fx.repoDir, "scripts", "release.sh"), "0.25.0", "--skip-ci-wait", "--skip-ci-wait"],
        { cwd: fx.repoDir, env: fx.env },
      );
      assert.equal(res.code, 1);
      assert.match(res.stderr, /--skip-ci-wait may only be given once/);
      assert.match(
        res.stderr,
        /usage: scripts\/release\.sh <X\.Y\.Z> \[--dry-run\] \[--notes-file <path>\] \[--skip-ci-wait\] \[--prepare-only\]/,
      );
      assertNoMutationOrSideEffects(before, await readRepoFiles(fx.repoDir), await readCalls(fx.logPath));
    } finally {
      await fs.rm(fx.baseDir, { recursive: true, force: true });
    }
  });

  it("dry run never reads CI, with or without --skip-ci-wait (preservation)", async () => {
    // A lookup here would fail and stop a real release; a dry run must not care.
    const failing = { error: "HTTP 502: Bad Gateway", exit: 1 };
    for (const args of [
      ["0.25.0", "--dry-run"],
      ["0.25.0", "--dry-run", "--skip-ci-wait"],
      ["0.25.0", "--skip-ci-wait", "--dry-run"],
    ]) {
      const fx = await createSyntheticFixture({ releaseCommitSha: RELEASE_SHA, ciRuns: [failing] });
      try {
        const before = await readRepoFiles(fx.repoDir);
        const res = await runCmd("bash", [path.join(fx.repoDir, "scripts", "release.sh"), ...args], {
          cwd: fx.repoDir,
          env: fx.env,
        });
        assert.equal(res.code, 0, `expected dry-run success for ${args.join(" ")}; stderr=${res.stderr}`);
        assert.deepEqual(await readRepoFiles(fx.repoDir), before, "dry run must restore the tree");
        assertNoShip(await readCalls(fx.logPath));
        assert.doesNotMatch(res.stdout, /CI wait skipped/);
      } finally {
        await fs.rm(fx.baseDir, { recursive: true, force: true });
      }
    }
  });

  it("RELEASING.md documents the wait, the outage bypass, and the pushed-but-unpublished recovery", async () => {
    const doc = await fs.readFile(REAL_RELEASING_MD, "utf8");
    assert.match(doc, /## CI wait before publishing/);
    assert.match(doc, /## Pushed but not published/);
    assert.match(doc, /--skip-ci-wait` skips the wait/);
    assert.match(doc, /Running the driver again for the same version stops at preflight/);
    // The checklist waits for the commit's ci run between the push and the release.
    const pushAt = doc.indexOf("git push --atomic");
    const waitAt = doc.indexOf("gh run list --commit", pushAt);
    const releaseAt = doc.indexOf("gh release create vX.Y.Z", pushAt);
    assert.ok(pushAt !== -1 && waitAt > pushAt && waitAt < releaseAt, "push, then the ci wait, then the release");
    // A dry run stops before the wait, so it must not claim to exercise it.
    assert.doesNotMatch(doc, /--dry-run` to exercise every gate/);
  });
});
