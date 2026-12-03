import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { main } from '../dist/index.js';
import { createExaDescriptor } from '../dist/providers/exa/adapter.js';
import { createTavilyDescriptor } from '../dist/providers/tavily/adapter.js';
import { computeAsyncJobStateHash, createProductionAsyncJobStateFile } from '../dist/lib/async-job-state.js';
import { withAsyncFileLock } from '../dist/lib/async-file-lock.js';
import { hermeticMainDeps } from './helpers/hermetic-main.js';

const query = 'synthetic Tavily research';
const env = { TAVILY_API_KEY: 'fake-tavily', EXA_API_KEY: 'fake-exa' };
const response = (body, status = 200) => ({
  ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body),
});
const completed = content => response({ status: 'completed', content, sources: [] });
const missing = () => response({}, 404);

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'tavily-resume-lock-'));
  const state = createProductionAsyncJobStateFile(dir);
  const identity = createTavilyDescriptor().create({ env }).research.run.cacheIdentity({ query });
  const hash = computeAsyncJobStateHash(identity);
  const ledger = [];
  const gates = [];
  const runs = [];

  function gate() {
    const gate = Promise.withResolvers();
    gates.push(gate);
    return gate;
  }

  t.after(async () => {
    for (const gate of gates) gate.resolve();
    try {
      await Promise.all(runs);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  function tavily(actor, replies, { timer, beforeReadReturns } = {}) {
    const settled = gate();
    const descriptor = createTavilyDescriptor({
      researchStateFile: beforeReadReturns === undefined ? state : {
        ...state,
        async read(key) {
          const saved = await state.read(key);
          await beforeReadReturns();
          return saved;
        },
      },
      researchStateDir: dir,
      transport: {
        setTimeout: timer,
        async fetch(url, { method }) {
          const path = new URL(url);
          assert.equal(path.origin, 'https://api.tavily.com');
          const id = method === 'GET' ? path.pathname.split('/').at(-1) : undefined;
          const reply = replies.shift();
          ledger.push([actor, method, id ?? reply?.id]);
          assert.ok(reply, `Unexpected Tavily request: ${JSON.stringify(ledger.at(-1))}`);
          assert.equal(method, reply.method);
          assert.equal(path.pathname, method === 'GET' ? `/research/${reply.id}` : '/research');
          await reply.beforeResponse?.();
          return method === 'POST'
            ? response({ request_id: reply.id, status: 'pending' }, 201)
            : reply.response;
        },
      },
    });
    return {
      ...descriptor,
      settled: settled.promise,
      create(context) {
        const adapter = descriptor.create(context);
        const run = adapter.research.run;
        return { ...adapter, research: { ...adapter.research, run: {
          ...run,
          async invoke(...args) {
            runs.push(settled.promise);
            try {
              return await run.invoke(...args);
            } finally {
              settled.resolve();
            }
          },
        } } };
      },
    };
  }

  function dispatch(primary, { seconds = 10, fallback } = {}) {
    const stdout = [], stderr = [];
    const result = main(
      ['--provider', 'tavily', ...(fallback ? [] : ['--no-fallback']),
        'research', query, '--timeout', String(seconds), '--no-cache', '--no-journal'],
      hermeticMainDeps({
        env: { ...env },
        providerDescriptors: fallback ? [primary, fallback] : [primary],
        invocation: {
          stdoutIsTTY: false, stdinIsTTY: false, environmentOutputMode: 'data',
          readStdin: async () => '', writeStdout: value => stdout.push(value),
          writeStderr: value => stderr.push(value),
          runQuietly: op => op(), setExitCode: () => {},
        },
      }),
    ).then(code => ({ code, stdout: stdout.join(''), stderr: stderr.join('') }));
    runs.push(result);
    return result;
  }

  function holdLock(publishId) {
    const held = gate(), release = gate();
    const done = withAsyncFileLock(dir, hash, async () => {
      held.resolve();
      await release.promise;
      if (publishId !== undefined) {
        await state.write(hash, {
          identityHash: hash, requestId: publishId, status: 'pending', createdAt: new Date().toISOString(),
        });
      }
    }, { timeoutMs: 5000, staleMs: 600000, timeoutLabel: 'synthetic holder' });
    runs.push(done);
    return { held: held.promise, release: release.resolve, done };
  }

  return { dir, hash, gate, ledger, tavily, dispatch, holdLock, read: () => state.read(hash) };
}

const post = (id, beforeResponse) => ({ method: 'POST', id, beforeResponse });
const get = (id, response, beforeResponse) => ({ method: 'GET', id, response, beforeResponse });

function assertTerminal(result, outcome, content) {
  if (outcome === 'completed') {
    assert.equal(result.code, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).sections[0].body, content);
  } else {
    assert.equal(result.code, 1);
    const failure = JSON.parse(result.stderr.trim().split('\n').at(-1));
    assert.equal(failure.code, 'API_ERROR', result.stderr);
    assert.equal(failure.statusCode, 500, result.stderr);
    assert.equal(result.stdout, '');
  }
}

for (const outcome of ['completed', 'failed']) {
  const terminal = outcome === 'completed' ? completed('earned report') : response({ status: 'failed' });

  test(`Tavily delivers ${outcome} while a replacement POST holds the resume lock`, { timeout: 15000 }, async t => {
    const f = await fixture(t);
    const oldPolling = f.gate(), return404 = f.gate();
    const replacementPosted = f.gate(), acceptReplacement = f.gate();
    const replacementPolling = f.gate(), finishReplacement = f.gate();
    const recovery = f.dispatch(f.tavily('recovery', [
      post('old'),
      get('old', missing(), async () => { oldPolling.resolve(); await return404.promise; }),
      post('successor', async () => { replacementPosted.resolve(); await acceptReplacement.promise; }),
      get('successor', completed('replacement'), async () => {
        replacementPolling.resolve();
        await finishReplacement.promise;
      }),
    ]));
    await oldPolling.promise;
    assert.equal((await f.read())?.requestId, 'old');

    const earned = f.dispatch(f.tavily('terminal', [
      get('old', terminal, async () => { return404.resolve(); await replacementPosted.promise; }),
    ]), { seconds: 2 });
    const result = await earned;
    assertTerminal(result, outcome, 'earned report');
    assert.deepEqual(f.ledger, [
      ['recovery', 'POST', 'old'], ['recovery', 'GET', 'old'],
      ['terminal', 'GET', 'old'], ['recovery', 'POST', 'successor'],
    ]);
    acceptReplacement.resolve();
    await replacementPolling.promise;
    assert.equal((await f.read())?.requestId, 'successor');
    const resumed = await f.dispatch(f.tavily('resume', [get('successor', completed('resumed'))]));
    assertTerminal(resumed, 'completed', 'resumed');
    assert.deepEqual(f.ledger.slice(4), [
      ['recovery', 'GET', 'successor'], ['resume', 'GET', 'successor'],
    ]);
    assert.equal(await f.read(), null);
    finishReplacement.resolve();
    assertTerminal(await recovery, 'completed', 'replacement');
  });

  test(`Tavily ${outcome} removes its own resume ID when unheld`, { timeout: 15000 }, async t => {
    const f = await fixture(t);
    const result = await f.dispatch(f.tavily('terminal', [
      post('old'),
      get('old', terminal, async () => assert.equal((await f.read())?.requestId, 'old')),
    ]));
    assertTerminal(result, outcome, 'earned report');
    assert.deepEqual(f.ledger, [['terminal', 'POST', 'old'], ['terminal', 'GET', 'old']]);
    assert.equal(await f.read(), null);
  });
}

test('Tavily terminal cleanup reclaims a stale owner without waiting', { timeout: 15000 }, async t => {
  const f = await fixture(t);
  const lock = join(f.dir, `${f.hash}.lock`);
  const marker = join(lock, 'owner-00000000-0000-4000-8000-000000000001');
  const waits = [];
  const result = await f.dispatch(f.tavily('terminal', [
    post('old'),
    get('old', completed('earned report'), async () => {
      assert.equal((await f.read())?.requestId, 'old');
      await mkdir(lock);
      await writeFile(marker, '');
      const expired = new Date(Date.now() - 11 * 60 * 1000);
      await utimes(marker, expired, expired);
    }),
  ], { timer(fn, ms) {
    if (ms <= 500) waits.push(ms);
    return setTimeout(fn, ms);
  } }));
  assertTerminal(result, 'completed', 'earned report');
  assert.deepEqual(f.ledger, [['terminal', 'POST', 'old'], ['terminal', 'GET', 'old']]);
  assert.equal(await f.read(), null);
  assert.deepEqual(waits, []);
});

for (const mode of ['expired', 'create', 'adopt']) {
  const releaseAfterExpiry = mode === 'expired';
  test(`Tavily initial lock admission: ${mode}`, { timeout: 15000 }, async t => {
    const f = await fixture(t);
    const holder = f.holdLock(mode === 'adopt' ? 'initial' : undefined);
    const waiting = f.gate(), fallbackPosted = f.gate(), acceptFallback = f.gate();
    await holder.held;
    assert.equal(await f.read(), null);
    const primary = f.tavily('primary', [
      ...(mode === 'adopt' ? [] : [post('initial')]),
      get('initial', completed('primary'), async () => assert.equal((await f.read())?.requestId, 'initial')),
    ], { timer(fn, ms) {
      if (ms <= 500) waiting.resolve();
      return setTimeout(fn, ms);
    } });
    const fallback = createExaDescriptor({
      researchStateFile: createProductionAsyncJobStateFile(join(f.dir, 'exa')),
      researchStateDir: join(f.dir, 'exa'),
      transport: { async fetch(url, { method }) {
        assert.equal(new URL(url).origin, 'https://api.exa.ai');
        f.ledger.push(['fallback', method, 'fallback-id']);
        if (method === 'POST') {
          fallbackPosted.resolve();
          await acceptFallback.promise;
          return response({ id: 'fallback-id', status: 'queued' }, 201);
        }
        assert.equal(new URL(url).pathname.split('/').at(-1), 'fallback-id');
        return response({ status: 'completed', output: { text: 'fallback report' } });
      } },
    });
    const run = f.dispatch(primary, { seconds: releaseAfterExpiry ? 1 : 10, fallback });
    await waiting.promise;
    if (releaseAfterExpiry) await fallbackPosted.promise;
    holder.release();
    await holder.done;
    await primary.settled;
    acceptFallback.resolve();
    assertTerminal(await run, 'completed', releaseAfterExpiry ? 'fallback report' : 'primary');
    assert.deepEqual({ ledger: f.ledger, state: (await f.read())?.requestId }, {
      ledger: releaseAfterExpiry
        ? [['fallback', 'POST', 'fallback-id'], ['fallback', 'GET', 'fallback-id']]
        : [...(mode === 'adopt' ? [] : [['primary', 'POST', 'initial']]), ['primary', 'GET', 'initial']],
      state: undefined,
    });
  });
}

for (const savedId of ['existing', null]) {
  test(`Tavily expiry during ${savedId ? 'resume read' : 'locked initial re-read'}`, { timeout: 15000 }, async t => {
    const f = await fixture(t);
    if (savedId !== null) {
      const holder = f.holdLock(savedId);
      await holder.held;
      holder.release();
      await holder.done;
    }
    const saved = await f.read();
    assert.equal(saved?.requestId ?? null, savedId);
    const reading = f.gate(), returnRead = f.gate();
    const delayedRead = savedId === null ? 2 : 1;
    let reads = 0;
    const primary = f.tavily('primary', [savedId === null
      ? post('expired')
      : get(savedId, completed('expired'))], {
      async beforeReadReturns() {
        if (++reads === delayedRead) {
          reading.resolve();
          await returnRead.promise;
        }
      },
    });
    const lock = join(f.dir, `${f.hash}.lock`);
    const run = f.dispatch(primary, { seconds: 1 });
    await reading.promise;
    if (savedId === null) assert.ok((await stat(lock)).isDirectory());
    const result = await run;
    assert.equal(result.code, 1);
    assert.equal(JSON.parse(result.stderr.trim().split('\n').at(-1)).code, 'TIMEOUT_ERROR');
    assert.equal(result.stdout, '');

    returnRead.resolve();
    await primary.settled;
    assert.deepEqual(f.ledger, []);
    assert.deepEqual(await f.read(), saved);
    await assert.rejects(stat(lock), { code: 'ENOENT' });
  });
}

test('Tavily preserves an initial POST admitted before expiry', { timeout: 15000 }, async t => {
  const f = await fixture(t);
  const posted = f.gate(), accept = f.gate();
  const primary = f.tavily('primary', [
    post('admitted', async () => { posted.resolve(); await accept.promise; }),
  ]);
  const run = f.dispatch(primary, { seconds: 1 });
  await posted.promise;
  const result = await run;
  assert.equal(result.code, 1);
  assert.match(result.stderr, /TIMEOUT_ERROR/);
  assert.equal(await f.read(), null);
  accept.resolve();
  await primary.settled;
  assert.equal((await f.read())?.requestId, 'admitted');
  const resumed = await f.dispatch(f.tavily('resume', [get('admitted', completed('resumed'))]));
  assertTerminal(resumed, 'completed', 'resumed');
  assert.deepEqual(f.ledger, [['primary', 'POST', 'admitted'], ['resume', 'GET', 'admitted']]);
  assert.equal(await f.read(), null);
});

for (const outcome of ['adopted-completed', 'recreated-completed', 'recreated-missing']) {
  test(`Tavily successor adoption: ${outcome}`, { timeout: 15000 }, async t => {
    const f = await fixture(t);
    const oldPolling = f.gate(), return404 = f.gate();
    const replacementPolling = f.gate(), finishReplacement = f.gate();
    const recovery = f.dispatch(f.tavily('recovery', [
      post('old'),
      get('old', missing(), async () => { oldPolling.resolve(); await return404.promise; }),
      post('successor'),
      get('successor', completed('replacement'), async () => {
        replacementPolling.resolve();
        await finishReplacement.promise;
      }),
    ]));
    await oldPolling.promise;
    const adopterReplies = [
      get('old', missing(), async () => {
        assert.equal((await f.read())?.requestId, 'old');
        return404.resolve();
        await replacementPolling.promise;
      }),
      get('successor', outcome === 'adopted-completed' ? completed('adopted') : missing(),
        async () => assert.equal((await f.read())?.requestId, 'successor')),
    ];
    if (outcome !== 'adopted-completed') {
      adopterReplies.push(post('own'), get('own', outcome === 'recreated-missing' ? missing() : completed('own'),
        async () => assert.equal((await f.read())?.requestId, 'own')));
    }
    const result = await f.dispatch(f.tavily('adopter', adopterReplies));
    const expected = [
      ['recovery', 'POST', 'old'], ['recovery', 'GET', 'old'], ['adopter', 'GET', 'old'],
      ['recovery', 'POST', 'successor'], ['recovery', 'GET', 'successor'], ['adopter', 'GET', 'successor'],
    ];
    if (outcome !== 'adopted-completed') expected.push(['adopter', 'POST', 'own'], ['adopter', 'GET', 'own']);
    assert.deepEqual(f.ledger, expected, result.stderr);
    assertTerminal(result, outcome === 'recreated-missing' ? 'failed' : 'completed',
      outcome === 'adopted-completed' ? 'adopted' : 'own');
    assert.equal(await f.read(), null);
    finishReplacement.resolve();
    assertTerminal(await recovery, 'completed', 'replacement');
  });
}
