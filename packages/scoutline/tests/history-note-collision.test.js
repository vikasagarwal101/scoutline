import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

test("compiled history note reports the committed identity in every output mode", () => {
  const root = mkdtempSync(join(tmpdir(), "scoutline-note-collision-"));
  try {
    const preload = join(root, "fixed.mjs");
    writeFileSync(preload, `import crypto from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
Date.now = () => Date.parse('2026-11-28T21:30:00Z');
const original = crypto.randomBytes;
let serial = Number(process.env.NOTE_ENTROPY_START);
crypto.randomBytes = (size, callback) => {
  if (size !== 2 || callback !== undefined) return original(size, callback);
  const bytes = Buffer.alloc(2); bytes.writeUInt16BE(++serial); return bytes;
};
syncBuiltinESMExports();`);
    const bin = fileURLToPath(new URL("../bin/scoutline.js", import.meta.url));
    for (const mode of ["data", "json", "pretty", "compact", "markdown", "refs", "tty"]) {
      const dir = join(root, mode);
      const run = (args, entropy = 0) => {
        const result = spawnSync(process.execPath, ["--import", preload, bin, ...args], {
          encoding: "utf8",
          timeout: 30_000,
          env: {
            PATH: process.env.PATH,
            HOME: root,
            TMPDIR: root,
            SCOUTLINE_CONFIG_DIR: join(root, "config"),
            SCOUTLINE_CACHE_DIR: join(root, "cache"),
            SCOUTLINE_ARTIFACTS_DIR: dir,
            NOTE_ENTROPY_START: String(entropy),
          },
        });
        assert.ifError(result.error);
        assert.equal(result.status, 0, result.stderr);
        return result.stdout.trim();
      };
      const note = (text, output, entropy = 0) => run(["history", "note", "--capability", "search", text, "--output-format", output], entropy);
      const first = note("first note", "refs");
      const original = JSON.parse(readFileSync(join(dir, "index.json"), "utf8")).entries[0];
      const output = note("second note", mode);
      const entries = JSON.parse(readFileSync(join(dir, "index.json"), "utf8")).entries;
      assert.deepEqual(entries[0], original);
      assert.equal(first, "20261128T213000Z-0001");
      assert.equal(entries[1].requestId, "20261128T213000Z-0002");
      assert.equal(entries[1].cacheKey, `note:${entries[1].requestId}`);
      assert.ok(output.includes(entries[1].requestId), `${mode}: ${output}`);
      assert.ok(!output.includes(first), `${mode}: ${output}`);
      for (const [id, query] of [[first, "first note"], [entries[1].requestId, "second note"]]) {
        assert.equal(JSON.parse(run(["history", "show", id, "--output-format", "data"])).entry.query, query);
      }
      const third = note("distinct note", "refs", 2);
      assert.equal(third, "20261128T213000Z-0003");
      const thirdEntry = JSON.parse(readFileSync(join(dir, "index.json"), "utf8")).entries[2];
      assert.equal(thirdEntry.requestId, third);
      assert.equal(thirdEntry.cacheKey, `note:${third}`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
