import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../bin/scoutline.js', import.meta.url));

test('compiled watch purge retries a retired ID without touching new targets', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'watch-purge-retry-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const watch = path.join(root, 'watch');
  const preload = path.join(root, 'preload.mjs');
  await mkdir(path.join(root, 'home'));
  await writeFile(preload, `import fs from 'node:fs/promises';
    import path from 'node:path';
    import { syncBuiltinESMExports } from 'node:module';
    globalThis.fetch = async (input) => {
      if (String(input) !== 'https://example.invalid/probe') throw Error('unexpected fetch');
      return new Response('synthetic evidence', { headers: { 'content-type': 'text/plain' } });
    };
    const original = fs.rm;
    fs.rm = async (p, options) => {
      if (process.env.FAIL_PURGE === '1' && path.basename(String(p)) === 'snapshots') {
        const error = new Error('synthetic purge failure');
        error.code = 'EACCES';
        error.errno = -13;
        error.syscall = 'unlink';
        error.path = String(p);
        throw error;
      }
      return original(p, options);
    };
    syncBuiltinESMExports();`);
  const env = { PATH: process.env.PATH, HOME: path.join(root, 'home'), TMPDIR: root,
    SCOUTLINE_WATCH_DIR: watch, SCOUTLINE_CONFIG_DIR: path.join(root, 'config'),
    SCOUTLINE_CACHE_DIR: path.join(root, 'cache'), SCOUTLINE_ARTIFACTS_DIR: path.join(root, 'artifacts') };
  const run = (args, extra = {}) => {
    const result = spawnSync(process.execPath, ['--import', preload, cli, 'watch', ...args],
      { env: { ...env, ...extra }, encoding: 'utf8', timeout: 15000 });
    assert.equal(result.error, undefined);
    return { ...result, data: JSON.parse(result.stdout || result.stderr) };
  };
  const add = (name) => {
    const result = run(['add', 'https://example.invalid/probe', '--name', name]);
    assert.equal(result.status, 0, result.stderr);
    return result.data;
  };
  const old = add('reused');
  assert.equal(run(['run', old.id]).status, 0);
  const failed = run(['remove', old.id, '--purge'], { FAIL_PURGE: '1' });
  assert.equal(failed.status, 1);
  assert.equal(failed.data.code, 'FILE_ERROR');
  assert.match(failed.data.error, /synthetic purge failure/);
  let registry = JSON.parse(await readFile(path.join(watch, 'targets.json')));
  assert.deepEqual(registry.pendingPurges.map((row) => row.id), [old.id]);
  assert.ok(registry.retiredIds.includes(old.id));
  assert.equal(run(['run', old.id]).status, 1);
  const replacement = add('reused');
  const idName = add(old.id);
  assert.equal(run(['run', replacement.id]).status, 0);
  assert.equal(run(['run', idName.id]).status, 0);
  registry = JSON.parse(await readFile(path.join(watch, 'targets.json')));
  assert.deepEqual(registry.pendingPurges.map((row) => row.id), [old.id]);
  const retried = run(['remove', old.id, '--purge']);
  assert.equal(retried.status, 0, retried.stderr);
  assert.equal(retried.data.id, old.id);
  await assert.rejects(access(path.join(watch, old.id)), { code: 'ENOENT' });
  await access(path.join(watch, replacement.id, 'change-log.jsonl'));
  await access(path.join(watch, idName.id, 'change-log.jsonl'));
  registry = JSON.parse(await readFile(path.join(watch, 'targets.json')));
  assert.deepEqual(registry.pendingPurges, []);
  assert.deepEqual(registry.targets.map((row) => row.id).sort(), [replacement.id, idName.id].sort());
  const repeated = run(['remove', old.id, '--purge']);
  assert.equal(repeated.status, 1);
  assert.equal(repeated.data.code, 'VALIDATION_ERROR');
  await access(path.join(watch, idName.id, 'change-log.jsonl'));
  assert.equal(run(['remove', idName.id, '--purge']).status, 0);
  assert.equal(run(['remove', replacement.id, '--purge']).status, 0);
  await assert.rejects(access(path.join(watch, replacement.id)), { code: 'ENOENT' });
});
