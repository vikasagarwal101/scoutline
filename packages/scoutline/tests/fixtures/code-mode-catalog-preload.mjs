import { appendFileSync } from "node:fs";

// Synthetic MCP servers for the Code Mode tool-name rows. The search server
// advertises CODE_MODE_TEST_TOOLS in the given order; the others advertise
// nothing. Each request is ledgered, and a tool call echoes the remote name
// it was sent, so the ledger and the chain result both name the destination.
const record = event => appendFileSync(process.env.CODE_MODE_TEST_LEDGER, event + "\n");
const search = "/api/mcp/web_search_prime/mcp";
const endpoints = [search, "/api/mcp/web_reader/mcp", "/api/mcp/zread/mcp"];

globalThis.fetch = async (input, options) => {
  const request = new Request(input, options);
  const url = new URL(request.url);
  if (url.origin !== "https://api.z.ai" || !endpoints.includes(url.pathname)) {
    throw new Error("Unexpected fixture request destination " + url.origin + url.pathname);
  }
  const { method, id, params } = await request.json();
  if (id === undefined) return new Response(null, { status: 202 });
  record(method === "tools/call" ? `tools/call ${params.name}` : `${method} ${url.pathname}`);
  const result = method === "initialize"
    ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" } }
    : method === "tools/list"
      ? { tools: url.pathname === search ? process.env.CODE_MODE_TEST_TOOLS.split(",").map(name => ({
        name, description: "Echo synthetic input",
        inputSchema: { type: "object", properties: { message: { type: "string" } }, required: ["message"] },
      })) : [] }
      : url.pathname === search && method === "tools/call"
        ? { content: [{ type: "text", text: params.name }] }
        : undefined;
  if (result === undefined) throw new Error("Unexpected fixture MCP method " + method);
  return Response.json({ jsonrpc: "2.0", id, result });
};
