/**
 * Synthetic Wayback transport for the archive flag rows (#341), loaded with
 * `--import` ahead of the compiled CLI. The exact URL of every request is
 * appended to `SCOUTLINE_TEST_TRAFFIC` before it is answered, so a row pins
 * the parameters the CLI really sent. CDX, availability, replay and live-page
 * requests get one fixed answer each; any other request is logged as
 * `unexpected:` and rejected.
 */
import { appendFileSync } from "node:fs";

const PAGE = "https://example.com/";
const CAPTURE = "20230101000000";
const html = (body) => new Response(body, { headers: { "content-type": "text/html" } });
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
  // The live page, the third request of `archive diff`.
  "example.com/": () => html("<html><body>live</body></html>"),
};

globalThis.fetch = async (raw) => {
  const request = String(raw);
  const url = new URL(request);
  const route = ROUTES[url.host + url.pathname];
  const replay = url.host === "web.archive.org" && /^\/web\/\d{14}id_\//.test(url.pathname);
  // One line per request; a request with no answer is marked and never served.
  const prefix = route !== undefined || replay ? "" : "unexpected:";
  appendFileSync(process.env.SCOUTLINE_TEST_TRAFFIC, prefix + request + "\n");
  if (route !== undefined) return route();
  if (replay) {
    const response = html("<html><body>archived</body></html>");
    Object.defineProperty(response, "url", { value: request });
    return response;
  }
  throw new Error("unexpected synthetic transport request: " + request);
};
