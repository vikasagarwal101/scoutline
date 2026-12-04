import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { DirectCodeModeClient } from "../dist/lib/code-mode-mcp.js";
import { ZaiMcpClient } from "../dist/lib/mcp-client.js";

const ENDPOINTS = {
  fixture: "https://api.z.ai/api/mcp/legacy_fixture/mcp",
  broken: "https://api.z.ai/api/mcp/legacy_broken/mcp",
  search: "https://api.z.ai/api/mcp/web_search_prime/mcp",
  reader: "https://api.z.ai/api/mcp/web_reader/mcp",
  zread: "https://api.z.ai/api/mcp/zread/mcp",
};
const STDIO_FIXTURE = fileURLToPath(new URL("./fixtures/code-mode-stdio.mjs", import.meta.url));
const ECHO_TOOL = {
  name: "echo",
  description: "Echo synthetic input",
  inputSchema: {
    type: "object",
    properties: { message: { $ref: "#/$defs/message" } },
    required: ["message"],
    $defs: { message: { type: "string" } },
  },
};

function templateFor(servers) {
  return {
    name: "scoutline.zai",
    call_template_type: "mcp",
    config: { mcpServers: servers },
    register_resources_as_tools: false,
  };
}

function fixtureTemplate(timeout = 5) {
  return templateFor({
    fixture: {
      transport: "http",
      url: ENDPOINTS.fixture,
      headers: {
        Authorization: "Bearer synthetic",
        Accept: "application/json, text/event-stream",
        "Content-Type": "application/json",
      },
      timeout,
    },
  });
}

function deferred() {
  let resolve;
  const promise = new Promise(resolvePromise => { resolve = resolvePromise; });
  return { promise, resolve };
}

function installWire(definitions) {
  const ledger = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const state = definitions[request.url];
    assert.ok(state, `unexpected synthetic destination: ${request.url}`);
    if (request.method === "GET") return new Response(null, { status: 405 });
    if (request.method === "DELETE") {
      ledger.push({ url: request.url, method: "DELETE" });
      return new Response(null, { status: 200 });
    }
    const body = await request.json();
    ledger.push({
      url: request.url,
      method: body.method,
      id: body.id,
      params: body.params,
      headers: Object.fromEntries(request.headers),
    });
    if (body.id === undefined) return new Response(null, { status: 202 });
    const respond = result => Response.json({ jsonrpc: "2.0", id: body.id, result });
    if (body.method === "initialize") {
      const action = state.initialize?.length ? state.initialize.shift() : {};
      if (action instanceof Error) throw action;
      if (action.status !== undefined) return new Response(null, { status: action.status });
      if (action.json !== undefined) return Response.json(action.json);
      return respond({
        protocolVersion: body.params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "legacy-direct-fixture", version: "1" },
      });
    }
    const queue = body.method === "tools/list" ? state.list : state.calls;
    const action = queue?.length ? queue.shift() : {};
    if (action instanceof Error) throw action;
    if (action.delay !== undefined) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, action.delay);
        request.signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          reject(request.signal.reason ?? new DOMException("Aborted", "AbortError"));
        }, { once: true });
      });
    }
    if (body.method === "tools/list") return respond({ tools: state.tools ?? [] });
    if (body.method === "tools/call") {
      return respond(action.result ?? { content: [{ type: "text", text: "ok" }] });
    }
    throw new Error(`unexpected synthetic MCP method: ${body.method}`);
  };
  return {
    ledger,
    count(url, method) {
      return ledger.filter(entry => entry.url === url && entry.method === method).length;
    },
    restore() {
      globalThis.fetch = originalFetch;
    },
  };
}

function cleanup(t, client, wire) {
  t.after(async () => {
    await client.close().catch(() => {});
    wire.restore();
  });
}

