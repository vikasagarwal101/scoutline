import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBraveDescriptor } from "../dist/providers/brave/adapter.js";

test("Brave passive harvest reads and writes the adapter's config root", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "brave-roots-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ambient = join(dir, "ambient"), injected = join(dir, "injected");
  await mkdir(ambient); await mkdir(injected);
  const ambientFile = join(ambient, "state.json");
  const initial = JSON.stringify({ version: 1, quota: {} });
  await writeFile(ambientFile, initial);
  const before = await stat(ambientFile);
  const previous = process.env.SCOUTLINE_CONFIG_DIR;
  process.env.SCOUTLINE_CONFIG_DIR = ambient;
  try {
    const descriptor = createBraveDescriptor({ transport: { fetch: async () => Response.json(
      { web: { results: [] } },
      { headers: { "X-RateLimit-Limit": "10", "X-RateLimit-Policy": "10;w=86400", "X-RateLimit-Remaining": "8", "X-RateLimit-Reset": "100" } },
    ) } });
    await descriptor.create({ env: { SCOUTLINE_CONFIG_DIR: injected, BRAVE_SEARCH_API_KEY: "synthetic-account-b" } }).search.invoke({ query: "synthetic" });
    const after = await stat(ambientFile);
    assert.equal(await readFile(ambientFile, "utf8"), initial);
    assert.equal(after.ino, before.ino); assert.equal(after.mtimeMs, before.mtimeMs);
    const actual = JSON.parse(await readFile(join(injected, "state.json"), "utf8"));
    assert.equal(actual.quota.brave.credentialFingerprint, createHash("sha256").update("synthetic-account-b").digest("hex"));
    assert.equal(actual.quota.brave.categories[0].current.remaining, 8);
  } finally {
    if (previous === undefined) delete process.env.SCOUTLINE_CONFIG_DIR;
    else process.env.SCOUTLINE_CONFIG_DIR = previous;
  }
});
