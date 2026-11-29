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
        const status = await bounded(main(['--provider', provider, '--no-fallback', 'research', 'control'], hermeticMainDeps({ env: { EXA_API_KEY: 'fake-exa', TAVILY_API_KEY: 'fake-tavily' }, providerDescriptors: [descriptor], invocation })), 'dispatch control');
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

for (const scenario of ['restore', 'absent', 'newer', 'write-error', 'remove-error']) {
  it(`Tavily abort during removal: ${scenario}`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'research-remove-'));
    const backing = createInMemoryAsyncJobStateFile();
    const removing = deferred(), release = deferred();
    const controller = new AbortController();
    let hash, reads = 0, original;
    const writes = [];
    const state = {
      ...backing,
      async read(key) {
        reads++;
        if (reads === 3 && scenario === 'absent') { await backing.remove(key); return null; }
        return backing.read(key);
      },
      async write(key, value) {
        hash = key; writes.push(value.requestId);
        if (writes.length > 1 && scenario === 'write-error') throw Object.assign(new Error('restore denied'), { code: 'EACCES' });
        return backing.write(key, value);
      },
      async remove(key) {
        original = await backing.read(key);
        removing.resolve(); await release.promise;
        if (scenario === 'remove-error') throw Object.assign(new Error('remove denied'), { code: 'EACCES' });
        await backing.remove(key);
        if (scenario === 'newer') await backing.write(key, { ...original, requestId: 'newer' });
      },
    };
    const ledger = [];
    const fetch = async (_url, init) => {
      if (init?.method === 'POST') { ledger.push('create'); return response({ request_id: 'old', status: 'pending' }, 201); }
      ledger.push('404'); return response({}, 404);
    };
    const descriptor = createTavilyDescriptor({ transport: { fetch }, researchStateFile: state, researchStateDir: dir });
    try {
      const run = descriptor.create({ env: { TAVILY_API_KEY: 'fake-tavily' } }).research.run.invoke({ query: 'removal test' }, controller.signal);
      const rejected = assert.rejects(run, error => (scenario === 'write-error' || scenario === 'remove-error') ? error.code === 'API_ERROR' : error.code === 'TIMEOUT_ERROR');
      await bounded(removing.promise, 'state removal'); controller.abort(); release.resolve();
      await bounded(rejected, 'removal abort');
      assert.deepEqual(ledger, ['create', '404']);
      const retained = await backing.read(hash);
      if (scenario === 'restore' || scenario === 'remove-error') assert.deepEqual(retained, original);
      if (scenario === 'absent' || scenario === 'write-error') assert.equal(retained, null);
      if (scenario === 'newer') assert.equal(retained?.requestId, 'newer');
      assert.equal(writes.length, (scenario === 'absent' || scenario === 'remove-error') ? 1 : 2);
    } finally { release.resolve(); rmSync(dir, { recursive: true, force: true }); }
  });
}

it('Exa repeated 404 leaves a concurrent replacement untouched', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'exa-terminal-'));
  const backing = createInMemoryAsyncJobStateFile(); let hash, creates = 0, polls = 0;
  const state = { ...backing, async write(key, value) { hash = key; return backing.write(key, value); } };
  const fetch = async (_url, init) => {
    if (init?.method === 'POST') return response({ id: `job-${++creates}`, status: 'queued' }, 201);
    if (++polls === 2) {
      const current = await backing.read(hash);
      await backing.remove(hash);
      await backing.write(hash, { ...current, requestId: 'newer' });
    }
    return response({}, 404);
  };
  const descriptor = createExaDescriptor({ transport: { fetch }, researchStateFile: state, researchStateDir: dir });
  try {
    const run = descriptor.create({ env: { EXA_API_KEY: 'fake-exa' } }).research.run.invoke({ query: 'terminal ownership' });
    await bounded(assert.rejects(run, error => error.code === 'API_ERROR'), 'terminal 404');
    assert.equal(creates, 2); assert.equal(polls, 2);
    assert.equal((await backing.read(hash))?.requestId, 'newer');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it('Tavily repeated 404 restores the retained job if cleanup crosses abort', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tavily-terminal-'));
  const backing = createInMemoryAsyncJobStateFile(); const removing = deferred(), release = deferred();
  let hash, removes = 0, creates = 0, before;
  const state = {
    ...backing,
    async write(key, value) { hash = key; return backing.write(key, value); },
    async remove(key) {
      if (++removes === 2) { before = await backing.read(key); removing.resolve(); await release.promise; }
      await backing.remove(key);
    },
  };
  const fetch = async (_url, init) => init?.method === 'POST'
    ? response({ request_id: `job-${++creates}`, status: 'pending' }, 201) : response({}, 404);
  const descriptor = createTavilyDescriptor({ transport: { fetch }, researchStateFile: state, researchStateDir: dir });
  const controller = new AbortController();
  try {
    const run = descriptor.create({ env: { TAVILY_API_KEY: 'fake-tavily' } }).research.run.invoke({ query: 'terminal abort' }, controller.signal);
    const rejected = assert.rejects(run, error => error.code === 'TIMEOUT_ERROR');
    await bounded(removing.promise, 'terminal cleanup'); controller.abort(); release.resolve();
    await bounded(rejected, 'terminal abort');
    assert.equal(creates, 2); assert.deepEqual(await backing.read(hash), before);
  } finally { release.resolve(); rmSync(dir, { recursive: true, force: true }); }
});
