import { it } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import fsPromises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { main } from '../dist/index.js';
import { createExaDescriptor } from '../dist/providers/exa/adapter.js';
import { createTavilyDescriptor } from '../dist/providers/tavily/adapter.js';
import { computeAsyncJobStateHash, createInMemoryAsyncJobStateFile, createProductionAsyncJobStateFile } from '../dist/lib/async-job-state.js';
import { withAsyncFileLock } from '../dist/lib/async-file-lock.js';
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

function createDeadlineExaDescriptor({ fetch, state, dir, settled }) {
  const exa = createExaDescriptor({ transport: { fetch }, researchStateFile: state, researchStateDir: dir });
  if (!settled) return exa;
  return {
    ...exa,
    create(context) {
      const adapter = exa.create(context);
      const operation = adapter.research.run;
      return { ...adapter, research: { ...adapter.research, run: {
        ...operation,
        async invoke(...args) {
          try {
            return await operation.invoke(...args);
          } catch (error) {
            settled.resolve(error);
            throw error;
          } finally {
            settled.resolve();
          }
        },
      } } };
    },
  };
}

function dispatchExaRecovery(descriptor, errors, timeout) {
  return main(
    ['--provider', 'exa', '--no-fallback', 'research', 'interrupted 404', '--timeout', String(timeout), '--no-cache', '--no-journal'],
    hermeticMainDeps({
      env: { EXA_API_KEY: 'fake-exa' },
      providerDescriptors: [descriptor],
      invocation: {
        stdoutIsTTY: false, stdinIsTTY: false, environmentOutputMode: 'data',
        readStdin: async () => '', writeStdout: () => {}, writeStderr: value => errors.push(value),
        runQuietly: op => op(), setExitCode: () => {},
      },
    }),
  );
}

for (const retainedId of ['old', 'successor']) {
  it(`Exa deadline during 404 recovery preserves ${retainedId}`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'exa-recovery-deadline-'));
    const backing = createProductionAsyncJobStateFile(dir);
    const recovering = deferred(), release = deferred(), settled = deferred();
    const ledger = [];
    let hash, saw404 = false;
    const holdRecovery = async () => {
      recovering.resolve();
      await release.promise;
    };
    const state = {
      ...backing,
      async write(key, value) {
        hash = key;
        return backing.write(key, value);
      },
      async read(key) {
        if (saw404) await holdRecovery();
        return backing.read(key);
      },
      async remove(key) {
        // Baseline reaches unlink directly after 404. A fixed adapter can
        // instead reach an ownership check before admitting recreation.
        if (saw404) await holdRecovery();
        return backing.remove(key);
      },
    };
    const fetch = async (_url, init) => {
      if (init.method === 'POST') {
        ledger.push('create');
        return response({ id: 'old', status: 'queued' }, 201);
      }
      ledger.push('404');
      if (retainedId === 'successor') {
        const old = await backing.read(hash);
        await backing.remove(hash);
        await backing.write(hash, { ...old, requestId: retainedId });
      }
      saw404 = true;
      return response({}, 404);
    };
    const errors = [];
    const descriptor = createDeadlineExaDescriptor({ fetch, state, dir, settled });
    const run = dispatchExaRecovery(descriptor, errors, 1);
    try {
      await bounded(recovering.promise, '404 recovery');
      const before = await backing.read(hash);
      assert.equal(before?.requestId, retainedId);
      assert.equal(await bounded(run, 'command deadline'), 1);
      assert.match(errors.join(''), /TIMEOUT_ERROR/);
      assert.deepEqual(await backing.read(hash), before);
      release.resolve();
      await bounded(settled.promise, 'adapter settlement after deadline');
      assert.deepEqual(ledger, ['create', '404']);
      assert.deepEqual(await backing.read(hash), before);
    } finally {
      release.resolve();
      try { await bounded(settled.promise, 'adapter cleanup'); }
      finally { rmSync(dir, { recursive: true, force: true }); }
    }
  });
}

