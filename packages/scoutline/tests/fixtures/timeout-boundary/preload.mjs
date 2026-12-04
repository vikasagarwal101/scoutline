import { appendFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
globalThis.fetch = async (url, init = {}) => {
  const u = String(url), method = init.method || 'GET';
  appendFileSync(process.env.LEDGER, JSON.stringify({ url: u, method, timeout: init.headers?.['X-Timeout'], body: init.body }) + '\n');
  if (u.startsWith('https://r.jina.ai/')) {
    await delay(55);
    if (init.signal?.aborted) throw new DOMException('aborted', 'AbortError');
    return Response.json({ data: { title: 'Synthetic', url: 'https://example.test', content: 'Hello' } });
  }
  if (u === 'https://api.tavily.com/extract') {
    await delay(55);
    if (init.signal?.aborted) throw new DOMException('aborted', 'AbortError');
    return Response.json({ results: [{ url: 'https://example.test', raw_content: 'Hello' }] });
  }
  if (u === 'https://api.tavily.com/crawl' && method === 'POST') {
    await delay(55);
    if (init.signal?.aborted) throw new DOMException('aborted', 'AbortError');
    return Response.json({ results: [{ url: 'https://example.test', raw_content: 'Hello' }] });
  }
  if (u === 'https://api.firecrawl.dev/v2/crawl/active' && method === 'GET') {
    return Response.json({ success: true, crawls: [] });
  }
  if (u === 'https://api.firecrawl.dev/v2/crawl' && method === 'POST') {
    await delay(55);
    if (init.signal?.aborted) throw new DOMException('aborted', 'AbortError');
    return Response.json({ success: true, id: 'fc-crawl-1', url: 'https://api.firecrawl.dev/v2/crawl/fc-crawl-1' });
  }
  if (u === 'https://api.firecrawl.dev/v2/crawl/fc-crawl-1' && method === 'GET') {
    return Response.json({
      success: true,
      status: 'completed',
      total: 1,
      completed: 1,
      data: [{ markdown: 'Hello', metadata: { sourceURL: 'https://example.test', statusCode: 200 } }],
    });
  }
  if (u === 'https://api.spider.cloud/crawl' && method === 'POST') {
    await delay(55);
    if (init.signal?.aborted) throw new DOMException('aborted', 'AbortError');
    return Response.json([{ url: 'https://example.test', content: 'Hello', status: 200 }]);
  }
  if (u === 'https://api.parallel.ai/v1/extract') {
    await delay(55);
    if (init.signal?.aborted) throw new DOMException('aborted', 'AbortError');
    return Response.json({ results: [{ url: 'https://example.test', full_content: 'Hello' }] });
  }
  if (u.startsWith('https://api.parallel.ai/v1/tasks/runs')) {
    if (method === 'POST') return Response.json({ run_id: 'run1', status: 'queued' });
    return Response.json({ run: { status: 'completed' }, output: { content: 'Synthetic report' } });
  }
  throw new Error(`Blocked unexpected endpoint: ${u}`);
};
