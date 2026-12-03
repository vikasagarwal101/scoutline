/**
 * Issue #461 — a redirect that turns the request into a bodyless GET must
 * drop the request-body headers with the body (Fetch Standard, HTTP-redirect
 * fetch). The manual redirect loop reset the body sources but kept the header
 * map, so the redirected GET still declared `Content-Type` and friends.
 * Issue #462 — a `--header` override must replace the default it names,
 * whatever the field-name spelling (RFC 9110 §5.1). The option record matched
 * keys case-sensitively, so fetch saw two spellings of one field and sent
 * the default and the override as one joined value.
 *
 * Synthetic loopback transport only. Each origin records every request it
 * receives, so header handling is read off the wire.
 */
import { describe, it, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import * as http from "node:http";

import { executeFetch, DEFAULT_USER_AGENT } from "../dist/commands/fetch.js";
import { runProcess } from "./helpers/run-process.js";

/** Fetch Standard "request-body-header name". */
const BODY_HEADERS = ["content-encoding", "content-language", "content-location", "content-type"];

describe("fetch request headers on the wire", () => {
  let origin;
  let otherOrigin;
  /** Every request either origin received, in arrival order. */
  const seen = [];

  /** Records the request, then answers the redirect routes of both origins. */
  function serve(req, res) {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      seen.push({ method: req.method, url: req.url, port: req.socket.localPort, headers: req.headers, body });
      const redirect = /^\/r\/(\d+)$/.exec(req.url);
      if (redirect) {
        res.writeHead(Number(redirect[1]), { Location: "/target" });
        res.end();
      } else if (req.url === "/x303") {
        res.writeHead(303, { Location: `${otherOrigin.base}/target` });
        res.end();
      } else if (req.url === "/echo") {
        res.writeHead(200, { "Content-Type": "text/plain" });
        res.end("ok");
      } else if (req.url === "/target") {
        // A bodyless GET that still declares a body type is unsupported.
        const unsupported = req.method === "GET" && "content-type" in req.headers;
        res.writeHead(unsupported ? 415 : 200, { "Content-Type": "text/plain" });
        res.end(unsupported ? "unsupported media type" : "ok");
      } else {
        res.writeHead(500);
        res.end();
      }
    });
  }

  before(async () => {
    const listen = () =>
      new Promise((resolve) => {
        const server = http.createServer(serve);
        server.listen(0, "127.0.0.1", () =>
          resolve({
            server,
            port: server.address().port,
            base: `http://127.0.0.1:${server.address().port}`,
          }),
        );
      });
    origin = await listen();
    otherOrigin = await listen();
  });

  after(async () => {
    await Promise.all(
      [origin, otherOrigin].map(({ server }) => new Promise((resolve) => server.close(resolve))),
    );
  });

  beforeEach(() => {
    seen.length = 0;
  });

  const last = () => seen.at(-1);
  const post = (url, headers) => executeFetch(url, { method: "POST", data: "hello", headers });

  describe("#461 request-body headers on a redirect that drops the body", () => {
    for (const status of [301, 302, 303]) {
      it(`(#461) a ${status} turns the POST into a GET that no longer declares its Content-Type`, async () => {
        const result = await post(`${origin.base}/r/${status}`, ["Content-Type: text/plain"]);
        assert.equal(result.status, 200, "a bodyless GET must not carry a body type");
        assert.equal(last().method, "GET");
        assert.equal("content-type" in last().headers, false);
      });
    }

    it("(#461) matches the body-header names case-insensitively", async () => {
      const result = await post(`${origin.base}/r/303`, ["CONTENT-TYPE: text/plain"]);
      assert.equal(result.status, 200);
      assert.equal("content-type" in last().headers, false);
    });

    it("(#461) removes every request-body header and keeps the caller's other headers", async () => {
      await post(`${origin.base}/r/303`, [
        "Content-Type: text/plain",
        "Content-Language: en",
        "Content-Encoding: identity",
        "Content-Location: /source",
        "X-Keep: yes",
      ]);
      const { headers } = last();
      for (const name of BODY_HEADERS) {
        assert.equal(name in headers, false, `${name} must go with the body`);
      }
      assert.equal(headers["x-keep"], "yes");
    });

    it("(#461) native control: the platform's own redirect follow drops the type for the same POST", async () => {
      const response = await fetch(`${origin.base}/r/303`, {
        method: "POST",
        body: "hello",
        headers: { "Content-Type": "text/plain" },
        redirect: "follow",
      });
      await response.text();
      assert.equal(response.status, 200);
      assert.equal(last().method, "GET");
      assert.equal("content-type" in last().headers, false);
    });

    it("(#461) default control: a 303 without an explicit body type succeeds", async () => {
      const result = await post(`${origin.base}/r/303`);
      assert.equal(result.status, 200);
      assert.equal(last().method, "GET");
    });

    for (const status of [307, 308]) {
      it(`(#461) a ${status} replays the method, body and representation headers unchanged`, async () => {
        await post(`${origin.base}/r/${status}`, ["Content-Type: text/plain", "Content-Language: en", "X-Keep: yes"]);
        assert.deepEqual(last(), { ...seen[0], url: "/target" });
      });
    }

    it("(#461) HEAD control: a 303 keeps HEAD and the caller's headers", async () => {
      const result = await executeFetch(`${origin.base}/r/303`, { method: "HEAD", headers: ["X-Keep: yes"] });
      assert.equal(result.status, 200);
      assert.equal(last().method, "HEAD");
      assert.equal(last().headers["x-keep"], "yes");
      assert.equal(result.bytes, 0);
    });

    it("(#461) cross-origin 303: the redirected GET carries neither the body type nor caller headers", async () => {
      const result = await post(`${origin.base}/x303`, ["Content-Type: text/plain", "X-Api-Key: secret"]);
      assert.equal(result.status, 200);
      assert.equal(last().port, otherOrigin.port);
      assert.equal(last().method, "GET");
      assert.equal("content-type" in last().headers, false);
      assert.equal(last().headers["x-api-key"], undefined);
      assert.equal(last().headers["accept-encoding"], "identity");
    });
  });

  describe("#462 --header overrides by field name, whatever the spelling", () => {
    /** Runs the compiled CLI and returns the headers the origin received. */
    const wireHeaders = async (args) => {
      const run = await runProcess(["fetch", `${origin.base}/echo`, ...args]);
      assert.equal(run.code, 0, run.stderr);
      return last().headers;
    };

    it("(#462) a lowercase `accept` override sends the same wire headers as `Accept`", async () => {
      const canonical = await wireHeaders(["-H", "Accept: application/json"]);
      assert.equal(canonical.accept, "application/json");
      assert.deepEqual(await wireHeaders(["-H", "accept: application/json"]), canonical);
    });

    it("(#462) a lowercase `user-agent` override sends the same wire headers as `User-Agent`", async () => {
      const canonical = await wireHeaders(["-H", "User-Agent: fixture-agent"]);
      assert.equal(canonical["user-agent"], "fixture-agent");
      assert.deepEqual(await wireHeaders(["-H", "user-agent: fixture-agent"]), canonical);
    });

    it("(#462) a lowercase `user-agent` override replaces --ua like the canonical spelling", async () => {
      const headers = await wireHeaders(["--ua", "flag-agent", "-H", "user-agent: header-agent"]);
      assert.equal(headers["user-agent"], "header-agent");
    });

    it("(#462) default control: without an override the documented defaults are sent", async () => {
      const headers = await wireHeaders([]);
      assert.equal(headers.accept, "*/*");
      assert.equal(headers["user-agent"], DEFAULT_USER_AGENT);
      assert.equal(headers["accept-encoding"], "identity");
    });
  });
});
