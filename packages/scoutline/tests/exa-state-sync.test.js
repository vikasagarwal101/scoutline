import assert from 'node:assert/strict';
import fsPromises, { mkdir, mkdtemp, open, readFile, readdir, rm, stat } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import { main } from '../dist/index.js';
import { createExaDescriptor } from '../dist/providers/exa/adapter.js';
import { createTavilyDescriptor } from '../dist/providers/tavily/adapter.js';
import { createInMemoryAsyncJobStateFile, createProductionAsyncJobStateFile } from '../dist/lib/async-job-state.js';
import { hermeticMainDeps } from './helpers/hermetic-main.js';

function response(body, status = 200) {
  return { ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) };
}

for (const mode of ['fresh', 'recovery', 'batch', 'direct']) {
  const recovering = mode === 'recovery' || mode === 'batch';
  it(`Exa directory sync failure preserves the visible run in ${mode} mode`, {
    skip: process.platform === 'win32',
  }, async t => {
    const root = await mkdtemp(join(tmpdir(), 'exa-directory-sync-'));
    const previousRoot = process.env.SCOUTLINE_CACHE_DIR;
    t.after(async () => {
      if (previousRoot === undefined) delete process.env.SCOUTLINE_CACHE_DIR;
      else process.env.SCOUTLINE_CACHE_DIR = previousRoot;
      await rm(root, { recursive: true, force: true });
    });
    process.env.SCOUTLINE_CACHE_DIR = root;
    const stateDir = join(root, 'research');
    await mkdir(stateDir);

    const directory = await stat(stateDir);
    const sample = await open(stateDir, 'r');
    const handles = Object.getPrototypeOf(sample);
    await sample.close();
    const originalSync = handles.sync;
    const syncOrder = [];
    t.mock.method(handles, 'sync', async function () {
      const entry = await this.stat();
      if (mode === 'recovery' && entry.isDirectory()) {
        const name = (await readdir(stateDir)).find(file => file.includes('.exa-intent.'));
        const intent = name ? await stat(join(stateDir, name)) : undefined;
        if (intent && entry.dev === intent.dev && entry.ino === intent.ino) {
          syncOrder.push('intent');
          throw Object.assign(new Error('Injected receipt directory sync failure'), { code: 'EIO' });
        }
        if (entry.dev === directory.dev && entry.ino === directory.ino) syncOrder.push('parent');
      } else if (entry.dev === directory.dev && entry.ino === directory.ino) {
        throw Object.assign(new Error('Injected directory sync failure'), { code: 'EIO' });
      }
      return originalSync.call(this);
    });

    const ledger = [], warnings = [], processWarnings = [], reports = [];
    const write = process.stderr.write;
    t.mock.method(process.stderr, 'write', function (value, ...args) {
      if (!String(value).includes('Exa research state was published')) return write.call(this, value, ...args);
      processWarnings.push(String(value));
      return true;
    });

    let creates = 0;
    const exa = createExaDescriptor({ transport: { async fetch(url, { method }) {
      if (String(url).endsWith('/search')) {
        ledger.push('exa:search');
        return response({ results: [{ title: 'Unrelated result', url: 'https://example.test/' }] });
      }
      if (method === 'POST') {
        const id = recovering && creates++ === 0 ? 'old' : 'accepted';
        ledger.push(`exa:create:${id}`);
        return response({ id, status: 'queued' }, 201);
      }
      const id = String(url).split('/').at(-1);
      ledger.push(`exa:poll:${id}`);
      const names = await readdir(stateDir);
      const stateFile = names.find(name => /^[a-f0-9]{64}\.json$/.test(name));
      assert.ok(stateFile, 'the accepted run must be visible during polling');
      const saved = JSON.parse(await readFile(join(stateDir, stateFile), 'utf8'));
      assert.equal(saved.requestId, id);
      return id === 'old' ? response({}, 404) : response({ status: 'completed', output: { text: 'from Exa' } });
    } } });
    const tavily = createTavilyDescriptor({
      researchStateFile: createInMemoryAsyncJobStateFile(),
      researchStateDir: join(root, 'tavily'),
      transport: { async fetch(_url, { method }) {
        ledger.push(`tavily:${method}`);
        throw new Error('Exa must finish without a fallback request');
      } },
    });
    const env = { EXA_API_KEY: 'fake-exa', TAVILY_API_KEY: 'fake-tavily' };
    const batch = mode === 'batch';
    const manifest = JSON.stringify({
      schemaVersion: 1,
      operations: [
        { name: 'research', command: 'research', provider: 'exa', input: { query: 'sync failure' } },
        { name: 'unrelated', command: 'search', provider: 'exa', input: { query: 'unrelated result' } },
      ],
    });
    const writeStderr = value => {
      if (!value.includes('Exa research state was published')) return;
      warnings.push(value);
      if (recovering) throw new Error('Injected advisory sink failure');
    };
    if (mode === 'direct') {
      const adapter = exa.create({ env });
      const result = await adapter.research.run.invoke({ query: 'sync failure' });
      reports.push(JSON.stringify(result));
      assert.equal(processWarnings.length, 1, 'direct adapter callers still receive the warning');
    } else {
      const status = await main(
        batch ? ['batch', '-', '--concurrency', '1']
          : ['--provider', 'exa', 'research', 'sync failure', '--no-cache', '--no-journal'],
        hermeticMainDeps({
          env,
          providerDescriptors: [exa, tavily],
          invocation: {
            stdoutIsTTY: false, stdinIsTTY: false, environmentOutputMode: 'data',
            readStdin: async () => manifest, writeStdout: value => reports.push(value), writeStderr,
            runQuietly: op => op(), setExitCode: () => {},
          },
        }),
      );
      assert.equal(status, 0);
      if (batch) {
        const [research, unrelated] = JSON.parse(reports.join('')).results;
        assert.equal(research.ok, true);
        assert.equal(unrelated.ok, true);
        assert.match(research.stderr, /A power loss may lose/);
        assert.equal(research.stderr.match(/A power loss may lose/g).length, 1);
        assert.doesNotMatch(unrelated.stderr ?? '', /A power loss may lose/);
      } else {
        assert.equal(warnings.length, 1);
        assert.match(warnings[0], /A power loss may lose/);
      }
      assert.deepEqual(processWarnings, [], 'dispatched warnings belong to the invocation');
    }
    const expected = recovering
      ? ['exa:create:old', 'exa:poll:old', 'exa:create:accepted', 'exa:poll:accepted']
      : ['exa:create:accepted', 'exa:poll:accepted'];
    if (batch) expected.push('exa:search');
    assert.deepEqual(ledger, expected);
    if (mode === 'recovery') assert.deepEqual(syncOrder, ['parent', 'intent', 'parent', 'parent']);
    assert.match(reports.join(''), /from Exa/);
  });
}

