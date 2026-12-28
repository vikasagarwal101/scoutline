/**
 * Unit tests for pure output formatting.
 *
 * P1-01 asserted the pure output contract: `isOutputMode`,
 * `formatSuccessOutput`, and `formatErrorOutput` are invocation-local and
 * free of mutable global state, environment mutation, and console writes.
 * P1-10 asserts the mutable output surface is fully gone: no
 * `setOutputMode`, no mutable output mode, no `ZAI_OUTPUT_MODE` mutation,
 * no command console write, and no command process exit.
 */
import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, readFile, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import net from "node:net";
import dns from "node:dns/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import {
  OUTPUT_MODES,
  isOutputMode,
  formatSuccessOutput,
  formatErrorOutput,
  success,
  error,
} from "../dist/lib/output.js";
import {
  ScoutlineError,
  ZaiError,
  CancellationError,
  ConfigurationError,
  UnsupportedCapabilityError,
  UnsupportedOptionError,
} from "../dist/lib/errors.js";

const execFileAsync = promisify(execFile);
const CLI_BIN = fileURLToPath(new URL("../bin/scoutline.js", import.meta.url));

describe("OUTPUT_MODES", () => {
  it("exposes the full canonical output mode list", () => {
    assert.deepStrictEqual(
      [...OUTPUT_MODES],
      ["data", "json", "pretty", "compact", "markdown", "refs", "tty"],
    );
  });
});

describe("isOutputMode", () => {
  it("recognises every canonical mode", () => {
    for (const mode of OUTPUT_MODES) {
      assert.strictEqual(isOutputMode(mode), true);
    }
  });

  it("rejects unknown strings", () => {
    assert.strictEqual(isOutputMode("xml"), false);
    assert.strictEqual(isOutputMode("JSON"), false);
    assert.strictEqual(isOutputMode(""), false);
  });

  it("rejects non-string values", () => {
    assert.strictEqual(isOutputMode(undefined), false);
    assert.strictEqual(isOutputMode(null), false);
    assert.strictEqual(isOutputMode(7), false);
    assert.strictEqual(isOutputMode({}), false);
  });
});

