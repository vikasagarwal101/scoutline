import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const writer = `
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const rename = fs.promises.rename;
fs.promises.rename = async (...args) => {
  if (String(args[1]).endsWith('/response.json')) {
    process.send({stage: args[0]});
    await new Promise(resolve => process.once('message', resolve));
  }
  return rename(...args);
};
syncBuiltinESMExports();
const { writeCacheInDir } = await import(process.argv[1]);
await writeCacheInDir(process.argv[2], 'response.json', {message:'intact'});
`;

async function waitForExit(child, timeoutMs = 35000) {
  if (child.exitCode !== null || child.signalCode !== null) return [child.exitCode, child.signalCode];
  return new Promise((resolve, reject) => {
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    const finalTimer = setTimeout(() => {
      cleanup();
      child.unref();
      reject(new Error('child did not exit after timeout and SIGKILL'));
    }, timeoutMs + 2000);
    function cleanup() {
      clearTimeout(timer); clearTimeout(finalTimer);
      child.off('exit', onExit); child.off('error', onError);
    }
    function onExit(code, signal) {
      cleanup();
      if (timedOut) reject(new Error('child timed out and was killed'));
      else resolve([code, signal]);
    }
    function onError(error) { cleanup(); reject(error); }
    child.once('exit', onExit); child.once('error', onError);
  });
}

async function startWriter(dir, script = writer, timeoutMs = 10000) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', script,
    new URL('../dist/lib/cache.js', import.meta.url).href, dir],
    { cwd: pkg, env: { ...process.env, SCOUTLINE_CACHE: '1' }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  child.stdout.resume(); child.stderr.resume();
  try {
    const message = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { cleanup(); reject(new Error('writer staging timed out')); }, timeoutMs);
      function cleanup() { clearTimeout(timer); child.off('message', onMessage); child.off('exit', onExit); child.off('error', onError); }
      function onMessage(value) { cleanup(); resolve(value); }
      function onExit(code, signal) { cleanup(); reject(new Error(`writer exited before staging: ${code ?? signal}`)); }
      function onError(error) { cleanup(); reject(error); }
      child.once('message', onMessage); child.once('exit', onExit); child.once('error', onError);
    });
    return {child, stage: message.stage};
  } catch (error) {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
      await waitForExit(child).catch(() => {});
    }
    throw error;
  }
}
async function runClear(root) {
  const child = spawn(process.execPath, ['bin/scoutline.js', 'cache', 'clear'], {
    cwd: pkg, env: {...process.env, SCOUTLINE_CACHE_DIR: root}, stdio: ['ignore','pipe','pipe'],
  });
  let out = '', err = '';
  child.stdout.on('data', data => { out += data; });
  child.stderr.on('data', data => { err += data; });
  const [code] = await waitForExit(child);
  assert.equal(code, 0, err);
  return JSON.parse(out);
}

async function expireWriterLease(dir) {
  const lock = path.join(dir, 'cache-write.lock');
  const [owner, ...others] = await fs.readdir(lock);
  assert.match(owner, /^owner-/);
  assert.deepEqual(others, []);
  await fs.utimes(path.join(lock, owner), new Date(0), new Date(0));
}

test('cache clear removes a dead writer stage without counting it as a completed response', {skip: process.platform !== 'linux'}, async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cache-stage-'));
  const dir = path.join(root, 'cache');
  let child;
  try {
    const started = await startWriter(dir);
    child = started.child;
    assert.equal(JSON.parse(await fs.readFile(started.stage, 'utf8')).data.message, 'intact');
    child.kill('SIGKILL');
    await waitForExit(child);
    child = undefined;
    await expireWriterLease(dir);
    await fs.writeFile(path.join(dir, 'completed.json'), '{}');
    const foreign = started.stage.replace(/sc1-([a-f0-9]{32})-/, (_, boot) => `sc1-${boot[0] === '0' ? '1' : '0'}${boot.slice(1)}-`);
    await fs.copyFile(started.stage, foreign);
    const target = path.join(root, 'outside');
    await fs.writeFile(target, 'keep');
    const link = path.join(dir, `.link${path.basename(started.stage)}`);
    await fs.symlink(target, link);
    const result = await runClear(root);
    assert.equal(result.responsesCleared, 1);
    await assert.rejects(fs.lstat(started.stage), {code:'ENOENT'});
    assert.equal(result.responseStagesPurged, 1);
    assert.equal(result.responseStagesSkipped, 2);
    assert.equal(await fs.readFile(target, 'utf8'), 'keep');
    assert.ok((await fs.lstat(link)).isSymbolicLink());
    assert.ok((await fs.lstat(foreign)).isFile());
  } finally {
    if (child) { child.kill('SIGKILL'); await waitForExit(child).catch(() => {}); }
    await fs.rm(root, {recursive:true, force:true});
  }
});