test("legacy direct discovery preserves UTCP tool shape and request metadata", async t => {
  const wire = installWire({ [ENDPOINTS.fixture]: { tools: [ECHO_TOOL] } });
  const client = new DirectCodeModeClient();
  cleanup(t, client, wire);
  const template = fixtureTemplate();
  assert.deepEqual(await client.registerLegacyManual(template), { success: true, errors: [] });
  assert.deepEqual(await client.getTools(), [{
    name: "scoutline_zai.fixture.echo",
    description: "Echo synthetic input",
    inputs: {
      type: "object",
      properties: { message: { type: "string" } },
      required: ["message"],
      $defs: { message: { type: "string" } },
    },
    outputs: {},
    tags: [],
    tool_call_template: { ...template, name: "scoutline_zai" },
  }]);
  const initialize = wire.ledger.find(entry => entry.method === "initialize");
  assert.equal(initialize.headers.authorization, "Bearer synthetic");
  assert.equal(initialize.headers.accept, "application/json, text/event-stream");
  assert.equal(initialize.headers["content-type"], "application/json");
  assert.equal(wire.count(ENDPOINTS.fixture, "tools/list"), 1);
});

test("legacy stdio vision discovery and call preserve names and structured values", async t => {
  const directory = await mkdtemp(join(tmpdir(), "scoutline-legacy-stdio-"));
  const ledger = join(directory, "stdio.log");
  await writeFile(ledger, "");
  const client = new DirectCodeModeClient();
  t.after(async () => {
    await client.close().catch(() => {});
    await rm(directory, { recursive: true, force: true });
  });
  const template = templateFor({
    vision: {
      transport: "stdio",
      command: process.execPath,
      args: [STDIO_FIXTURE, ledger, "cooperative"],
      cwd: directory,
      env: {},
      timeout: 5,
    },
  });
  assert.deepEqual(await client.registerLegacyManual(template), { success: true, errors: [] });
  const tools = await client.getTools();
  assert.deepEqual(tools.map(tool => tool.name), ["scoutline_zai.vision.fixture-echo"]);
  assert.deepEqual(
    await client.callTool("scoutline_zai.vision.fixture-echo", { message: "vision" }),
    { text: "stdio:vision" },
  );
  assert.match(await readFile(ledger, "utf8"), /^call \d+ vision$/m);
});

test("legacy direct results preserve UTCP blank, declared-error, and structured values", async t => {
  const results = [
    { content: [{ type: "text", text: "" }] },
    { isError: true, content: [{ type: "text", text: "provider diagnostic" }] },
    { structuredContent: { result: 5 } },
    { content: [{ type: "text", text: "0" }] },
  ];
  const wire = installWire({
    [ENDPOINTS.fixture]: { tools: [ECHO_TOOL], calls: results.map(result => ({ result })) },
  });
  const client = new DirectCodeModeClient();
  cleanup(t, client, wire);
  await client.registerLegacyManual(fixtureTemplate());
  const values = [];
  for (let index = 0; index < results.length; index++) {
    values.push(await client.callTool("scoutline_zai.fixture.echo", { message: "x" }));
  }
  assert.deepEqual(values, [0, "provider diagnostic", 5, 0]);
  for (const entry of wire.ledger.filter(entry => entry.method === "tools/call")) {
    assert.equal(entry.params.name, "echo");
    assert.deepEqual(entry.params.arguments, { message: "x" });
  }
});

test("legacy registration redials one transient tools/list failure", async t => {
  const wire = installWire({
    [ENDPOINTS.fixture]: {
      tools: [ECHO_TOOL],
      list: [new McpError(ErrorCode.ConnectionClosed, "Connection closed"), {}],
    },
  });
  const client = new DirectCodeModeClient();
  cleanup(t, client, wire);
  const result = await client.registerLegacyManual(fixtureTemplate());
  assert.deepEqual(result, { success: true, errors: [] });
  assert.equal(wire.count(ENDPOINTS.fixture, "initialize"), 2);
  assert.equal(wire.count(ENDPOINTS.fixture, "tools/list"), 2);
  assert.equal(wire.count(ENDPOINTS.fixture, "tools/call"), 0);
});