describe("formatSuccessOutput", () => {
  const FROZEN_NOW = 1_700_000_000_000;

  it("data mode emits raw JSON-encoded data without a success envelope", () => {
    const out = formatSuccessOutput({ count: 2 }, "data", () => FROZEN_NOW);
    assert.strictEqual(out, JSON.stringify({ count: 2 }));
  });

  it("json mode emits the success envelope using the injected `now` value", () => {
    const out = formatSuccessOutput({ count: 2 }, "json", () => FROZEN_NOW);
    const parsed = JSON.parse(out);
    assert.deepStrictEqual(parsed, {
      success: true,
      data: { count: 2 },
      timestamp: FROZEN_NOW,
    });
  });

  it("pretty mode emits an indented success envelope", () => {
    const out = formatSuccessOutput({ count: 2 }, "pretty", () => FROZEN_NOW);
    assert.strictEqual(out.includes("\n"), true);
    const parsed = JSON.parse(out);
    assert.strictEqual(parsed.success, true);
    assert.deepStrictEqual(parsed.data, { count: 2 });
    assert.strictEqual(parsed.timestamp, FROZEN_NOW);
  });

  it("text-oriented modes return the explicitly selected command presentation", () => {
    const data = {
      data: { count: 2 },
      presentations: {
        compact: "compact-form",
        markdown: "markdown-form",
        refs: "refs-form",
        tty: "tty-form",
      },
    };
    assert.strictEqual(formatSuccessOutput(data, "compact"), "compact-form");
    assert.strictEqual(formatSuccessOutput(data, "markdown"), "markdown-form");
    assert.strictEqual(formatSuccessOutput(data, "refs"), "refs-form");
    assert.strictEqual(formatSuccessOutput(data, "tty"), "tty-form");
  });

  it("text-oriented modes fall back to JSON when no presentation override exists", () => {
    const out = formatSuccessOutput({ count: 2 }, "compact");
    assert.strictEqual(out, JSON.stringify({ count: 2 }));
  });

  it("defaults the timestamp source to Date.now when no `now` is injected", () => {
    const before = Date.now();
    const out = formatSuccessOutput({ count: 2 }, "json");
    const after = Date.now();
    const parsed = JSON.parse(out);
    assert.ok(parsed.timestamp >= before);
    assert.ok(parsed.timestamp <= after);
  });

  it("does not mutate ZAI_OUTPUT_MODE across calls", () => {
    const envBefore = process.env.ZAI_OUTPUT_MODE;
    formatSuccessOutput({ a: 1 }, "compact");
    formatSuccessOutput({ b: 2 }, "tty");
    formatSuccessOutput({ c: 3 }, "refs");
    assert.strictEqual(process.env.ZAI_OUTPUT_MODE, envBefore);
  });

  it("does not share state between two calls with different modes", () => {
    const a = formatSuccessOutput({ id: "a" }, "data");
    const b = formatSuccessOutput({ id: "b" }, "json", () => 42);
    const c = formatSuccessOutput({ id: "c" }, "pretty", () => 99);
    assert.strictEqual(a, JSON.stringify({ id: "a" }));
    assert.strictEqual(JSON.parse(b).data.id, "b");
    assert.strictEqual(JSON.parse(b).timestamp, 42);
    assert.strictEqual(JSON.parse(c).data.id, "c");
    assert.strictEqual(JSON.parse(c).timestamp, 99);
    assert.notStrictEqual(a, b);
    assert.notStrictEqual(b, c);
  });

  it("does not write to stdout or stderr", () => {
    const originalLog = console.log;
    const originalError = console.error;
    let logCalls = 0;
    let errorCalls = 0;
    console.log = () => {
      logCalls += 1;
    };
    console.error = () => {
      errorCalls += 1;
    };
    try {
      formatSuccessOutput({ a: 1 }, "json", () => 1);
      formatSuccessOutput({ a: 1 }, "pretty", () => 1);
      formatSuccessOutput({ a: 1 }, "compact");
      formatSuccessOutput({ a: 1 }, "tty");
      formatSuccessOutput({ a: 1 }, "data");
    } finally {
      console.log = originalLog;
      console.error = originalError;
    }
    assert.strictEqual(logCalls, 0);
    assert.strictEqual(errorCalls, 0);
  });
});

