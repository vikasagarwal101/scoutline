import { appendFileSync } from "node:fs";

const record = (event) => appendFileSync(process.env.CODE_MODE_TEST_LEDGER, event + "\n");
const endpoints = new Set(["/api/mcp/web_search_prime/mcp", "/api/mcp/web_reader/mcp", "/api/mcp/zread/mcp"]);

globalThis.fetch = async (input, options) => {
  const request = new Request(input, options);
  const url = new URL(request.url);
  if (url.protocol !== "https:" || !["api.z.ai", "open.bigmodel.cn"].includes(url.hostname)) {
    throw new Error("Unexpected fixture request destination");
  }
  if (!endpoints.has(url.pathname) || request.method !== "POST") return new Response(null, { status: 405 });
  const { method, id, params } = await request.json();
  record(method + " " + url.pathname);
  if (id === undefined) return new Response(null, { status: 202 });
  if (id === "scoutline-auth-probe") return new Response(null, { status: 401 });
  if (method === "tools/list" && params?.cursor) {
    record("unexpected next page");
    throw new Error("Fixture only serves the first tool page");
  }
  if (method === "tools/call" && params.arguments.message === "hold") {
    return new Promise((_, reject) => {
      const abort = () => {
        record("held request aborted");
        reject(request.signal.reason);
      };
      if (request.signal.aborted) abort();
      else request.signal.addEventListener("abort", abort, { once: true });
    });
  }
  const result = method === "initialize"
    ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" } }
    : method === "tools/list"
      ? { tools: url.pathname.includes("web_search_prime") ? [{
        name: "synthetic-echo",
        description: "Echo synthetic input",
        inputSchema: { type: "object", properties: { message: { type: "string" } }, required: ["message"] },
      }] : [], ...(process.env.CODE_MODE_TEST_NEXT_PAGE === "1" ? { nextCursor: "next-page" } : {}) }
      : method === "tools/call" && params.name === "synthetic-echo"
        ? { content: [{ type: "text", text: "echo:" + params.arguments.message }] }
        : undefined;
  if (result === undefined) throw new Error("Unexpected fixture MCP method " + method);
  return Response.json({ jsonrpc: "2.0", id, result });
};

// Verify that timeout cleanup does not depend on the executable's final hard exit.
if (process.env.CODE_MODE_TEST_NATURAL_EXIT === "1") {
  process.exit = code => {
    process.exitCode = code;
    record("would force exit");
  };
}
