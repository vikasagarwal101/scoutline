import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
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
  process.send({stage: args[0]});
  await new Promise(resolve => process.once('message', resolve));
  return rename(...args);
};
syncBuiltinESMExports();
const { writeCacheInDir } = await import(process.argv[1]);
await writeCacheInDir(process.argv[2], 'response.json', {message:'intact'});
`;

async function startWriter(dir) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', writer,
    new URL('../dist/lib/cache.js', import.meta.url).href, dir],
    { cwd: pkg, env: { ...process.env, SCOUTLINE_CACHE: '1' }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  const [message] = await once(child, 'message');
  return {child, stage: message.stage};
}
async function runClear(root) {
  const child = spawn(process.execPath, ['bin/scoutline.js', 'cache', 'clear'], {
    cwd: pkg, env: {...process.env, SCOUTLINE_CACHE_DIR: root}, stdio: ['ignore','pipe','pipe'],
  });
  let out = '', err = '';
  child.stdout.on('data', data => { out += data; });
  child.stderr.on('data', data => { err += data; });
  const [code] = await once(child, 'exit');
  assert.equal(code, 0, err);
  return JSON.parse(out);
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
    await once(child, 'exit');
    child = undefined;
    const old = new Date(0);
    await fs.utimes(path.join(dir, 'cache-write.lock'), old, old);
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
    child?.kill('SIGKILL');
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
    await fs.utimes(path.join(dir, 'cache-write.lock'), new Date(0), new Date(0));
    await fs.writeFile(path.join(dir, '.legacy.1.uuid.tmp'), 'legacy');
    const result = await runClear(root);
    assert.equal(result.responsesCleared, 0);
    assert.equal(result.responseStagesPurged, 0);
    assert.equal(result.responseStagesSkipped, 2);
    assert.equal(JSON.parse(await fs.readFile(started.stage, 'utf8')).data.message, 'intact');
    child.kill('SIGCONT');
    child.send('publish');
    const [code] = await once(child, 'exit');
    assert.equal(code, 0);
    child = undefined;
    assert.equal(JSON.parse(await fs.readFile(path.join(dir, 'response.json'), 'utf8')).data.message, 'intact');
    const after = await runClear(root);
    assert.equal(after.responsesCleared, 1);
    assert.equal(after.responseStagesSkipped, 1);
  } finally {
    if (child) { child.kill('SIGCONT'); child.kill('SIGKILL'); }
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
    await once(child, 'exit');
    child = undefined;
    await fs.utimes(path.join(dir, 'cache-write.lock'), new Date(0), new Date(0));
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
    child?.kill('SIGKILL');
    await fs.chmod(root, 0o700).catch(() => {});
    await fs.rm(root, {recursive:true, force:true});
  }
});
