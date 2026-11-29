import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const preload = path.join(pkg, 'tests/fixtures/parallel-successor/preload.mjs');

for (const mode of ['control', 'stale']) {
  test(`compiled Parallel research resumes successor: ${mode}`, { timeout: 30000 }, async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'parallel-successor-'));
    const children = [];
    async function wait(name) {
      for (let i = 0; i < 1000; i++) {
        try { await access(path.join(root, name)); return; } catch { await delay(10); }
      }
      throw new Error(`gate timed out: ${name}`);
    }
    const go = actor => writeFile(path.join(root, `go-${actor}`), 'go');
    function run(actor) {
      const child = spawn(process.execPath, ['--import', preload, 'bin/scoutline.js', '--provider', 'parallel', '--no-fallback', 'research', 'synthetic', '--no-cache', '--no-journal'], {
        cwd: pkg,
        env: { PATH: process.env.PATH, HOME: path.join(root, 'home'), TMPDIR: path.join(root, 'tmp'), SCOUTLINE_CONFIG_DIR: path.join(root, 'config'), SCOUTLINE_CACHE_DIR: path.join(root, 'cache'), SCOUTLINE_ARTIFACTS_DIR: path.join(root, 'artifacts'), PARALLEL_API_KEY: 'synthetic', PROBE_ROOT: root, PROBE_ACTOR: actor },
      });
      children.push(child);
      let stdout = '', stderr = '';
      child.stdout.on('data', data => { stdout += data; });
      child.stderr.on('data', data => { stderr += data; });
      return new Promise((resolve, reject) => { child.on('error', reject); child.on('close', code => resolve({ actor, code, stdout, stderr })); });
    }
    try {
      await Promise.all(['home', 'tmp'].map(dir => mkdir(path.join(root, dir))));
      const a = run('A'); await wait('seen-A');
      const b = run('B'); await wait('seen-B');
      await go('A'); const ar = await a;
      let br;
      if (mode === 'control') { await go('B'); br = await b; }
      const c = run('C'); await wait('seen-C');
      if (mode === 'stale') { await go('B'); br = await b; }
      const d = run('D'); await wait('seen-D');
      await Promise.all([go('C'), go('D')]);
      const results = [ar, br, await c, await d];
      for (const result of results) assert.equal(result.code, 0, result.stderr);
      const ledger = (await readFile(path.join(root, 'ledger'), 'utf8')).trim().split('\n').map(JSON.parse);
      assert.deepEqual(ledger.filter(row => row.method === 'POST').map(row => row.id), ['run1', 'run2']);
      assert.equal(ledger.find(row => row.actor === 'D' && row.method === 'GET')?.id, 'run2');
    } finally {
      for (const child of children) child.kill();
      await rm(root, { recursive: true, force: true });
    }
  });
}
