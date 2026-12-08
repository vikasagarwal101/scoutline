import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { runProcess } from "./helpers/run-process.js";

// `repo search` and `repo read` accept `--depth` but never dispatch it, so a
// `--save` artifact recorded a depth that no request carried (#551). Only
// `tree` and `brief` consume a depth. The synthetic Z.AI repository registry
// ledgers the name and arguments of every tool call.
const answers = {
  search_doc: "<excerpt>export function load() {}</excerpt>",
  read_file: "<file_content>export function load() {}\n</file_content>",
};
// The root holds one directory, which holds one file. A root request
// carries no dir_path.
const listings = {
  "": "<structure>\n├── docs/\n└── README.md\n</structure>",
  docs: "<structure>\n└── README.md\n</structure>",
};

async function run(t, args) {
  const dir = await mkdtemp(join(tmpdir(), "scoutline-repo-save-depth-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ledger = join(dir, "ledger");
  const preload = join(dir, "transport.mjs");
  const artifacts = join(dir, "artifacts");
  await writeFile(ledger, "");
  await writeFile(preload, `
    import { appendFileSync } from "node:fs";
    globalThis.fetch = async (input, options) => {
      const request = new Request(input, options);
      const url = new URL(request.url);
      const zread = url.pathname === "/api/mcp/zread/mcp";
      if (url.origin !== "https://api.z.ai" || !zread && !["/api/mcp/web_search_prime/mcp", "/api/mcp/web_reader/mcp"].includes(url.pathname)) {
        throw new Error("Unexpected fixture request " + url.href);
      }
      const { method, id, params } = await request.json();
      if (id === undefined) return new Response(null, { status: 202 });
      const result = method === "initialize"
        ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" } }
        : method === "tools/list"
          ? { tools: zread ? (${JSON.stringify([...Object.keys(answers), "get_repo_structure"])}).map((name) => ({ name, description: "Synthetic " + name, inputSchema: { type: "object", properties: {} } })) : [] }
          : { content: [{ type: "text", text: (${JSON.stringify(answers)})[params.name] ?? (${JSON.stringify(listings)})[params.arguments.dir_path ?? ""] }] };
      if (zread && method === "tools/call") appendFileSync(process.env.REPO_SAVE_TEST_LEDGER, JSON.stringify([params.name, params.arguments]) + "\\n");
      return Response.json({ jsonrpc: "2.0", id, result });
    };
  `);
  // A trailing --save is the master-only form.
  const child = await runProcess([...args, "--save"], {
    config: { version: 1, providers: { zai: { apiKey: "synthetic-key" } } },
    // A file URL keeps a temp path with whitespace one NODE_OPTIONS token.
    env: { NODE_OPTIONS: `--import=${pathToFileURL(preload).href}`, SCOUTLINE_ARTIFACTS_DIR: artifacts, REPO_SAVE_TEST_LEDGER: ledger },
  });
  assert.equal(child.code, 0, child.stderr);
  const calls = (await readFile(ledger, "utf8")).trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
  // --isolated gives the run its own store under the artifacts root.
  const stores = await readdir(join(artifacts, "isolated"));
  assert.equal(stores.length, 1);
  const { entries } = JSON.parse(await readFile(join(artifacts, "isolated", stores[0], "index.json"), "utf8"));
  return { ...child, calls, savedArgs: entries.filter((entry) => entry.kind === "save").map((entry) => entry.args) };
}

const directories = (calls) =>
  calls.filter(([tool]) => tool === "get_repo_structure").map(([, request]) => request.dir_path ?? "");

for (const [label, depth] of [
  ["an omitted depth", []],
  ["a valid depth", ["--depth", "7"]],
  ["a malformed depth", ["--depth", "junk"]],
]) {
  test(`repo search --save with ${label}: one request, no depth recorded`, async (t) => {
    const child = await run(t, ["--isolated", "repo", "search", "fixture/project", "load", ...depth]);
    assert.deepEqual(child.calls, [["search_doc", { repo_name: "fixture/project", query: "load", language: "en" }]]);
    assert.deepEqual(child.savedArgs, [{}]);
  });

  test(`repo read --save with ${label}: one request, no depth recorded`, async (t) => {
    const child = await run(t, ["--isolated", "repo", "read", "fixture/project", "src/index.ts", ...depth]);
    assert.deepEqual(child.calls, [["read_file", { repo_name: "fixture/project", file_path: "src/index.ts" }]]);
    assert.deepEqual(child.savedArgs, [{}]);
  });
}

for (const command of ["tree", "brief"]) {
  for (const [label, depth, recorded, listed] of [
    ["an omitted depth", [], {}, [""]],
    ["a valid depth", ["--depth", "2"], { depth: 2 }, ["", "docs"]],
  ]) {
    test(`repo ${command} --save with ${label}: saved args and traversal unchanged`, async (t) => {
      const child = await run(t, ["--isolated", "repo", command, "fixture/project", ...depth]);
      assert.deepEqual(directories(child.calls), listed);
      assert.deepEqual(child.savedArgs, [recorded]);
    });
  }
}

// Brief's own validator accepts `Number()` spellings such as `2e0`, which
// the shared parse reads as NaN: only this row tells the two apart.
test("repo brief --save with a depth only its own validator accepts: records the dispatched value", async (t) => {
  const child = await run(t, ["--isolated", "repo", "brief", "fixture/project", "--depth", "2e0"]);
  assert.deepEqual(directories(child.calls), ["", "docs"]);
  assert.deepEqual(child.savedArgs, [{ depth: 2 }]);
});