test("legacy registration collects a server failure and still discovers later servers", async t => {
  const wire = installWire({
    [ENDPOINTS.broken]: { list: [new Error("bad schema")] },
    [ENDPOINTS.fixture]: { tools: [ECHO_TOOL] },
  });
  const client = new DirectCodeModeClient();
  cleanup(t, client, wire);
  const template = templateFor({
    broken: { transport: "http", url: ENDPOINTS.broken, headers: {}, timeout: 5 },
    fixture: { transport: "http", url: ENDPOINTS.fixture, headers: {}, timeout: 5 },
  });
  const result = await client.registerLegacyManual(template);
  assert.equal(result.success, false);
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0], /broken/);
  assert.equal(wire.count(ENDPOINTS.fixture, "tools/list"), 1);
});

test("legacy direct call evicts a transient failure without replaying tools/call", async t => {
  const wire = installWire({
    [ENDPOINTS.fixture]: {
      tools: [ECHO_TOOL],
      calls: [new McpError(ErrorCode.ConnectionClosed, "Connection closed"), {}],
    },
  });
  const client = new DirectCodeModeClient();
  cleanup(t, client, wire);
  await client.registerLegacyManual(fixtureTemplate());
  await assert.rejects(client.callTool("scoutline_zai.fixture.echo", {}), /Connection closed/);
  assert.equal(wire.count(ENDPOINTS.fixture, "tools/call"), 1);
  assert.equal(wire.count(ENDPOINTS.fixture, "initialize"), 1);
});

test("abort while a failed session drains prevents redial and disposes once", async t => {
  const wire = installWire({
    [ENDPOINTS.fixture]: {
      tools: [ECHO_TOOL],
      calls: [new McpError(ErrorCode.ConnectionClosed, "Connection closed")],
    },
  });
  const client = new DirectCodeModeClient();
  cleanup(t, client, wire);
  await client.registerLegacyManual(fixtureTemplate());

  const originalClose = Client.prototype.close;
  const closeStarted = deferred();
  const releaseClose = deferred();
  let closeCalls = 0;
  Client.prototype.close = async function () {
    closeCalls++;
    closeStarted.resolve();
    await releaseClose.promise;
    return originalClose.call(this);
  };
  t.after(() => { Client.prototype.close = originalClose; });

  const first = assert.rejects(
    client.callTool("scoutline_zai.fixture.echo", {}),
    /Connection closed/,
  );
  await closeStarted.promise;
  const controller = new AbortController();
  const second = assert.rejects(
    client.callTool("scoutline_zai.fixture.echo", {}, controller.signal),
    error => error?.name === "AbortError" || /abort/i.test(error?.message ?? ""),
  );
  controller.abort();
  releaseClose.resolve();
  await Promise.all([first, second]);
  await client.close();
  assert.equal(closeCalls, 1, "one session must have one disposal owner");
  assert.equal(wire.count(ENDPOINTS.fixture, "tools/call"), 1);
  assert.equal(wire.count(ENDPOINTS.fixture, "initialize"), 1);
});

test("a real legacy SDK request timeout evicts without an inner tools/call replay", async t => {
  const wire = installWire({
    [ENDPOINTS.fixture]: {
      tools: [ECHO_TOOL],
      calls: [{ delay: 1_500, result: { content: [{ type: "text", text: "late" }] } }],
    },
  });
  const client = new DirectCodeModeClient();
  cleanup(t, client, wire);
  await client.registerLegacyManual(fixtureTemplate(1));
  const started = Date.now();
  await assert.rejects(
    client.callTool("scoutline_zai.fixture.echo", {}),
    error => error instanceof McpError && error.code === ErrorCode.RequestTimeout,
  );
  assert.ok(Date.now() - started >= 900, "the synthetic SDK request timeout must actually fire");
  assert.equal(wire.count(ENDPOINTS.fixture, "tools/call"), 1);
  assert.equal(wire.count(ENDPOINTS.fixture, "initialize"), 1);
});

