/**
 * Issue #536 — interactive control for the engine-less `cursor` registry row.
 *
 * The #178 decision is silence: a detected-but-unsupported agent home
 * (`cursor` carries no rules/pointer/skill engine) is skipped silently —
 * never prompted, never mentioned. `agent-registration-init.test.js` pins
 * that through the INJECTED prompt seam; this file is the actual
 * interactive control: it drives the real built CLI (`bin/scoutline.js
 * init`) inside a real pseudo-terminal through the production
 * `createInquirerPrompts()` adapter, so a prompt or a notice that only the
 * shipped prompt path could emit is witnessed here rather than assumed.
 *
 * What the control proves, in one run:
 *   - POSITIVE CONTROL: the supported `claude` row really prompts and really
 *     registers (rules file, skill copy, stamp, persisted `agentRules`) —
 *     silence for cursor is not silence for everything.
 *   - NO CURSOR PROMPT: the set of tools the wizard prompts for is exactly
 *     `["claude"]`; a cursor prompt would add a second entry.
 *   - NO CURSOR NOTICE: no rendered byte of the session mentions cursor.
 *   - NO CURSOR WRITE: `~/.cursor` stays empty.
 *
 * Scope boundary (deliberate, do not conflate): the explicit HEADLESS
 * `scoutline init --register cursor` path is a different surface — it is
 * rejected with VALIDATION_ERROR before any side effect, pinned by
 * `init-register-non-interactive.test.js`. This file covers only the
 * interactive wizard step.
 *
 * Hermetic: HOME, SCOUTLINE_CONFIG_DIR, and the cache/artifact roots are
 * isolated temp dirs (the child never sees the developer's home or
 * `~/.scoutline`); provider credential env vars are scrubbed so no probe,
 * no provider call, and no judge call can happen — the run is cancelled at
 * the provider checklist, before any credential prompt.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const CLI_PATH = fileURLToPath(new URL("../bin/scoutline.js", import.meta.url));
const STAMP_NAME = "agent-registration.json";

/** Every rendered agent-registration confirm, captured by tool id. */
const PROMPT_RE = /Register scoutline with ([a-z0-9]+)/gi;

/** Rendered terminal text: ANSI escapes removed, whitespace collapsed. */
function normalize(raw) {
  return raw
    // eslint-disable-next-line no-control-regex
    .replace(/\u001B\][^\u0007]*\u0007/g, "")
    // eslint-disable-next-line no-control-regex
    .replace(/\u001B\[[0-9;?]*[ -\/]*[@-~]/g, "")
    .replace(/\s+/g, " ");
}

/** Single-quote a path for the `script -c` command string. */
function quote(value) {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * Child env: the parent's env minus every credential-bearing variable,
 * with all four store roots and HOME pinned inside the isolated temp home.
 */
function buildChildEnv(home, configRoot) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/API_KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL/.test(key)) delete env[key];
  }
  delete env.SCOUTLINE_LIVE_TESTS;
  delete env.ZAI_LIVE_TESTS;
  env.HOME = home;
  env.SCOUTLINE_CONFIG_DIR = configRoot;
  env.SCOUTLINE_CACHE_DIR = path.join(home, ".scoutline-cache");
  env.SCOUTLINE_ARTIFACTS_DIR = path.join(home, ".scoutline-artifacts");
  env.TERM = "xterm";
  return env;
}

/**
 * Drive `scoutline init` inside a pseudo-terminal and answer what it asks:
 * Enter (default yes) at each agent-registration confirm, Ctrl+C at the
 * provider checklist so the run ends before any credential prompt.
 *
 * `script` is the PTY allocator: util-linux takes `-qec <command> /dev/null`
 * (and `-e` propagates the child's exit code); macOS takes
 * `script -q /dev/null <command...>` and does not propagate an exit code,
 * so the exit-code assertion is Linux-only while every other assertion is
 * platform-independent.
 */
