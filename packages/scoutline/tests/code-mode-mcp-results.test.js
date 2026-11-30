/**
 * #421 — the guest-facing MCP result adapter (`toolValue` and its call site).
 *
 * Two defects are pinned here:
 *
 * 1. A response that declares `isError: true` was returned to guest code as a
 *    successful value, so a guest `try/catch` could not see the failure. The
 *    declared error must now reject the host call — AFTER `withSession`
 *    returns, because inside the session operation arbitrary tool text
 *    reaches the transport classifier: a transient-looking application
 *    message ("connection closed") would evict the session and replay the
 *    call, while an auth- or timeout-shaped message ("unauthorized") would
 *    evict it without the replay. The guest receives the executor's fixed
 *    safe message; the provider diagnostic stays out of guest space.
 * 2. Blank or whitespace-only success text was coerced by `Number("")` to a
 *    numeric 0. Empty/whitespace text is preserved verbatim, genuine numeric
 *    0 stays numeric, and ordinary structured/successful shapes are unchanged.
 *
 * The wire fixture is a protocol-valid Streamable HTTP MCP responder installed
 * as `globalThis.fetch` for the duration of each run; its ledger is the
 * no-replay control. Tests are hermetic: no credentials, no config, no live
 * endpoint, no CLI spawn.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { DirectCodeModeClient } from "../dist/lib/code-mode-mcp.js";

const ENDPOINT = "https://api.z.ai/api/mcp/result_fixture/mcp";
const TOOL = "scoutline_zai.fixture_echo";
const PROVIDER_DIAGNOSTIC = "PROVIDER_SECRET_DIAGNOSTIC";

/** The production template shape, narrowed to one synthetic HTTP server. */
function template() {
  return {
    name: "scoutline.zai",
    call_template_type: "mcp",
    config: {
      mcpServers: {
        fixture: { transport: "http", url: ENDPOINT, headers: {}, timeout: 5 },
      },
    },
    register_resources_as_tools: false,
  };
}

/**
 * Install a protocol-valid MCP responder that serves `results` in order for
 * successive `tools/call` requests. Returns the request ledger.
 */
function installWire(results) {
  const queued = [...results];
  const ledger = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    // The SDK resolves the endpoint through the global fetch binding.
    const request = new Request(input, init);
    assert.equal(request.url, ENDPOINT, `unexpected destination: ${request.url}`);
    if (request.method !== "POST") return new Response(null, { status: 405 });
    const body = await request.json();
    assert.equal(body.jsonrpc, "2.0");
    ledger.push(body.method);
    // Notifications (no id) are acknowledged without a JSON-RPC response.
    if (body.id === undefined) return new Response(null, { status: 202 });
    if (body.method === "initialize") {
      return Response.json({
        jsonrpc: "2.0",
        id: body.id,
        result: {
          protocolVersion: body.params.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: "result-fixture", version: "1" },
        },
      });
    }
    if (body.method === "tools/list") {
      return Response.json({
        jsonrpc: "2.0",
        id: body.id,
        result: {
          tools: [{
            name: "echo",
            description: "Echo synthetic input",
            inputSchema: {
              type: "object",
              properties: { message: { type: "string" } },
              required: ["message"],
            },
          }],
        },
      });
    }
    if (body.method === "tools/call") {
      const next = queued.shift();
      assert.ok(next, "fixture received more tools/call requests than scripted");
      return Response.json({ jsonrpc: "2.0", id: body.id, result: next });
    }
    throw new Error(`Unexpected fixture MCP method ${body.method}`);
  };
  return {
    ledger,
    counts: method => ledger.filter(entry => entry === method).length,
    restore: () => { globalThis.fetch = real; },
  };
}

/** Register one synthetic server, run `script`, and return the result envelope. */
async function runWire(results, script) {
  const wire = installWire(results);
  const client = new DirectCodeModeClient();
  try {
    assert.deepEqual(await client.registerManual(template()), { success: true });
    const outcome = await client.callToolChain(script, 5_000);
    return { ...outcome, wire };
  } finally {
    wire.restore();
    await client.close().catch(() => {});
  }
}

const catchScript = `
  try {
    scoutline_zai.fixture_echo({ message: "boom" });
    return { caught: false };
  } catch (error) {
    return { caught: true, isError: error instanceof Error, message: error.message };
  }
`;

