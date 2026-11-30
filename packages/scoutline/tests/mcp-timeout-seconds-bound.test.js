/**
 * #419 — the shared MCP template rounds Z_AI_TIMEOUT milliseconds up to
 * whole seconds, and both consumers multiply those seconds back by 1000
 * before arming a timer (legacy `@utcp/mcp` `_getTimeoutMs()` and Direct
 * Code Mode's `config.timeout * 1000`). Before the fix, an input that is a
 * valid Node timer delay (for example 2,147,483,001 ms) rounded up to a
 * seconds value that overflowed the 32-bit timer range once converted
 * back: Node emitted `TimeoutOverflowWarning` and fired the timer after
 * ~1 ms, so a healthy request aborted immediately.
 *
 * These tests pin the conversion at the three boundary inputs (the last
 * safe millisecond value, the first presently overflowing value, and the
 * maximum value the resolver accepts), the preserved ordinary/default
 * rounding, and the raw-millisecond Vision subprocess passthrough. Two
 * synthetic delayed-reply tests cover the real consumers: a
 * `tools/list` held by a loopback MCP server at the high boundary must
 * still be delivered, and no native timer-overflow warning may be
 * emitted.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

import { UtcpClient } from "@utcp/sdk";
import "@utcp/mcp";

import {
  buildMcpCallTemplate,
  MCP_TIMEOUT_SECONDS_MAX,
  toMcpTimeoutSeconds,
} from "../dist/lib/mcp-config.js";
import { DirectCodeModeClient } from "../dist/lib/code-mode-mcp.js";
import { TIMEOUT_MS_MAX } from "../dist/lib/timeout.js";

const API_KEY = "dummy-419-key";
const SAFE_MS = 2_147_483_000;
const FIRST_OVERFLOW_MS = 2_147_483_001;
const DELAY_MS = 200;
const HTTP_SERVERS = ["search", "reader", "zread"];

function envFor(timeoutMs) {
  return {
    Z_AI_API_KEY: API_KEY,
    ...(timeoutMs === undefined ? {} : { Z_AI_TIMEOUT: String(timeoutMs) }),
  };
}

/** The shared template pointed at a loopback server, extra servers removed. */
function loopbackTemplate(url, timeoutMs) {
  const template = buildMcpCallTemplate({ env: envFor(timeoutMs) });
  const servers = template.config.mcpServers;
  for (const name of Object.keys(servers)) {
    if (name !== "search") delete servers[name];
  }
  servers.search.url = url;
  return template;
}

/**
 * Minimal streamable-HTTP MCP server: answers initialize, accepts the
 * initialized notification, and holds tools/list and tools/call replies
 * for a fixed delay. GET returns 405 so the SDK's optional SSE stream is
 * skipped.
 */