function runInteractiveInit({ home, configRoot, timeoutMs = 45_000 }) {
  const env = buildChildEnv(home, configRoot);
  const isLinux = process.platform === "linux";
  const scriptArgs = isLinux
    ? ["-qec", `${quote(process.execPath)} ${quote(CLI_PATH)} init`, "/dev/null"]
    : ["-q", "/dev/null", process.execPath, CLI_PATH, "init"];

  return new Promise((resolve, reject) => {
    const child = spawn("script", scriptArgs, { env, stdio: ["pipe", "pipe", "pipe"] });
    let raw = "";
    let cancelled = false;
    let timedOut = false;
    const prompted = new Set();

    const onChunk = (chunk) => {
      raw += chunk.toString();
      const text = normalize(raw);
      for (const match of text.matchAll(PROMPT_RE)) {
        const tool = match[1].toLowerCase();
        if (prompted.has(tool)) continue;
        prompted.add(tool);
        child.stdin.write("\r"); // default yes: register this tool
      }
      if (!cancelled && /Select providers to configure/i.test(text)) {
        cancelled = true;
        child.stdin.write("\u0003"); // Ctrl+C: cancel before any key prompt
      }
    };
    child.stdout.on("data", onChunk);
    child.stderr.on("data", onChunk);

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);

    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      resolve({
        code,
        signal,
        output: normalize(raw),
        prompted: [...prompted],
        cancelled,
        timedOut,
      });
    });
  });
}

describe("interactive init: engine-less cursor row is silent (#536)", () => {
  it("prompts and registers the supported row while a detected cursor home is never prompted, mentioned, or written", {
    skip: process.platform === "win32" ? "requires the Unix script PTY utility" : false,
  }, async (t) => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "scoutline-536-home-"));
    const configRoot = path.join(home, ".scoutline");
    t.after(async () => {
      await fs.rm(home, { recursive: true, force: true });
    });

    // Engine-less row (cursor) + one supported engine row (claude).
    await fs.mkdir(path.join(home, ".cursor"), { recursive: true });
    await fs.mkdir(path.join(home, ".claude"), { recursive: true });

    const result = await runInteractiveInit({ home, configRoot });

    assert.equal(result.timedOut, false, "the wizard must settle without hanging");
    assert.equal(result.cancelled, true, "the checklist cancel must have been delivered");
    if (process.platform === "linux") {
      assert.equal(result.code, 1, "a cancelled interactive init exits 1");
    }

    // POSITIVE CONTROL — the interactive prompt path really ran, and the
    // supported row really prompted.
    assert.match(
      result.output,
      /Register scoutline with claude/i,
      "the supported claude row must render a registration prompt",
    );

    // NO CURSOR PROMPT — exactly one tool was ever offered a prompt.
    assert.deepEqual(
      result.prompted,
      ["claude"],
      "only the supported row may prompt; a cursor prompt would appear here",
    );

    // NO CURSOR NOTICE — nothing rendered in the session may mention cursor.
    assert.ok(
      !/cursor/i.test(result.output),
      `detected cursor must never be mentioned; got: ${result.output}`,
    );

    // REAL REGISTRATION PRESERVED — the accepted row really deployed.
    const rules = await fs.readFile(path.join(home, ".claude", "rules", "scoutline.md"), "utf8");
    assert.match(rules, /scoutline is installed/, "the claude rules file must be written");
    await fs.stat(path.join(home, ".claude", "skills", "scoutline", "SKILL.md"));

    const stamp = JSON.parse(await fs.readFile(path.join(configRoot, STAMP_NAME), "utf8"));
    assert.deepEqual(stamp.tools, ["claude"], "the stamp must carry only the accepted tool");

    const config = JSON.parse(await fs.readFile(path.join(configRoot, "config.json"), "utf8"));
    assert.deepEqual(config.agentRules, { claude: true }, "the choice must persist to agentRules");

    // NO CURSOR WRITE — the engine-less home stays untouched.
    assert.deepEqual(
      await fs.readdir(path.join(home, ".cursor")),
      [],
      "no engine may write under ~/.cursor",
    );
  });
});
