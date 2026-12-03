import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runProcess } from "./helpers/run-process.js";

// Code Mode flattens each advertised MCP name to one guest property. Two
// names that flatten alike used to leave the later registration answering for
// both (#422). Discovery now fails before the guest registers anything.
const preload = new URL("./fixtures/code-mode-catalog-preload.mjs", import.meta.url).href;
// Discovery alone: no tool call, and no second search initialize, which is
// what the registration failure's auth probe would look like.
const discovery = [
  "initialize /api/mcp/web_reader/mcp",
  "initialize /api/mcp/web_search_prime/mcp",
  "initialize /api/mcp/zread/mcp",
  "tools/list /api/mcp/web_reader/mcp",
  "tools/list /api/mcp/web_search_prime/mcp",
  "tools/list /api/mcp/zread/mcp",
];
const chain = 'return scoutline_zai.search_foo_bar({ message: "x" });';
const apiKey = "fixture_api_key_9c1";
const help = "Ask the MCP server operator to rename one of the conflicting tools. If the collision comes from a custom Vision server, disable it with Z_AI_VISION_MCP=0.";

async function run(t, args, tools) {
  const dir = await mkdtemp(join(tmpdir(), "scoutline-code-mode-names-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ledger = join(dir, "ledger");
  await writeFile(ledger, "");
  await writeFile(join(dir, "chain.js"), chain);
  const child = await runProcess(["--isolated", ...args], {
    cwd: dir,
    env: {
      NODE_OPTIONS: `--import=${preload}`,
      CODE_MODE_TEST_LEDGER: ledger,
      CODE_MODE_TEST_TOOLS: tools,
      Z_AI_API_KEY: apiKey,
      Z_AI_VISION_MCP: "0",
    },
  });
  return { ...child, requests: (await readFile(ledger, "utf8")).trimEnd().split("\n").sort() };
}

const envelope = stderr => JSON.parse(stderr.trimEnd().split("\n").at(-1));

// Every surface that publishes or registers the guest catalog.
const surfaces = [
  ["code interfaces", ["code", "interfaces"]],
  ["code eval", ["code", "eval", chain]],
  ["code run", ["code", "run", "chain.js"]],
  ["tools --typescript", ["tools", "--typescript"]],
];

for (const [tools, first, second] of [
  ["foo-bar,foo_bar", "foo-bar", "foo_bar"],
  ["foo_bar,foo-bar", "foo-bar", "foo_bar"],
  ["foo.bar,foo_bar", "foo.bar", "foo_bar"],
]) {
  for (const [surface, args] of surfaces) {
    test(`${surface} refuses ${tools} before any guest registration`, async t => {
      const child = await run(t, args, tools);
      assert.deepEqual(child.requests, discovery);
      assert.equal(child.code, 1, child.stdout + child.stderr);
      assert.deepEqual(envelope(child.stderr), {
        success: false,
        error: `Code Mode tool discovery failed: "scoutline_zai.search.${first}" and "scoutline_zai.search.${second}" both map to one guest name`,
        code: "VALIDATION_ERROR",
        help,
        statusCode: 400,
      });
    });
  }
}

for (const tool of ["foo-bar", "foo_bar"]) {
  test(`an unambiguous ${tool} stays addressable and identical in CLI and guest introspection`, async t => {
    const catalog = `plain,${tool}`;
    const listed = await run(t, ["code", "interfaces"], catalog);
    assert.equal(listed.code, 0, listed.stderr);
    const { stdout, requests } = await run(t, ["code", "eval", `return [
      __interfaces,
      __getToolInterface("scoutline_zai.search.${tool}"),
      scoutline_zai.search_plain({ message: "x" }),
      scoutline_zai.search_foo_bar({ message: "x" }),
    ];`], catalog);
    const [interfaces, definition, plain, routed] = JSON.parse(stdout);
    assert.equal(interfaces, JSON.parse(listed.stdout));
    assert.match(definition, /Access as: scoutline_zai\.search_foo_bar\(args\)/);
    assert.deepEqual([plain, routed], ["plain", tool]);
    assert.deepEqual(requests, [...discovery, `tools/call ${tool}`, "tools/call plain"].sort());
  });
}

// Presentation filtering happens after catalog-wide collision validation, so
// naming one side of a colliding pair cannot make this surface accept a
// catalog that `code interfaces`, `code run` and unfiltered discovery reject.
test("tools --typescript --filter cannot hide a catalog collision", async t => {
  const child = await run(t, ["tools", "--typescript", "--filter", "foo-bar"], "foo-bar,foo_bar");
  assert.deepEqual(child.requests, discovery);
  assert.equal(child.code, 1, child.stdout + child.stderr);
  assert.deepEqual(envelope(child.stderr), {
    success: false,
    error: `Code Mode tool discovery failed: "scoutline_zai.search.foo-bar" and "scoutline_zai.search.foo_bar" both map to one guest name`,
    code: "VALIDATION_ERROR",
    help,
    statusCode: 400,
  });
});

test("tools --typescript --filter selects a sanitized access name", async t => {
  const child = await run(t, ["tools", "--typescript", "--filter", "scoutline_zai.search_foo_bar"], "foo-bar,plain");
  assert.equal(child.code, 0, child.stdout + child.stderr);
  const typed = JSON.parse(child.stdout);
  assert.match(typed, /interface search_foo_barInput/);
  assert.match(typed, /Access as: scoutline_zai\.search_foo_bar\(args\)/);
  assert.doesNotMatch(typed, /search_plainInput/);
  assert.deepEqual(child.requests, discovery);
});

test("the discovery failure redacts a credential embedded in a tool name", async t => {
  const child = await run(t, ["code", "interfaces"], `x-${apiKey},x_${apiKey}`);
  assert.equal(child.code, 1, child.stdout + child.stderr);
  assert.ok(!child.stderr.includes(apiKey), child.stderr);
  assert.equal(envelope(child.stderr).error, 'Code Mode tool discovery failed: "scoutline_zai.search.x-[REDACTED]" and "scoutline_zai.search.x_[REDACTED]" both map to one guest name');
});
