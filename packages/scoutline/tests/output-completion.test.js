import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile, copyFile, rm, open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const bin = fileURLToPath(new URL('../bin/scoutline.js', import.meta.url));
const id = '20261129T000000Z-abcd';
async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'scoutline-output-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const artifacts = path.join(root, 'artifacts');
  await mkdir(artifacts);
  const entry = { kind: 'save', requestId: id, timestamp: 1795910400000, command: 'fetch', args: {}, provider: { mode: 'single', effective: 'synthetic' }, outputFormat: 'json', artifactFormat: 'json', cliVersion: 'test', masterPath: `${id}.json` };
  await writeFile(path.join(artifacts, 'index.json'), JSON.stringify({ version: 1, entries: [entry] }));
  await writeFile(path.join(artifacts, entry.masterPath), JSON.stringify({ content: 'x'.repeat(512 * 1024) }));
  return { root, env: { PATH: process.env.PATH, HOME: root, SCOUTLINE_CONFIG_DIR: path.join(root, 'config'), SCOUTLINE_CACHE_DIR: path.join(root, 'cache'), SCOUTLINE_ARTIFACTS_DIR: artifacts, SCOUTLINE_INVESTIGATIONS_DIR: path.join(root, 'investigations'), SCOUTLINE_STRICT_FLAGS: '1' } };
}
function run(binPath, args, env, { delay = 250, close = false, file } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [binPath, ...args], { env, stdio: ['ignore', file ?? 'pipe', 'pipe'] });
    const out = [], err = [];
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('child timed out')); }, 9000);
    if (child.stdout) {
      if (close) child.stdout.destroy();
      else { child.stdout.on('data', c => out.push(c)); child.stdout.pause(); setTimeout(() => child.stdout.resume(), delay); }
    }
    child.stderr.on('data', c => err.push(c)); child.stderr.pause(); setTimeout(() => child.stderr.resume(), delay);
    child.on('error', reject);
    child.on('close', (code, signal) => { clearTimeout(timer); resolve({ code, signal, stdout: Buffer.concat(out).toString(), stderr: Buffer.concat(err).toString() }); });
  });
}
test('compiled binary drains large history JSON through a delayed pipe and file', async t => {
  const { root, env } = await fixture(t);
  const args = ['history', 'show', id];
  const result = await run(bin, args, env);
  assert.equal(result.code, 0); assert.equal(result.stderr, '');
  assert.equal(JSON.parse(result.stdout).report.content, 'x'.repeat(512 * 1024));
  const file = await open(path.join(root, 'output'), 'w');
  try { assert.equal((await run(bin, args, env, { file: file.fd })).code, 0); } finally { await file.close(); }
  assert.equal(JSON.parse(await readFile(path.join(root, 'output'), 'utf8')).report.content.length, 512 * 1024);
  const small = await run(bin, ['history', 'list'], env);
  assert.equal(small.code, 0); assert.equal(JSON.parse(small.stdout).total, 1);
});
test('compiled binary drains large and small structured errors on stderr', async t => {
  const { env } = await fixture(t);
  for (const size of [1, 90000]) {
    const flag = '--' + 'z'.repeat(size);
    const result = await run(bin, ['search', 'q', flag], env);
    assert.equal(result.code, 1); assert.equal(result.stdout, '');
    const error = JSON.parse(result.stderr);
    assert.equal(error.code, 'VALIDATION_ERROR'); assert.ok(error.error.includes(flag));
  }
});
test('closed consumer and held-open provider terminate; a slow reader drains', async t => {
  const { root, env } = await fixture(t);
  const synthetic = path.join(root, 'synthetic');
  await mkdir(path.join(synthetic, 'bin'), { recursive: true }); await mkdir(path.join(synthetic, 'dist'));
  await copyFile(bin, path.join(synthetic, 'bin', 'scoutline.js'));
  await writeFile(path.join(synthetic, 'package.json'), '{"type":"module"}');
  await writeFile(path.join(synthetic, 'dist', 'node-command-invocation-adapter.js'), 'export function createNodeCommandInvocationAdapter(){return {setExitCode(){}}}');
  const executable = path.join(synthetic, 'bin', 'scoutline.js');
  await writeFile(path.join(synthetic, 'dist', 'index.js'), 'export async function main(){ setInterval(()=>{}, 1000); return 0 }');
  assert.equal((await run(executable, [], env)).code, 0);
  // The child waits for stdin, so the pipe is closed before it writes.
  for (const status of [0, 1, 3]) {
    await writeFile(path.join(synthetic, 'dist', 'index.js'), `export async function main(){ for await (const c of process.stdin) {} process.stdout.write("x".repeat(1024*1024)); return ${status} }`);
    const child = spawn(process.execPath, [executable], { env, stdio: ['pipe', 'pipe', 'ignore'] });
    child.stdout.destroy(); child.stdin.end();
    const closed = await new Promise((resolve, reject) => { const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('closed consumer timed out')); }, 3000); child.on('exit', (code, signal) => { clearTimeout(timer); resolve({ code, signal }); }); });
    assert.equal(closed.signal, null);
    assert.equal(closed.code, status > 1 ? status : 2);
  }
  // A real pipe stays unread longer than five seconds, then receives all bytes.
  await writeFile(path.join(synthetic, 'dist', 'index.js'), 'export async function main(){ process.stdout.write("x".repeat(1024*1024)); return 0 }');
  const start = Date.now();
  const slow = await run(executable, [], env, { delay: 5500 });
  assert.ok(Date.now() - start >= 5000); assert.equal(slow.code, 0); assert.equal(slow.stdout.length, 1024*1024);
});

test('LOAD_ERROR drains a large structured error through a delayed pipe', async t => {
  const { root, env } = await fixture(t);
  const synthetic = path.join(root, 'load');
  await mkdir(path.join(synthetic, 'bin'), { recursive: true }); await mkdir(path.join(synthetic, 'dist'));
  await copyFile(bin, path.join(synthetic, 'bin', 'scoutline.js'));
  await writeFile(path.join(synthetic, 'package.json'), '{"type":"module"}');
  await writeFile(path.join(synthetic, 'dist', 'index.js'), 'throw new Error("x".repeat(512*1024))');
  await writeFile(path.join(synthetic, 'dist', 'node-command-invocation-adapter.js'), 'export function formatLoadFailure(e){return JSON.stringify({code:"LOAD_ERROR", error:e.message})}');
  const result = await run(path.join(synthetic, 'bin', 'scoutline.js'), [], env);
  assert.equal(result.code, 1);
  const error = JSON.parse(result.stderr);
  assert.equal(error.code, 'LOAD_ERROR'); assert.equal(error.error.length, 512*1024);
});
