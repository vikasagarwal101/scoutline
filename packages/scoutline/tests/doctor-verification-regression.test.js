import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, stat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

const keyA = 'synthetic-stored-A';
const keyB = 'synthetic-override-B';
const cli = path.resolve('bin/scoutline.js');

async function bounded(promise, label) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${label} did not occur`)), 3000); })]);
  } finally { clearTimeout(timer); }
}

async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'doctor-verification-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = path.join(root, 'config');
  await mkdir(config);
  const file = path.join(config, 'config.json');
  const record = { version: 1, providers: { tavily: { apiKey: keyA, onboarded: true, verification: { status: 'unverified', checkedAt: 1 } } }, hintShown: true };
  await writeFile(file, JSON.stringify(record));
  const preload = path.join(root, 'transport.mjs');
  await writeFile(preload, `globalThis.fetch = async (url) => { if (String(url).includes('tavily.com')) return new Response(JSON.stringify({query:'probe',answer:null,results:[],response_time:0.01}), {status: Number(process.env.FAKE_STATUS || 200), headers:{'content-type':'application/json'}}); return new Response('{}',{status:500,headers:{'content-type':'application/json'}}); };`);
  const env = { PATH: process.env.PATH, HOME: root, TMPDIR: root, SCOUTLINE_CONFIG_DIR: config, SCOUTLINE_CACHE_DIR: path.join(root,'cache'), SCOUTLINE_HISTORY_DIR: path.join(root,'history'), SCOUTLINE_WATCH_DIR: path.join(root,'watch'), SCOUTLINE_ARTIFACTS_DIR: path.join(root,'artifacts'), SCOUTLINE_NO_AGENT_CHECK: '1', NODE_OPTIONS: `--import=${preload}` };
  async function run(args, extra = {}) {
    const child = spawn(process.execPath, [cli, ...args.filter(a => a !== '--no-tools'), 'doctor', '--health', '--json', ...args.filter(a => a === '--no-tools')], { env: { ...env, ...extra } });
    let stdout = '', stderr = '';
    child.stdout.on('data', b => stdout += b); child.stderr.on('data', b => stderr += b);
    const { code, signal } = await new Promise((resolve, reject) => { child.on('error', reject); child.on('close', (code, signal) => resolve({ code, signal })); });
    assert.equal(signal, null);
    // The synthetic fixture includes other configured/keyless probes that fail.
    assert.equal(code, 1);
    assert.equal(stdout.includes(keyA) || stdout.includes(keyB) || stderr.includes(keyA) || stderr.includes(keyB), false, 'credentials must not be output');
    return JSON.parse(stdout);
  }
  return { file, run, record };
}

for (const [name, args, extra, promotes] of [
  ['distinct override', [], { TAVILY_API_KEY: keyB }, false],
  ['equal override', [], { TAVILY_API_KEY: keyA }, true],
  ['ordinary stored key', [], {}, true],
  ['isolated success', ['--isolated'], {}, false],
  ['isolated failed', ['--isolated'], { FAKE_STATUS: '401' }, false],
  ['isolated skipped', ['--isolated', '--no-tools'], {}, false],
  ['environment-only isolation', [], { SCOUTLINE_ISOLATED: '1' }, true],
]) test(name, async t => {
  const { file, run } = await fixture(t);
  const before = await readFile(file); const beforeStat = await stat(file);
  const report = await run(args, extra);
  const row = report.providers?.find(p => p.provider === 'tavily');
  assert.ok(row, 'Tavily row present');
  if (!extra.FAKE_STATUS && !args.includes('--no-tools')) assert.equal(row.health?.healthy, true);
  const after = await readFile(file); const afterStat = await stat(file);
  assert.equal(JSON.parse(after).providers.tavily.verification.status, promotes ? 'verified' : 'unverified');
  if (!promotes) { assert.deepEqual(after, before); assert.equal(afterStat.ino, beforeStat.ino); assert.equal(afterStat.mtimeMs, beforeStat.mtimeMs); }
});

test('rotation during a delayed successful probe is not verified', { timeout: 10000 }, async t => {
  const { file, record } = await fixture(t);
  const { buildDiagnosticsReport } = await import('../dist/commands/doctor.js');
  const { createDefaultVerificationPromoter, writeConfig } = await import('../dist/lib/config-store.js');
  let entered, release;
  const started = new Promise(resolve => entered = resolve);
  const blocked = new Promise(resolve => release = resolve);
  const descriptor = { id: 'tavily', credentialEnvVars: ['TAVILY_API_KEY'], isConfigured: () => true, capabilities: () => new Set(['diagnostics']), create: () => ({ diagnostics: { invoke: async () => { entered(); await blocked; } } }) };
  const pending = buildDiagnosticsReport({ noTools: false, healthProbe: true, effectiveProvider: 'tavily', descriptors: [descriptor], env: { TAVILY_API_KEY: keyA }, sleep: async () => {}, random: () => 0, verificationPromoter: createDefaultVerificationPromoter({ filePath: file }) });
  await bounded(started, 'probe start');
  await writeConfig({ ...record, providers: { tavily: { ...record.providers.tavily, apiKey: keyB } } }, { filePath: file });
  const before = await readFile(file); const identity = await stat(file);
  release();
  const report = await pending;
  assert.equal(report.providers[0].health.healthy, true);
  assert.deepEqual(await readFile(file), before);
  assert.equal((await stat(file)).ino, identity.ino);
  assert.equal(JSON.parse(before).providers.tavily.verification.status, 'unverified');
});

test('doctor waits for an onboarding store publication before checking the key', { timeout: 10000 }, async t => {
  const { file, record } = await fixture(t);
  const { createDefaultConfigStore } = await import('../dist/commands/init.js');
  const { createDefaultVerificationPromoter } = await import('../dist/lib/config-store.js');
  let entered, release;
  const started = new Promise(resolve => entered = resolve);
  const blocked = new Promise(resolve => release = resolve);
  const store = createDefaultConfigStore({ filePath: file, atomic: { rename: async (from, to) => {
    if (to === file) { entered(); await blocked; }
    await fs.promises.rename(from, to);
  } } });
  const rotation = store.write({ ...record, providers: { tavily: { ...record.providers.tavily, apiKey: keyB } } });
  await bounded(started, 'publication start');
  // Observe the contender actually finding the held lock before allowing
  // publication. This pins ordering without guessing how long it takes.
  const originalRename = fs.promises.rename;
  let sawContention;
  const contended = new Promise(resolve => sawContention = resolve);
  fs.promises.rename = async (from, to) => {
    try { return await originalRename(from, to); }
    catch (error) {
      if (String(to) === path.join(path.dirname(file), 'config-write.lock') &&
          ['EEXIST', 'ENOTEMPTY', 'EPERM'].includes(error.code)) sawContention();
      throw error;
    }
  };
  syncBuiltinESMExports();
  let promotion;
  try {
    promotion = createDefaultVerificationPromoter({ filePath: file }).promote('tavily', 100, keyA);
    await bounded(contended, 'lock contention');
  } finally {
    fs.promises.rename = originalRename;
    syncBuiltinESMExports();
    release();
  }
  await Promise.all([rotation, promotion]);
  const saved = JSON.parse(await readFile(file));
  assert.equal(saved.providers.tavily.apiKey === keyB, true);
  assert.equal(saved.providers.tavily.verification.status, 'unverified');
});

test('the config publication lock preserves the test isolation guard error', async () => {
  const { writeConfig } = await import('../dist/lib/config-store.js');
  const { isTestIsolationViolation } = await import('../dist/lib/test-isolation.js');
  const denied = path.join('/home', `scoutline-denied-${process.pid}-${Date.now()}`);
  await assert.rejects(writeConfig({ version: 1, providers: {} }, { filePath: path.join(denied, 'config.json') }), error => isTestIsolationViolation(error) && error.seam === 'config-write');
  await assert.rejects(fs.promises.stat(denied), { code: 'ENOENT' });
});

test('full isolation suppresses even an injected verification promoter', async () => {
  const { main } = await import('../dist/index.js');
  let stdout = '', promotions = 0;
  const descriptor = { id: 'tavily', credentialEnvVars: ['TAVILY_API_KEY'], isConfigured: () => true, capabilities: () => new Set(['diagnostics']), create: () => ({ diagnostics: { invoke: async () => {} } }) };
  const invocation = { stdoutIsTTY: false, stdinIsTTY: false, readStdin: async () => '', writeStdout: value => stdout += value, writeStderr: () => {}, runQuietly: operation => operation(), setExitCode: () => {} };
  await main(['--isolated', '--provider', 'tavily', 'doctor', '--health', '--json'], { invocation, env: { TAVILY_API_KEY: keyA }, config: { version: 1, providers: {} }, providerDescriptors: [descriptor], verificationPromoter: { promote: async () => { promotions++; } }, agentRegistrationCheck: async () => ({ refreshed: false }) });
  assert.equal(JSON.parse(stdout).providers[0].health.healthy, true);
  assert.equal(promotions, 0);
});

test('promotion failure retains health and redacts the probed key from stderr', async () => {
  const { main } = await import('../dist/index.js');
  let stdout = '', stderr = '';
  const descriptor = { id: 'tavily', credentialEnvVars: ['TAVILY_API_KEY'], isConfigured: () => true, capabilities: () => new Set(['diagnostics']), create: () => ({ diagnostics: { invoke: async () => {} } }) };
  const invocation = { stdoutIsTTY: false, stdinIsTTY: false, readStdin: async () => '', writeStdout: value => stdout += value, writeStderr: value => stderr += value, runQuietly: operation => operation(), setExitCode: () => {} };
  await main(['--provider', 'tavily', 'doctor', '--health', '--json'], { invocation, env: { TAVILY_API_KEY: keyA }, config: { version: 1, providers: {} }, providerDescriptors: [descriptor], verificationPromoter: { promote: async (_provider, _at, key) => { throw new Error(`failed ${key}`); } }, agentRegistrationCheck: async () => ({ refreshed: false }) });
  assert.equal(JSON.parse(stdout).providers[0].health.healthy, true);
  assert.equal(stderr.includes(keyA), false);
  assert.match(stderr, /verification promotion failed/);
});

test('config lock creates absent directories privately and leaves existing modes alone', { skip: process.platform === 'win32' }, async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'config-lock-mode-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const fresh = path.join(root, 'fresh');
  const existing = path.join(root, 'existing');
  await mkdir(existing, { mode: 0o755 });
  await fs.promises.chmod(existing, 0o755);
  const moduleUrl = new URL('../dist/lib/config-store.js', import.meta.url).href;
  const script = `import { createDefaultVerificationPromoter } from ${JSON.stringify(moduleUrl)};
    import { stat } from 'node:fs/promises'; import path from 'node:path';
    process.umask(0);
    for (const dir of [process.env.FRESH, process.env.EXISTING]) {
      await createDefaultVerificationPromoter({ filePath: path.join(dir, 'config.json') }).promote('tavily', 1, 'synthetic');
      process.stdout.write(String((await stat(dir)).mode & 0o777) + '\\n');
    }`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { env: { PATH: process.env.PATH, HOME: root, TMPDIR: root, SCOUTLINE_CONFIG_DIR: root, NODE_TEST_CONTEXT: '1', FRESH: fresh, EXISTING: existing } });
  let stdout = '', stderr = '';
  child.stdout.on('data', b => stdout += b); child.stderr.on('data', b => stderr += b);
  const { code, signal } = await new Promise((resolve, reject) => { child.on('error', reject); child.on('close', (code, signal) => resolve({ code, signal })); });
  assert.equal(signal, null); assert.equal(code, 0, stderr);
  assert.deepEqual(stdout.trim().split('\n').map(Number), [0o700, 0o755]);
  await assert.rejects(fs.promises.stat(path.join(fresh, 'config.json')), { code: 'ENOENT' });
});
