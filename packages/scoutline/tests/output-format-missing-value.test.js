import test, { after } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const scratch = await mkdtemp(join(tmpdir(), "scoutline-output-format-"));
after(() => rm(scratch, { recursive: true, force: true }));
const bin = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "scoutline.js");
const preload = join(scratch, "transport.mjs");
await writeFile(preload, `
import { appendFileSync } from "node:fs";
globalThis.fetch = async () => {
  appendFileSync(process.env.TRAFFIC, "request\\n");
  return new Response("{}", { headers: {
    "X-RateLimit-Limit": "1, 15000", "X-RateLimit-Policy": "1;w=1, 15000;w=2592000",
    "X-RateLimit-Remaining": "1, 14500", "X-RateLimit-Reset": "1, 1296000"
  }});
};
`);
let sequence = 0;
async function run(args, strict = false, { entry = bin, timeout = 30000 } = {}) {
  const home = join(scratch, String(sequence++));
  const config = join(home, "config");
  const traffic = join(home, "traffic");
  await mkdir(config, { recursive: true });
  await writeFile(traffic, "");
  let succeeded = true;
  const result = await promisify(execFile)(process.execPath, ["--import", preload, entry, ...args], {
    env: { PATH: process.env.PATH, HOME: home, TMPDIR: home, SCOUTLINE_CONFIG_DIR: config,
      SCOUTLINE_CACHE_DIR: join(home, "cache"), SCOUTLINE_ARTIFACTS_DIR: join(home, "artifacts"),
      BRAVE_SEARCH_API_KEY: "synthetic-brave", TRAFFIC: traffic,
      ...(strict ? { SCOUTLINE_STRICT_FLAGS: "1" } : {}) },
    timeout,
  }).catch((error) => {
    succeeded = false;
    return error;
  });
  const state = await stat(join(config, "state.json")).then(() => "present", (error) => {
    if (error.code === "ENOENT") return "absent";
    throw error;
  });
  return {
    ...result,
    code: succeeded ? 0 : (result.code ?? null),
    signal: succeeded ? null : (result.signal ?? null),
    calls: await readFile(traffic, "utf8"),
    state,
  };
}

for (const flag of ["--output-format", "-O"]) {
  for (const strict of [false, true]) {
    test(`trailing ${flag} rejects before quota dispatch (strict=${strict})`, async () => {
      const result = await run(["quota", "--provider", "brave", flag], strict);
      assert.equal(result.code, 1);
      assert.equal(result.stdout, "");
      assert.equal(JSON.parse(result.stderr).code, "VALIDATION_ERROR");
      assert.equal(result.calls, "");
      assert.equal(result.state, "absent");
    });
  }
}

for (const format of [[], ["--output-format", "data"], ["-O", "data"], ["--output-format=data"]]) {
  test(`valid quota format ${format.join(" ") || "(default)"} still probes`, async () => {
    const result = await run(["quota", "--provider", "brave", ...format]);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).providers[0].status, "ok");
    assert.equal(result.calls, "request\n");
    assert.equal(result.state, "present");
  });
}

for (const format of [["--output-format="], ["--output-format", ""], ["-O", "bogus"]]) {
  test(`invalid present format ${JSON.stringify(format)} remains rejected`, async () => {
    const result = await run(["quota", "--provider", "brave", ...format]);
    assert.equal(result.code, 1);
    assert.equal(result.stdout, "");
    assert.equal(JSON.parse(result.stderr).code, "VALIDATION_ERROR");
    assert.equal(result.calls, "");
    assert.equal(result.state, "absent");
  });
}

for (const format of [["--output-format", "pretty"], ["--output-format=pretty"], ["-O", "pretty"]]) {
  test(`unrelated extraction error honors ${format.join(" ")}`, async () => {
    const result = await run([...format, "quota", "--provider"]);
    assert.equal(result.code, 1);
    assert.equal(result.stdout, "");
    assert.equal(JSON.parse(result.stderr).code, "VALIDATION_ERROR");
    assert.match(result.stderr, /\n\s+"error"/);
    assert.equal(result.calls, "");
    assert.equal(result.state, "absent");
  });
}

const runnerFixture = join(scratch, "runner-fixture.mjs");
await writeFile(runnerFixture, `
const outcome = process.argv[2];
process.stdout.write("fixture stdout\\n");
process.stderr.write("fixture stderr\\n");
if (outcome === "hang") {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
}
if (outcome === "signal") process.kill(process.pid, "SIGTERM");
process.exit(outcome === "exit-code" ? 7 : 0);
`);

test("run preserves exit 0, signal null, output, and local state", async () => {
  const result = await run(["exit-zero"], false, { entry: runnerFixture });
  assert.equal(result.code, 0);
  assert.equal(result.signal, null);
  assert.equal(result.stdout, "fixture stdout\n");
  assert.equal(result.stderr, "fixture stderr\n");
  assert.equal(result.calls, "");
  assert.equal(result.state, "absent");
});

test("run preserves ordinary nonzero exit code and output", async () => {
  const result = await run(["exit-code"], false, { entry: runnerFixture });
  assert.equal(result.code, 7);
  assert.equal(result.signal, null);
  assert.equal(result.stdout, "fixture stdout\n");
  assert.equal(result.stderr, "fixture stderr\n");
  assert.equal(result.calls, "");
  assert.equal(result.state, "absent");
});

test(
  "run preserves signal termination and does not report exit 0",
  { skip: process.platform === "win32" ? "requires POSIX signal handling" : false },
  async () => {
    const result = await run(["signal"], false, { entry: runnerFixture });
    assert.notEqual(result.code, 0);
    assert.equal(result.code, null);
    assert.equal(result.signal, "SIGTERM");
    assert.equal(result.stdout, "fixture stdout\n");
    assert.equal(result.stderr, "fixture stderr\n");
    assert.equal(result.calls, "");
    assert.equal(result.state, "absent");
  },
);

test("run preserves timeout signal and killed status", async () => {
  const result = await run(["hang"], false, { entry: runnerFixture, timeout: 200 });
  assert.notEqual(result.code, 0);
  assert.equal(result.code, null);
  assert.equal(result.killed, true);
  assert.ok(result.signal);
  assert.equal(result.calls, "");
  assert.equal(result.state, "absent");
});
