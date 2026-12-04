import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const preload = resolve('tests/fixtures/timeout-boundary/preload.mjs');
async function run(command, timeoutArgs, selectedProvider) {
  const root = await mkdtemp(join(tmpdir(), 'timeout-cli-'));
  try {
    await mkdir(join(root, 'home'));
    const ledger = join(root, 'ledger');
    const env = { PATH: process.env.PATH, HOME: join(root, 'home'), TMPDIR: root,
      SCOUTLINE_CONFIG_DIR: join(root, 'config'), SCOUTLINE_CACHE_DIR: join(root, 'cache'),
      SCOUTLINE_ARTIFACTS_DIR: join(root, 'artifacts'), JINA_API_KEY: 'synthetic',
      PARALLEL_API_KEY: 'synthetic', TAVILY_API_KEY: 'synthetic', LEDGER: ledger };
    const provider = selectedProvider ?? (command === 'read' ? 'jina' : 'parallel');
    const operand = command === 'read' || command === 'crawl' ? 'https://example.test' : 'synthetic query';
    // crawl records no history entry, so it rejects --no-journal.
    const journal = command === 'crawl' ? [] : ['--no-journal'];
    let result;
    try { result = await exec(process.execPath, ['--import', preload, 'bin/scoutline.js', '--provider', provider, '--no-fallback', command, operand, '--no-cache', ...journal, ...timeoutArgs], { env }); }
    catch (error) { result = error; }
    let rows = [];
    try { rows = (await readFile(ledger, 'utf8')).trim().split('\n').map(JSON.parse); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    return { ...result, rows };
  } finally { await rm(root, { recursive: true, force: true }); }
}
for (const command of ['read', 'research']) {
  test(`${command} rejects malformed timeout before operation dispatch`, async () => {
    for (const args of [['--timeout'], ['--timeout', ''], ['--timeout='], ['--timeout', 'nope'], ['--timeout', '2x'], ['--timeout', '--no-cache'], ['--timeout', '2x', '--timeout', '2'], ['--timeout', '0'], ['--timeout', '1.5']]) {
      const result = await run(command, args);
      assert.ok(result.code > 0, JSON.stringify(args));
      assert.match(result.stderr + result.stdout, /VALIDATION_ERROR/);
      assert.match(result.stderr + result.stdout, /--timeout/);
      assert.equal(result.rows.filter(row => row.url.startsWith(command === 'read' ? 'https://r.jina.ai/' : 'https://api.parallel.ai/v1/tasks/runs')).length, 0, JSON.stringify(args));
    }
  });
  test(`${command} accepts omitted and ordinary timeout`, async () => {
    for (const args of [[], ['--timeout', '2']]) {
      const result = await run(command, args);
      assert.equal(result.code ?? 0, 0, result.stderr);
      assert.ok(result.rows.length > 0);
    }
  });
}
test('research timer accepts last whole second and rejects overflow before POST', async () => {
  const safe = await run('research', ['--timeout', '2147483']);
  assert.equal(safe.code ?? 0, 0, safe.stderr);
  assert.ok(safe.rows.some(row => row.method === 'POST'));
  const overflow = await run('research', ['--timeout', '2147484']);
  assert.match(overflow.stderr + overflow.stdout, /VALIDATION_ERROR/);
  assert.equal(overflow.rows.filter(row => row.method === 'POST').length, 0);
});
test('Jina buffered timer survives both sides of Node limit and retains wire cap', async () => {
  for (const seconds of ['2147478', '2147479']) {
    const result = await run('read', ['--timeout', seconds]);
    assert.equal(result.code ?? 0, 0, result.stderr);
    assert.equal(result.rows.find(row => row.url.startsWith('https://r.jina.ai/'))?.timeout, '180');
  }
});

test('explicit command help takes precedence over a malformed timeout', async () => {
  for (const command of ['read', 'research']) {
    for (const args of [['--help', '--timeout', 'nope'], ['--help', '--timeout']]) {
      const result = await run(command, args);
      assert.equal(result.code ?? 0, 0, result.stderr);
      assert.match(result.stdout, /--timeout/);
      assert.equal(result.rows.length, 0);
    }
  }
});

test('Parallel buffered reader timer stays representable without changing the wire value', async () => {
  for (const seconds of [2147478, 2147479]) {
    const result = await run('read', ['--timeout', String(seconds)], 'parallel');
    assert.equal(result.code ?? 0, 0, result.stderr);
    const row = result.rows.find(row => row.url === 'https://api.parallel.ai/v1/extract');
    assert.equal(JSON.parse(row.body).advanced_settings.fetch_policy.timeout_seconds, seconds);
  }
});

test('Tavily buffered reader timer stays representable at the synthetic Node timer boundary', async () => {
  for (const seconds of [2147478, 2147479]) {
    const result = await run('read', ['--timeout', String(seconds)], 'tavily');
    assert.equal(result.code ?? 0, 0, result.stderr);
    const row = result.rows.find(row => row.url === 'https://api.tavily.com/extract');
    assert.ok(row, 'expected the delayed synthetic Tavily request');
  }
  // Tavily documents 1–60 seconds for Extract. Check the wire contract at a supported value.
  const valid = await run('read', ['--timeout', '60'], 'tavily');
  assert.equal(valid.code ?? 0, 0, valid.stderr);
  const request = valid.rows.find(row => row.url === 'https://api.tavily.com/extract');
  assert.equal(JSON.parse(request.body).timeout, 60);
});

// Tavily documents the crawl `timeout` body field as 10-150 seconds (#519).
// 2147478 and 2147479 bracket the Node timer boundary of the buffered local
// deadline; both are outside the wire contract.
const crawlUrl = 'https://api.tavily.com/crawl';
const usageUrl = 'https://api.tavily.com/usage';
const requestsTo = (result, url) => result.rows.filter(row => row.url === url);

test('crawl rejects a timeout outside the Tavily wire range before the crawl POST', async () => {
  for (const seconds of ['9', '151', '2147478', '2147479', 'nope']) {
    const result = await run('crawl', ['--timeout', seconds], 'tavily');
    assert.ok(result.code > 0, seconds);
    assert.match(result.stderr + result.stdout, /VALIDATION_ERROR/, seconds);
    // The after-command quota lookup shares the ledger; it is not the operation.
    assert.equal(requestsTo(result, crawlUrl).length, 0, seconds);
    assert.equal(requestsTo(result, usageUrl).length, 1, seconds);
  }
});

test('crawl keeps omitted and supported timeouts on the wire, apart from quota housekeeping', async () => {
  for (const [args, timeout] of [[[], undefined], [['--timeout', '10'], 10], [['--timeout', '150'], 150]]) {
    const result = await run('crawl', args, 'tavily');
    assert.equal(result.code ?? 0, 0, result.stderr);
    const operation = requestsTo(result, crawlUrl);
    assert.equal(operation.length, 1);
    assert.equal(operation[0].method, 'POST');
    assert.equal(JSON.parse(operation[0].body).timeout, timeout);
    assert.equal(requestsTo(result, usageUrl).length, 1);
  }
});
