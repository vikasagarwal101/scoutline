import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
const cli = fileURLToPath(new URL('../bin/scoutline.js', import.meta.url));
const exec = promisify(execFile);
test('failed watch log append preserves baseline and retries the change', { timeout: 90000 }, async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'watch-publication-'));
  const home = path.join(root, 'home'), tmp = path.join(root, 'tmp'), store = path.join(root, 'store');
  await fs.mkdir(home); await fs.mkdir(tmp);
  let body = 'one', preload, requests = 0;
  const server = http.createServer((_req, res) => { requests++;  res.setHeader('content-type', 'text/plain'); res.end(body); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const run = async (...args) => {
    try { const r = await exec(process.execPath, [cli, ...args], { env: { PATH: process.env.PATH, HOME: home, TMPDIR: tmp, SCOUTLINE_WATCH_DIR: store, ...(preload ? { NODE_OPTIONS: `--require=${preload}` } : {}) }, timeout: 10000, killSignal: 'SIGKILL' }); return { code: 0, stdout: r.stdout }; }
    catch (e) { if (e.killed || e.signal) throw e; return { code: e.code, stdout: e.stdout, stderr: e.stderr }; }
  };
  try {
    const added = await run('watch', 'add', `http://127.0.0.1:${server.address().port}/`, '--name', 'fixture', '--keep', '1');
    assert.equal(added.code, 0);
    const dir = path.join(store, JSON.parse(added.stdout).id), log = path.join(dir, 'change-log.jsonl'), snapshots = path.join(dir, 'snapshots');
    assert.equal(JSON.parse((await run('watch', 'run', 'fixture')).stdout).result, 'baseline');
    await fs.rename(log, `${log}.saved`); await fs.mkdir(log); body = 'two';
    const failed = await run('watch', 'run', 'fixture');
    assert.equal(failed.code, 2); assert.equal(JSON.parse(failed.stdout).result, 'error');
    assert.deepEqual((await fs.readdir(snapshots)).sort(), ['gen-1.snapshot', 'gen-1.snapshot.bytes']);
    await fs.rm(log, { recursive: true }); await fs.rename(`${log}.saved`, log);
    const retry = await run('watch', 'run', 'fixture');
    assert.equal(retry.code, 1); assert.equal(JSON.parse(retry.stdout).result, 'change');
    assert.deepEqual((await fs.readdir(snapshots)).sort(), ['gen-2.snapshot', 'gen-2.snapshot.bytes']);
    const rows = (await fs.readFile(log, 'utf8')).trim().split('\n').map(JSON.parse);
    assert.deepEqual(rows.map(row => row.kind), ['baseline', 'change']);
    const rss = await run('watch', 'feed', 'fixture', '--format', 'rss');
    assert.equal((rss.stdout.match(/<item>/g) ?? []).length, 1);
    assert.equal(JSON.parse((await run('watch', 'run', 'fixture')).stdout).result, 'no-change');
    // Fail the metadata rename after the JSONL row has reached the log.
    preload = path.join(root, 'fail-rename.cjs');
    await fs.writeFile(preload, `const f = require('node:fs/promises'); const rename = f.rename; f.rename = async (from, to) => { if (to.endsWith('/gen-4.snapshot')) throw Object.assign(new Error('injected metadata failure'), {code:'EIO'}); return rename(from, to); };`);
    body = 'three';
    const interrupted = await run('watch', 'run', 'fixture');
    assert.equal(interrupted.code, 2);
    assert.equal(JSON.parse(interrupted.stdout).result, 'error');
    assert.deepEqual((await fs.readdir(snapshots)).sort(), ['gen-3.snapshot', 'gen-3.snapshot.bytes', 'gen-4.snapshot.bytes']);
    const committed = await fs.readFile(log);
    assert.deepEqual(committed.toString().trim().split('\n').map(line => JSON.parse(line).kind), ['baseline', 'change', 'no-change', 'change']);
    preload = undefined;
    // A conflicting/torn owned row must not be followed by an error row.
    await fs.writeFile(log, committed.subarray(0, committed.length - 1));
    const conflict = await run('watch', 'run', 'fixture');
    assert.equal(conflict.code, 2);
    assert.deepEqual(await fs.readFile(log), committed.subarray(0, committed.length - 1));
    assert.ok((await fs.readdir(snapshots)).includes('gen-3.snapshot'));
    await fs.writeFile(log, committed);
    const requestsBeforeRecovery = requests;
    const recovered = await run('watch', 'run', 'fixture');
    assert.equal(recovered.code, 1);
    assert.equal(JSON.parse(recovered.stdout).result, 'change');
    assert.equal(requests, requestsBeforeRecovery, 'recovery does not fetch again');
    assert.deepEqual((await fs.readdir(snapshots)).sort(), ['gen-4.snapshot', 'gen-4.snapshot.bytes']);
    assert.deepEqual(await fs.readFile(log), committed);
    const feed = await run('watch', 'feed', 'fixture', '--format', 'rss');
    assert.equal((feed.stdout.match(/<item>/g) ?? []).length, 2);
    // Fail the append itself after staging a pending capture.
    preload = path.join(root, 'fail-append.cjs');
    await fs.writeFile(preload, `const f = require('node:fs/promises'); const open = f.open; f.open = async (file, flags, ...args) => { const h = await open(file, flags, ...args); if (String(file).endsWith('/change-log.jsonl') && flags === 'r+') h.write = async () => { throw Object.assign(new Error('injected append failure'), {code:'EIO'}); }; return h; };`);
    body = 'four';
    const appendFailed = await run('watch', 'run', 'fixture');
    assert.equal(appendFailed.code, 2);
    assert.deepEqual(await fs.readFile(log), committed);
    assert.ok((await fs.readdir(snapshots)).includes('gen-4.snapshot'));
    preload = undefined;
    const beforeAppendRetry = requests;
    const appendRetry = await run('watch', 'run', 'fixture');
    assert.equal(appendRetry.code, 1);
    assert.equal(JSON.parse(appendRetry.stdout).result, 'change');
    assert.equal(requests, beforeAppendRetry);
    assert.deepEqual((await fs.readdir(snapshots)).sort(), ['gen-5.snapshot', 'gen-5.snapshot.bytes']);
    assert.equal((await fs.readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line).kind).filter(kind => kind === 'change').length, 3);
    // A sync error after the row write must also recover without a duplicate.
    preload = path.join(root, 'fail-sync.cjs');
    await fs.writeFile(preload, `const f = require('node:fs/promises'); const open = f.open; f.open = async (file, flags, ...args) => { const h = await open(file, flags, ...args); if (String(file).endsWith('/change-log.jsonl') && flags === 'r+') h.sync = async () => { throw Object.assign(new Error('injected sync failure'), {code:'EIO'}); }; return h; };`);
    body = 'five';
    assert.equal((await run('watch', 'run', 'fixture')).code, 2);
    const unsynced = await fs.readFile(log);
    assert.ok((await fs.readdir(snapshots)).includes('gen-5.snapshot'));
    preload = undefined;
    const beforeSyncRetry = requests;
    assert.equal((await run('watch', 'run', 'fixture')).code, 1);
    assert.equal(requests, beforeSyncRetry);
    assert.deepEqual(await fs.readFile(log), unsynced);
    assert.deepEqual((await fs.readdir(snapshots)).sort(), ['gen-6.snapshot', 'gen-6.snapshot.bytes']);
    // Overlapping ticks still serialize the baseline and yield one change.
    body = 'six';
    const overlapping = await Promise.all([run('watch', 'run', 'fixture'), run('watch', 'run', 'fixture')]);
    assert.deepEqual(overlapping.map(r => JSON.parse(r.stdout).result).sort(), ['change', 'no-change']);
    assert.equal((await fs.readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line).kind).filter(kind => kind === 'change').length, 5);
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await fs.rm(root, { recursive: true, force: true }); }
});
