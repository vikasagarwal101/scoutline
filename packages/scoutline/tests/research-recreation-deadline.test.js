import { it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../dist/index.js';
import { createExaDescriptor } from '../dist/providers/exa/adapter.js';
import { createTavilyDescriptor } from '../dist/providers/tavily/adapter.js';
import { createInMemoryAsyncJobStateFile } from '../dist/lib/async-job-state.js';
import { hermeticMainDeps } from './helpers/hermetic-main.js';
const response = (body, status = 200) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) });
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
async function bounded(promise, label) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`Timed out waiting for ${label}`)), 5000); })]);
  } finally { clearTimeout(timer); }
}
for (const primary of ['exa', 'tavily']) {
  it(`${primary} late 404 preserves its job while fallback is active`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'research-deadline-'));
    const backing = createInMemoryAsyncJobStateFile(); let hash;
    const state = { ...backing, write: async (key, value) => { hash = key; return backing.write(key, value); } }; const ledger = [];
    const late = deferred(), fallbackStarted = deferred(), finishFallback = deferred(), primarySettled = deferred();
    const primaryFetch = async (_url, init) => {
      if (init?.method === 'POST') { ledger.push('primary-create'); return response(primary === 'exa' ? { id: 'old', status: 'queued' } : { request_id: 'old', status: 'pending' }, 201); }
      ledger.push('primary-poll'); await late.promise; ledger.push('primary-404'); return response({}, 404);
    };
    const fallback = primary === 'exa' ? 'tavily' : 'exa';
    const fallbackFetch = async (_url, init) => {
      if (init?.method === 'POST') { ledger.push('fallback-create'); fallbackStarted.resolve(); await finishFallback.promise; return response(fallback === 'exa' ? { id: 'fallback', status: 'queued' } : { request_id: 'fallback', status: 'pending' }, 201); }
      ledger.push('fallback-poll'); return response(fallback === 'exa' ? { status: 'completed', output: { text: 'ok' } } : { status: 'completed', content: 'ok', sources: [] });
    };
    const mk = (name, fetch, file, path) => (name === 'exa' ? createExaDescriptor : createTavilyDescriptor)({ transport: { fetch }, researchStateFile: file, researchStateDir: path });
    const original = mk(primary, primaryFetch, state, dir);
    const descriptor = {
      ...original,
      create(context) {
        const adapter = original.create(context);
        const operation = adapter.research.run;
        return { ...adapter, research: { ...adapter.research, run: {
          ...operation,
          async invoke(...args) {
            try { return await operation.invoke(...args); }
            finally { ledger.push('primary-settled'); primarySettled.resolve(); }
          },
        } } };
      },
    };
    const other = mk(fallback, fallbackFetch, createInMemoryAsyncJobStateFile(), join(dir, 'fallback'));
    const env = { EXA_API_KEY: 'fake-exa', TAVILY_API_KEY: 'fake-tavily' };
    const invocation = { stdoutIsTTY: false, stdinIsTTY: false, environmentOutputMode: 'data', readStdin: async () => '', writeStdout: () => {}, writeStderr: () => {}, runQuietly: op => op(), setExitCode: () => {} };
    try {
      const run = main(['--provider', primary, 'research', 'deadline test', '--timeout', '1'], hermeticMainDeps({ env, providerDescriptors: [descriptor, other], invocation }));
      await bounded(fallbackStarted.promise, 'fallback admission');
      const before = await state.read(hash);
      assert.equal(before?.requestId, 'old');
      late.resolve();
      await bounded(primarySettled.promise, 'primary operation settlement');
      assert.deepEqual(ledger, ['primary-create', 'primary-poll', 'fallback-create', 'primary-404', 'primary-settled']);
      assert.deepEqual(await state.read(hash), before);
      finishFallback.resolve(); assert.equal(await bounded(run, 'fallback completion'), 0); assert.equal(ledger.at(-1), 'fallback-poll');
    } finally { late.resolve(); finishFallback.resolve(); rmSync(dir, { recursive: true, force: true }); }
  });
}

