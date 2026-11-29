/**
 * Synthetic Wayback transport for the archive flag rows (#341), loaded with
 * `--import` ahead of the compiled CLI. The exact URL of every request is
 * appended to `SCOUTLINE_TEST_TRAFFIC` before it is answered, so a row pins
 * the parameters the CLI really sent. CDX, availability and replay requests
 * get one fixed answer each; any other request is logged as `unexpected:`
 * and rejected.
 */
import { appendFileSync } from "node:fs";

const PAGE = "https://example.com/";
const CAPTURE = "20230101000000";
const cdx = JSON.stringify([
  ["timestamp", "statuscode", "length", "digest", "original"],
  [CAPTURE, "200", "12", "abc", PAGE],
]);
const availability = JSON.stringify({
  archived_snapshots: { closest: { available: true, timestamp: CAPTURE } },
});
const json = (body) => new Response(body, { headers: { "content-type": "application/json" } });

const ROUTES = {
  "web.archive.org/cdx/search/cdx": () => json(cdx),
  "archive.org/wayback/available": () => json(availability),
};

globalThis.fetch = async (raw) => {
  const request = String(raw);
  const url = new URL(request);
  const log = (line) => appendFileSync(process.env.SCOUTLINE_TEST_TRAFFIC, line + "\n");
  log(request);
  const route = ROUTES[url.host + url.pathname];
  if (route !== undefined) return route();
  if (url.host === "web.archive.org" && /^\/web\/\d{14}id_\//.test(url.pathname)) {
    return new Response("<html><body>archived</body></html>", {
      headers: { "content-type": "text/html" },
    });
  }
  log(`unexpected:${request}`);
  throw new Error("unexpected synthetic transport request: " + request);
};