async function startDelayedMcpServer() {
  const requests = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      if (req.method === "GET") {
        res.statusCode = 405;
        res.end();
        return;
      }
      if (req.method === "DELETE") {
        res.statusCode = 200;
        res.end();
        return;
      }
      const message = JSON.parse(body);
      requests.push(message.method ?? "response");
      if (message.method === "initialize") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({
          jsonrpc: "2.0",
          id: message.id,
          result: {
            protocolVersion: message.params.protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: "delayed-419", version: "1.0.0" },
          },
        }));
        return;
      }
      if (message.method === "notifications/initialized") {
        res.statusCode = 202;
        res.end();
        return;
      }
      const reply = (result) => {
        setTimeout(() => {
          if (res.destroyed) return;
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
        }, DELAY_MS);
      };
      if (message.method === "tools/list") {
        reply({ tools: [{ name: "echo", description: "echo", inputSchema: { type: "object", properties: {} } }] });
        return;
      }
      if (message.method === "tools/call") {
        reply({ content: [{ type: "text", text: "ok" }] });
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}/mcp`,
    requests,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

/** Collect Node's runtime 'warning' events for the duration of one test. */
function captureWarnings() {
  const warnings = [];
  const listener = (warning) => warnings.push(`${warning.name}: ${warning.message}`);
  process.on("warning", listener);
  return {
    warnings,
    stop: () => process.off("warning", listener),
    flush: () => new Promise((resolve) => setImmediate(resolve)),
  };
}

describe("#419 MCP template timeout seconds stay inside the Node timer range", () => {
  it("derives the seconds ceiling from TIMEOUT_MS_MAX and keeps the seconds→ms round trip in range", () => {
    assert.equal(MCP_TIMEOUT_SECONDS_MAX, Math.floor(TIMEOUT_MS_MAX / 1000));
    assert.ok(MCP_TIMEOUT_SECONDS_MAX * 1000 <= TIMEOUT_MS_MAX,
      `${MCP_TIMEOUT_SECONDS_MAX}s must convert back within ${TIMEOUT_MS_MAX}ms`);
    assert.ok((MCP_TIMEOUT_SECONDS_MAX + 1) * 1000 > TIMEOUT_MS_MAX,
      "the ceiling must be the largest whole-second value that converts back in range");
  });

  it("preserves ordinary and default rounding", () => {
    const cases = [
      [1, 1],
      [999, 1],
      [1000, 1],
      [1500, 2],
      [29_999, 30],
      [30_000, 30],
      [30_001, 31],
    ];
    for (const [ms, seconds] of cases) {
      assert.equal(toMcpTimeoutSeconds(ms), seconds, `${ms}ms must round to ${seconds}s`);
    }

    const template = buildMcpCallTemplate({ env: envFor(undefined) });
    for (const name of [...HTTP_SERVERS, "vision"]) {
      assert.equal(template.config.mcpServers[name].timeout, 30, `${name} default timeout must stay 30s`);
    }
    for (const name of HTTP_SERVERS) {
      assert.equal(template.config.mcpServers[name].sse_read_timeout, 30,
        `${name} default sse_read_timeout must stay 30s`);
    }
  });

  it("pins the safe input, the first overflowing input, and the maximum input", () => {
    const cases = [
      [SAFE_MS, 2_147_483],
      [FIRST_OVERFLOW_MS, 2_147_483],
      [TIMEOUT_MS_MAX, 2_147_483],
    ];
    for (const [ms, seconds] of cases) {
      assert.equal(toMcpTimeoutSeconds(ms), seconds, `${ms}ms must clamp to ${seconds}s`);
      const template = buildMcpCallTemplate({ env: envFor(ms) });
      for (const name of [...HTTP_SERVERS, "vision"]) {
        const effectiveMs = template.config.mcpServers[name].timeout * 1000;
        assert.ok(effectiveMs <= TIMEOUT_MS_MAX,
          `${name} request timer for ${ms}ms must stay within ${TIMEOUT_MS_MAX}ms, got ${effectiveMs}ms`);
      }
      for (const name of HTTP_SERVERS) {
        const sseMs = template.config.mcpServers[name].sse_read_timeout * 1000;
        assert.ok(sseMs <= TIMEOUT_MS_MAX,
          `${name} SSE read timer for ${ms}ms must stay within ${TIMEOUT_MS_MAX}ms, got ${sseMs}ms`);
      }
    }
  });

  it("keeps the Vision subprocess Z_AI_TIMEOUT in raw milliseconds", () => {
    for (const ms of [30_000, SAFE_MS, FIRST_OVERFLOW_MS, TIMEOUT_MS_MAX]) {
      const template = buildMcpCallTemplate({ env: envFor(ms) });
      assert.equal(template.config.mcpServers.vision.env.Z_AI_TIMEOUT, String(ms),
        "the direct Vision subprocess must receive the configured millisecond value unchanged");
    }
  });
});

describe("#419 real consumers deliver a delayed reply at the high boundary", () => {
  it("Direct Code Mode keeps a delayed tools/list reply and emits no timer-overflow warning", async () => {
    const capture = captureWarnings();
    const fixture = await startDelayedMcpServer();
    const client = new DirectCodeModeClient();
    try {
      const started = Date.now();
      const result = await client.registerManual(loopbackTemplate(fixture.url, FIRST_OVERFLOW_MS));
      const elapsed = Date.now() - started;
      await capture.flush();
      assert.equal(result.success, true, "registration must complete against the delayed server");
      assert.ok(elapsed >= DELAY_MS,
        `the delayed reply must be awaited (expected >= ${DELAY_MS}ms, got ${elapsed}ms)`);
      assert.deepEqual(capture.warnings, [],
        `no native runtime warning may fire, saw ${JSON.stringify(capture.warnings)}`);
      assert.ok(fixture.requests.includes("tools/list"), "tools/list must reach the server");
    } finally {
      capture.stop();
      await client.close();
      await fixture.close();
    }
  });

  it("legacy UTCP keeps a delayed tools/list reply and a delayed tool call, with no timer-overflow warning", async () => {
    const capture = captureWarnings();
    const fixture = await startDelayedMcpServer();
    const client = await UtcpClient.create();
    try {
      const registrationStarted = Date.now();
      const registration = await client.registerManual(loopbackTemplate(fixture.url, FIRST_OVERFLOW_MS));
      const registrationElapsed = Date.now() - registrationStarted;
      assert.equal(registration.success, true, "registration must complete against the delayed server");
      assert.ok(registrationElapsed >= DELAY_MS,
        `the delayed tools/list must be awaited (expected >= ${DELAY_MS}ms, got ${registrationElapsed}ms)`);

      const callStarted = Date.now();
      const call = await client.callTool("scoutline_zai.search.echo", { text: "hi" });
      const callElapsed = Date.now() - callStarted;
      assert.equal(call, "ok");
      assert.ok(callElapsed >= DELAY_MS,
        `the delayed tool call must be awaited (expected >= ${DELAY_MS}ms, got ${callElapsed}ms)`);

      await capture.flush();
      assert.deepEqual(capture.warnings, [],
        `no native runtime warning may fire, saw ${JSON.stringify(capture.warnings)}`);
    } finally {
      capture.stop();
      await client.close();
      await fixture.close();
    }
  });
});
