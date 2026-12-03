/**
 * Issue #444: `archive get --raw` must replay the served UTF-8 snapshot text
 * without appending a line feed. The acceptance evidence is BYTE comparison
 * of stdout redirected to a file (the defect changed length and hash), for
 * fixtures with and without a trailing line feed.
 *
 * Every case drives the COMPILED executable (`bin/scoutline.js`) against a
 * loopback-only Wayback replay fixture (`helpers/archive-replay-transport.mjs`):
 * no live provider traffic, no credentials, no real `~/.scoutline` state.
 *
 * Environment condition the regression relies on: stdout is a FILE (not a
 * TTY) and no `-O` is given, so `--raw` on `get` selects the output mode and
 * resolves to the `compact` text presentation (src/index.ts archive branch).
 * An explicit `-O` keeps the ordinary presentation, terminator included —
 * pinned below, because that distinction is part of the contract.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, open, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

const bin = fileURLToPath(new URL("../bin/scoutline.js", import.meta.url));
const transport = fileURLToPath(new URL("./helpers/archive-replay-transport.mjs", import.meta.url));
const timestamp = "20241007010203";
const page = "https://example.com/replay";

const replays = new Map();
const server = createServer((req, res) => {
  const entry = replays.get(req.url);
  if (entry === undefined) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(entry.status, { "Content-Type": entry.contentType });
  res.end(entry.bytes);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

/**
 * Serve one replay fixture and run the built CLI with stdout redirected to a
 * file. Returns the exact stdout bytes, the exit code, and stderr text.
 */
async function runReplay({ slug, bytes, contentType = "text/plain; charset=utf-8", status = 200, args = [], env = {} }) {
  const target = `${page}/${slug}`;
  replays.set(`/web/${timestamp}id_/${target}`, { bytes, contentType, status });
  const scratch = await mkdtemp(join(tmpdir(), "scoutline-raw-bytes-"));
  try {
    const home = join(scratch, "home");
    const temp = join(scratch, "tmp");
    await Promise.all([mkdir(home), mkdir(temp)]);
    const outPath = join(scratch, "stdout.bin");
    const handle = await open(outPath, "w");
    const child = spawn(
      process.execPath,
      ["--import", transport, bin, "archive", "get", target, "--at", timestamp, ...args],
      {
        env: {
          HOME: home,
          TMPDIR: temp,
          SCOUTLINE_CONFIG_DIR: join(scratch, "config"),
          SCOUTLINE_TEST_REPLAY_ORIGIN: origin,
          ...env,
        },
        stdio: ["ignore", handle.fd, "pipe"],
      },
    );
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    const code = await new Promise((resolve) => child.on("close", resolve));
    await handle.close();
    return { code, stderr, stdout: await readFile(outPath) };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

test("archive get --raw replays UTF-8 text with no trailing newline byte-for-byte", async () => {
  const body = Buffer.from("\u03a9!", "utf8");
  const result = await runReplay({ slug: "no-newline", bytes: body, args: ["--raw"] });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout.toString("hex"), body.toString("hex"));
});

test("archive get --raw preserves a trailing newline the capture already carries", async () => {
  const body = Buffer.from("\u03a9!\n", "utf8");
  const result = await runReplay({ slug: "newline", bytes: body, args: ["--raw"] });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout.toString("hex"), body.toString("hex"));
});

test("archive get --raw writes an empty text capture as zero bytes", async () => {
  const result = await runReplay({ slug: "empty", bytes: Buffer.alloc(0), args: ["--raw"] });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout.length, 0);
});

test("archive get --raw still redacts a configured literal", async () => {
  // Plain synthetic marker: deliberately not credential-shaped and not
  // named like one, so nothing here is a key literal (real or disguised).
  // It is configured into the child's env only to exercise the outward
  // redaction boundary, which replaces any configured value verbatim.
  const redactionFixture = "synthetic-redaction-fixture-444";
  const body = Buffer.from(`value ${redactionFixture} end`, "utf8");
  const result = await runReplay({
    slug: "redaction",
    bytes: body,
    args: ["--raw"],
    env: { Z_AI_API_KEY: redactionFixture },
  });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout.toString("utf8"), "value [REDACTED] end");
  assert.equal(result.stdout.includes(redactionFixture), false);
});

test("explicit -O json keeps the success envelope for --raw", async () => {
  const body = Buffer.from("\u03a9!", "utf8");
  const result = await runReplay({ slug: "json", bytes: body, args: ["--raw", "-O", "json"] });
  assert.equal(result.code, 0, result.stderr);
  const text = result.stdout.toString("utf8");
  const parsed = JSON.parse(text);
  assert.equal(parsed.success, true);
  assert.equal(parsed.data.content, body.toString("utf8"));
  assert.equal(parsed.data.bytes, body.length);
  assert.equal(text.endsWith("\n"), true, "ordinary JSON output keeps its terminator");
});

test("explicit -O data keeps the raw report object for --raw", async () => {
  const body = Buffer.from("\u03a9!", "utf8");
  const result = await runReplay({ slug: "data", bytes: body, args: ["--raw", "-O", "data"] });
  assert.equal(result.code, 0, result.stderr);
  const text = result.stdout.toString("utf8");
  const parsed = JSON.parse(text);
  assert.equal(parsed.content, body.toString("utf8"));
  assert.equal(parsed.bytes, body.length);
  assert.equal(text.endsWith("\n"), true, "ordinary data output keeps its terminator");
});

test("ordinary text presentation without --raw keeps its terminator", async () => {
  const body = Buffer.from("\u03a9!", "utf8");
  const result = await runReplay({ slug: "text", bytes: body, args: ["-O", "compact"] });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout.toString("hex"), Buffer.concat([body, Buffer.from("\n")]).toString("hex"));
});

test("explicit text output under --raw keeps its ordinary terminator", async () => {
  const body = Buffer.from("\u03a9!", "utf8");
  for (const mode of ["compact", "tty", "markdown", "refs"]) {
    const result = await runReplay({
      slug: `explicit-${mode}`,
      bytes: body,
      args: ["--raw", "-O", mode],
    });
    assert.equal(result.code, 0, result.stderr);
    assert.equal(
      result.stdout.toString("hex"),
      Buffer.concat([body, Buffer.from("\n")]).toString("hex"),
      `${mode} keeps the ordinary text terminator`,
    );
  }
});

test("binary replay keeps the newline-terminated status presentation", async () => {
  const bytes = Buffer.from([0xff, 0x00, 0x01]);
  const result = await runReplay({
    slug: "binary",
    bytes,
    contentType: "application/octet-stream",
    args: ["--raw"],
  });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(
    result.stdout.toString("utf8"),
    `[Archived snapshot: ${timestamp}, 3 bytes, HTTP 200]\n`,
  );
});

after(() => new Promise((resolve) => server.close(resolve)));
