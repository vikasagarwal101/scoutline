import { createInterface } from "node:readline";
const schema = { type: "object", properties: {
  "dash-key": { type: "object", properties: { 'quote"key': { type: "string" }, "inner-dash": { type: "boolean" } }, required: ['quote"key', "inner-dash"] },
  'top"quote': { type: "string" },
  fixed: { type: "array", items: [{ type: "string" }, { type: "integer" }], minItems: 2, additionalItems: false },
  flexible: { type: "array", items: [{ type: "string" }, { type: "number" }], minItems: 1 },
  forbidden: { type: "array", items: [false], additionalItems: false },
  impossible: { type: "array", items: [false], minItems: 1 },
  unrestricted: { type: "array", items: [true], minItems: 1, additionalItems: false },
  choice: { enum: ["yes", 3, null, ["x", 2], { "odd-key": true }] },
}, required: ["dash-key", 'top"quote', "fixed", "flexible", "choice"] };
createInterface({ input: process.stdin }).on("line", line => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  const result = method === "initialize" ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "schema-fixture", version: "1" } }
    : method === "tools/list" ? { tools: [{ name: "schema", inputSchema: schema, outputSchema: schema }] } : undefined;
  if (!result) throw new Error(`Unexpected method ${method}`);
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
});
