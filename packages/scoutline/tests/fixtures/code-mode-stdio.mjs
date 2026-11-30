import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const [ledger, mode] = process.argv.slice(2);
const record = event => appendFileSync(ledger, event + "\n");
record(`pid ${process.pid}`);
const input = createInterface({ input: process.stdin });
if (mode.startsWith("inherited-pipe")) {
  const grandchild = spawn(process.execPath, ["--eval", "setTimeout(() => {}, 20000)"], {
    stdio: ["ignore", process.stdout, "ignore"],
  });
  record(`descendant ${grandchild.pid}`);
  grandchild.unref();
}
input.on("close", () => record("stdin closed"));
if (mode === "stubborn") {
  setInterval(() => {}, 10000);
  process.on("SIGTERM", () => record("SIGTERM ignored"));
}
input.on("line", line => {
  const { id, method, params } = JSON.parse(line);
  if (method === "notifications/cancelled") record(`cancelled ${params.requestId}`);
  if (id === undefined) return;
  let result;
  if (method === "initialize") {
    result = { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "stdio-fixture", version: "1" } };
  } else if (method === "tools/list") {
    if (mode === "inherited-pipe-failure") {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32000, message: "Connection closed (fixture registration failure)" } }) + "\n");
      return;
    }
    result = { tools: [{
      name: "fixture-echo",
      inputSchema: { type: "object", properties: { message: { type: "string" } }, required: ["message"] },
      outputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
    }] };
  } else if (method === "tools/call") {
    record(`call ${id} ${params.arguments.message}`);
    if (params.arguments.message === "hold") return;
    const text = `stdio:${params.arguments.message}`;
    result = { content: [{ type: "text", text }], structuredContent: { text } };
  } else {
    throw new Error("Unexpected stdio fixture method");
  }
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
});
