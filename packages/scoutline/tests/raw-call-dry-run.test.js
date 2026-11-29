import { test } from "node:test";
import assert from "node:assert/strict";
import { main } from "../dist/index.js";
import { ZaiMcpClient } from "../dist/lib/mcp-client.js";
import { hermeticMainDeps } from "./helpers/hermetic-main.js";

test("raw call validates dry-run before invoking the synthetic client", async (t) => {
  const original = {
    resolveToolName: ZaiMcpClient.prototype.resolveToolName,
    callToolRaw: ZaiMcpClient.prototype.callToolRaw,
    close: ZaiMcpClient.prototype.close,
  };
  const resolved = [];
  const invoked = [];
  ZaiMcpClient.prototype.resolveToolName = async (name) => {
    resolved.push(name);
    return "synthetic.resolved";
  };
  ZaiMcpClient.prototype.callToolRaw = async (name, args) => {
    invoked.push({ name, args });
    return { synthetic: true };
  };
  ZaiMcpClient.prototype.close = async () => {};

  async function run(args, strict = false, badConfig = false) {
    resolved.length = 0;
    invoked.length = 0;
    const stdout = [];
    const stderr = [];
    let registrationChecks = 0;
    let configLoads = 0;
    const invocation = {
      stdoutIsTTY: false, stdinIsTTY: true,
      readStdin: async () => "", writeStdout: (v) => stdout.push(v),
      writeStderr: (v) => stderr.push(v), runQuietly: async (op) => op(),
      setExitCode() {},
    };
    const code = await main(args, hermeticMainDeps({
      invocation, env: strict ? { SCOUTLINE_STRICT_FLAGS: "1" } : {},
      now: () => 0,
      agentRegistrationCheck: async () => { registrationChecks += 1; },
      loadScoutlineConfig: async () => {
        configLoads += 1;
        if (badConfig) throw new Error("synthetic config failure");
        return { version: 1, providers: {} };
      },
    }));
    return { code, stdout: stdout.join(""), stderr: stderr.join(""),
      resolved: [...resolved], invoked: [...invoked], registrationChecks, configLoads };
  }

  try {
    for (const strict of [false, true]) {
      for (const flags of [["--dry-run", "false"], ["--dry-run=false"],
        ["--dry-run="], ["--dry-run=-1"], ["--dry-run=--help"],
        ["--dry-run=--output-format"], ["--dry-run=--provider"],
        ["--dry-run", "false", "--dry-run"]]) {
        await t.test(`reject ${JSON.stringify(flags)} strict=${strict}`, async () => {
          const result = await run(["call", "synthetic.tool", ...flags], strict, true);
          assert.notEqual(result.code, 0, JSON.stringify({ strict, flags, result }));
          assert.equal(JSON.parse(result.stderr).code, "VALIDATION_ERROR");
          assert.equal(result.registrationChecks, 0);
          assert.equal(result.configLoads, 0);
          assert.deepEqual(result.resolved, []);
          assert.deepEqual(result.invoked, []);
        });
      }
      await t.test(`preserve preview, invocation and help strict=${strict}`, async () => {
      const preview = await run(["call", "synthetic.tool", "--json", '{"x":1}', "--dry-run"], strict);
      assert.equal(preview.code, 0);
      assert.deepEqual(JSON.parse(preview.stdout), { tool: "synthetic.resolved", args: { x: 1 } });
      assert.deepEqual(preview.resolved, ["synthetic.tool"]);
      assert.deepEqual(preview.invoked, []);
      const normal = await run(["call", "synthetic.tool", "--json", '{"x":1}'], strict);
      assert.equal(normal.code, 0);
      assert.equal(normal.registrationChecks, 1);
      assert.equal(normal.configLoads, 1);
      assert.deepEqual(normal.resolved, ["synthetic.tool"]);
      assert.deepEqual(normal.invoked, [{ name: "synthetic.resolved", args: { x: 1 } }]);
      const help = await run(["call", "--help"], strict);
      assert.equal(help.code, 0);
      assert.match(help.stdout, /Usage:/);
      assert.deepEqual(help.resolved, []);
      assert.deepEqual(help.invoked, []);
      const helpWithAttached = await run(["call", "--dry-run=--help", "--help"], strict);
      assert.equal(helpWithAttached.code, 0);
      assert.match(helpWithAttached.stdout, /Usage:/);
      assert.deepEqual(helpWithAttached.invoked, []);
      for (const flags of [["--dry-run", "false"], ["--dry-run=false"]]) {
        const genuineHelp = await run(["call", "synthetic.tool", ...flags, "--help"], strict);
        assert.equal(genuineHelp.code, 0);
        assert.equal(genuineHelp.stdout, help.stdout);
        assert.equal(genuineHelp.stderr, "");
        assert.deepEqual(genuineHelp.resolved, []);
        assert.deepEqual(genuineHelp.invoked, []);
      }
      const embedded = await run(["call", "synthetic.tool", "--json", '{"text":"--dry-run=false"}', "--dry-run"], strict);
      assert.equal(embedded.code, 0);
      assert.deepEqual(JSON.parse(embedded.stdout).args, { text: "--dry-run=false" });
      assert.deepEqual(embedded.resolved, ["synthetic.tool"]);
      assert.deepEqual(embedded.invoked, []);
      const otherEquals = await run(["call", "synthetic.tool", "--json=--dry-run=false"], strict);
      assert.doesNotMatch(otherEquals.stderr, /boolean flag and takes no value/);
      const unrelated = await run(["code", "prompt", "--dry-run=--help"], false);
      assert.equal(unrelated.code, 0);
      const unrelatedSpace = await run(["code", "prompt", "--dry-run", "--help"], false);
      assert.equal(unrelated.stdout, unrelatedSpace.stdout);
      });
    }
  } finally {
    Object.assign(ZaiMcpClient.prototype, original);
  }
});
