import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { runProcess } from "./helpers/run-process.js";

// `repo tree --depth 2x` used to traverse at the numeric prefix's depth (#446).
// The synthetic Z.AI MCP registry serves a two-level repository (the root
// holds one directory, which holds one file) and ledgers the arguments of
// every directory request; a root request carries no dir_path.
const listings = {
  "": "<structure>\n├── docs/\n└── README.md\n</structure>",
  docs: "<structure>\n└── README.md\n</structure>",
};

async function run(t, depthArgs) {
  const dir = await mkdtemp(join(tmpdir(), "scoutline-repo-tree-depth-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ledger = join(dir, "ledger");
  const preload = join(dir, "transport.mjs");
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
      if (zread && method === "tools/call") appendFileSync(process.env.REPO_TREE_TEST_LEDGER, JSON.stringify(params.arguments) + "\\n");
      if (id === undefined) return new Response(null, { status: 202 });
      const result = method === "initialize"
        ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" } }
        : method === "tools/list"
          ? { tools: zread ? [{ name: "get_repo_structure", description: "Synthetic repository listing", inputSchema: { type: "object", properties: {} } }] : [] }
          : { content: [{ type: "text", text: (${JSON.stringify(listings)})[params.arguments.dir_path ?? ""] }] };
      return Response.json({ jsonrpc: "2.0", id, result });
    };
  `);
  const child = await runProcess(
    ["--isolated", "--provider", "zai", "--no-fallback", "repo", "tree", "fixture/project", "--no-cache", ...depthArgs],
    {
      config: { version: 1, providers: { zai: { apiKey: "synthetic-key" } } },
      // A file URL keeps a temp path with whitespace one NODE_OPTIONS token.
      env: { NODE_OPTIONS: `--import=${pathToFileURL(preload).href}`, REPO_TREE_TEST_LEDGER: ledger },
    },
  );
  const directories = (await readFile(ledger, "utf8")).trim().split("\n").filter(Boolean).map((line) => JSON.parse(line).dir_path ?? "");
  return { ...child, directories };
}

// The long fraction is one Number() rounds up to 1; its radix-10 integral
// prefix is 0, which the base rejected.
for (const [label, args] of [
  ["a trailing suffix", ["--depth", "2x"]],
  ["a fraction that rounds up to one", ["--depth", "0.999999999999999999"]],
]) {
  test(`repo tree rejects --depth with ${label} before any directory request`, async (t) => {
    const child = await run(t, args);
    assert.deepEqual(child.directories, []);
    assert.equal(child.code, 1, child.stdout + child.stderr);
    assert.equal(child.stdout, "");
    assert.deepEqual(JSON.parse(child.stderr), {
      success: false,
      error: "Depth must be a positive integer",
      code: "VALIDATION_ERROR",
      statusCode: 400,
    });
  });
}

for (const [label, args, depth, directories] of [
  ["a valid depth", ["--depth", "2"], 2, ["", "docs"]],
  ["an omitted depth", [], 1, [""]],
  ["a fractional depth", ["--depth", "1.5"], 1, [""]],
  // Number() rounds this up to 2; its radix-10 integral prefix is 1.
  ["a fraction that rounds up past its floor", ["--depth", "1.999999999999999999"], 1, [""]],
]) {
  test(`repo tree preserves ${label} through compiled dispatch`, async (t) => {
    const child = await run(t, args);
    assert.equal(child.code, 0, child.stderr);
    assert.equal(JSON.parse(child.stdout).depth, depth);
    assert.deepEqual(child.directories, directories);
  });
}
