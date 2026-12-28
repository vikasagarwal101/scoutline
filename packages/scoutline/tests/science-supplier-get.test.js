import assert from "node:assert/strict";
import { it } from "node:test";
import { ApiError, ValidationError } from "../dist/lib/errors.js";
import { executeProviderOperation } from "../dist/lib/execution.js";
import { boundedScienceGet } from "../dist/providers/science-supplier-get.js";

const cases = [
  {
    name: "a deadline during a body read reports the configured timeout",
    error: new TypeError("terminated"),
    expected: { code: "TIMEOUT_ERROR", durationMs: 1200 },
  },
  {
    name: "caller cancellation wins when the deadline also fires",
    error: new TypeError("terminated"),
    cancel: true,
    expected: { statusCode: 499 },
  },
  {
    name: "a typed byte-limit refusal remains a 413 when the deadline also fires",
    error: new ValidationError("synthetic byte-limit refusal"),
    expected: { statusCode: 413 },
  },
];

for (const { name, error, cancel, expected } of cases) {
  it(name, { timeout: 2000 }, async () => {
    const caller = new AbortController();
    const readEntered = Promise.withResolvers();
    let timer;
    let stream;
    const body = new ReadableStream({
      start(controller) { stream = controller; },
      pull() { readEntered.resolve(); },
    }, { highWaterMark: 0 });
    const result = boundedScienceGet({
      supplier: "Synthetic Science",
      url: new URL("https://science.example.test"),
      userAgent: "scoutline-test",
      format: "json",
      timeoutMs: 1200,
      signal: caller.signal,
      fetch: async () => new Response(body),
      setTimeout(callback) { timer = callback; return 1; },
      clearTimeout() {},
      mapStatusError(status) { throw new Error("Unexpected status " + status); },
    });

    const stage = await Promise.race([
      readEntered.promise.then(() => "read"),
      result.then(() => "settled", () => "settled"),
    ]);
    assert.equal(stage, "read");
    assert.equal(typeof timer, "function");
    const rejected = assert.rejects(result, expected);
    timer();
    if (cancel) caller.abort();
    stream.error(error);
    await rejected;
  });
}

const retryDeps = { sleep: async () => {}, random: () => 0 };

function runThroughScienceRetry(makeResponse, options = {}) {
  const { format = "json", mapStatusError } = options;
  let fetchCalls = 0;
  const result = executeProviderOperation(
    "science-search",
    () => boundedScienceGet({
      supplier: "Synthetic Science",
      url: new URL("https://science.example.test"),
      userAgent: "scoutline-test",
      format,
      timeoutMs: 1200,
      fetch: async () => {
        fetchCalls += 1;
        return makeResponse();
      },
      setTimeout,
      clearTimeout,
      mapStatusError: mapStatusError ?? ((status) => new ApiError(`Synthetic Science error ${status}`, status)),
    }),
    retryDeps,
  );
  return { result, getFetchCalls: () => fetchCalls };
}

// #665 regression witnesses: non-JSON HTTP 200 bodies must fail after 1 attempt
// with a non-retryable malformed-response ApiError(500).
const nonJsonCases = [
  {
    name: "#665: res.body non-JSON HTTP 200 fails after 1 request with non-retryable ApiError(500)",
    makeResponse: () => new Response("not json", { status: 200, headers: { "content-type": "text/plain" } }),
  },
  {
    name: "#665: res.body UTF-8 BOM before non-JSON HTTP 200 fails after 1 request with non-retryable ApiError(500)",
    makeResponse: () => new Response("\ufeffnot json", { status: 200, headers: { "content-type": "text/plain" } }),
  },
  {
    name: "#665: res.text() non-JSON HTTP 200 fails after 1 request with non-retryable ApiError(500)",
    makeResponse: () => ({ ok: true, status: 200, text: async () => "not json" }),
  },
  {
    name: "#665: res.text() UTF-8 BOM before non-JSON HTTP 200 fails after 1 request with non-retryable ApiError(500)",
    makeResponse: () => ({ ok: true, status: 200, text: async () => "\ufeffnot json" }),
  },
  {
    name: "#665: res.json() SyntaxError HTTP 200 fails after 1 request with non-retryable ApiError(500)",
    makeResponse: () => ({ ok: true, status: 200, json: () => new Response("not json").json() }),
  },
];

