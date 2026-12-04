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
      PARALLEL_API_KEY: 'synthetic', TAVILY_API_KEY: 'synthetic',
      FIRECRAWL_API_KEY: 'fc-synthetic', FIRECRAWL_CRAWL_POLL_INTERVAL_MS: '1',
      SPIDER_API_KEY: 'synthetic', LEDGER: ledger };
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
  for (const command of ['read', 'research', 'crawl']) {
    for (const args of [['--help', '--timeout', 'nope'], ['--help', '--timeout']]) {
      const result = await run(command, args, command === 'crawl' ? 'tavily' : undefined);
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
const crawlProviders = [
  { provider: 'tavily', crawlUrl: 'https://api.tavily.com/crawl', usageUrl: 'https://api.tavily.com/usage' },
  { provider: 'firecrawl', crawlUrl: 'https://api.firecrawl.dev/v2/crawl', usageUrl: 'https://api.firecrawl.dev/v2/team/credit-usage' },
  { provider: 'spider', crawlUrl: 'https://api.spider.cloud/crawl', usageUrl: 'https://api.spider.cloud/data/credits' },
];
const crawlUrl = 'https://api.tavily.com/crawl';
const usageUrl = 'https://api.tavily.com/usage';
const requestsTo = (result, url) => result.rows.filter(row => row.url === url);

test('crawl rejects malformed --timeout tokens at the shared CLI boundary before dispatch across providers', async () => {
  const malformedCases = [
    ['--timeout', '150xyz'],
    ['--timeout=150xyz'],
    ['--timeout', '30xyz'],
    ['--timeout=30xyz'],
    ['--timeout', '30s'],
    ['--timeout=1e3'],
    ['--timeout', '12.5.6'],
    ['--timeout', '12.'],
    ['--timeout', '.5'],
    ['--timeout', '+10'],
    ['--timeout', '-5'],
    ['--timeout=-5'],
    ['--timeout'],
    ['--timeout='],
    ['--timeout', '--no-cache'],
    ['--timeout', '150xyz', '--timeout', '60'],
    ['--timeout', '9007199254740992'],
  ];
  for (const { provider, crawlUrl: opUrl, usageUrl: quotaUrl } of crawlProviders) {
    for (const args of malformedCases) {
      const result = await run('crawl', args, provider);
      assert.ok(result.code > 0, `${provider} ${JSON.stringify(args)}`);
      assert.match(result.stderr + result.stdout, /VALIDATION_ERROR/, `${provider} ${JSON.stringify(args)}`);
      assert.match(result.stderr + result.stdout, /--timeout/, `${provider} ${JSON.stringify(args)}`);
      // Quota housekeeping shares the ledger; it is not the crawl operation.
      assert.equal(requestsTo(result, opUrl).length, 0, `${provider} ${JSON.stringify(args)}`);
      assert.equal(requestsTo(result, quotaUrl).length, 1, `${provider} ${JSON.stringify(args)}`);
    }
  }
});

test('crawl rejects a valid integer timeout outside the Tavily wire range before the crawl POST', async () => {
  for (const args of [
    ['--timeout', '0'],
    ['--timeout', '9'],
    ['--timeout=9'],
    ['--timeout', '151'],
    ['--timeout', '2147478'],
    ['--timeout', '2147479'],
  ]) {
    const result = await run('crawl', args, 'tavily');
    assert.ok(result.code > 0, JSON.stringify(args));
    assert.match(result.stderr + result.stdout, /VALIDATION_ERROR/, JSON.stringify(args));
    assert.match(result.stderr + result.stdout, /10 and 150 seconds for Tavily crawl/, JSON.stringify(args));
    assert.equal(requestsTo(result, crawlUrl).length, 0, JSON.stringify(args));
    assert.equal(requestsTo(result, usageUrl).length, 1, JSON.stringify(args));
  }
});

test('crawl keeps omitted, valid integer, and truncated decimal-fraction timeouts on Tavily, apart from quota housekeeping', async () => {
  for (const [args, timeout] of [
    [[], undefined],
    [['--no-timeout'], undefined],
    [['--timeout', '150', '--no-timeout'], undefined],
    [['--timeout', '10'], 10],
    [['--timeout=60'], 60],
    [['--timeout', '150'], 150],
    [['--timeout', '12.5'], 12],
    [['--timeout=12.5'], 12],
  ]) {
    const result = await run('crawl', args, 'tavily');
    assert.equal(result.code ?? 0, 0, `${JSON.stringify(args)}: ${result.stderr}`);
    const operation = requestsTo(result, crawlUrl);
    assert.equal(operation.length, 1, JSON.stringify(args));
    assert.equal(operation[0].method, 'POST');
    assert.equal(JSON.parse(operation[0].body).timeout, timeout, JSON.stringify(args));
    assert.equal(requestsTo(result, usageUrl).length, 1, JSON.stringify(args));
  }
});

test('crawl preserves omitted and valid-operand UNSUPPORTED_OPTION controls on Firecrawl and Spider', async () => {
  for (const { provider, crawlUrl: opUrl, usageUrl: quotaUrl } of crawlProviders.slice(1)) {
    const omitted = await run('crawl', [], provider);
    assert.equal(omitted.code ?? 0, 0, `${provider} omitted: ${omitted.stderr}`);
    assert.equal(requestsTo(omitted, opUrl).length, 1, `${provider} omitted`);
    assert.equal(requestsTo(omitted, quotaUrl).length, 1, `${provider} omitted quota`);

    for (const args of [['--timeout', '60'], ['--timeout=60']]) {
      const rejected = await run('crawl', args, provider);
      assert.ok(rejected.code > 0, `${provider} ${JSON.stringify(args)}`);
      assert.match(rejected.stderr + rejected.stdout, /UNSUPPORTED_OPTION/, `${provider} ${JSON.stringify(args)}`);
      assert.equal(requestsTo(rejected, opUrl).length, 0, `${provider} ${JSON.stringify(args)}`);
      assert.equal(requestsTo(rejected, quotaUrl).length, 1, `${provider} ${JSON.stringify(args)} quota`);
    }
  }
});
