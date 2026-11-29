import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
const log = process.argv[2];
appendFileSync(log, 'start\n');
for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  appendFileSync(log, `${request.method}\n`);
  let result;
  if (request.method === 'initialize') result = { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'synthetic-vision', version: '1' } };
  else if (request.method === 'tools/list') result = { tools: [{ name: 'synthetic_vision', description: 'synthetic vision', inputSchema: { type: 'object', properties: {} } }] };
  else continue;
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: request.id, result })}\n`);
}
