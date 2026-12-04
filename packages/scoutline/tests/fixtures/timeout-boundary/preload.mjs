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
  if (u === 'https://api.tavily.com/crawl') {
    await delay(55);
    if (init.signal?.aborted) throw new DOMException('aborted', 'AbortError');
    return Response.json({ results: [{ url: 'https://example.test', raw_content: 'Hello' }] });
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