for (const successorFinished of [false, true]) {
  it(`Exa preserves state after the successor is ${successorFinished ? 'completed' : 'published'} when a POST settles after timeout`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'exa-recovery-successor-'));
    const backing = createProductionAsyncJobStateFile(dir);
    let hash;
    const state = {
      ...backing,
      async write(key, value) {
        hash = key;
        return backing.write(key, value);
      },
    };
    const posted = deferred(), accept = deferred(), settled = deferred();
    const successorPolling = deferred(), finishSuccessor = deferred();
    const firstLedger = [], secondLedger = [], errors = [];
    const first = createDeadlineExaDescriptor({ state, dir, settled, async fetch(url, { method }) {
      if (method === 'GET') {
        firstLedger.push(`poll:${String(url).split('/').at(-1)}`);
        return response({}, 404);
      }
      firstLedger.push('create');
      if (firstLedger.length === 1) return response({ id: 'old', status: 'queued' }, 201);
      posted.resolve();
      await accept.promise;
      return response({ id: 'late', status: 'queued' }, 201);
    } });
    const second = createDeadlineExaDescriptor({ state, dir, async fetch(url, { method }) {
      if (method === 'POST') {
        secondLedger.push('create');
        return response({ id: 'successor', status: 'queued' }, 201);
      }
      const id = String(url).split('/').at(-1);
      secondLedger.push(`poll:${id}`);
      if (id === 'old') return response({}, 404);
      successorPolling.resolve();
      await finishSuccessor.promise;
      return response({ status: 'completed', output: { text: 'done' } });
    } });
    const firstRun = dispatchExaRecovery(first, errors, 1);
    let secondRun;
    try {
      await bounded(posted.promise, 'first recreation POST');
      assert.equal((await backing.read(hash))?.requestId, 'old');
      secondRun = dispatchExaRecovery(second, [], 10);
      await bounded(successorPolling.promise, 'independent successor publication');
      const successor = await backing.read(hash);
      assert.equal(successor?.requestId, 'successor');
      assert.equal(await bounded(firstRun, 'first command deadline'), 1);
      assert.match(errors.join(''), /TIMEOUT_ERROR/);
      assert.deepEqual(await backing.read(hash), successor);
      if (successorFinished) {
        finishSuccessor.resolve();
        assert.equal(await bounded(secondRun, 'second command completion'), 0);
        assert.equal(await backing.read(hash), null);
      }
      accept.resolve();
      await bounded(settled.promise, 'first adapter settlement after deadline');
      assert.deepEqual(firstLedger, ['create', 'poll:old', 'create']);
      assert.deepEqual(secondLedger, ['poll:old', 'create', 'poll:successor']);
      assert.deepEqual(await backing.read(hash), successorFinished ? null : successor);
      assert.equal(readdirSync(dir).some(name => /\.exa-(accepted|intent|retired)\./.test(name)), false);
      finishSuccessor.resolve();
      assert.equal(await bounded(secondRun, 'second command completion'), 0);
    } finally {
      accept.resolve();
      finishSuccessor.resolve();
      try {
        await bounded(settled.promise, 'first adapter cleanup');
        if (secondRun) await bounded(secondRun, 'second command cleanup');
      } finally { rmSync(dir, { recursive: true, force: true }); }
    }
  });
}

for (const outcome of ['completed', 'failed']) {
  it(`Exa returns ${outcome} while terminal cleanup's lock is held`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'exa-terminal-lock-'));
    const backing = createProductionAsyncJobStateFile(dir);
    const locked = deferred(), unlock = deferred(), settled = deferred();
    const errors = [];
    let hash, holder;
    const state = {
      ...backing,
      async write(key, value) {
        hash = key;
        return backing.write(key, value);
      },
    };
    const descriptor = createDeadlineExaDescriptor({ state, dir, settled, async fetch(_url, { method }) {
      if (method === 'POST') return response({ id: 'terminal', status: 'queued' }, 201);
      holder = withAsyncFileLock(dir, hash, async () => {
        locked.resolve();
        await unlock.promise;
      }, { timeoutMs: 5000, staleMs: 600000, timeoutLabel: 'terminal test' });
      await locked.promise;
      return response({ status: outcome, output: { text: 'done' } });
    } });
    const run = dispatchExaRecovery(descriptor, errors, 1);
    try {
      await bounded(locked.promise, 'terminal lock acquisition');
      assert.equal(await bounded(run, 'earned terminal outcome'), outcome === 'completed' ? 0 : 1);
      if (outcome === 'failed') assert.match(errors.join(''), /API_ERROR/);
      assert.equal((await backing.read(hash))?.requestId, 'terminal');
    } finally {
      unlock.resolve();
      try {
        await bounded(holder, 'terminal lock release');
        await bounded(settled.promise, 'terminal adapter cleanup');
      } finally { rmSync(dir, { recursive: true, force: true }); }
    }
  });
}

