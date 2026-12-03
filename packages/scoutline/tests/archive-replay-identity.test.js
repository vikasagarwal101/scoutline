import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const bin = fileURLToPath(new URL("../bin/scoutline.js", import.meta.url));
const transport = fileURLToPath(new URL("./helpers/archive-replay-transport.mjs", import.meta.url));
const selected = "20241007010203";
const cutoff = "20250101000000";
const later = "20250101000001";
const oldPage = "<h1>Release ledger</h1><p>Old release</p>";
const livePage = "<h1>Release ledger</h1><p>New release</p>";

const cases = [
  { name: "diff direct replay", timestamp: selected },
  { name: "diff inclusive cutoff redirect", redirect: cutoff, timestamp: cutoff },
  { name: "diff refuses bytes one second after cutoff", redirect: later, error: /after --since/ },
  { name: "diff refuses a final URL without capture identity", redirect: "unknown", error: /identify.*capture/i },
  { name: "explicit get reports the served capture", redirect: later, at: selected, timestamp: later },
  { name: "best get reports the served capture", redirect: later, at: "best", timestamp: later },
  { name: "partial --at remains a replay selector", redirect: later, at: "2024", timestamp: later },
  { name: "get refuses a final URL without capture identity", redirect: "unknown", at: "best", error: /identify.*capture/i },
  { name: "fixture blocks redirects to another origin", redirect: "escape", at: selected, error: /Archive request failed/ },
];

for (const { name, at, redirect, timestamp, error } of cases) {
  test(name, async (t) => {
    const scratch = await mkdtemp(join(tmpdir(), "scoutline-replay-identity-"));
    t.after(() => rm(scratch, { recursive: true, force: true }));
    const home = join(scratch, "home");
    const temp = join(scratch, "tmp");
    await Promise.all([mkdir(home), mkdir(temp)]);

    let escapeHits = 0;
    let escapeUrl;
    if (redirect === "escape") {
      const otherOrigin = createServer((_req, res) => {
        escapeHits++;
        res.end(livePage);
      });
      await new Promise((resolve) => otherOrigin.listen(0, "127.0.0.1", resolve));
      t.after(() => new Promise((resolve) => otherOrigin.close(resolve)));
      escapeUrl = `http://127.0.0.1:${otherOrigin.address().port}/escape`;
    }

    const page = "https://example.com/original";
    const served = "https://example.com/served?view=release";
    const replay = (ts, target = page) => `/web/${ts}id_/${target}`;
    const traffic = [];
    const server = createServer((req, res) => {
      const { pathname } = new URL(req.url, "http://localhost");
      traffic.push(req.url);
      if (pathname === "/cdx/search/cdx") {
        res.end(JSON.stringify([
          ["timestamp", "statuscode", "length", "digest", "original"],
          [selected, "200", "100", "old", page],
        ]));
      } else if (pathname === "/wayback/available") {
        res.end(JSON.stringify({
          archived_snapshots: { closest: { available: true, timestamp: selected } },
        }));
      } else if (redirect && req.url === replay(at && at !== "best" ? at : selected)) {
        const location = escapeUrl ?? (redirect === "unknown" ? "/unknown" : replay(redirect, served));
        res.writeHead(302, { Location: location });
        res.end();
      } else if ([replay(selected), replay(cutoff, served), replay(later, served), "/unknown", "/original"].includes(req.url)) {
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end([replay(selected), replay(cutoff, served)].includes(req.url) ? oldPage : livePage);
      } else {
        res.writeHead(404).end();
      }
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(() => new Promise((resolve) => server.close(resolve)));

    const args = at ? ["get", page, "--at", at] : ["diff", page, "--since", "2025-01-01"];
    const result = await exec(process.execPath, ["--import", transport, bin, "archive", ...args], {
      env: {
        HOME: home,
        TMPDIR: temp,
        SCOUTLINE_TEST_REPLAY_ORIGIN: `http://127.0.0.1:${server.address().port}`,
      },
      timeout: 10_000,
    }).catch((failure) => failure);

    if (escapeUrl) {
      assert.ok(traffic.includes(replay(at)), "the fixture served the redirect");
      assert.equal(escapeHits, 0, "no request reached the redirect target");
    } else if (redirect) {
      assert.ok(traffic.includes(redirect === "unknown" ? "/unknown" : replay(redirect, served)));
    }
    assert.equal(result.code ?? 0, error ? 1 : 0, result.stdout + result.stderr);
    if (error) {
      assert.equal(result.stdout, "");
      const failure = JSON.parse(result.stderr);
      assert.match(failure.code, /^(NETWORK|VALIDATION)_ERROR$/);
      assert.match(failure.error, error);
      return;
    }
    const report = JSON.parse(result.stdout);
    assert.equal(report.snapshotTimestamp, timestamp);
    if (at) {
      assert.equal(report.archiveUrl, `https://web.archive.org/web/${timestamp}/${served}`);
      assert.equal(report.content, livePage);
    } else {
      assert.equal(report.changed.length, 1);
    }
  });
}