for (const { name, makeResponse } of nonJsonCases) {
  it(name, async () => {
    const { result, getFetchCalls } = runThroughScienceRetry(makeResponse);
    let caught;
    await assert.rejects(result, (err) => {
      caught = err;
      return true;
    });
    assert.ok(caught instanceof ApiError);
    assert.equal(caught.code, "API_ERROR");
    assert.equal(caught.statusCode, 500);
    assert.equal(caught.message, "Synthetic Science returned a malformed response");
    assert.equal(getFetchCalls(), 1);
    assert.equal(caught.retryable, false);
    assert.equal(caught.retryableExplicit, true);
  });
}

// #665 preservation controls: non-parse stream/network errors, transient 5xx/429,
// format:"text", and BOM-prefixed valid JSON keep existing behavior.
const retryPreservationCases = [
  {
    name: "#665 preserve: non-parse TypeError on body read keeps retry (2 requests)",
    makeResponse: () => new Response(new ReadableStream({
      start(controller) { controller.error(new TypeError("terminated")); },
    })),
    expectedStatus: 500,
    expectedMessage: "Synthetic Science returned a malformed response",
    expectedRetryableExplicit: false,
  },
  {
    name: "#665 preserve: non-parse TypeError from res.json() keeps retry (2 requests)",
    makeResponse: () => ({
      ok: true,
      status: 200,
      json: async () => { throw new TypeError("terminated"); },
    }),
    expectedStatus: 500,
    expectedMessage: "Synthetic Science returned a malformed response",
    expectedRetryableExplicit: false,
  },
  {
    name: "#665 preserve: HTTP 503 transient status keeps retry (2 requests)",
    makeResponse: () => new Response("unavailable", { status: 503 }),
    expectedStatus: 503,
    expectedMessage: "Synthetic Science error 503",
    expectedRetryableExplicit: false,
  },
  {
    name: "#665 preserve: HTTP 429 transient status keeps retry (2 requests)",
    makeResponse: () => new Response("rate limited", { status: 429 }),
    expectedStatus: 429,
    expectedMessage: "Synthetic Science error 429",
    expectedRetryableExplicit: false,
  },
];

for (const { name, makeResponse, expectedStatus, expectedMessage, expectedRetryableExplicit } of retryPreservationCases) {
  it(name, async () => {
    const { result, getFetchCalls } = runThroughScienceRetry(makeResponse);
    await assert.rejects(result, (err) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.code, "API_ERROR");
      assert.equal(err.statusCode, expectedStatus);
      assert.equal(err.message, expectedMessage);
      assert.equal(err.retryableExplicit, expectedRetryableExplicit);
      return true;
    });
    assert.equal(getFetchCalls(), 2);
  });
}

it("#665 preserve: format \"text\" returns non-JSON body unchanged in 1 request", async () => {
  const { result, getFetchCalls } = runThroughScienceRetry(
    () => new Response("not json", { status: 200, headers: { "content-type": "text/plain" } }),
    { format: "text" },
  );
  assert.equal(await result, "not json");
  assert.equal(getFetchCalls(), 1);
});

it("#665 preserve: UTF-8 BOM before valid JSON parses in 1 request", async () => {
  const { result, getFetchCalls } = runThroughScienceRetry(
    () => new Response("\ufeff{\"ok\":true}", { status: 200, headers: { "content-type": "application/json" } }),
  );
  assert.deepEqual(await result, { ok: true });
  assert.equal(getFetchCalls(), 1);
});
