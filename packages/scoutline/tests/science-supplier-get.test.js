import assert from "node:assert/strict";
import { it } from "node:test";
import { ValidationError } from "../dist/lib/errors.js";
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