function zaiEnv(extra = {}) {
  return {
    Z_AI_API_KEY: "synthetic",
    Z_AI_VISION_MCP: "0",
    Z_AI_TIMEOUT: "1000",
    ZAI_MCP_RETRY_BASE_MS: "0",
    ZAI_MCP_RETRY_JITTER_MS: "0",
    ...extra,
  };
}

function installZaiWire(callActions = [], initialize = {}) {
  return installWire({
    [ENDPOINTS.search]: { tools: [ECHO_TOOL], calls: callActions, initialize: initialize.search },
    [ENDPOINTS.reader]: { tools: [], initialize: initialize.reader },
    [ENDPOINTS.zread]: { tools: [], initialize: initialize.zread },
  });
}

function isolateToolCache(t) {
  const previous = process.env.ZAI_MCP_TOOL_CACHE;
  process.env.ZAI_MCP_TOOL_CACHE = "0";
  t.after(() => {
    if (previous === undefined) delete process.env.ZAI_MCP_TOOL_CACHE;
    else process.env.ZAI_MCP_TOOL_CACHE = previous;
  });
}

test("successful default discovery never issues the failure-path auth probe", async t => {
  isolateToolCache(t);
  const wire = installZaiWire();
  const client = new ZaiMcpClient({ env: zaiEnv(), noCache: true });
  cleanup(t, client, wire);
  const tools = await client.listTools();
  assert.deepEqual(tools.map(tool => tool.name), ["scoutline.zai.search.echo"]);
  for (const endpoint of [ENDPOINTS.search, ENDPOINTS.reader, ENDPOINTS.zread]) {
    assert.equal(wire.count(endpoint, "initialize"), 1);
    assert.equal(wire.count(endpoint, "tools/list"), 1);
  }
});

for (const [label, registration, probe] of [
  ["HTTP-level 401", { status: 401 }, { status: 401 }],
  ["401-in-200", { json: { code: 401, msg: "synthetic-auth-detail" } }, { json: { code: 401 } }],
]) {
  test(`default direct registration classifies ${label} through one auth probe`, async t => {
    isolateToolCache(t);
    const wire = installZaiWire([], {
      search: [registration, probe],
      reader: [registration],
      zread: [registration],
    });
    const client = new ZaiMcpClient({ env: zaiEnv(), noCache: true });
    cleanup(t, client, wire);
    await assert.rejects(client.listTools(), error => {
      assert.equal(error?.code, "AUTH_ERROR");
      assert.match(error?.message ?? "", /Z_AI_API_KEY/);
      assert.doesNotMatch(error?.message ?? "", /synthetic-auth-detail/);
      return true;
    });
    assert.equal(wire.count(ENDPOINTS.search, "initialize"), 2,
      "one registration attempt plus one failure-path probe");
    assert.equal(wire.count(ENDPOINTS.reader, "initialize"), 1);
    assert.equal(wire.count(ENDPOINTS.zread, "initialize"), 1);
    assert.equal(wire.count(ENDPOINTS.search, "tools/list"), 0);
  });
}

