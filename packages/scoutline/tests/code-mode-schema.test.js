import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
const path = name => fileURLToPath(new URL(name, import.meta.url));
async function run(args, env, cwd) {
  const child = spawn(process.execPath, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
  let out = "", err = "";
  child.stdout.on("data", data => { out += data; });
  child.stderr.on("data", data => { err += data; });
  const timer = setTimeout(() => child.kill("SIGKILL"), 10000);
  const [code, signal] = await new Promise((resolve, reject) => { child.once("error", reject); child.once("close", (...r) => resolve(r)); }).finally(() => clearTimeout(timer));
  assert.equal(signal, null, err);
  return { code, out, err };
}
test("CLI and guest interfaces preserve schema member, tuple and enum types", async t => {
  const dir = await mkdtemp(join(tmpdir(), "scoutline-schema-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const env = { PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, XDG_CONFIG_HOME: dir, XDG_CACHE_HOME: dir,
    SCOUTLINE_CONFIG_DIR: join(dir, "config"), SCOUTLINE_CACHE_DIR: join(dir, "cache"), SCOUTLINE_ARTIFACTS_DIR: join(dir, "artifacts"),
    CODE_MODE_TEST_LEDGER: join(dir, "ledger"), Z_AI_API_KEY: "fixture-api-key", Z_AI_VISION_MCP: "1", Z_AI_VISION_MCP_COMMAND: process.execPath,
    Z_AI_VISION_MCP_ARGS: JSON.stringify([path("./fixtures/code-mode-schema-stdio.mjs")]), Z_AI_VISION_MCP_CWD: dir };
  const invoke = args => run(["--import", path("./fixtures/code-mode-preload.mjs"), path("../bin/scoutline.js"), "--isolated", "code", ...args], env, dir);
  const listed = await invoke(["interfaces"]);
  assert.equal(listed.code, 0, listed.err);
  const tools = await run(["--import", path("./fixtures/code-mode-preload.mjs"), path("../bin/scoutline.js"), "--isolated", "tools", "--typescript"], env, dir);
  assert.equal(tools.code, 0, tools.err);
  assert.equal(JSON.parse(tools.out), JSON.parse(listed.out));
  const guest = await invoke(["eval", 'return [__interfaces, __getToolInterface("scoutline_zai.vision.schema")];']);
  assert.equal(guest.code, 0, guest.err);
  const [all, one] = JSON.parse(guest.out);
  assert.equal(all, JSON.parse(listed.out));
  for (const [index, interfaces] of [all, one].entries()) {
    // Export solely in the compiler harness so assignments can refer to the generated types.
    const source = `${interfaces.replace(/interface vision_schema(Input|Output)/g, "export interface vision_schema$1")}
const good: scoutline_zai.vision_schemaInput = { "dash-key": { 'quote"key': "ok", "inner-dash": true }, 'top"quote': "ok", fixed: ["x", 1], flexible: ["x"], choice: { "odd-key": true } };
const out: scoutline_zai.vision_schemaOutput = good;
const more: scoutline_zai.vision_schemaInput = { ...good, flexible: ["x", 2, false] };
const arr: scoutline_zai.vision_schemaInput = { ...good, choice: ["x", 2] };
const empty: scoutline_zai.vision_schemaInput = { ...good, forbidden: [] };
const allowed: scoutline_zai.vision_schemaInput = { ...good, unrestricted: [{ arbitrary: true }] };
// @ts-expect-error a false positional schema forbids this element
const forbidden: scoutline_zai.vision_schemaInput = { ...good, forbidden: ["x"] };
// @ts-expect-error a required false position cannot be filled
const impossible: scoutline_zai.vision_schemaOutput = { ...good, impossible: [1] };
// @ts-expect-error positional tuple order
const wrongOrder: scoutline_zai.vision_schemaInput = { ...good, fixed: [1, "x"] };
// @ts-expect-error tuple requires both entries
const short: scoutline_zai.vision_schemaInput = { ...good, fixed: ["x"] };
// @ts-expect-error fixed tuple forbids extra entries
const long: scoutline_zai.vision_schemaInput = { ...good, fixed: ["x", 1, true] };
// @ts-expect-error invalid enum object
const invalid: scoutline_zai.vision_schemaInput = { ...good, choice: { "odd-key": false } };
// @ts-expect-error output enum remains constrained
const invalidOutput: scoutline_zai.vision_schemaOutput = { ...good, choice: "no" };
// @ts-expect-error required escaped member
const missing: scoutline_zai.vision_schemaInput = { ...good, "dash-key": {} };
`;
    const file = join(dir, `interfaces-${index}.ts`);
    await writeFile(file, source);
    const compiled = await run([path("../node_modules/typescript/bin/tsc"), "--noEmit", "--strict", "--skipLibCheck", file], env, dir);
    assert.equal(compiled.code, 0, compiled.out + compiled.err);
  }
});
