import { test } from "node:test";
import assert from "node:assert/strict";
import { executeArchiveCdx, executeArchiveGet, executeArchiveDiff } from "../dist/commands/archive.js";

const url = "https://example.com/";
const cdx = JSON.stringify([["timestamp", "statuscode", "length", "digest", "original"], ["20230101000000", "200", "12", "abc", url]]);
const availability = JSON.stringify({ archived_snapshots: { closest: { available: true, timestamp: "20230101000000", url: "https://archive.example/snapshot" } } });

function streamingResponse(chunks, headers = {}) {
  let cancelled = false;
  const stream = new ReadableStream({
    pull(controller) {
      const chunk = chunks.shift();
      if (chunk === undefined) controller.close();
      else controller.enqueue(new TextEncoder().encode(chunk));
    },
    cancel() { cancelled = true; },
  }, { highWaterMark: 0 });
  return { response: new Response(stream, { headers }), wasCancelled: () => cancelled };
}

const noSleep = async () => {};
const paths = [
  { name: "CDX enumeration", run: (max) => executeArchiveCdx(url, {}, { metadataMaxBytes: max, sleep: noSleep }) },
  { name: "CDX diff selection", run: (max) => executeArchiveDiff(url, { since: "2024-01-01" }, { metadataMaxBytes: max, sleep: noSleep }) },
  { name: "availability", run: (max) => executeArchiveGet(url, {}, { metadataMaxBytes: max, sleep: noSleep }) },
];

for (const path of paths) {
  for (const headers of [{}, { "content-length": "1" }]) {
    test(`${path.name} bounds and cancels streamed metadata (${Object.keys(headers).length ? "understated" : "missing"} length)`, async () => {
      const originalFetch = globalThis.fetch;
      const fixture = streamingResponse(['"1234567', 'abcdefgh', 'ijklmnop"'], headers);
      let calls = 0;
      globalThis.fetch = async () => { calls++; return fixture.response; };
      try {
        await assert.rejects(path.run(12), (err) => {
          assert.equal(err.code, "VALIDATION_ERROR");
          assert.match(err.message, /Wayback metadata.*12-byte.*ceiling/);
          return true;
        });
        assert.equal(calls, 1);
        assert.equal(fixture.wasCancelled(), true);
      } finally { globalThis.fetch = originalFetch; }
    });
  }
}

test("ordinary metadata preserves enumeration, availability and diff selection", async () => {
  const originalFetch = globalThis.fetch;
  const requested = [];
  globalThis.fetch = async (input) => {
    const request = String(input);
    requested.push(request);
    if (request.includes("/cdx/")) return streamingResponse([cdx]).response;
    if (request.includes("/wayback/available")) return streamingResponse([availability]).response;
    const response = new Response("<html><body>same</body></html>", { headers: { "content-type": "text/html" } });
    Object.defineProperty(response, "url", { value: request });
    return response;
  };
  try {
    const enumeration = await executeArchiveCdx(url);
    assert.equal(enumeration.captures[0].timestamp, "20230101000000");
    const capture = await executeArchiveGet(url);
    assert.equal(capture.snapshotTimestamp, "20230101000000");
    assert.equal(capture.archiveUrl, `https://web.archive.org/web/20230101000000/${url}`);
    const diff = await executeArchiveDiff(url, { since: "2024-01-01" });
    assert.equal(diff.snapshotTimestamp, "20230101000000");
    assert.ok(requested.some((request) => request.includes("limit=-100")));
  } finally { globalThis.fetch = originalFetch; }
});
