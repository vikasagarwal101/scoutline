import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const preload = `
import { appendFileSync } from 'node:fs';
const log = event => appendFileSync(process.env.LEDGER, event + '\\n');
let startAlpha, startBeta;
const alpha = new Promise(r => startAlpha = r), beta = new Promise(r => startBeta = r);
const out = process.stdout.write.bind(process.stdout);
process.stdout.write = (...args) => { log('stdout'); return out(...args); };
const err = process.stderr.write.bind(process.stderr);
process.stderr.write = (...args) => { if (String(args[0]).includes('arm exa dropped')) log('drop'); if (String(args[0]).includes('AUTH_ERROR')) { log('terminal'); if (process.env.MODE === 'signal') process.kill(process.pid, 'SIGTERM'); } return err(...args); };
globalThis.fetch = async (url, init) => {
  const host = new URL(String(url)).hostname;
  const provider = host === 'api.exa.ai' ? 'exa' : host === 'api.tavily.com' ? 'tavily' : 'unexpected';
  if (provider === 'unexpected') throw new Error('unexpected network request');
  const q = JSON.parse(init.body).query;
  log(provider + ':' + q + ':start');
  if (provider === 'tavily' && process.env.MODE === 'all-fail') return new Response('{}', { status: 401 });
  if (provider === 'exa') {
    if (q === 'alpha') { startAlpha(); await beta; } else { startBeta(); await alpha; }
    if (process.env.MODE === 'reverse') {
      if (q === 'beta') { log('exa:beta:failure'); return new Response('{}', { status: 401 }); }
      await new Promise(r => setTimeout(r, 350)); log('exa:alpha:settled'); return new Response('{}', { status: 402 });
    }
    if (process.env.MODE !== 'healthy' && q === 'alpha') { log('exa:alpha:failure'); return new Response('{}', { status: 401 }); }
    if (q === 'beta') { await new Promise(r => setTimeout(r, 350)); log('exa:beta:settled'); if (process.env.MODE === 'typed') return new Response('{}', { status: 402 }); }
  }
  return Response.json({ results: [{ title: provider + ' ' + q, url: 'https://example.test/' + provider + '/' + q, text: 'result', content: 'result' }] });
};
`;
async function run(args, mode) {
  const dir = await mkdtemp(join(tmpdir(), "scoutline-merge-"));
  try {
    const script = join(dir, "preload.mjs"), ledger = join(dir, "ledger");
    await writeFile(script, preload); await writeFile(ledger, "");
    const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, SCOUTLINE_CONFIG_DIR: join(dir, "config"), SCOUTLINE_CACHE_DIR: join(dir, "cache"), SCOUTLINE_ARTIFACTS_DIR: join(dir, "artifacts"), EXA_API_KEY: "synthetic", TAVILY_API_KEY: "synthetic", LEDGER: ledger, MODE: mode };
    const result = await new Promise((done, reject) => {
      const child = spawn(process.execPath, ["--import", script, join(root, "bin/scoutline.js"), ...args], { cwd: root, env });
      let stdout = "", stderr = "";
      let timedOut = false;
      const watchdog = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, 10000);
      child.stdout.on("data", b => stdout += b); child.stderr.on("data", b => stderr += b);
      child.on("error", error => { clearTimeout(watchdog); reject(error); });
      child.on("close", (code, signal) => {
        clearTimeout(watchdog);
        if (timedOut) reject(new Error("synthetic CLI timed out"));
        else if (signal) reject(new Error(`synthetic CLI terminated by ${signal}`));
        else done({ code, stdout, stderr });
      });
    });
    return { ...result, events: (await readFile(ledger, "utf8")).trim().split("\n") };
  } finally { await rm(dir, { recursive: true, force: true }); }
}
function before(events, first, second) {
  assert.ok(events.includes(first), `missing ${first}: ${events}`);
  assert.ok(events.includes(second), `missing ${second}: ${events}`);
  assert.ok(events.indexOf(first) < events.indexOf(second), `${first} must precede ${second}: ${events}`);
}
const base = ["search", "alpha|beta", "--merge", "--no-cache"];
test("fallback waits for started sibling", async () => {
  const r = await run([...base, "--provider", "exa"], "failure");
  assert.equal(r.code, 0, r.stderr); before(r.events, "exa:beta:start", "exa:alpha:failure");
  before(r.events, "exa:beta:settled", "tavily:alpha:start"); before(r.events, "exa:beta:settled", "stdout");
  assert.equal(JSON.parse(r.stdout).length, 2);
});
test("terminal auth error waits and retains first typed rejection", async () => {
  const r = await run([...base, "--provider", "exa", "--no-fallback"], "typed");
  assert.equal(r.code, 1); before(r.events, "exa:beta:start", "exa:alpha:failure");
  before(r.events, "exa:beta:settled", "terminal"); assert.match(r.stdout + r.stderr, /AUTH_ERROR/);
});
test("fan-out drops the whole arm after siblings settle", async () => {
  const r = await run([...base, "--provider", "exa,tavily"], "failure");
  assert.equal(r.code, 0, r.stderr); before(r.events, "exa:beta:start", "exa:alpha:failure");
  before(r.events, "exa:beta:settled", "drop"); before(r.events, "exa:beta:settled", "stdout");
  const rows = JSON.parse(r.stdout); assert.equal(rows.length, 2);
  assert.ok(rows.every(row => JSON.stringify(row.mergedFrom).includes("tavily") && !JSON.stringify(row.mergedFrom).includes("exa")));
});
test("healthy merge launches both queries and preserves order", async () => {
  const r = await run([...base, "--provider", "exa", "--no-fallback"], "healthy");
  assert.equal(r.code, 0, r.stderr); before(r.events, "exa:alpha:start", "exa:beta:settled");
  before(r.events, "exa:beta:start", "exa:beta:settled"); before(r.events, "exa:beta:settled", "stdout");
  assert.deepEqual(JSON.parse(r.stdout).map(row => row.title), ["exa alpha", "exa beta"]);
});

test("later-index first rejection remains the reported typed failure", async () => {
  const r = await run([...base, "--provider", "exa", "--no-fallback"], "reverse");
  assert.equal(r.code, 1); before(r.events, "exa:alpha:start", "exa:beta:failure");
  before(r.events, "exa:alpha:settled", "terminal"); assert.match(r.stdout + r.stderr, /AUTH_ERROR/);
  assert.doesNotMatch(r.stdout + r.stderr, /QUOTA_ERROR/);
});

test("all failed fan-out arms preserve the last arm's typed error", async () => {
  const r = await run([...base, "--provider", "exa,tavily"], "all-fail");
  assert.equal(r.code, 1); before(r.events, "exa:beta:start", "exa:alpha:failure");
  before(r.events, "exa:beta:settled", "drop"); assert.match(r.stderr, /Tavily authentication failed/);
});

test("signal-terminated CLI is rejected by the harness", async () => {
  await assert.rejects(run([...base, "--provider", "exa", "--no-fallback"], "signal"), /terminated by SIGTERM/);
});