test('stale lock recovery retains a suspended writer stage and it publishes intact', {skip: process.platform !== 'linux'}, async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cache-suspend-'));
  const dir = path.join(root, 'cache');
  let child;
  try {
    const started = await startWriter(dir);
    child = started.child;
    child.kill('SIGSTOP');
    await expireWriterLease(dir);
    await fs.writeFile(path.join(dir, '.legacy.1.uuid.tmp'), 'legacy');
    const result = await runClear(root);
    assert.equal(result.responsesCleared, 0);
    assert.equal(result.responseStagesPurged, 0);
    assert.equal(result.responseStagesSkipped, 2);
    assert.equal(JSON.parse(await fs.readFile(started.stage, 'utf8')).data.message, 'intact');
    child.kill('SIGCONT');
    child.send('publish');
    const [code] = await waitForExit(child);
    assert.equal(code, 0);
    child = undefined;
    assert.equal(JSON.parse(await fs.readFile(path.join(dir, 'response.json'), 'utf8')).data.message, 'intact');
    const after = await runClear(root);
    assert.equal(after.responsesCleared, 1);
    assert.equal(after.responseStagesSkipped, 1);
  } finally {
    if (child) { child.kill('SIGCONT'); child.kill('SIGKILL'); await waitForExit(child).catch(() => {}); }
    await fs.rm(root, {recursive:true, force:true});
  }
});

test('untrusted response root retains a dead stage, and long keys still publish', {skip: process.platform !== 'linux'}, async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cache-untrusted-'));
  const dir = path.join(root, 'cache');
  let child;
  try {
    const started = await startWriter(dir);
    child = started.child;
    child.kill('SIGKILL');
    await waitForExit(child);
    child = undefined;
    await expireWriterLease(dir);
    await fs.chmod(root, 0o777);
    const result = await runClear(root);
    assert.equal(result.responseStagesPurged, 0);
    assert.equal(result.responseStagesSkipped, 1);
    assert.ok((await fs.lstat(started.stage)).isFile());
    await fs.chmod(root, 0o700);
    // 180 bytes fits the old stage shape on a 255-byte NAME_MAX filesystem,
    // but not the provenance-bearing one.
    const key = 'x'.repeat(175) + '.json';
    const { writeCacheInDir } = await import('../dist/lib/cache.js');
    await writeCacheInDir(dir, key, {long:true});
    assert.equal(JSON.parse(await fs.readFile(path.join(dir, key), 'utf8')).data.long, true);
  } finally {
    if (child) { child.kill('SIGKILL'); await waitForExit(child).catch(() => {}); }
    await fs.chmod(root, 0o700).catch(() => {});
    await fs.rm(root, {recursive:true, force:true});
  }
});

test('ancestor replacement cannot redirect cleanup to a different directory', {skip: process.platform !== 'linux'}, async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'cache-swap-'));
  const parent = path.join(base, 'parent');
  const replacement = path.join(base, 'replacement');
  const moved = path.join(base, 'moved');
  const root = path.join(parent, 'store');
  const dir = path.join(root, 'cache');
  let child;
  try {
    await fs.mkdir(root, {recursive:true, mode:0o700});
    const started = await startWriter(dir);
    child = started.child;
    child.kill('SIGKILL');
    await waitForExit(child);
    child = undefined;
    await expireWriterLease(dir);
    const filename = path.basename(started.stage);
    await fs.mkdir(path.join(replacement, 'store', 'cache'), {recursive:true, mode:0o700});
    const victim = path.join(replacement, 'store', 'cache', filename);
    await fs.writeFile(victim, 'unrelated replacement');
    const script = `
      import fs from 'node:fs';
      import path from 'node:path';
      import {syncBuiltinESMExports} from 'node:module';
      const lstat = fs.promises.lstat;
      let seen = 0;
      fs.promises.lstat = async (p, ...args) => {
        const result = await lstat(p, ...args);
        if (path.basename(String(p)) === process.argv[5] && ++seen === 2) {
          await fs.promises.rename(process.argv[2], process.argv[4]);
          await fs.promises.rename(process.argv[3], process.argv[2]);
        }
        return result;
      };
      syncBuiltinESMExports();
      const {clearAllCaches} = await import(process.argv[1]);
      process.stdout.write(JSON.stringify(await clearAllCaches()));
    `;
    const clear = spawn(process.execPath, ['--input-type=module', '-e', script,
      new URL('../dist/lib/cache.js', import.meta.url).href, parent, replacement, moved, filename],
      {cwd:pkg, env:{...process.env, SCOUTLINE_CACHE_DIR:root}, stdio:['ignore','pipe','pipe']});
    let out = '', err = '';
    clear.stdout.on('data', chunk => { out += chunk; });
    clear.stderr.on('data', chunk => { err += chunk; });
    const [code] = await waitForExit(clear);
    assert.equal(code, 0, err);
    assert.equal(JSON.parse(out).responseStagesPurged, 1);
    assert.equal(await fs.readFile(path.join(parent, 'store', 'cache', filename), 'utf8'), 'unrelated replacement');
    await assert.rejects(fs.lstat(path.join(moved, 'store', 'cache', filename)), {code:'ENOENT'});
  } finally {
    if (child) { child.kill('SIGKILL'); await waitForExit(child).catch(() => {}); }
    await fs.rm(base, {recursive:true, force:true});
  }
});


test('writer startup fails promptly on exit or missing staging message', async () => {
  await assert.rejects(startWriter(os.tmpdir(), 'process.exit(7)', 1000), /writer exited before staging/);
  await assert.rejects(startWriter(os.tmpdir(), 'setInterval(() => {}, 1000)', 150), /writer staging timed out/);
});

test('bounded subprocess wait kills and reaps a stalled child', async () => {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {stdio:'ignore'});
  await assert.rejects(waitForExit(child, 150), /child timed out and was killed/);
  assert.equal(child.signalCode, 'SIGKILL');
});
