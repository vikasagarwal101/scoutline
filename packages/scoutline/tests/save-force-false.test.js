import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);
const cli = resolve("bin/scoutline.js");

test("save-force false rejects before dispatch without clobbering; bare and empty forms still overwrite", async () => {
  const root = await mkdtemp(join(tmpdir(), "scoutline-force-false-"));
  try {
    const mock = join(root, "mock.mjs");
    await writeFile(mock, `import { appendFileSync } from "node:fs";
globalThis.fetch = async (url) => {
  appendFileSync(process.env.MOCK_CALLS, String(url) + "\\n");
  if (!String(url).startsWith("https://r.jina.ai/") && !String(url).startsWith("https://s.jina.ai/")) throw new Error("Unexpected network request: " + url);
  return new Response(JSON.stringify({data:{url:"https://example.test/",title:"fixture",content:"synthetic reader content"}}), {status:200, headers:{"content-type":"application/json"}});
};\n`);
    for (const strict of ["", "1"]) {
      // Prove the environment selects the intended parser mode: an unknown
      // flag is dropped in normal mode and rejected before dispatch in strict.
      const probeDir = join(root, `mode-${strict || "normal"}`);
      await mkdir(probeDir);
      const probeCalls = join(probeDir, "calls");
      const probeEnv = { PATH: process.env.PATH, HOME: probeDir, TMPDIR: probeDir, SCOUTLINE_CONFIG_DIR: join(probeDir, "config"), SCOUTLINE_ARTIFACTS_DIR: join(probeDir, "artifacts"), SCOUTLINE_STRICT_FLAGS: strict, MOCK_CALLS: probeCalls, NODE_OPTIONS: `--import=${mock}` };
      let probe;
      try {
        probe = await exec(process.execPath, [cli, "read", "https://example.test/", "--provider", "jina", "--no-fallback", "--mode-probe"], { env: probeEnv });
      } catch (error) { probe = error; }
      if (strict) {
        assert.equal(typeof probe.code, "number");
        assert.equal(JSON.parse(probe.stderr).code, "VALIDATION_ERROR");
        await assert.rejects(readFile(probeCalls), { code: "ENOENT" });
      } else {
        assert.equal(probe.code ?? 0, 0, probe.stderr);
        assert.match(await readFile(probeCalls, "utf8"), /r\.jina\.ai/);
      }
      for (const [name, flags, expected] of [
        ["equals-false", ["--save-force=false"], "VALIDATION_ERROR"],
        ["space-false", ["--save-force", "false"], "VALIDATION_ERROR"],
        ["equals-False", ["--save-force=False"], "VALIDATION_ERROR"],
        ["space-False", ["--save-force", "False"], "VALIDATION_ERROR"],
        ["equals-FALSE", ["--save-force=FALSE"], "VALIDATION_ERROR"],
        ["space-FALSE", ["--save-force", "FALSE"], "VALIDATION_ERROR"],
        ["equals-0", ["--save-force=0"], "VALIDATION_ERROR"],
        ["equals-no", ["--save-force=no"], "VALIDATION_ERROR"],
        ["equals-NO", ["--save-force=NO"], "VALIDATION_ERROR"],
        ["equals-off", ["--save-force=off"], "VALIDATION_ERROR"],
        ["equals-Off", ["--save-force=Off"], "VALIDATION_ERROR"],
        ["after-other-equals", ["--output-format=data", "--save-force=off"], "VALIDATION_ERROR"],
        ["no-force", [], "FILE_ERROR"],
        ["bare", ["--save-force"], "success"],
        ["empty-equals", ["--save-force="], "success"],
        ["empty-space", ["--save-force", ""], "success"],
      ]) {
        const dir = join(root, `${strict}-${name}`);
        await mkdir(dir);
        const target = join(dir, "export.json");
        const artifacts = join(dir, "artifacts");
        const calls = join(dir, "calls");
        await writeFile(target, "original bytes");
        const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, SCOUTLINE_CONFIG_DIR: join(dir, "config"), SCOUTLINE_ARTIFACTS_DIR: artifacts, SCOUTLINE_STRICT_FLAGS: strict, MOCK_CALLS: calls, NODE_OPTIONS: `--import=${mock}` };
        let result;
        try {
          result = await exec(process.execPath, [cli, "read", "https://example.test/", "--provider", "jina", "--no-fallback", "--save", target, ...flags], { env });
        } catch (error) { result = error; }
        const label = `${strict}/${name}: ${result.stderr}`;
        if (expected === "success") {
          assert.equal(result.code ?? 0, 0, label);
          assert.notEqual(await readFile(target, "utf8"), "original bytes", label);
          assert.match(await readFile(calls, "utf8"), /r\.jina\.ai/, label);
          const files = await readdir(artifacts);
          assert.ok(files.includes("index.json") && files.length > 1, label);
        } else {
          assert.equal(typeof result.code, "number", label);
          assert.notEqual(result.code, 0, label);
          assert.equal(JSON.parse(result.stderr).code, expected, label);
          assert.equal(await readFile(target, "utf8"), "original bytes", label);
          await assert.rejects(readFile(calls), { code: "ENOENT" });
          await assert.rejects(readdir(artifacts), { code: "ENOENT" });
        }
      }
    }
    // A bare global switch can precede a legitimate command query.
    for (const strict of ["", "1"]) {
      for (const query of ["0", "no", "off"]) {
        const dir = join(root, `positional-${strict}-${query}`);
        await mkdir(dir);
        const target = join(dir, "export.json");
        const calls = join(dir, "calls");
        await writeFile(target, "original bytes");
        const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, SCOUTLINE_CONFIG_DIR: join(dir, "config"), SCOUTLINE_ARTIFACTS_DIR: join(dir, "artifacts"), SCOUTLINE_STRICT_FLAGS: strict, MOCK_CALLS: calls, NODE_OPTIONS: `--import=${mock}`, JINA_API_KEY: "synthetic-key" };
        const result = await exec(process.execPath, [cli, "search", "--save-force", query, "--provider", "jina", "--no-fallback", "--save", target], { env });
        assert.ok((await readFile(calls, "utf8")).trim().split("\n").includes(`https://s.jina.ai/${query}`));
        assert.notEqual(await readFile(target, "utf8"), "original bytes", result.stderr);
      }
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