for (const mode of ['reporter', 'strict', 'single directory']) {
  const reportFailure = mode !== 'strict';
  const singleDirectory = mode === 'single directory';
  it(`atomic receipt handles intent sync failure in ${mode} mode`, {
    skip: process.platform === 'win32',
  }, async t => {
    const root = await mkdtemp(join(tmpdir(), 'exa-receipt-sync-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const intent = join(root, 'intent');
    await mkdir(intent);
    const parent = await stat(root);
    const target = await stat(intent);
    const sample = await open(intent, 'r');
    const handles = Object.getPrototypeOf(sample);
    await sample.close();

    const attempts = [];
    const originalSync = handles.sync;
    if (!reportFailure) {
      const originalOpen = fsPromises.open;
      const openMock = t.mock.method(fsPromises, 'open', async (path, ...args) => {
        const handle = await originalOpen(path, ...args);
        if (path === intent) {
          const close = handle.close.bind(handle);
          handle.close = async () => {
            await close();
            throw Object.assign(new Error('Injected intent close failure'), { code: 'EIO' });
          };
        }
        return handle;
      });
      syncBuiltinESMExports();
      t.after(() => {
        openMock.mock.restore();
        syncBuiltinESMExports();
      });
    }
    const intentError = Object.assign(new Error('Injected intent sync failure'), { code: 'EIO' });
    t.mock.method(handles, 'sync', async function () {
      const entry = await this.stat();
      if (entry.dev === target.dev && entry.ino === target.ino) {
        attempts.push('intent');
        throw intentError;
      }
      if (entry.dev === parent.dev && entry.ino === parent.ino) attempts.push('parent');
      return originalSync.call(this);
    });

    let warnings = 0;
    const store = createProductionAsyncJobStateFile(intent, {
      atomicWrite: singleDirectory ? true : { stagingDir: root },
      strictRead: true,
      ...(reportFailure ? { onDirectorySyncFailure() {
        warnings++;
        throw new Error('Injected reporting failure');
      } } : {}),
    });
    const accepted = { requestId: 'accepted', identityHash: 'request', createdAt: '2026-12-03', status: 'pending' };
    if (reportFailure) {
      await store.write('accepted', accepted);
    } else {
      await assert.rejects(store.write('accepted', accepted), error => error === intentError);
    }
    assert.deepEqual(attempts, singleDirectory ? ['intent'] : ['intent', 'parent']);
    assert.equal(warnings, reportFailure ? 1 : 0);
    assert.deepEqual(await store.read('accepted'), accepted);
  });
}
