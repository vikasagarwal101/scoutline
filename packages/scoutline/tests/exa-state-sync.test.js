import assert from 'node:assert/strict';
import { mkdir, mkdtemp, open, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import { main } from '../dist/index.js';
import { createExaDescriptor } from '../dist/providers/exa/adapter.js';
import { createTavilyDescriptor } from '../dist/providers/tavily/adapter.js';
import { createInMemoryAsyncJobStateFile } from '../dist/lib/async-job-state.js';
import { hermeticMainDeps } from './helpers/hermetic-main.js';

function response(body, status = 200) {
  return { ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) };
}

for (const recovering of [false, true]) {
  it(`Exa polls a visible ${recovering ? 'replacement' : 'fresh run'} after directory sync fails`, {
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
    t.mock.method(handles, 'sync', async function () {
      const entry = await this.stat();
      if (entry.dev === directory.dev && entry.ino === directory.ino) {
        throw Object.assign(new Error('Injected directory sync failure'), { code: 'EIO' });
      }
      return originalSync.call(this);
    });

    const ledger = [], warnings = [], reports = [];
    const write = process.stderr.write;
    t.mock.method(process.stderr, 'write', function (value, ...args) {
      if (!String(value).includes('Exa research state was published')) return write.call(this, value, ...args);
      warnings.push(String(value));
      // A reporting failure must also leave Exa in charge of this run.
      if (recovering) throw new Error('Injected advisory sink failure');
      return true;
    });

    let creates = 0;
    const exa = createExaDescriptor({ transport: { async fetch(url, { method }) {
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
    const status = await main(
      ['--provider', 'exa', 'research', 'sync failure', '--no-cache', '--no-journal'],
      hermeticMainDeps({
        env: { EXA_API_KEY: 'fake-exa', TAVILY_API_KEY: 'fake-tavily' },
        providerDescriptors: [exa, tavily],
        invocation: {
          stdoutIsTTY: false, stdinIsTTY: false, environmentOutputMode: 'data',
          readStdin: async () => '', writeStdout: value => reports.push(value), writeStderr: () => {},
          runQuietly: op => op(), setExitCode: () => {},
        },
      }),
    );
    assert.equal(status, 0);
    assert.deepEqual(ledger, recovering
      ? ['exa:create:old', 'exa:poll:old', 'exa:create:accepted', 'exa:poll:accepted']
      : ['exa:create:accepted', 'exa:poll:accepted']);
    assert.equal(warnings.length, recovering ? 3 : 1);
    assert.ok(warnings.every(warning => warning.includes('A power loss may lose')));
    assert.match(reports.join(''), /from Exa/);
  });
}