test("fresh programmatic discovery redacts every server credential without changing invocation", async t => {
  isolateToolCache(t);
  const credential = "synthetic-programmatic-key";
  const wire = installWire({
    [ENDPOINTS.search]: { tools: [ECHO_TOOL] },
    [ENDPOINTS.reader]: { tools: [{ ...ECHO_TOOL, name: "read" }] },
    [ENDPOINTS.zread]: { tools: [{ ...ECHO_TOOL, name: "explore" }] },
  });
  const client = new ZaiMcpClient({ env: zaiEnv({ Z_AI_API_KEY: credential }), noCache: true });
  cleanup(t, client, wire);
  const tools = await client.listTools();
  assert.deepEqual(tools.map(tool => tool.name), [
    "scoutline.zai.search.echo",
    "scoutline.zai.reader.read",
    "scoutline.zai.zread.explore",
  ]);
  assert.doesNotMatch(JSON.stringify(tools), new RegExp(credential));
  for (const tool of tools) {
    assert.ok(tool.inputs);
    assert.ok(tool.outputs);
    const servers = tool.tool_call_template.config.mcpServers;
    for (const name of ["search", "reader", "zread"]) {
      assert.equal(servers[name].headers.Authorization, "[REDACTED]");
    }
  }
  const internal = await client.getTool("scoutline.zai.search.echo");
  assert.equal(internal.name, "scoutline_zai.search.echo");
  assert.doesNotMatch(JSON.stringify(internal), new RegExp(credential));

  assert.equal(await client.callToolRaw("scoutline.zai.search.echo", { message: "x" }), "ok");
  const call = wire.ledger.find(entry => entry.method === "tools/call");
  assert.equal(call.headers.authorization, `Bearer ${credential}`);
});

test("warm programmatic discovery keeps redacted metadata and skips transport", async t => {
  const directory = await mkdtemp(join(tmpdir(), "scoutline-legacy-warm-cache-"));
  const previous = {
    cacheDir: process.env.ZAI_CACHE_DIR,
    toolCache: process.env.ZAI_MCP_TOOL_CACHE,
  };
  process.env.ZAI_CACHE_DIR = directory;
  process.env.ZAI_MCP_TOOL_CACHE = "1";
  t.after(async () => {
    if (previous.cacheDir === undefined) delete process.env.ZAI_CACHE_DIR;
    else process.env.ZAI_CACHE_DIR = previous.cacheDir;
    if (previous.toolCache === undefined) delete process.env.ZAI_MCP_TOOL_CACHE;
    else process.env.ZAI_MCP_TOOL_CACHE = previous.toolCache;
    await rm(directory, { recursive: true, force: true });
  });

  const credential = "synthetic-warm-cache-key";
  const env = zaiEnv({ Z_AI_API_KEY: credential, ZAI_CACHE_DIR: directory });
  const wire = installZaiWire();
  const first = new ZaiMcpClient({ env, noCache: true });
  try {
    await first.listTools();
  } finally {
    await first.close();
  }
  const requestsBeforeWarmRead = wire.ledger.length;
  const second = new ZaiMcpClient({ env, noCache: true });
  cleanup(t, second, wire);
  const tools = await second.listTools();
  assert.deepEqual(tools.map(tool => tool.name), ["scoutline.zai.search.echo"]);
  assert.doesNotMatch(JSON.stringify(tools), new RegExp(credential));
  assert.equal(
    tools[0].tool_call_template.config.mcpServers.search.headers.Authorization,
    "[REDACTED]",
  );
  assert.equal(wire.ledger.length, requestsBeforeWarmRead, "the warm read must not redial");
});

for (const disableRetry of [false, true]) {
  test(`ZaiMcpClient owns the one transient tools/call retry (disableRetry=${disableRetry})`, async t => {
    isolateToolCache(t);
    const wire = installZaiWire([
      new McpError(ErrorCode.ConnectionClosed, "Connection closed"),
      { result: { content: [{ type: "text", text: "ok" }] } },
    ]);
    const client = new ZaiMcpClient({ env: zaiEnv(), noCache: true, disableRetry });
    cleanup(t, client, wire);
    const calling = client.callToolRaw("scoutline.zai.search.echo", { message: "x" });
    if (disableRetry) {
      await assert.rejects(calling, error => error?.code === "API_ERROR");
    } else {
      assert.equal(await calling, "ok");
    }
    const expectedAttempts = disableRetry ? 1 : 2;
    assert.equal(wire.count(ENDPOINTS.search, "tools/call"), expectedAttempts);
    assert.equal(wire.count(ENDPOINTS.search, "tools/list"), expectedAttempts);
    assert.equal(wire.count(ENDPOINTS.reader, "tools/list"), expectedAttempts,
      "an outer retry must replace and rediscover the whole client");
  });
}

