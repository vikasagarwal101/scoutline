import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

// The compiled CLI talks only to the synthetic MCP endpoints injected by the
// preload; the synthetic vision server is a local child. No provider is called.
const root = resolve(import.meta.dirname, '..');
const preload = join(root, 'tests/helpers/tools-vision-http.mjs');
const vision = join(root, 'tests/helpers/tools-vision-child.mjs');
const HEADER = '// Auto-generated TypeScript interfaces for UTCP tools\n';

async function probe(t, args, extra = {}) {
  const home = mkdtempSync(join(tmpdir(), 'tools-ts-filter-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const wireLog = join(home, 'vision-wire');
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    TMPDIR: home,
    Z_AI_API_KEY: 'fixture-secret-466',
    Z_AI_VISION_MCP_COMMAND: process.execPath,
    Z_AI_VISION_MCP_ARGS: JSON.stringify([vision, wireLog]),
    ...extra,
  };
  const result = await new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, ['--import', preload, join(root, 'bin/scoutline.js'), 'tools', ...args], {
      cwd: root,
      env,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', data => { stdout += data; });
    child.stderr.on('data', data => { stderr += data; });
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`CLI timed out: ${stderr}`)); }, 15000);
    child.on('error', reject);
    child.on('close', code => { clearTimeout(timer); resolvePromise({ code, stdout, stderr }); });
  });
  let wire = '';
  try { wire = readFileSync(wireLog, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  assert.equal(result.code, 0, `${result.stderr} wire=${wire}`);
  return { ...result, wire, home, typed: JSON.parse(result.stdout) };
}

test('--typescript --filter constrains output to a case-insensitive public-name match', async t => {
  const lower = await probe(t, ['--typescript', '--filter', 'scoutline.zai.search']);
  assert.match(lower.typed, /^\/\/ Auto-generated TypeScript interfaces for UTCP tools/);
  assert.match(lower.typed, /namespace scoutline_zai \{/);
  assert.match(lower.typed, /interface search_synthetic_httpInput/);
  assert.match(lower.typed, /Access as: scoutline_zai\.search_synthetic_http\(args\)/);
  assert.doesNotMatch(lower.typed, /reader_synthetic_http/);
  assert.doesNotMatch(lower.typed, /zread_synthetic_http/);
  assert.doesNotMatch(lower.typed, /synthetic_vision/);

  const upper = await probe(t, ['--typescript', '--filter', 'SCOUTLINE.ZAI.SEARCH']);
  assert.equal(upper.typed, lower.typed, 'public-name matching must ignore case');

  const flattened = await probe(t, ['--typescript', '--filter', 'scoutline_zai.search']);
  assert.equal(flattened.typed, lower.typed, 'the guest namespace spelling names the same tools');

  const access = await probe(t, ['--typescript', '--filter', 'scoutline_zai.search_synthetic_http']);
  assert.equal(access.typed, lower.typed, 'the sanitized access spelling printed by TypeScript mode names the same tool');
});

test('--typescript --filter with no matches yields only the header', async t => {
  const result = await probe(t, ['--typescript', '--filter', 'absent_marker']);
  assert.equal(result.typed, HEADER);
  assert.doesNotMatch(result.typed, /namespace \w|interface \w+Input/);
});

test('unfiltered --typescript still lists every discovered interface', async t => {
  const result = await probe(t, ['--typescript']);
  for (const name of [
    'search_synthetic_http',
    'reader_synthetic_http',
    'zread_synthetic_http',
    'vision_synthetic_vision',
  ]) {
    assert.match(result.typed, new RegExp(`interface ${name}Input`));
  }
});

test('--no-vision stays independent of the filter and never starts the vision child', async t => {
  const matched = await probe(t, ['--typescript', '--no-vision', '--filter', 'scoutline.zai.search']);
  assert.equal(matched.wire, '');
  assert.match(matched.typed, /interface search_synthetic_httpInput/);
  assert.doesNotMatch(matched.typed, /synthetic_vision/);

  const visionOnly = await probe(t, ['--typescript', '--no-vision', '--filter', 'synthetic_vision']);
  assert.equal(visionOnly.wire, '');
  assert.equal(visionOnly.typed, HEADER, 'a vision-only match stays empty when vision is disabled');
});

test('the filter also selects vision interfaces when vision discovery runs', async t => {
  const result = await probe(t, ['--typescript', '--filter', 'synthetic_vision']);
  assert.match(result.wire, /tools\/list\n/);
  assert.match(result.typed, /interface vision_synthetic_visionInput/);
  assert.match(result.typed, /synthetic vision/);
  assert.doesNotMatch(result.typed, /synthetic_http/);
});

test('filtered TypeScript output compiles under --strict', async t => {
  const result = await probe(t, ['--typescript', '--filter', 'scoutline.zai.search']);
  const file = join(result.home, 'filtered-interfaces.ts');
  // Export solely in the compiler harness so the assignments can refer to the
  // generated types (the CLI's own output intentionally stays unexported).
  const source = result.typed.replace(
    /interface (search_synthetic_http(?:Input|Output))/g,
    'export interface $1',
  );
  writeFileSync(file, `${source}
const input: scoutline_zai.search_synthetic_httpInput = {};
const output: scoutline_zai.search_synthetic_httpOutput = input;
void output;
`);
  const compiled = spawnSync(process.execPath, [
    join(root, 'node_modules/typescript/bin/tsc'), '--noEmit', '--strict', '--skipLibCheck', file,
  ], { encoding: 'utf8', cwd: result.home, env: { PATH: process.env.PATH, HOME: result.home, TMPDIR: result.home } });
  assert.equal(compiled.status, 0, `${compiled.stdout}${compiled.stderr}`);
});
