// Fail closed: the CLI may only talk to synthetic MCP HTTP endpoints.
const endpoints = new Set([
  'https://api.z.ai/api/mcp/web_search_prime/mcp',
  'https://api.z.ai/api/mcp/web_reader/mcp',
  'https://api.z.ai/api/mcp/zread/mcp',
]);
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (!endpoints.has(url.href)) throw new Error(`Unexpected HTTP endpoint: ${url.href}`);
  const request = JSON.parse(init.body || (input instanceof Request ? await input.clone().text() : '') || 'null');
  let result;
  if (request?.method === 'initialize') result = { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'synthetic-http', version: '1' } };
  else if (request?.method === 'tools/list') result = { tools: [{ name: 'synthetic_http', description: 'synthetic', inputSchema: { type: 'object', properties: {} } }] };
  else return new Response(null, { status: 202 });
  return new Response(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }), { headers: { 'content-type': 'application/json' } });
};
