// Run compiled research dispatch in a fresh process against the supplied disk
// state. The transport deliberately refuses every POST.
import { main } from '../../dist/index.js';
import { createProductionAsyncJobStateFile } from '../../dist/lib/async-job-state.js';
import { createExaDescriptor } from '../../dist/providers/exa/adapter.js';
import { hermeticMainDeps } from './hermetic-main.js';

const dir = process.argv[2];
const ledger = [], errors = [];
const descriptor = createExaDescriptor({
  researchStateDir: dir,
  researchStateFile: createProductionAsyncJobStateFile(dir, { atomicWrite: true, strictRead: true }),
  transport: {
    async fetch(url, { method }) {
      ledger.push(`${method}:${String(url).split('/').at(-1)}`);
      if (method !== 'GET') throw new Error('Restart attempted a POST');
      return { ok: true, status: 200, json: async () => ({ status: 'completed', output: { text: 'resumed' } }) };
    },
  },
});
const status = await main(
  ['--provider', 'exa', '--no-fallback', 'research', 'interrupted 404', '--timeout', '5', '--no-cache', '--no-journal'],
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
process.stdout.write(JSON.stringify({ status, ledger, errors }));
