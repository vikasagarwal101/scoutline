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

  /**
   * Issue #601 — a header operand whose name or value is not valid HTTP
   * field syntax must be VALIDATION_ERROR before transport, naming the
   * operand. The base assembly silently dropped `": v"` (colonIdx === 0)
   * and let malformed names/values reach undici, which raised a raw
   * TypeError classified as NETWORK_ERROR. The origin counter proves no
   * connection is made for a malformed operand.
   */
  describe("#601 malformed -H operands are rejected before transport", () => {
    const CASES = [
      // Malformed operands: name invalid or value invalid per RFC 9110.
      { label: 'leading-colon empty name ": v"', operand: ": v", malformed: true },
      { label: 'whitespace-only name " : v"', operand: " : v", malformed: true },
      { label: "space in name", operand: "Bad Name: v", malformed: true },
      { label: "tab in name", operand: "Bad\tName: v", malformed: true },
      { label: "non-ASCII name", operand: "X-Ü: v", malformed: true },
      { label: "CRLF in value", operand: "X-Test: a\r\nb", malformed: true },
      { label: "LF in value", operand: "X-Test: a\nb", malformed: true },
      { label: "NUL in value", operand: "X-Test: a\0b", malformed: true, cli: false },
      { label: "other C0 control in value", operand: "X-Test: a\x1fb", malformed: true },
      { label: "DEL in value", operand: "X-Test: a\x7fb", malformed: true },
      { label: "emoji in value", operand: "X-Test: 🚀", malformed: true },
      { label: "code point above U+00FF", operand: "X-Test: ā", malformed: true },
      { label: "trailing CRLF in value", operand: "X-Test: v\r\n", malformed: true },
      { label: "leading LF in value", operand: "X-Test: \nv", malformed: true },
      { label: "edge VT in value", operand: "X-Test: v\x0b", malformed: true },
      { label: "edge FF in value", operand: "X-Test: v\x0c", malformed: true },
      { label: "trailing Unicode whitespace above U+00FF", operand: "X-Test: v\u2003", malformed: true },
      { label: "leading Unicode whitespace above U+00FF", operand: "X-Test: \u2003v", malformed: true },
      { label: "CR in name before colon", operand: "X-Test\r: v", malformed: true },
      { label: "Unicode whitespace in name", operand: "X-Test\u2003: v", malformed: true },
      // Well-formed controls: accepted and sent with the exact wire value.
      { label: "plain valid", operand: "X-Test: 1", malformed: false, header: ["x-test", "1"] },
      { label: "empty value", operand: "X-Test:", malformed: false, header: ["x-test", ""] },
      { label: "whitespace-only value", operand: "X-Test:   ", malformed: false, header: ["x-test", ""] },
      { label: "interior space", operand: "X-Test: a b", malformed: false, header: ["x-test", "a b"] },
      { label: "interior HTAB", operand: "X-Test: a\tb", malformed: false, header: ["x-test", "a\tb"] },
      { label: "obs-text latin1", operand: "X-Test: café", malformed: false, header: ["x-test", "café"] },
      { label: "obs-text 0x80", operand: "X-Test: \u0080", malformed: false, header: ["x-test", "\u0080"] },
      { label: "obs-text 0xFF", operand: "X-Test: \u00ff", malformed: false, header: ["x-test", "\u00ff"] },
      { label: "padded name is trimmed", operand: " X-Test : v", malformed: false, header: ["x-test", "v"] },
      { label: "tab padding around name", operand: "\tX-Test\t: v", malformed: false, header: ["x-test", "v"] },
      { label: "trailing SP/HTAB value padding", operand: "X-Test: v \t", malformed: false, header: ["x-test", "v"] },
      {
        label: "case-insensitive override (#462)",
        operand: "user-agent: fixture-agent",
        malformed: false,
        header: ["user-agent", "fixture-agent"],
      },
    ];

    const namesOperand = (message, operand) =>
      message.includes(operand) || message.includes(JSON.stringify(operand));

    for (const c of CASES) {
      if (c.cli !== false) {
        it(`(#601) CLI ${c.malformed ? "rejects" : "sends"}: ${c.label}`, async () => {
          const run = await runProcess(["fetch", `${origin.base}/echo`, "-H", c.operand, "-O", "json"]);
          if (c.malformed) {
            assert.equal(run.code, 1, run.stderr);
            const envelope = JSON.parse(run.stderr);
            assert.equal(envelope.code, "VALIDATION_ERROR");
            assert.equal(namesOperand(envelope.error, c.operand), true, envelope.error);
            assert.equal(seen.length, 0, "no origin request for a malformed header operand");
          } else {
            assert.equal(run.code, 0, run.stderr);
            assert.equal(seen.length, 1);
            assert.equal(last().headers[c.header[0]], c.header[1]);
          }
        });
      }

      it(`(#601) executeFetch ${c.malformed ? "rejects" : "sends"}: ${c.label}`, async () => {
        if (c.malformed) {
          await assert.rejects(
            () => executeFetch(`${origin.base}/echo`, { headers: [c.operand] }),
            (err) => {
              assert.equal(err.name, "ValidationError");
              assert.equal(err.code, "VALIDATION_ERROR");
              assert.equal(namesOperand(err.message, c.operand), true, err.message);
              return true;
            },
          );
          assert.equal(seen.length, 0, "no origin request for a malformed header operand");
        } else {
          const result = await executeFetch(`${origin.base}/echo`, { headers: [c.operand] });
          assert.equal(result.status, 200);
          assert.equal(seen.length, 1);
          assert.equal(last().headers[c.header[0]], c.header[1]);
        }
      });
    }

    it("(#601) keeps the existing parser errors for a missing colon and a missing operand", async () => {
      for (const args of [["-H", "NoColon"], ["--header"]]) {
        const run = await runProcess(["fetch", `${origin.base}/echo`, ...args, "-O", "json"]);
        assert.equal(run.code, 1, run.stderr);
        const envelope = JSON.parse(run.stderr);
        assert.equal(envelope.code, "VALIDATION_ERROR");
        assert.match(envelope.error, /requires a "Header: Value" argument/);
        assert.equal(seen.length, 0);
      }
    });

    it("(#601) programmatic callers get the same rejection for a missing colon and a non-string operand", async () => {
      for (const operand of ["NoColon", 42, null]) {
        await assert.rejects(
          () => executeFetch(`${origin.base}/echo`, { headers: [operand] }),
          (err) => {
            assert.equal(err.name, "ValidationError");
            assert.equal(err.code, "VALIDATION_ERROR");
            const rendered = JSON.stringify(operand) ?? String(operand);
            assert.equal(err.message.includes(rendered), true, err.message);
            return true;
          },
        );
        assert.equal(seen.length, 0, "no origin request for an invalid programmatic operand");
      }
    });

    it("(#601) rejects a malformed --header alias the same way as -H", async () => {
      const run = await runProcess([
        "fetch",
        `${origin.base}/echo`,
        "--header",
        "Bad Name: v",
        "-O",
        "json",
      ]);
      assert.equal(run.code, 1, run.stderr);
      const envelope = JSON.parse(run.stderr);
      assert.equal(envelope.code, "VALIDATION_ERROR");
      assert.equal(namesOperand(envelope.error, "Bad Name: v"), true, envelope.error);
      assert.equal(seen.length, 0);
    });

    it("(#601) preservation: same-origin redirect still carries Authorization, cross-origin still strips it", async () => {
      await executeFetch(`${origin.base}/r/307`, {
        method: "POST",
        data: "hello",
        headers: ["Authorization: Bearer sekrit"],
      });
      assert.equal(last().headers.authorization, "Bearer sekrit");
      await executeFetch(`${origin.base}/x303`, {
        method: "POST",
        data: "hello",
        headers: ["Authorization: Bearer sekrit"],
      });
      assert.equal(last().port, otherOrigin.port);
      assert.equal(last().headers.authorization, undefined);
    });
  });
});