it('Exa retains the old ID when accepted replacement publication fails', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'exa-replacement-error-'));
  const backing = createProductionAsyncJobStateFile(dir);
  const ledger = [], errors = [];
  let hash, originalBytes;
  const failPublish = () => {
    throw Object.assign(new Error('publication denied'), { code: 'EACCES' });
  };
  const state = {
    ...backing,
    async write(key, value) {
      if (value.requestId === 'replacement') failPublish();
      hash = key;
      return backing.write(key, value);
    },
    replace(key, value) {
      // Fail staging after the production writer opens its sibling file.
      return backing.replace(key, { ...value, toJSON: failPublish });
    },
  };
  const descriptor = createDeadlineExaDescriptor({ state, dir, async fetch(_url, { method }) {
    if (method === 'GET') {
      originalBytes = readFileSync(join(dir, `${hash}.json`));
      ledger.push('404');
      return response({}, 404);
    }
    ledger.push('create');
    const id = ledger.length === 1 ? 'old' : 'replacement';
    return response({ id, status: 'queued' }, 201);
  } });
  try {
    assert.equal(await dispatchExaRecovery(descriptor, errors, 1), 1);
    assert.match(errors.join(''), /API_ERROR/);
    assert.deepEqual(ledger, ['create', '404', 'create']);
    assert.equal((await backing.read(hash))?.requestId, 'old');
    assert.deepEqual(readFileSync(join(dir, `${hash}.json`)), originalBytes);
    const names = readdirSync(dir);
    assert.equal(names.length, 2);
    const intent = names.find(name => name.startsWith(`${hash}.exa-intent.`));
    assert.ok(intent);
    assert.equal(JSON.parse(readFileSync(join(dir, intent, 'accepted.json'), 'utf8')).requestId, 'replacement');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it('Exa settles after deadline while the pre-admission 404 lock is still held', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'exa-admission-lock-'));
  const backing = createProductionAsyncJobStateFile(dir);
  const locked = deferred(), unlock = deferred(), settled = deferred();
  const ledger = [], errors = [];
  let hash, holder;
  const state = {
    ...backing,
    async write(key, value) {
      hash = key;
      return backing.write(key, value);
    },
  };
  const descriptor = createDeadlineExaDescriptor({ state, dir, settled, async fetch(_url, { method }) {
    if (method === 'POST') {
      ledger.push('create');
      return response({ id: 'old', status: 'queued' }, 201);
    }
    holder = withAsyncFileLock(dir, hash, async () => {
      locked.resolve();
      await unlock.promise;
    }, { timeoutMs: 5000, staleMs: 600000, timeoutLabel: 'admission test' });
    await locked.promise;
    ledger.push('404');
    return response({}, 404);
  } });
  const run = dispatchExaRecovery(descriptor, errors, 1);
  try {
    await bounded(locked.promise, 'pre-admission lock');
    assert.equal(await bounded(run, 'command deadline'), 1);
    assert.match(errors.join(''), /TIMEOUT_ERROR/);
    await bounded(settled.promise, 'adapter settlement while lock is held');
    assert.deepEqual(ledger, ['create', '404']);
    assert.equal((await backing.read(hash))?.requestId, 'old');
  } finally {
    unlock.resolve();
    try {
      await bounded(holder, 'pre-admission lock release');
      await bounded(settled.promise, 'adapter cleanup');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

it('Exa resumes an accepted replacement when the command times out waiting to publish', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'exa-recover-receipt-'));
  const backing = createProductionAsyncJobStateFile(dir, { atomicWrite: true, strictRead: true });
  const held = deferred(), release = deferred(), settled = deferred();
  const ledger = [];
  let hash, holder;
  const state = { ...backing, async write(key, value) {
    hash = key;
    return backing.write(key, value);
  } };
  const first = createDeadlineExaDescriptor({ state, dir, settled, async fetch(url, { method }) {
    if (method === 'GET') {
      ledger.push(`poll:${String(url).split('/').at(-1)}`);
      return response({}, 404);
    }
    if (ledger.length === 0) {
      ledger.push('create:old');
      return response({ id: 'old', status: 'queued' }, 201);
    }
    holder = withAsyncFileLock(dir, hash, async () => {
      held.resolve();
      await release.promise;
    }, { timeoutMs: 5000, staleMs: 600000, timeoutLabel: 'publication test' });
    await held.promise;
    ledger.push('create:accepted');
    return response({ id: 'accepted', status: 'queued' }, 201);
  } });
  const resumed = createDeadlineExaDescriptor({ state: createProductionAsyncJobStateFile(dir, { atomicWrite: true, strictRead: true }), dir, async fetch(url, { method }) {
    assert.equal(method, 'GET');
    ledger.push(`poll:${String(url).split('/').at(-1)}`);
    return response({ status: 'completed', output: { text: 'resumed' } });
  } });
  try {
    const errors = [];
    assert.equal(await dispatchExaRecovery(first, errors, 1), 1);
    assert.match(errors.join(''), /TIMEOUT_ERROR/);
    const cancellation = await bounded(settled.promise, 'publication wait cancellation while lock remains held');
    assert.equal(cancellation?.code, 'TIMEOUT_ERROR');
    assert.equal((await backing.read(hash))?.requestId, 'old');
    const intent = readdirSync(dir).find(name => name.startsWith(`${hash}.exa-intent.`));
    assert.ok(intent);
    const receiptPath = join(dir, intent, 'accepted.json');
    const winner = readFileSync(receiptPath);
    assert.equal(JSON.parse(winner).requestId, 'accepted');
    release.resolve();
    await holder;

    const blockedReap = join(dir, `${hash}.exa-accepted.${'0'.repeat(64)}.json`);
    mkdirSync(blockedReap);
    const restartErrors = [];
    assert.equal(await dispatchExaRecovery(resumed, restartErrors, 1), 1);
    assert.match(restartErrors.join(''), /API_ERROR/);
    assert.deepEqual(ledger, ['create:old', 'poll:old', 'create:accepted']);
    assert.deepEqual(readFileSync(receiptPath), winner);
    assert.equal((await backing.read(hash))?.requestId, 'old');

    rmSync(blockedReap, { recursive: true });

    const statePath = join(dir, `${hash}.json`);
    const oldBytes = readFileSync(statePath);
    const wrongIdentity = { ...JSON.parse(oldBytes), identityHash: 'other-request' };
    writeFileSync(statePath, JSON.stringify(wrongIdentity));
    assert.equal(await dispatchExaRecovery(resumed, [], 1), 1);
    assert.deepEqual(readFileSync(receiptPath), winner);
    assert.deepEqual(JSON.parse(readFileSync(statePath)), wrongIdentity);

    // A directory at the canonical file path causes a real read error.
    rmSync(statePath);
    mkdirSync(statePath);
    assert.equal(await dispatchExaRecovery(resumed, [], 1), 1);
    assert.deepEqual(readFileSync(receiptPath), winner);
    assert.deepEqual(ledger, ['create:old', 'poll:old', 'create:accepted']);
    rmSync(statePath, { recursive: true });
    writeFileSync(statePath, oldBytes);

    // Validate the current receipt before authorizing any reaping.
    writeFileSync(blockedReap, '{}');
    writeFileSync(receiptPath, '{invalid');
    assert.equal(await dispatchExaRecovery(resumed, [], 1), 1);
    assert.deepEqual(ledger, ['create:old', 'poll:old', 'create:accepted']);
    assert.equal(readFileSync(receiptPath, 'utf8'), '{invalid');
    assert.equal(readFileSync(blockedReap, 'utf8'), '{}');
    writeFileSync(receiptPath, winner);

    const unowned = [`other.exa-accepted.${'a'.repeat(64)}.json`, `${intent}.bak`];
    for (const file of unowned) writeFileSync(join(dir, file), 'keep');
    const fixture = fileURLToPath(new URL('./helpers/exa-receipt-restart.mjs', import.meta.url));
    const restart = await promisify(execFile)(process.execPath, [fixture, dir], { timeout: 10000 });
    const output = JSON.parse(restart.stdout);
    assert.equal(output.status, 0, output.errors.join(''));
    assert.deepEqual(output.ledger, ['GET:accepted']);
    assert.deepEqual(readdirSync(dir).sort(), unowned.sort());

    // Exa leaves a malformed canonical record in place even without a receipt.
    writeFileSync(statePath, '{invalid');
    assert.equal(await dispatchExaRecovery(resumed, [], 1), 1);
    assert.equal(readFileSync(statePath, 'utf8'), '{invalid');
    assert.deepEqual(ledger, ['create:old', 'poll:old', 'create:accepted']);
  } finally {
    release.resolve();
    await holder;
    rmSync(dir, { recursive: true, force: true });
  }
});

