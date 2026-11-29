import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const root = resolve(import.meta.dirname, '..');
const preload = join(root, 'tests/helpers/tools-vision-http.mjs');
const vision = join(root, 'tests/helpers/tools-vision-child.mjs');

test('synthetic transport rejects unexpected paths on the MCP host', () => {
  const result = spawnSync(process.execPath, [
    '--import', preload, '--input-type=module', '-e',
    `import assert from 'node:assert/strict';
     const url = 'https://api.z.ai/api/mcp/unexpected/mcp';
     await assert.rejects(fetch(url), { name: 'Error', message: 'Unexpected HTTP endpoint: ' + url });`,
  ], { env: { PATH: process.env.PATH }, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});

async function probe(args, extra = {}) {
  const home = mkdtempSync(join(tmpdir(), 'tools-vision-'));
  const log = join(home, 'wire');
  const env = { PATH: process.env.PATH, HOME: home, TMPDIR: home, Z_AI_API_KEY: 'fixture-secret-369', Z_AI_VISION_MCP_COMMAND: process.execPath, Z_AI_VISION_MCP_ARGS: JSON.stringify([vision, log]), ...extra };
  try {
    const result = await new Promise((resolvePromise, reject) => {
      const child = spawn(process.execPath, ['--import', preload, join(root, 'bin/scoutline.js'), 'tools', ...args], { cwd: root, env });
      let stdout = '', stderr = '';
      child.stdout.on('data', data => { stdout += data; });
      child.stderr.on('data', data => { stderr += data; });
      const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`CLI timed out: ${stderr}`)); }, 15000);
      child.on('error', reject);
      child.on('close', code => { clearTimeout(timer); resolvePromise({ code, stdout, stderr }); });
    });
    let wire = '';
    try { wire = readFileSync(log, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    assert.equal(result.code, 0, `${result.stderr} wire=${wire}`);
    assert.match(result.stdout, /synthetic_http/);
    return { ...result, wire };
  } finally { rmSync(home, { recursive: true, force: true }); }
}

for (const flag of ['--typescript', '--ts']) {
  test(`${flag} --no-vision omits the vision child and interfaces`, async () => {
    const disabled = await probe([flag, '--no-vision']);
    assert.equal(disabled.wire, '');
    assert.doesNotMatch(disabled.stdout, /synthetic_vision/);
  });
}

test('typed discovery honors the environment disablement', async () => {
  const result = await probe(['--typescript'], { Z_AI_VISION_MCP: 'false' });
  assert.equal(result.wire, '');
  assert.doesNotMatch(result.stdout, /synthetic_vision/);
});

test('typed discovery starts vision by default', async () => {
  const result = await probe(['--typescript']);
  assert.match(result.wire, /start\n/);
  assert.match(result.wire, /initialize\n/);
  assert.match(result.wire, /tools\/list\n/);
  assert.match(result.stdout, /synthetic_vision/);
});

test('plain discovery retains no-vision and default behavior', async () => {
  const disabled = await probe(['--no-vision']);
  assert.equal(disabled.wire, '');
  assert.doesNotMatch(disabled.stdout, /synthetic_vision/);
  const enabled = await probe([]);
  assert.match(enabled.wire, /initialize\n/);
  assert.match(enabled.wire, /tools\/list\n/);
  assert.match(enabled.stdout, /synthetic_vision/);
});
