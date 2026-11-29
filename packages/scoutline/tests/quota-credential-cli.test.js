import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const execute = promisify(execFile);
const bin = resolve("bin/scoutline.js");

test("compiled quota isolates stored and environment account ownership", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "quota-owner-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const preload = join(root, "preload.mjs");
  await writeFile(preload, `import { appendFileSync } from 'node:fs';
  globalThis.fetch = async (raw) => {
    const url = new URL(String(raw));
    if (url.hostname !== 'api.tavily.com') throw new Error('unexpected synthetic host');
    appendFileSync(process.env.TEST_TRAFFIC, url.pathname + '\\n');
    if (url.pathname === '/usage') {
      if (process.env.TEST_FAIL === '1') return new Response('{}', {status:503});
      const used = process.env.TEST_ACCOUNT === 'b' ? 9 : 100;
      return Response.json({ key: { usage: used, search_usage: used, limit: 100 }, account: { plan_usage: used, plan_limit: 1000 } });
    }
    if (url.pathname === '/search') return Response.json({results: []});
    throw new Error('unexpected synthetic path');
  };`);
  async function setup(name) {
    const home = join(root, name); await mkdir(home);
    await writeFile(join(home, "config.json"), JSON.stringify({ version: 1, providers: { tavily: { apiKey: "synthetic-account-a", onboarded: true } } }));
    return home;
  }
  async function run(home, args, account, fail = false) {
    const env = { PATH: process.env.PATH, HOME: home, TMPDIR: home, SCOUTLINE_CONFIG_DIR: home,
      SCOUTLINE_CACHE_DIR: join(home, "cache"), SCOUTLINE_ARTIFACTS_DIR: join(home, "artifacts"),
      TEST_TRAFFIC: join(home, "traffic.log"), TEST_ACCOUNT: account, TEST_FAIL: fail ? "1" : "0", ...(account === "b" ? { TAVILY_API_KEY: "synthetic-account-b" } : {}) };
    return execute(process.execPath, ["--import", preload, bin, ...args], { env })
      .then(result => ({ ...result, code: 0 })).catch(error => error);
  }
  const old = await setup("old"), empty = await setup("empty");
  const seeded = await run(old, ["quota", "--provider", "tavily"], "a");
  assert.equal(seeded.code, 0, seeded.stderr);
  const before = await readFile(join(old, "state.json"), "utf8");
  assert.ok(!before.includes("synthetic-account-a"));
  const mismatch = await run(old, ["quota", "--provider", "tavily"], "b", true);
  const noPrior = await run(empty, ["quota", "--provider", "tavily"], "b", true);
  assert.equal(mismatch.code, noPrior.code);
  assert.notEqual(mismatch.code, 0);
  assert.equal(JSON.parse(mismatch.stderr).code, "API_ERROR", mismatch.stderr);
  assert.equal(JSON.parse(mismatch.stderr).statusCode, 503);
  assert.equal(JSON.parse(mismatch.stderr).code, JSON.parse(noPrior.stderr).code);
  assert.equal(await readFile(join(old, "state.json"), "utf8"), before);
  const doctor = await run(old, ["doctor", "--provider", "tavily"], "b", true);
  assert.ok(doctor.stdout, `doctor output: ${doctor.stderr}`);
  const report = JSON.parse(doctor.stdout);
  const tavily = report.providers.find(row => row.provider === "tavily");
  assert.equal(tavily.availability, "ok");
  assert.equal(tavily.quota.authoritative, false);
  assert.ok(report.availableProviders.includes("tavily"));
  const baselineDoctor = await run(empty, ["doctor", "--provider", "tavily"], "b", true);
  const baseline = JSON.parse(baselineDoctor.stdout).providers.find(row => row.provider === "tavily");
  assert.equal(tavily.availability, baseline.availability);
  assert.deepEqual(tavily.quota, baseline.quota);
  const same = await run(old, ["quota", "--provider", "tavily"], "a", true);
  assert.equal(same.code, 0, same.stderr);
  assert.equal(JSON.parse(same.stdout).providers[0].quotaSource.source, "snapshot");
  const healthy = await run(old, ["quota", "--provider", "tavily"], "b");
  assert.equal(healthy.code, 0, healthy.stderr);
  assert.equal(JSON.parse(healthy.stdout).providers[0].categories.find(c => c.name === "requests").current.used, 9);
  assert.ok(!(await readFile(join(old, "state.json"), "utf8")).includes("synthetic-account-b"));
  const cadence = await setup("cadence");
  assert.equal((await run(cadence, ["quota", "--provider", "tavily"], "a")).code, 0);
  const priorCalls = await readFile(join(cadence, "traffic.log"), "utf8");
  const searched = await run(cadence, ["search", "synthetic", "--provider", "tavily", "--no-cache"], "b");
  assert.equal(searched.code, 0, searched.stderr);
  const calls = (await readFile(join(cadence, "traffic.log"), "utf8")).slice(priorCalls.length).trim().split("\n");
  assert.deepEqual(calls, ["/search"], "fresh A observation suppresses only the automatic B refresh");
  const pending = JSON.parse(await readFile(join(cadence, "state.json"), "utf8")).quota.tavily;
  assert.equal(pending.observedAt, 0);
  assert.equal(pending.credentialFingerprint, (await import("node:crypto")).createHash("sha256").update("synthetic-account-b").digest("hex"));
});