test("a tool-declared error is a catchable guest error without provider diagnostics", async () => {
  const { result, logs, wire } = await runWire(
    [{ isError: true, content: [{ type: "text", text: PROVIDER_DIAGNOSTIC }] }],
    catchScript,
  );
  assert.deepEqual(result, { caught: true, isError: true, message: "MCP tool call failed" });
  // The diagnostic never reaches the guest result, the captured logs, or the
  // error text the guest sees.
  const observable = JSON.stringify({ result, logs });
  assert.ok(!observable.includes(PROVIDER_DIAGNOSTIC), `provider diagnostic leaked: ${observable}`);
  assert.deepEqual(
    wire.ledger.filter(method => !method.startsWith("notifications/")),
    ["initialize", "tools/list", "tools/call"],
  );
});

test("a declared error whose text imitates a transient transport failure is not replayed", async () => {
  // `sessionFailure` classifies "connection closed"/"disconnected" as
  // transient and evicts + replays. Classifying INSIDE the session operation
  // would therefore redial and call the tool twice for an ordinary
  // application error; classifying after it returns keeps one call.
  const { result, wire } = await runWire(
    [{
      isError: true,
      content: [{ type: "text", text: "Connection closed by upstream: ECONNRESET" }],
    }],
    catchScript,
  );
  assert.deepEqual(result, { caught: true, isError: true, message: "MCP tool call failed" });
  assert.equal(wire.counts("initialize"), 1, `redialed the session: ${wire.ledger.join(",")}`);
  assert.equal(wire.counts("tools/list"), 1);
  assert.equal(wire.counts("tools/call"), 1);
});

test("a declared error wins over structured content", async () => {
  const { result, wire } = await runWire(
    [{ isError: true, structuredContent: { result: 5 } }],
    catchScript,
  );
  assert.deepEqual(result, { caught: true, isError: true, message: "MCP tool call failed" });
  assert.equal(wire.counts("tools/call"), 1);
});

test("blank success text stays text while genuine zero and structured content are preserved", async () => {
  const script = `
    return [
      scoutline_zai.fixture_echo({ message: "empty" }),
      scoutline_zai.fixture_echo({ message: "spaces" }),
      scoutline_zai.fixture_echo({ message: "newlines" }),
      scoutline_zai.fixture_echo({ message: "zero" }),
      scoutline_zai.fixture_echo({ message: "plain" }),
      scoutline_zai.fixture_echo({ message: "json" }),
      scoutline_zai.fixture_echo({ message: "wrapped" }),
      scoutline_zai.fixture_echo({ message: "structured" }),
      scoutline_zai.fixture_echo({ message: "items" }),
      scoutline_zai.fixture_echo({ message: "image" }),
    ];
  `;
  const { result, logs, wire } = await runWire([
    { content: [{ type: "text", text: "" }] },
    { content: [{ type: "text", text: "   " }] },
    { content: [{ type: "text", text: "\n\t " }] },
    { content: [{ type: "text", text: "0" }] },
    { content: [{ type: "text", text: "hello" }] },
    { content: [{ type: "text", text: '{"k":"v"}' }] },
    { structuredContent: { result: 5 } },
    { structuredContent: { a: 1, b: [2] } },
    { content: [{ type: "text", text: "a" }, { type: "text", text: "b" }] },
    { content: [{ type: "image", data: "AA==", mimeType: "image/png" }] },
  ], script);
  assert.deepEqual(logs, []);
  assert.deepEqual(result, [
    "",
    "   ",
    "\n\t ",
    0,
    "hello",
    { k: "v" },
    5,
    { a: 1, b: [2] },
    ["a", "b"],
    { type: "image", data: "AA==", mimeType: "image/png" },
  ]);
  assert.equal(typeof result[3], "number");
  assert.equal(typeof result[0], "string");
  assert.equal(wire.counts("tools/call"), 10);
  assert.equal(wire.counts("initialize"), 1, "successful calls reuse the session");
});

// Preservation, not a #421 regression pin: the uncaught execution-failure
// envelope belongs to #330 / PR #425, which is still pending. Only the parts
// that #425 preserves are asserted here (the result stays null and the safe
// message is the guest-thrown one); the error envelope itself is not pinned.
test("uncaught declared error stays an execution failure (envelope owned by #330/#425)", async () => {
  const { result, logs, wire } = await runWire(
    [{ isError: true, content: [{ type: "text", text: PROVIDER_DIAGNOSTIC }] }],
    'return scoutline_zai.fixture_echo({ message: "boom" });',
  );
  assert.equal(result, null);
  assert.ok(logs.some(line => line.startsWith("[ERROR] Code execution failed: MCP tool call failed")),
    `unexpected execution log: ${JSON.stringify(logs)}`);
  assert.ok(!JSON.stringify(logs).includes(PROVIDER_DIAGNOSTIC));
  assert.equal(wire.counts("tools/call"), 1);
});