describe("formatErrorOutput", () => {
  it("data mode emits a compact error envelope", () => {
    const err = new ZaiError("boom", "API_ERROR", 500);
    const out = formatErrorOutput(err, "data");
    const parsed = JSON.parse(out);
    assert.strictEqual(parsed.success, false);
    assert.strictEqual(parsed.error, "boom");
    assert.strictEqual(parsed.code, "API_ERROR");
    assert.strictEqual(parsed.statusCode, 500);
  });

  it("pretty mode emits an indented error envelope", () => {
    const err = new ZaiError("boom", "API_ERROR", 500);
    const out = formatErrorOutput(err, "pretty");
    assert.strictEqual(out.includes("\n"), true);
    const parsed = JSON.parse(out);
    assert.strictEqual(parsed.success, false);
    assert.strictEqual(parsed.error, "boom");
  });

  it("omits stack trace from the public envelope", () => {
    const err = new Error("deep boom");
    err.stack = "Error: deep boom\n    at internal:1:1";
    const out = formatErrorOutput(err, "json");
    const parsed = JSON.parse(out);
    assert.strictEqual(parsed.stack, undefined);
  });

  it("omits cause from the public envelope", () => {
    const err = new Error("outer");
    err.cause = new Error("inner secret");
    const out = formatErrorOutput(err, "json");
    const parsed = JSON.parse(out);
    assert.strictEqual(parsed.cause, undefined);
  });

  // #134 fixture-secret classification: BENIGN — pure formatErrorOutput
  // unit test; no main() dispatch, no stdout redaction boundary over a
  // randomized path (literals are long distinctive non-colliding values).
  it("omits raw response bodies, authorization data, and known credentials", () => {
    const err = {
      message: "Request failed",
      code: "NETWORK_ERROR",
      help: "Check authorization header: Bearer abc.def.ghi",
      responseBody: "Authorization: Bearer abc.def.ghi\nZ_AI_API_KEY=xyz",
      Z_AI_API_KEY: "xyz",
      authorization: "Bearer abc.def.ghi",
    };
    const out = formatErrorOutput(err, "pretty");
    assert.ok(!out.includes("Bearer abc.def.ghi"));
    assert.ok(!out.includes("Z_AI_API_KEY=xyz"));
    assert.ok(!out.includes("xyz"));
  });

  it("redacts credentials regardless of letter case (DESIGN §16)", () => {
    // Mixed- and lower-case credential carriers must be redacted, not just
    // the exact-case forms. DESIGN §16 mandates case-insensitive redaction.
    const err = {
      message:
        "Failed: bearer SECRETLOW z_ai_api_key=lower1 Z_ai_API_KEY=mixed2 minimax_api_key=mixed3 X-API-KEY:headerval",
      code: "NETWORK_ERROR",
    };
    const out = formatErrorOutput(err, "json");
    assert.ok(!out.includes("SECRETLOW"), "lowercase bearer token must be redacted");
    assert.ok(!out.includes("lower1"), "lowercase z_ai_api_key must be redacted");
    assert.ok(!out.includes("mixed2"), "mixed-case Z_ai_API_KEY must be redacted");
    assert.ok(!out.includes("mixed3"), "lowercase minimax_api_key must be redacted");
    assert.ok(!out.includes("headerval"), "mixed-case x-api-key must be redacted");
  });

  it("does not share state between calls with different modes", () => {
    const err = new ZaiError("boom", "API_ERROR", 500);
    const data = formatErrorOutput(err, "data");
    const pretty = formatErrorOutput(err, "pretty");
    assert.ok(!data.includes("\n"));
    assert.ok(pretty.includes("\n"));
    assert.notStrictEqual(data, pretty);
  });

  it("does not write to stdout or stderr", () => {
    const originalLog = console.log;
    const originalError = console.error;
    let logCalls = 0;
    let errorCalls = 0;
    console.log = () => {
      logCalls += 1;
    };
    console.error = () => {
      errorCalls += 1;
    };
    try {
      formatErrorOutput(new Error("x"), "data");
      formatErrorOutput(new Error("x"), "pretty");
      formatErrorOutput(new Error("x"), "json");
    } finally {
      console.log = originalLog;
      console.error = originalError;
    }
    assert.strictEqual(logCalls, 0);
    assert.strictEqual(errorCalls, 0);
  });
});

