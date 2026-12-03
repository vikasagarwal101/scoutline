import { test } from 'node:test';
import assert from 'node:assert/strict';
import fsBuiltin from 'node:fs';
import * as fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { withAsyncFileLock, LockTimeoutError } from '../dist/lib/async-file-lock.js';

for (const state of ['stale', 'live', 'successor']) test(`bounded stale-aware try with ${state} marker`, async (t) => {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'combined-455-'));
  const lock = path.join(dir, 'job.lock');
  const marker = path.join(lock, 'owner-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');
  const successor = path.join(lock, 'owner-bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb');
  await fs.mkdir(lock); await fs.writeFile(marker, '');
  if (state !== 'live') await fs.utimes(marker, new Date(0), new Date(0));
  const unlink = fsBuiltin.promises.unlink;
  if (state === 'successor') {
    t.mock.method(fsBuiltin.promises, 'unlink', async (target) => {
      await unlink(target);
      if (target === marker) await fs.writeFile(successor, '');
    });
    syncBuiltinESMExports();
  }
  try {
    let entered = false;
    const run = withAsyncFileLock(dir, 'job', async () => { entered = true; return 'done'; }, {
      timeoutMs: 30000, staleMs: 600000, timeoutLabel: 'test', noWait: true, reapStaleOnNoWait: true,
    });
    if (state === 'stale') { assert.equal(await run, 'done'); assert.equal(entered, true); }
    else { await assert.rejects(run, LockTimeoutError); assert.equal(entered, false); await fs.access(state === 'live' ? marker : successor); }
  } finally {
    t.mock.restoreAll(); syncBuiltinESMExports();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
test('stale marker reap propagates unlink I/O errors', async (t) => {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'combined-455-io-'));
  const lock = path.join(dir, 'job.lock');
  const marker = path.join(lock, 'owner-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');
  await fs.mkdir(lock); await fs.writeFile(marker, ''); await fs.utimes(marker, new Date(0), new Date(0));
  const failure = Object.assign(new Error('injected'), { code: 'EIO' });
  const unlink = fsBuiltin.promises.unlink;
  t.mock.method(fsBuiltin.promises, 'unlink', async (target) => { if (target === marker) throw failure; return unlink(target); });
  syncBuiltinESMExports();
  try {
    await assert.rejects(withAsyncFileLock(dir, 'job', async () => assert.fail('entered'), { timeoutMs: 30000, staleMs: 600000, timeoutLabel: 'test', noWait: true, reapStaleOnNoWait: true }), error => error === failure);
    await fs.access(marker);
  } finally { t.mock.restoreAll(); syncBuiltinESMExports(); await fs.rm(dir, { recursive: true, force: true }); }
});