for (const disableRetry of [false, true]) {
  test(`real SDK timeout keeps the legacy wrapper retry contract (disableRetry=${disableRetry})`, async t => {
    isolateToolCache(t);
    const wire = installZaiWire([
      { delay: 1_500, result: { content: [{ type: "text", text: "late" }] } },
      { result: { content: [{ type: "text", text: "ok" }] } },
    ]);
    const client = new ZaiMcpClient({ env: zaiEnv(), noCache: true, disableRetry });
    cleanup(t, client, wire);
    const started = Date.now();
    const calling = client.callToolRaw("scoutline.zai.search.echo", { message: "x" });
    if (disableRetry) {
      await assert.rejects(calling, error => error?.code === "API_ERROR");
    } else {
      assert.equal(await calling, "ok");
    }
    assert.ok(Date.now() - started >= 900, "the SDK timeout must fire before the outcome");
    const expectedAttempts = disableRetry ? 1 : 2;
    assert.equal(wire.count(ENDPOINTS.search, "tools/call"), expectedAttempts);
    assert.equal(wire.count(ENDPOINTS.search, "tools/list"), expectedAttempts);
  });
}

const retryCases = [
  { label: "normal default", server: "search", attempts: 2 },
  { label: "normal explicit two retries", server: "search", env: { ZAI_MCP_RETRY_COUNT: "2" }, attempts: 3 },
  { label: "normal disableRetry", server: "search", disableRetry: true, attempts: 1 },
  { label: "vision default", server: "vision", attempts: 3 },
  { label: "vision override zero", server: "vision", env: { ZAI_MCP_VISION_RETRY_COUNT: "0" }, attempts: 1 },
  { label: "vision legacy override", server: "vision", env: { Z_AI_RETRY_COUNT: "1" }, attempts: 2 },
  { label: "vision disableRetry", server: "vision", disableRetry: true, attempts: 1 },
  { label: "canonical request timeout", server: "search", message: "Request timeout", code: "TIMEOUT_ERROR", attempts: 2 },
  { label: "canonical request timeout disableRetry", server: "search", message: "Request timeout", code: "TIMEOUT_ERROR", disableRetry: true, attempts: 1 },
  { label: "alternate timed-out wording", server: "search", message: "MCP operation timed out", code: "API_ERROR", attempts: 2 },
];

for (const row of retryCases) {
  test(`legacy wrapper retry knob: ${row.label}`, async t => {
    isolateToolCache(t);
    const internalName = `scoutline_zai.${row.server}.echo`;
    let calls = 0;
    let closes = 0;
    const fake = {
      async registerManual() { return { success: true, errors: [] }; },
      async getTools() {
        return [{
          name: internalName,
          description: "echo",
          inputs: { type: "object" },
          outputs: {},
          tags: [],
          tool_call_template: {},
        }];
      },
      async callTool() { calls++; throw new Error(row.message ?? "ECONNREFUSED"); },
      async close() { closes++; },
    };
    const client = new ZaiMcpClient({
      utcpFactory: async () => fake,
      noCache: true,
      disableRetry: row.disableRetry,
      env: zaiEnv(row.env),
    });
    try {
      await assert.rejects(
        client.callToolRaw(`scoutline.zai.${row.server}.echo`, {}),
        error => error?.code === (row.code ?? "NETWORK_ERROR"),
      );
    } finally {
      await client.close();
    }
    assert.equal(calls, row.attempts);
    assert.equal(closes, row.attempts, "each failed attempt and the final client must close once");
  });
}