describe("formatErrorOutput — error code allowlist (#596)", () => {
  const ALL_SCOUTLINE_ERROR_CODES = [
    "AUTH_ERROR",
    "TIMEOUT_ERROR",
    "NETWORK_ERROR",
    "VALIDATION_ERROR",
    "QUOTA_ERROR",
    "UNSUPPORTED_CAPABILITY",
    "UNSUPPORTED_OPTION",
    "API_ERROR",
    "FILE_ERROR",
    "UNKNOWN_ERROR",
    "CONFIGURATION_ERROR",
    "CODE_EXECUTION_ERROR",
    "TEST_ISOLATION_VIOLATION",
    "USER_CANCELLED",
    "STORE_CAPACITY",
    "OWNER_BUSY",
    "OWNER_UNCERTAIN",
    "EXPECTED_REVISION",
    "CORRUPT_RECORD",
    "CORRUPT_CONTENT",
    "INVALID_REFERENCE",
    "INVALID_RECORD_INPUT",
    "UNACKNOWLEDGED_INTERRUPTION",
    "DELETION_INCOMPLETE",
  ];

  async function runCli(args, setup) {
    const root = await mkdtemp(path.join(tmpdir(), "scoutline-596-cli-"));
    const home = path.join(root, "home");
    const cfg = path.join(root, "cfg");
    const cache = path.join(root, "cache");
    const tmp = path.join(root, "tmp");
    await Promise.all([
      mkdir(home, { recursive: true }),
      mkdir(cfg, { recursive: true }),
      mkdir(cache, { recursive: true }),
      mkdir(tmp, { recursive: true }),
    ]);
    try {
      if (setup) {
        await setup({ root, home, cfg, cache, tmp });
      }
      const env = {
        PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`,
        HOME: home,
        TMPDIR: tmp,
        LANG: "C.UTF-8",
        SCOUTLINE_CONFIG_DIR: cfg,
        SCOUTLINE_CACHE_DIR: cache,
      };
      try {
        const res = await execFileAsync(process.execPath, [CLI_BIN, ...args], { env });
        return { exitCode: 0, stdout: res.stdout, stderr: res.stderr };
      } catch (err) {
        return {
          exitCode: typeof err.code === "number" ? err.code : 1,
          stdout: String(err.stdout ?? ""),
          stderr: String(err.stderr ?? ""),
        };
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }

  it("maps real Node fs EISDIR (syscall=read, no path) to FILE_ERROR without leaking help/statusCode", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "scoutline-596-eisdir-"));
    let caught;
    try {
      await readFile(dir, "utf8");
    } catch (err) {
      caught = err;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
    assert.strictEqual(caught.code, "EISDIR");
    assert.strictEqual(typeof caught.errno, "number");
    assert.strictEqual(caught.syscall, "read");
    const parsed = JSON.parse(formatErrorOutput(caught, "data"));
    assert.strictEqual(parsed.success, false);
    assert.strictEqual(parsed.code, "FILE_ERROR");
    assert.match(parsed.error, /EISDIR/);
    assert.strictEqual(Object.hasOwn(parsed, "help"), false);
    assert.strictEqual(Object.hasOwn(parsed, "statusCode"), false);
  });

  it("maps real Node fs ENOENT (syscall=open, with path) to FILE_ERROR without leaking help/statusCode", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "scoutline-596-enoent-"));
    let caught;
    try {
      await readFile(path.join(dir, "missing.json"), "utf8");
    } catch (err) {
      caught = err;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
    assert.strictEqual(caught.code, "ENOENT");
    const parsed = JSON.parse(formatErrorOutput(caught, "data"));
    assert.strictEqual(parsed.success, false);
    assert.strictEqual(parsed.code, "FILE_ERROR");
    assert.match(parsed.error, /ENOENT/);
    assert.strictEqual(Object.hasOwn(parsed, "help"), false);
    assert.strictEqual(Object.hasOwn(parsed, "statusCode"), false);
  });

  it("maps real Node ERR_INVALID_ARG_TYPE to UNKNOWN_ERROR without leaking help/statusCode", async () => {
    let caught;
    try {
      await readFile(true, "utf8");
    } catch (err) {
      caught = err;
    }
    assert.strictEqual(caught.code, "ERR_INVALID_ARG_TYPE");
    const parsed = JSON.parse(formatErrorOutput(caught, "data"));
    assert.strictEqual(parsed.success, false);
    assert.strictEqual(parsed.code, "UNKNOWN_ERROR");
    assert.match(parsed.error, /path/);
    assert.strictEqual(Object.hasOwn(parsed, "help"), false);
    assert.strictEqual(Object.hasOwn(parsed, "statusCode"), false);
  });

  it("maps real non-fs Node system errors (ECONNREFUSED, ECONNRESET, ENOTFOUND) to UNKNOWN_ERROR", async () => {
    const closedSrv = net.createServer();
    let refusedPort;
    try {
      await new Promise((resolve) => closedSrv.listen(0, "127.0.0.1", resolve));
      refusedPort = closedSrv.address().port;
    } finally {
      if (closedSrv.listening) {
        await new Promise((resolve) => closedSrv.close(resolve));
      }
    }
    let refused;
    let refusedSock;
    try {
      await new Promise((resolve, reject) => {
        refusedSock = net.connect(refusedPort, "127.0.0.1");
        refusedSock.on("error", reject);
        refusedSock.on("connect", resolve);
      });
    } catch (err) {
      refused = err;
    } finally {
      refusedSock?.destroy();
    }
    assert.ok(refused !== undefined, "expected ECONNREFUSED from closed ephemeral port");
    assert.strictEqual(refused.code, "ECONNREFUSED");
    assert.strictEqual(JSON.parse(formatErrorOutput(refused, "data")).code, "UNKNOWN_ERROR");

    // ECONNRESET shares syscall="read" and lacks path, just like EISDIR.
    const srv = net.createServer((sock) => {
      setTimeout(() => sock.resetAndDestroy(), 10);
    });
    await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
    const { port } = srv.address();
    let reset;
    try {
      await new Promise((resolve, reject) => {
        const sock = net.connect(port, "127.0.0.1");
        sock.on("error", reject);
        sock.on("close", resolve);
      });
    } catch (err) {
      reset = err;
    } finally {
      srv.close();
    }
    assert.strictEqual(reset.code, "ECONNRESET");
    assert.strictEqual(reset.syscall, "read");
    assert.strictEqual(JSON.parse(formatErrorOutput(reset, "data")).code, "UNKNOWN_ERROR");

    let notFound;
    try {
      await dns.lookup("nonexistent.invalid.scoutline.test");
    } catch (err) {
      notFound = err;
    }
    if (notFound) {
      assert.strictEqual(JSON.parse(formatErrorOutput(notFound, "data")).code, "UNKNOWN_ERROR");
    }
  });

  it("maps synthetic non-allowlisted codes to UNKNOWN_ERROR and drops bogus statusCode and help", () => {
    const cases = [
      { message: "fake errno", code: "EFAKE_NOT_FS", statusCode: 418, help: "ignore me" },
      { message: "legacy code", code: "CODE", statusCode: 400, help: "ignore me" },
      new ZaiError("unlisted", "TEST_CODE", 500, "ignore me"),
      { message: "missing syscall", code: "ENOENT", errno: -2, statusCode: 500, help: "ignore me" },
      { message: "missing errno", code: "ENOENT", syscall: "open", statusCode: 500, help: "ignore me" },
      { message: "eisdir without errno/syscall", code: "EISDIR", statusCode: 500, help: "ignore me" },
      { message: "shaped econnreset on read", code: "ECONNRESET", errno: -104, syscall: "read" },
      { message: "shaped econnrefused on connect", code: "ECONNREFUSED", errno: -111, syscall: "connect" },
      { message: "shaped etimedout on connect", code: "ETIMEDOUT", errno: -110, syscall: "connect" },
      { message: "shaped enotfound on getaddrinfo", code: "ENOTFOUND", errno: -3008, syscall: "getaddrinfo" },
      { message: "enotfound without errno", code: "ENOTFOUND", syscall: "getaddrinfo" },
    ];
    for (const input of cases) {
      const parsed = JSON.parse(formatErrorOutput(input, "data"));
      assert.strictEqual(parsed.success, false);
      assert.strictEqual(parsed.code, "UNKNOWN_ERROR", `expected UNKNOWN_ERROR for ${input.code}`);
      assert.strictEqual(Object.hasOwn(parsed, "statusCode"), false);
      assert.strictEqual(Object.hasOwn(parsed, "help"), false);
    }
  });

  it("preserves every documented ScoutlineErrorCode unchanged with statusCode and redacted help", () => {
    for (const code of ALL_SCOUTLINE_ERROR_CODES) {
      const err = new ScoutlineError(`msg for ${code}`, code, {
        statusCode: 409,
        help: `help for ${code}`,
      });
      const out = formatErrorOutput(err, "data");
      assert.strictEqual(
        out,
        JSON.stringify({
          success: false,
          error: `msg for ${code}`,
          code,
          help: `help for ${code}`,
          statusCode: 409,
        }),
      );
      const prettyOut = formatErrorOutput(err, "pretty");
      assert.strictEqual(
        prettyOut,
        JSON.stringify(
          {
            success: false,
            error: `msg for ${code}`,
            code,
            help: `help for ${code}`,
            statusCode: 409,
          },
          null,
          2,
        ),
      );
    }
  });

  it("preserves USER_CANCELLED, OWNER_BUSY, EXPECTED_REVISION, CONFIGURATION_ERROR, and UNSUPPORTED_* contracts", () => {
    const cancelled = JSON.parse(formatErrorOutput(new CancellationError("aborted"), "data"));
    assert.strictEqual(cancelled.code, "USER_CANCELLED");
    assert.strictEqual(Object.hasOwn(cancelled, "statusCode"), false);

    const ownerBusy = JSON.parse(
      formatErrorOutput(new ScoutlineError("busy", "OWNER_BUSY", { help: "wait" }), "data"),
    );
    assert.strictEqual(ownerBusy.code, "OWNER_BUSY");
    assert.strictEqual(ownerBusy.help, "wait");

    const expectedRev = JSON.parse(
      formatErrorOutput(
        new ScoutlineError("stale", "EXPECTED_REVISION", { statusCode: 409, help: "reload" }),
        "data",
      ),
    );
    assert.strictEqual(expectedRev.code, "EXPECTED_REVISION");
    assert.strictEqual(expectedRev.statusCode, 409);
    assert.strictEqual(expectedRev.help, "reload");

    const configErr = JSON.parse(
      formatErrorOutput(new ConfigurationError("bad config", "fix config"), "data"),
    );
    assert.strictEqual(configErr.code, "CONFIGURATION_ERROR");
    assert.strictEqual(configErr.help, "fix config");

    const unsupCap = JSON.parse(
      formatErrorOutput(new UnsupportedCapabilityError("exa", "video"), "data"),
    );
    assert.strictEqual(unsupCap.code, "UNSUPPORTED_CAPABILITY");
    assert.ok(typeof unsupCap.help === "string" && unsupCap.help.length > 0);

    const unsupOpt = JSON.parse(
      formatErrorOutput(new UnsupportedOptionError("exa", "search", "foo"), "data"),
    );
    assert.strictEqual(unsupOpt.code, "UNSUPPORTED_OPTION");
  });

  it("CLI: init --register claude with CLAUDE.md directory exits 1 with FILE_ERROR", async () => {
    const res = await runCli(["init", "--register", "claude"], async ({ home }) => {
      await mkdir(path.join(home, ".claude", "CLAUDE.md"), { recursive: true });
    });
    assert.strictEqual(res.exitCode, 1);
    assert.strictEqual(res.stdout, "");
    const parsed = JSON.parse(res.stderr);
    assert.strictEqual(parsed.success, false);
    assert.strictEqual(parsed.code, "FILE_ERROR");
    assert.match(parsed.error, /EISDIR/);
    assert.strictEqual(Object.hasOwn(parsed, "help"), false);
    assert.strictEqual(Object.hasOwn(parsed, "statusCode"), false);
  });

  it("CLI: valueless call --file exits 1 with UNKNOWN_ERROR", async () => {
    const res = await runCli(["call", "dummy.tool", "--file"]);
    assert.strictEqual(res.exitCode, 1);
    assert.strictEqual(res.stdout, "");
    const parsed = JSON.parse(res.stderr);
    assert.strictEqual(parsed.success, false);
    assert.strictEqual(parsed.code, "UNKNOWN_ERROR");
    assert.strictEqual(Object.hasOwn(parsed, "help"), false);
    assert.strictEqual(Object.hasOwn(parsed, "statusCode"), false);
  });

  it("CLI: config set on corrupt config exits 3 with CONFIGURATION_ERROR control", async () => {
    const res = await runCli(["config", "set", "fallbackEnabled", "true"], async ({ cfg }) => {
      await writeFile(path.join(cfg, "config.json"), "{not json", "utf8");
    });
    assert.strictEqual(res.exitCode, 3);
    assert.strictEqual(res.stdout, "");
    const parsed = JSON.parse(res.stderr);
    assert.strictEqual(parsed.success, false);
    assert.strictEqual(parsed.code, "CONFIGURATION_ERROR");
    assert.ok(typeof parsed.help === "string" && parsed.help.length > 0);
  });
});

describe("response builder compatibility exports", () => {
  it("`success` returns the documented SuccessResponse shape (pure compat export)", () => {
    const out = success({ key: "value" });
    assert.strictEqual(out.success, true);
    assert.deepStrictEqual(out.data, { key: "value" });
    assert.ok(typeof out.timestamp === "number");
    assert.ok(out.timestamp > 0);
  });

  it("`error` returns the documented ErrorResponse shape (pure compat export)", () => {
    const out = error("went wrong", "API_ERROR", "fix it");
    assert.strictEqual(out.success, false);
    assert.strictEqual(out.error, "went wrong");
    assert.strictEqual(out.code, "API_ERROR");
    assert.strictEqual(out.help, "fix it");
  });

  it("`error` omits optional fields when not provided", () => {
    const out = error("went wrong");
    assert.strictEqual(out.success, false);
    assert.strictEqual(out.error, "went wrong");
    assert.strictEqual(out.code, undefined);
    assert.strictEqual(out.help, undefined);
  });
});

describe("output module — no mutable output state (P1-10)", () => {
  function readSrc(rel) {
    return readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
  }

  it("does not export setOutputMode, getOutputMode, outputSuccess, outputError, or output", async () => {
    const mod = await import("../dist/lib/output.js");
    assert.strictEqual(mod.setOutputMode, undefined, "setOutputMode must be removed");
    assert.strictEqual(mod.getOutputMode, undefined, "getOutputMode must be removed");
    assert.strictEqual(mod.outputSuccess, undefined, "outputSuccess must be removed");
    assert.strictEqual(mod.outputError, undefined, "outputError must be removed");
    assert.strictEqual(mod.output, undefined, "output must be removed");
  });

  it("output.ts source has no mutable output mode, ZAI_OUTPUT_MODE mutation, console write, or process.exit", () => {
    const src = readSrc("../src/lib/output.ts");
    assert.ok(!/\bsetOutputMode\b/.test(src), "no setOutputMode identifier");
    assert.ok(!/\bgetOutputMode\b/.test(src), "no getOutputMode identifier");
    assert.ok(!/\boutputSuccess\b/.test(src), "no outputSuccess identifier");
    assert.ok(!/\boutputError\b/.test(src), "no outputError identifier");
    assert.ok(!/let\s+outputMode\b/.test(src), "no mutable outputMode variable");
    assert.ok(!/ZAI_OUTPUT_MODE/.test(src), "no ZAI_OUTPUT_MODE mutation");
    assert.ok(!/console\.(log|error)/.test(src), "no console writes");
    assert.ok(!/process\.exit\b/.test(src), "no process.exit");
  });

  it("no command module writes to the console or calls process.exit", () => {
    const commandFiles = [
      "../src/commands/doctor.ts",
      "../src/commands/quota.ts",
      "../src/commands/search.ts",
      "../src/commands/read.ts",
      "../src/commands/repo.ts",
      "../src/commands/tools.ts",
      "../src/commands/code.ts",
      "../src/commands/vision.ts",
    ];
    for (const rel of commandFiles) {
      const src = readSrc(rel);
      assert.ok(!/console\.(log|error)/.test(src), `${rel} must not write to the console`);
      assert.ok(!/process\.exit\b/.test(src), `${rel} must not call process.exit`);
    }
  });

  it("no command module references the removed mutable output API", () => {
    const commandFiles = [
      "../src/commands/doctor.ts",
      "../src/commands/quota.ts",
      "../src/commands/search.ts",
      "../src/commands/read.ts",
      "../src/commands/repo.ts",
      "../src/commands/tools.ts",
      "../src/commands/code.ts",
      "../src/commands/vision.ts",
    ];
    for (const rel of commandFiles) {
      const src = readSrc(rel);
      assert.ok(
        !/\bsetOutputMode\b|\bgetOutputMode\b|\boutputSuccess\b|\boutputError\b/.test(src),
        `${rel} must not reference the mutable output API`,
      );
    }
  });
});
