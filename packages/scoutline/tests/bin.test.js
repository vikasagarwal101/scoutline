/**
 * Binary-level command grammar and output contract tests.
 *
 * Characterizes shipped behaviour for help/version, global output options,
 * and missing positional value messages for Vision and repo exploration.
 * P1-03 adds the import-safety subprocess test and in-process main tests.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import { fileURLToPath } from "node:url";
import * as path from "node:path";
import { runProcess } from "./helpers/run-process.js";
import { main } from "../dist/index.js";
import { useTempConfigDir } from "./helpers/config-dir-pin.js";

useTempConfigDir();

const TEST_KEY = "test-key";
const BASE_ENV = { Z_AI_API_KEY: TEST_KEY };

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST_INDEX = path.resolve(__dirname, "..", "dist", "index.js");

/**
 * Spawn a node subprocess that imports a module URL and reports
 * whether the import resolved without executing the program.
 */
function spawnImportCheck(modulePath) {
  const url = pathToFileURL(path.resolve(modulePath));
  const script = `import(${JSON.stringify(url.href)})
    .then(() => { process.stderr.write("IMPORT_RESOLVED\\n"); })
    .catch((e) => { process.stderr.write("IMPORT_REJECTED:" + e.message + "\\n"); });`;
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, ["--input-type=module", "-e", script], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    proc.stdout.on("data", (c) => (stdout += c));
    proc.stderr.on("data", (c) => (stderr += c));
    proc.on("error", reject);
    proc.on("close", (code, signal) => resolve({ stdout, stderr, code, signal }));
  });
}

function pathToFileURL(p) {
  return new URL("file://" + p);
}

describe("import safety: dist/index.js must not execute on import", () => {
  it("importing dist/index.js produces no stdout and resolves normally", async () => {
    const result = await spawnImportCheck(DIST_INDEX);
    assert.strictEqual(
      result.stdout,
      "",
      "importing must not write to stdout — main should not execute",
    );
    assert.ok(
      result.stderr.includes("IMPORT_RESOLVED"),
      "import should resolve without executing the program",
    );
    assert.strictEqual(result.code, 0);
  });
});

describe("spawnImportCheck child outcomes (#553)", () => {
  let fixtureDir;
  const writeFixture = (name, source) => {
    const filePath = path.join(fixtureDir, name);
    fs.writeFileSync(filePath, source);
    return filePath;
  };
  before(() => {
    fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), "scoutline-bin-import-"));
  });
  after(() => {
    if (fixtureDir) fs.rmSync(fixtureDir, { recursive: true, force: true });
  });

  it("preserves exit 0, signal null, and captured output for a clean import", async () => {
    const fixture = writeFixture(
      "exit-zero.mjs",
      'process.stdout.write("fixture stdout\\n");\nexport const ok = true;\n',
    );
    const result = await spawnImportCheck(fixture);
    assert.strictEqual(result.code, 0);
    assert.strictEqual(result.signal, null);
    assert.strictEqual(result.stdout, "fixture stdout\n");
    assert.ok(result.stderr.includes("IMPORT_RESOLVED"));
  });

  it("preserves ordinary nonzero exit code and output", async () => {
    const fixture = writeFixture(
      "exit-nonzero.mjs",
      'process.stdout.write("nonzero stdout\\n");\nprocess.stderr.write("nonzero stderr\\n");\nprocess.exit(7);\n',
    );
    const result = await spawnImportCheck(fixture);
    assert.strictEqual(result.code, 7);
    assert.strictEqual(result.signal, null);
    assert.strictEqual(result.stdout, "nonzero stdout\n");
    assert.strictEqual(result.stderr, "nonzero stderr\n");
  });

  it(
    "preserves signal termination and does not report exit 0",
    { skip: process.platform === "win32" ? "requires POSIX signal handling" : false },
    async () => {
      const fixture = writeFixture(
        "signal.mjs",
        'process.stdout.write("signal stdout\\n");\nprocess.stderr.write("signal stderr\\n");\nprocess.kill(process.pid, "SIGTERM");\n',
      );
      const result = await spawnImportCheck(fixture);
      assert.notStrictEqual(result.code, 0);
      assert.strictEqual(result.code, null);
      assert.strictEqual(result.signal, "SIGTERM");
      assert.strictEqual(result.stdout, "signal stdout\n");
      assert.strictEqual(result.stderr, "signal stderr\n");
    },
  );
});