for (const competingId of [undefined, 'published-first']) {
  it(`Exa fresh publication ${competingId ? 'adopts the exclusive winner' : 'saves the accepted ID'} with the lock held`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'exa-fresh-publication-'));
    const backing = createProductionAsyncJobStateFile(dir, { atomicWrite: true, strictRead: true });
    const locked = deferred(), release = deferred();
    const ledger = [];
    let hash, holder;
    const state = { ...backing, async read(key) {
      hash = key;
      return backing.read(key);
    } };
    const descriptor = createDeadlineExaDescriptor({ state, dir, async fetch(url, { method }) {
      if (method === 'GET') {
        ledger.push(`poll:${String(url).split('/').at(-1)}`);
        return response({ status: 'completed', output: { text: 'done' } });
      }
      ledger.push('create');
      holder = withAsyncFileLock(dir, hash, async () => {
        locked.resolve();
        await release.promise;
      }, { timeoutMs: 5000, staleMs: 600000, timeoutLabel: 'fresh publication test' });
      await locked.promise;
      if (competingId) {
        // Model the other fresh POST winning its exclusive publication.
        await backing.write(hash, {
          requestId: competingId, identityHash: hash, status: 'pending', createdAt: new Date().toISOString(),
        });
      }
      return response({ id: 'fresh', status: 'queued' }, 201);
    } });
    try {
      assert.equal(await dispatchExaRecovery(descriptor, [], 1), 0);
      const winner = competingId ?? 'fresh';
      assert.deepEqual(ledger, ['create', `poll:${winner}`]);
      assert.equal((await backing.read(hash))?.requestId, winner);
    } finally {
      release.resolve();
      await holder;
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

for (const afterScan of [false, true]) {
  it(`Exa retains a staged replacement when it arrives ${afterScan ? 'after the terminal scan' : 'before the terminal scan'}`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'exa-terminal-predecessor-'));
    const backing = createProductionAsyncJobStateFile(dir, { atomicWrite: true, strictRead: true });
    const oldPolling = deferred(), oldTerminal = deferred(), owned = deferred(), finishCleanup = deferred();
    const replacePosted = deferred(), acceptReplacement = deferred(), settled = deferred();
    const replacementPolling = deferred(), finishPolling = deferred();
    const ledger = [], errors = [];
    let terminal = false;
    const rmdir = fsPromises.rmdir;
    if (afterScan) {
      fsPromises.rmdir = async (file, ...args) => {
        if (String(file).includes('.exa-intent.')) {
          owned.resolve();
          await finishCleanup.promise;
        }
        return rmdir(file, ...args);
      };
      syncBuiltinESMExports();
    }
    const terminalState = {
      ...backing,
      async read(key) {
        const current = await backing.read(key);
        if (!afterScan && terminal && current?.requestId === 'old') {
          owned.resolve();
          await finishCleanup.promise;
        }
        return current;
      },
    };
    const predecessor = createDeadlineExaDescriptor({ state: terminalState, dir, async fetch(url, { method }) {
      if (method === 'POST') {
        ledger.push('POST old');
        return response({ id: 'old', status: 'queued' }, 201);
      }
      ledger.push(`first GET ${String(url).split('/').at(-1)}`);
      oldPolling.resolve();
      await oldTerminal.promise;
      terminal = true;
      return response({ status: 'completed', output: { text: 'old done' } });
    } });
    const recovery = createDeadlineExaDescriptor({ state: backing, dir, settled, async fetch(url, { method }) {
      if (method === 'POST') {
        ledger.push('POST accepted');
        replacePosted.resolve();
        await acceptReplacement.promise;
        return response({ id: 'accepted', status: 'queued' }, 201);
      }
      const id = String(url).split('/').at(-1);
      ledger.push(`second GET ${id}`);
      if (id === 'old') return response({}, 404);
      replacementPolling.resolve();
      await finishPolling.promise;
      return response({ status: 'running' });
    } });
    const oldRun = dispatchExaRecovery(predecessor, [], 10);
    let recoveryRun;
    try {
      await bounded(oldPolling.promise, 'old poll');
      recoveryRun = dispatchExaRecovery(recovery, errors, 1);
      await bounded(replacePosted.promise, 'replacement POST');
      oldTerminal.resolve();
      await bounded(owned.promise, 'terminal ownership lock');
      acceptReplacement.resolve();
      for (let attempt = 0; ; attempt++) {
        const staged = readdirSync(dir, { recursive: true }).some(name =>
          (name.includes('exa-accepted') && name.endsWith('.json')) ||
          name.split(/[\\/]/).at(-1) === 'accepted.json');
        if (staged) break;
        assert.ok(attempt < 100, 'the accepted receipt was staged under terminal contention');
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      finishCleanup.resolve();
      assert.equal(await bounded(oldRun, 'terminal predecessor result'), 0);
      await bounded(replacementPolling.promise, 'accepted poll');
      assert.equal(await bounded(recoveryRun, 'replacement deadline'), 1);
      assert.match(errors.join(''), /TIMEOUT_ERROR/);
      finishPolling.resolve();
      await bounded(settled.promise, 'recovery settlement');

      const fixture = fileURLToPath(new URL('./helpers/exa-receipt-restart.mjs', import.meta.url));
      const restart = await promisify(execFile)(process.execPath, [fixture, dir], { timeout: 10000 });
      const output = JSON.parse(restart.stdout);
      assert.deepEqual(ledger, ['POST old', 'first GET old', 'second GET old', 'POST accepted', 'second GET accepted']);
      assert.deepEqual(output.ledger, ['GET:accepted']);
      assert.equal(output.status, 0, output.errors.join(''));
    } finally {
      oldTerminal.resolve();
      finishCleanup.resolve();
      acceptReplacement.resolve();
      finishPolling.resolve();
      try {
        await bounded(oldRun, 'terminal cleanup settlement');
        if (recoveryRun) await bounded(settled.promise, 'recovery cleanup');
      } finally {
        if (afterScan) {
          fsPromises.rmdir = rmdir;
          syncBuiltinESMExports();
        }
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });
}

it('Exa resumes a legacy flat receipt in a fresh process', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'exa-legacy-receipt-'));
  const backing = createProductionAsyncJobStateFile(dir);
  const descriptor = createDeadlineExaDescriptor({ state: backing, dir });
  const run = descriptor.create({ env: { EXA_API_KEY: 'fake-exa' } }).research.run;
  const identity = run.cacheIdentity({ query: 'interrupted 404' });
  const hash = computeAsyncJobStateHash({
    provider: identity.provider,
    capability: identity.capability,
    credentialFingerprint: identity.credentialFingerprint,
    request: identity.request,
  });
  const old = { identityHash: hash, requestId: 'old', createdAt: new Date().toISOString(), status: 'pending' };
  const generation = createHash('sha256').update(JSON.stringify([old.requestId, old.createdAt])).digest('hex');
  try {
    await backing.write(hash, old);
    await backing.write(`${hash}.exa-accepted.${generation}`, { ...old, requestId: 'accepted' });
    const fixture = fileURLToPath(new URL('./helpers/exa-receipt-restart.mjs', import.meta.url));
    const restart = await promisify(execFile)(process.execPath, [fixture, dir], { timeout: 10000 });
    const output = JSON.parse(restart.stdout);
    assert.equal(output.status, 0, output.errors.join(''));
    assert.deepEqual(output.ledger, ['GET:accepted']);
    assert.deepEqual(readdirSync(dir), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