for (const provider of ['exa', 'tavily']) {
  for (const repeated of provider === 'exa' ? [false, true] : [false]) {
    it(`${provider} ${repeated ? 'repeated 404 terminates' : 'one 404 recovers'} through dispatch`, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'research-control-'));
      const state = createInMemoryAsyncJobStateFile(); const ledger = []; let creates = 0, polls = 0;
      const fetch = async (_url, init) => {
        if (init?.method === 'POST') { ledger.push(`create-${++creates}`); return response(provider === 'exa' ? { id: `job-${creates}`, status: 'queued' } : { request_id: `job-${creates}`, status: 'pending' }, 201); }
        ledger.push(`poll-${++polls}`);
        if (polls === 1 || (repeated && polls === 2)) return response({}, 404);
        return response(provider === 'exa' ? { status: 'completed', output: { text: 'ok' } } : { status: 'completed', content: 'ok', sources: [] });
      };
      const descriptor = (provider === 'exa' ? createExaDescriptor : createTavilyDescriptor)({ transport: { fetch }, researchStateFile: state, researchStateDir: dir });
      const output = []; const invocation = { stdoutIsTTY: false, stdinIsTTY: false, environmentOutputMode: 'data', readStdin: async () => '', writeStdout: s => output.push(s), writeStderr: s => output.push(s), runQuietly: op => op(), setExitCode: () => {} };
      try {
        const status = await main(['--provider', provider, '--no-fallback', 'research', 'control'], hermeticMainDeps({ env: { EXA_API_KEY: 'fake-exa', TAVILY_API_KEY: 'fake-tavily' }, providerDescriptors: [descriptor], invocation }));
        assert.equal(status, repeated ? 1 : 0);
        assert.deepEqual(ledger, ['create-1', 'poll-1', 'create-2', 'poll-2']);
        if (repeated) assert.match(output.join(''), /API_ERROR|not found after recreation/i);
      } finally { rmSync(dir, { recursive: true, force: true }); }
    });
  }
}

it('Tavily abort while waiting for recreation lock retains the old job', async () => {
  const { withAsyncFileLock } = await import('../dist/lib/async-file-lock.js');
  const dir = mkdtempSync(join(tmpdir(), 'research-lock-'));
  const backing = createInMemoryAsyncJobStateFile(); let hash;
  const state = { ...backing, write: async (key, value) => { hash = key; return backing.write(key, value); } };
  const pollStarted = deferred(), releasePoll = deferred(), lockHeld = deferred(), releaseLock = deferred(), waiting = deferred();
  const ledger = [];
  const fetch = async (_url, init) => {
    if (init?.method === 'POST') { ledger.push('create'); return response({ request_id: 'old', status: 'pending' }, 201); }
    ledger.push('poll'); pollStarted.resolve(); await releasePoll.promise; ledger.push('404'); return response({}, 404);
  };
  const descriptor = createTavilyDescriptor({ transport: { fetch, setTimeout: (fn, ms) => { if (ledger.at(-1) === '404') waiting.resolve(); return setTimeout(fn, ms); } }, researchStateFile: state, researchStateDir: dir });
  const controller = new AbortController();
  try {
    const run = descriptor.create({ env: { TAVILY_API_KEY: 'fake-tavily' } }).research.run.invoke({ query: 'lock test' }, controller.signal);
    const rejected = assert.rejects(run, error => error.code === 'TIMEOUT_ERROR');
    await bounded(pollStarted.promise, 'poll admission');
    const before = await state.read(hash);
    const holder = withAsyncFileLock(dir, hash, async () => { lockHeld.resolve(); await releaseLock.promise; }, { timeoutMs: 5000, staleMs: 600000, timeoutLabel: 'test' });
    await bounded(lockHeld.promise, 'lock acquisition'); releasePoll.resolve(); await bounded(waiting.promise, 'lock contention');
    controller.abort(); releaseLock.resolve(); await bounded(holder, 'lock release');
    await bounded(rejected, 'aborted operation');
    assert.deepEqual(ledger, ['create', 'poll', '404']);
    assert.deepEqual(await state.read(hash), before);
  } finally { releasePoll.resolve(); releaseLock.resolve(); rmSync(dir, { recursive: true, force: true }); }
});