describe("help and version: stdout-only", () => {
  it("--help → stdout-only exit 0", async () => {
    const r = await runProcess(["--help"], { env: BASE_ENV });
    assert.strictEqual(r.code, 0);
    assert.strictEqual(r.stderr, "");
    assert.ok(r.stdout.includes("scoutline"));
  });

  it("--version → stdout-only exit 0 with semver", async () => {
    const r = await runProcess(["--version"], { env: BASE_ENV });
    assert.strictEqual(r.code, 0);
    assert.strictEqual(r.stderr, "");
    assert.match(r.stdout.trim(), /^\d+\.\d+\.\d+$/);
  });
});

describe("global output options: before and after command token", () => {
  it("--output-format json before command token is accepted", async () => {
    const r = await runProcess(["--output-format", "json", "--help"], { env: BASE_ENV });
    assert.strictEqual(r.code, 0);
    assert.strictEqual(r.stderr, "");
    assert.ok(r.stdout.includes("scoutline"));
  });

  it("--output-format after command token (vision --help) is accepted", async () => {
    const r = await runProcess(["vision", "--output-format", "json", "--help"], {
      env: BASE_ENV,
    });
    assert.strictEqual(r.code, 0);
    assert.strictEqual(r.stderr, "");
    assert.ok(r.stdout.includes("analyze"));
  });

  it("all canonical output modes are accepted", async () => {
    for (const mode of ["data", "pretty", "compact", "markdown", "refs", "tty"]) {
      const r = await runProcess(["--output-format", mode, "--help"], { env: BASE_ENV });
      assert.strictEqual(r.code, 0, `${mode} mode should exit 0`);
      assert.strictEqual(r.stderr, "", `${mode} mode should have empty stderr`);
    }
  });
});

describe("invalid output modes: one JSON error to stderr, exit 1", () => {
  it("--output-format invalid → JSON error on stderr, exit 1", async () => {
    const r = await runProcess(["--output-format", "invalid", "doctor"], { env: BASE_ENV });
    assert.strictEqual(r.code, 1);
    const err = JSON.parse(r.stderr);
    assert.strictEqual(err.success, false);
    assert.ok(err.error.includes("Invalid output format"));
    assert.strictEqual(err.code, "VALIDATION_ERROR");
  });
});

