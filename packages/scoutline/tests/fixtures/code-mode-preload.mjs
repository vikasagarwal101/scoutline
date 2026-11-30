import { appendFileSync } from "node:fs";

const record = (event) => appendFileSync(process.env.CODE_MODE_TEST_LEDGER, event + "\n");
const endpoints = new Set(["/api/mcp/web_search_prime/mcp", "/api/mcp/web_reader/mcp", "/api/mcp/zread/mcp"]);

const fault = process.env.CODE_MODE_TEST_FAULT;
let searchInits = 0;
let searchLists = 0;
let searchCalls = 0;

function hold(signal, event) {
  return new Promise((_, reject) => {
    const abort = () => {
      record(event);
      reject(signal.reason);
    };
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  });
}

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
  if (id === "scoutline-auth-probe") return fault ? Response.json({ code: 200 }) : new Response(null, { status: 401 });
  if (url.pathname.includes("web_search_prime")) {
    if (method === "initialize" && ++searchInits === 2 && fault === "abort-redial") {
      return hold(request.signal, "reconnect request aborted");
    }
    if (method === "tools/list" && ++searchLists === 1 && fault === "list-disconnect") {
      throw new Error("Connection closed");
    }
    if (method === "tools/call") {
      searchCalls += 1;
      if (fault === "call-disconnect-twice" || (searchCalls === 1 && ["call-disconnect", "abort-redial"].includes(fault))) {
        throw new Error("Connection closed");
      }
      if (fault === "call-auth") return new Response("fixture auth denial", { status: 401 });
      if (fault === "call-application-error") {
        return Response.json({ jsonrpc: "2.0", id, error: { code: -32602, message: "fixture connection closed parameter" } });
      }
    }
  }
  if (method === "tools/list" && params?.cursor) {
    record("unexpected next page");
    throw new Error("Fixture only serves the first tool page");
  }
  if (method === "tools/call" && params.arguments.message === "hold") {
    return hold(request.signal, "held request aborted");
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
