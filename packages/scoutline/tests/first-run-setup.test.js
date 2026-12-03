import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const bin = fileURLToPath(new URL('../bin/scoutline.js', import.meta.url));
const contract = JSON.stringify({schemaVersion:1, question:'What version?', scope:{entity:'Example'}, requirements:{version:{question:'Which version?',schema:{type:'string'}}}});
function run(args, extra = {}) {
  const root = mkdtempSync(join(tmpdir(), 'scoutline-first-run-'));
  try {
    for (const dir of ['home','tmp','cache']) mkdirSync(join(root, dir));
    const preload = join(root, 'block-network.cjs');
    const attempts = join(root, 'network-attempts');
    writeFileSync(preload, `const fs=require('node:fs'); const net=require('node:net'); const hit=()=>{fs.appendFileSync(${JSON.stringify(attempts)},'attempt'); throw Error('network blocked');}; global.fetch=hit; net.Socket.prototype.connect=hit;`);
    const result = spawnSync(process.execPath, [bin, ...args], { encoding:'utf8', env:{ PATH:process.env.PATH, HOME:join(root,'home'), TMPDIR:join(root,'tmp'), SCOUTLINE_CACHE_DIR:join(root,'cache'), NODE_OPTIONS:`--require=${preload}`, NO_COLOR:'1', ...extra } });
    assert.equal(existsSync(attempts), false, 'no network dispatch');
    return result;
  } finally { rmSync(root,{recursive:true,force:true}); }
}
for (const args of [['search','test'], ['investigate','test'], ['investigate','--requirements-json',contract]]) {
  test(`first-run setup: ${args[0]} ${args[1]}`, () => {
    const result=run(args);
    assert.equal(result.status,3, result.stderr);
    const lines=result.stderr.trim().split('\n');
    assert.equal(lines.length,1, result.stderr);
    const error=JSON.parse(lines[0]);
    assert.equal(error.code,'CONFIGURATION_ERROR');
    assert.match(error.error,/scoutline init/);
    assert.match(error.error,/Z_AI_API_KEY/);
    assert.doesNotMatch(result.stderr,/no-fallback|skipping/);
  });
}
test('doctor preserves matrix and adds one setup hint',()=>{
  const result=run(['doctor','--no-tools']);
  assert.equal(result.status,1);
  assert.ok(JSON.parse(result.stdout).capabilityMatrix.length > 0);
  assert.equal(result.stderr.trim().split('\n').length,1);
  assert.match(result.stderr,/scoutline init/);
});
test('explicit provider, invalid input and help retain their behavior',()=>{
  for (const env of [{}, {SCOUTLINE_PROVIDER:'tavily'}]) {
    const result=run(['search','test',...(env.SCOUTLINE_PROVIDER ? [] : ['--provider','tavily']), '--no-fallback'],env);
    assert.equal(result.status,3);
    assert.match(result.stderr,/TAVILY_API_KEY/);
    assert.doesNotMatch(result.stderr,/scoutline init/);
  }
  for(const args of [['search','test','--count','nope'],['investigate','--requirements-json','{bad'],['investigate','--requirements-json',contract,'--depth','2']]) {
    const result=run(args); assert.equal(result.status,1); assert.equal(JSON.parse(result.stderr).code,'VALIDATION_ERROR');
  }
  assert.equal(run(['search','--help']).status,0);
  assert.equal(run(['investigate','--help']).status,0);
});

test('configured but incapable supplier does not trigger first-run setup', async () => {
  const { main } = await import('../dist/index.js');
  const { hermeticMainDeps } = await import('./helpers/hermetic-main.js');
  const stderr = [];
  const descriptor = { id: 'zai', isConfigured: () => true, capabilities: () => new Set(), create: () => { throw Error('must not create'); } };
  const deps = hermeticMainDeps({ env: {}, providerDescriptors: [descriptor], invocation: { stdoutIsTTY: false, stdinIsTTY: false, environmentOutputMode: 'data', writeStdout: () => {}, writeStderr: s => stderr.push(s), runQuietly: fn => fn(), setExitCode: () => {} } });
  assert.equal(await main(['search', 'test', '--no-fallback'], deps), 1);
  assert.equal(JSON.parse(stderr.join('')).code, 'UNSUPPORTED_CAPABILITY');
  assert.doesNotMatch(stderr.join(''), /scoutline init/);
});