describe("missing positional values: message, code, stream, exit", () => {
  // T3b: these tests exercise VALIDATION_ERROR ordering (input checked
  // inside the handler, after provider preflight). They use a
  // file-configured credential (via `config`) so provider preflight
  // passes and the handler reaches its source/path validation.
  // File-configured classification means trigger detection does NOT
  // emit the env-only hint, keeping stderr clean for the JSON assert.
  const FILE_CONFIG = {
    version: 1,
    providers: { zai: { apiKey: "test-key-file-configured" } },
  };

  it("vision analyze with no source → VALIDATION_ERROR exit 1 on stderr", async () => {
    const r = await runProcess(["vision", "analyze"], { config: FILE_CONFIG });
    assert.strictEqual(r.code, 1);
    const err = JSON.parse(r.stderr);
    assert.strictEqual(err.success, false);
    assert.strictEqual(err.code, "VALIDATION_ERROR");
    assert.ok(err.error.includes("Missing image source"));
  });

  it("vision video with no source → VALIDATION_ERROR exit 1", async () => {
    const r = await runProcess(["vision", "video"], { config: FILE_CONFIG });
    assert.strictEqual(r.code, 1);
    const err = JSON.parse(r.stderr);
    assert.strictEqual(err.code, "VALIDATION_ERROR");
    assert.ok(err.error.includes("Missing video source"));
  });

  it("vision diff with only one image → VALIDATION_ERROR exit 1", async () => {
    const r = await runProcess(["vision", "diff", "a.png"], { config: FILE_CONFIG });
    assert.strictEqual(r.code, 1);
    const err = JSON.parse(r.stderr);
    assert.strictEqual(err.code, "VALIDATION_ERROR");
    assert.ok(err.error.includes("Missing image sources"));
  });

  it("repo tree with no repo → VALIDATION_ERROR exit 1", async () => {
    const r = await runProcess(["repo", "tree"], { config: FILE_CONFIG });
    assert.strictEqual(r.code, 1);
    const err = JSON.parse(r.stderr);
    assert.strictEqual(err.code, "VALIDATION_ERROR");
    assert.ok(err.error.includes("Missing repo"));
  });

  it("repo search with no query → VALIDATION_ERROR exit 1", async () => {
    const r = await runProcess(["repo", "search", "owner/repo"], { config: FILE_CONFIG });
    assert.strictEqual(r.code, 1);
    const err = JSON.parse(r.stderr);
    assert.strictEqual(err.code, "VALIDATION_ERROR");
    assert.ok(err.error.includes("Missing repo or query"));
  });

  it("repo read with no path → VALIDATION_ERROR exit 1", async () => {
    const r = await runProcess(["repo", "read", "owner/repo"], { config: FILE_CONFIG });
    assert.strictEqual(r.code, 1);
    const err = JSON.parse(r.stderr);
    assert.strictEqual(err.code, "VALIDATION_ERROR");
    assert.ok(err.error.includes("Missing repo or path"));
  });

  it("code run with no file → VALIDATION_ERROR exit 1", async () => {
    const r = await runProcess(["code", "run"], { config: FILE_CONFIG });
    assert.strictEqual(r.code, 1);
    const err = JSON.parse(r.stderr);
    assert.strictEqual(err.code, "VALIDATION_ERROR");
    assert.ok(err.error.includes("Missing code file"));
  });

  it("code eval with no string → VALIDATION_ERROR exit 1", async () => {
    const r = await runProcess(["code", "eval"], { config: FILE_CONFIG });
    assert.strictEqual(r.code, 1);
    const err = JSON.parse(r.stderr);
    assert.strictEqual(err.code, "VALIDATION_ERROR");
    assert.ok(err.error.includes("Missing code string"));
  });
});

/**
 * Build a fake adapter that records stdout/stderr writes for in-process
 * main tests. The adapter does not touch real process streams.
 */
function createTestAdapter(overrides = {}) {
  const stdout = [];
  const stderr = [];
  const adapter = {
    stdoutIsTTY: false,
    stdinIsTTY: false,
    environmentOutputMode: undefined,
    readStdin: async () => "",
    writeStdout: (v) => stdout.push(v),
    writeStderr: (v) => stderr.push(v),
    runQuietly: async (op) => op(),
    setExitCode: () => {},
    ...overrides,
  };
  return { adapter, stdout, stderr };
}

describe("main(args, dependencies) in-process: returns numeric status", () => {
  it("plumbs dependencies.now through to invokeCommand for a deterministic timestamp", async () => {
    // `code prompt` is a pure offline command (static prompt template, no
    // network/config). In json mode its success envelope carries a timestamp
    // sourced from `now`. Asserting an exact injected value proves the
    // dependencies.now seam flows main -> handler -> invokeCommand.
    const FIXED = 1_700_000_000_000;
    const { adapter, stdout } = createTestAdapter();
    const status = await main(["--output-format", "json", "code", "prompt"], {
      invocation: adapter,
      env: { SCOUTLINE_CONFIG_DIR: process.env.SCOUTLINE_CONFIG_DIR },
      now: () => FIXED,
    });
    assert.strictEqual(status, 0);
    assert.strictEqual(stdout.length, 1);
    const parsed = JSON.parse(stdout[0]);
    assert.strictEqual(parsed.success, true);
    assert.strictEqual(parsed.timestamp, FIXED);
    assert.match(parsed.data, /Scoutline Code Mode runs JavaScript in a QuickJS worker/);
    assert.match(parsed.data, /Console output is capped per run and may be truncated/);
    assert.doesNotMatch(parsed.data, /CodeModeUtcpClient/);
  });
});
