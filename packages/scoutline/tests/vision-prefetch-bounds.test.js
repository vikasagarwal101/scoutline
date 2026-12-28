/**
 * Vision URL prefetch stream bounds and abort timer regression suite (#640).
 *
 * Covers:
 *   - readBoundedResponseBody optional AbortSignal handling (pre-aborted,
 *     pending never-yielding read, between-chunk abort, single-cancel guard,
 *     reader lock release, and legacy no-signal preservation).
 *   - MiniMax convertToDataUri incremental stream bounding, cancel-on-breach,
 *     null-body fail-closed, abort timer armed across body read, arrayBuffer
 *     forbidden, and valid small image preservation.
 *   - Z.AI adapter.vision.invoke fallback and fetchImageSource/fetchVideoSource
 *     incremental bounding, cancel-on-breach, null-body fail-closed, abort
 *     timer armed across body read, zero temp files on every failure path,
 *     and valid small image/video preservation.
 *   - Adjacent control running the same fake oversize stream shape through
 *     both MiniMax and Z.AI entry seams.
 *   - Full compiled CLI witness (`bin/scoutline.js`) under `env -i` with an
 *     `--import` fetch/timer preload (zero 50 MiB allocations, zero 30 s waits).
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { readBoundedResponseBody } from "../dist/lib/bounded-body.js";
import { ApiError, NetworkError, TimeoutError, ValidationError } from "../dist/lib/errors.js";
import { convertToDataUri } from "../dist/providers/minimax/media.js";
import { createZaiDescriptor } from "../dist/providers/zai/adapter.js";
import { fetchImageSource, fetchVideoSource } from "../dist/providers/zai/media.js";
import { withTempDir } from "./helpers/temp-dir.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PKG_ROOT = path.resolve(__dirname, "..");
const BIN_PATH = path.join(PKG_ROOT, "bin", "scoutline.js");

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
const MP4_BYTES = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
const TEST_ZAI_KEY = "test-zai-api-key-DO-NOT-LEAK";
const VISION_TOOL_INTERNAL_NAME = "analyze_image";
const VISION_REQUEST = {
  operation: "interpret-image",
  source: "https://example.test/image.png",
  instruction: "Describe this image.",
};

// Reused zero-copy chunk buffer so 50 MiB+ stream tests allocate only 64 KiB.
const SHARED_64K_CHUNK = new Uint8Array(64 * 1024);

/**
 * Create a fake ReadableStream that yields `chunk` up to `totalChunks` times
 * (or until cancelled). Records served bytes, cancel count, and cancelled flag.
 */
function makeCountingChunkStream({ chunk = SHARED_64K_CHUNK, totalChunks, onPull } = {}) {
  const state = {
    servedBytes: 0,
    pulls: 0,
    cancelCalls: 0,
    cancelled: false,
    cancelReasons: [],
  };
  const stream = new ReadableStream({
    pull(controller) {
      if (state.cancelled) {
        try {
          controller.close();
        } catch {
          // already closed
        }
        return;
      }
      if (totalChunks !== undefined && state.pulls >= totalChunks) {
        controller.close();
        return;
      }
      state.pulls += 1;
      onPull?.(state);
      state.servedBytes += chunk.byteLength;
      controller.enqueue(chunk);
    },
    cancel(reason) {
      state.cancelCalls += 1;
      state.cancelled = true;
      state.cancelReasons.push(reason);
    },
  });
  return { stream, state };
}

/**
 * Build a Response-like double whose `arrayBuffer()` records calls and throws
 * immediately unless `allowArrayBuffer` is set.
 */
function makeStreamResponse({
  ok = true,
  status = 200,
  headers = {},
  body,
  onArrayBuffer,
  text = async () => "",
} = {}) {
  const lowerHeaders = new Map(
    Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]),
  );
  const spy = { arrayBufferCalls: 0 };
  const response = {
    ok,
    status,
    headers: {
      get: (name) => lowerHeaders.get(name.toLowerCase()) ?? null,
    },
    body,
    text,
    arrayBuffer: async () => {
      spy.arrayBufferCalls += 1;
      if (onArrayBuffer) return onArrayBuffer();
      throw new Error("UNBOUNDED_ARRAY_BUFFER_CALLED");
    },
  };
  return { response, spy };
}

/** Build a deterministic capture/clear timer pair for injected timer tests. */
function makeManualTimer() {
  const state = {
    scheduled: [],
    clearedIds: [],
    clearCalls: 0,
    nextId: 1,
    isArmed(id) {
      return this.scheduled.some((t) => t.id === id) && !this.clearedIds.includes(id);
    },
    fireAll() {
      for (const entry of [...this.scheduled]) {
        if (!this.clearedIds.includes(entry.id)) {
          entry.cb();
        }
      }
    },
  };
  return {
    state,
    setTimeout: (cb, ms) => {
      const id = state.nextId++;
      state.scheduled.push({ id, cb, ms });
      return id;
    },
    clearTimeout: (id) => {
      state.clearCalls += 1;
      state.clearedIds.push(id);
    },
  };
}

/**
 * Temporarily intercept globalThis.setTimeout/clearTimeout for calls with
 * `targetMs` (passing all other durations through untouched). Always restores
 * in `finally`.
 */
async function withInterceptedTimeout(targetMs, fn, t) {
  const realSet = globalThis.setTimeout;
  const realClear = globalThis.clearTimeout;
  const restore = () => {
    globalThis.setTimeout = realSet;
    globalThis.clearTimeout = realClear;
  };
  t?.after?.(restore);
  const fakeTokenMap = new Map();
  const state = {
    scheduledCount: 0,
    clearCount: 0,
    cleared: false,
    callbacks: [],
    fire() {
      if (this.cleared) return false;
      for (const cb of [...this.callbacks]) cb();
      return true;
    },
  };
  let nextFakeId = 900_000_001;
  globalThis.setTimeout = (cb, ms, ...args) => {
    if (ms === targetMs) {
      const id = nextFakeId++;
      state.scheduledCount += 1;
      state.callbacks.push(() => cb(...args));
      fakeTokenMap.set(id, true);
      return id;
    }
    return realSet(cb, ms, ...args);
  };
  globalThis.clearTimeout = (id) => {
    if (fakeTokenMap.has(id)) {
      state.clearCount += 1;
      state.cleared = true;
      return;
    }
    return realClear(id);
  };
  try {
    return await fn(state, realSet, realClear);
  } finally {
    globalThis.setTimeout = realSet;
    globalThis.clearTimeout = realClear;
  }
}

/** Run `fn` with `globalThis.fetch` replaced; restore in `finally`. */
async function withMockFetch(handler, fn, t) {
  const real = globalThis.fetch;
  const restore = () => {
    globalThis.fetch = real;
  };
  t?.after?.(restore);
  globalThis.fetch = handler;
  try {
    return await fn();
  } finally {
    restore();
  }
}

/**
 * Run `fn` with `process.env.TMPDIR` pointed at `dir` so `os.tmpdir()` writes
 * land inside an isolated directory we can assert stays empty on failure.
 */
async function withIsolatedTmpdir(dir, fn, t) {
  const hadTmpdir = Object.prototype.hasOwnProperty.call(process.env, "TMPDIR");
  const prevTmpdir = process.env.TMPDIR;
  const restore = () => {
    if (hadTmpdir) process.env.TMPDIR = prevTmpdir;
    else delete process.env.TMPDIR;
  };
  t?.after?.(restore);
  process.env.TMPDIR = dir;
  try {
    return await fn(dir);
  } finally {
    restore();
  }
}

/** Minimal fake Z.AI MCP client factory (mirrors tests/zai-adapter.test.js). */
function makeZaiClientFactory({ errorsByName, resultsByName } = {}) {
  const created = [];
  const factory = (options) => {
    const port = {
      callToolCalls: [],
      async listTools() {
        return [{ name: VISION_TOOL_INTERNAL_NAME }];
      },
      async callToolRaw(name, args) {
        port.callToolCalls.push({ name, args });
        const err = errorsByName?.(name, args);
        if (err) throw err;
        return resultsByName?.[name] ?? "ok";
      },
      async close() {},
    };
    created.push({ options, port });
    return port;
  };
  factory.created = created;
  return factory;
}

// ===========================================================================
// 1. readBoundedResponseBody — optional AbortSignal (#640)
// ===========================================================================

describe("readBoundedResponseBody — optional signal (#640)", () => {
  it("preserves legacy behavior when signal is omitted (valid body + chunked breach + null body)", async () => {
    const empty = await readBoundedResponseBody(null, 100, "Legacy");
    assert.deepEqual(empty, Buffer.alloc(0));

    const payload = Buffer.from("hello bounded world");
    const valid = new ReadableStream({
      start(controller) {
        controller.enqueue(payload.subarray(0, 5));
        controller.enqueue(payload.subarray(5));
        controller.close();
      },
    });
    const out = await readBoundedResponseBody(valid, 100, "Legacy");
    assert.deepEqual(out, payload);

    const { stream, state } = makeCountingChunkStream({
      chunk: new Uint8Array(64),
      totalChunks: 10,
    });
    await assert.rejects(
      () => readBoundedResponseBody(stream, 100, "Legacy"),
      (err) => err instanceof ValidationError && /Use --out/.test(err.help ?? ""),
    );
    assert.strictEqual(state.cancelled, true);
    assert.strictEqual(state.cancelCalls, 1, "cancel must be called once on size breach");
  });

  it("releases reader lock when read completes or errors", async () => {
    const valid = new ReadableStream({
      start(controller) {
        controller.enqueue(Buffer.from("ok"));
        controller.close();
      },
    });
    await readBoundedResponseBody(valid, 100, "LockRelease");
    assert.strictEqual(valid.locked, false, "reader lock must be released on success");

    const { stream } = makeCountingChunkStream({ chunk: new Uint8Array(64), totalChunks: 5 });
    await assert.rejects(() => readBoundedResponseBody(stream, 10, "LockRelease"));
    assert.strictEqual(stream.locked, false, "reader lock must be released on size breach");
  });

  it("pre-aborted signal rejects with AbortError, cancels once, and does not read chunks", async () => {
    const controller = new AbortController();
    controller.abort();
    const { stream, state } = makeCountingChunkStream({
      chunk: new Uint8Array(16),
      totalChunks: 5,
    });
    await assert.rejects(
      () => readBoundedResponseBody(stream, 1024, "PreAborted", controller.signal),
      (err) => err?.name === "AbortError",
    );
    assert.strictEqual(state.pulls, 0, "must not pull chunks when already aborted");
    assert.strictEqual(state.cancelled, true, "must cancel stream on pre-aborted signal");
    assert.strictEqual(state.cancelCalls, 1, "must cancel at most once");
    assert.strictEqual(stream.locked, false, "reader lock must be released");
  });

  it("signal aborted during a never-yielding read rejects promptly, cancels once, and releases lock", async () => {
    const abortController = new AbortController();
    let streamController;
    let cancelCalls = 0;
    let cancelled = false;
    let watchdogFired = false;
    const stream = new ReadableStream({
      start(c) {
        streamController = c;
      },
      cancel() {
        cancelCalls += 1;
        cancelled = true;
      },
    });

    const abortTimer = setTimeout(() => abortController.abort(), 5);
    const watchdog = setTimeout(() => {
      watchdogFired = true;
      try {
        streamController.error(new Error("WATCHDOG_UNBLOCK"));
      } catch {
        // already cancelled/closed
      }
    }, 60);

    try {
      await assert.rejects(
        () => readBoundedResponseBody(stream, 1024, "Stalled", abortController.signal),
        (err) => err?.name === "AbortError",
      );
      assert.strictEqual(watchdogFired, false, "abort must terminate pending read without watchdog");
      assert.strictEqual(cancelled, true, "stream must be cancelled on abort");
      assert.strictEqual(cancelCalls, 1, "cancel must be called at most once (idempotent)");
      assert.strictEqual(stream.locked, false, "reader lock must be released after abort");
    } finally {
      clearTimeout(abortTimer);
      clearTimeout(watchdog);
    }
  });

  it("signal aborted between chunks rejects with AbortError, cancels once, and releases lock", async () => {
    const abortController = new AbortController();
    let cancelCalls = 0;
    let cancelled = false;
    let chunkCount = 0;
    const stream = new ReadableStream({
      pull(controller) {
        chunkCount += 1;
        controller.enqueue(new Uint8Array([chunkCount]));
        if (chunkCount === 1) {
          abortController.abort();
        }
      },
      cancel() {
        cancelCalls += 1;
        cancelled = true;
      },
    });
    await assert.rejects(
      () => readBoundedResponseBody(stream, 1024, "MidChunk", abortController.signal),
      (err) => err?.name === "AbortError",
    );
    assert.strictEqual(chunkCount, 1, "must stop reading after abort");
    assert.strictEqual(cancelled, true);
    assert.strictEqual(cancelCalls, 1);
    assert.strictEqual(stream.locked, false);
  });

  it("non-aborting signal returns exact bytes and releases lock", async () => {
    const abortController = new AbortController();
    const expected = Buffer.from("clean-signal-read");
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(expected);
        controller.close();
      },
    });
    const out = await readBoundedResponseBody(stream, 1024, "CleanSignal", abortController.signal);
    assert.deepEqual(out, expected);
    assert.strictEqual(stream.locked, false);
  });

  it("abort returns promptly even when stream cancel() promise never settles", async () => {
    const abortController = new AbortController();
    let cancelCalls = 0;
    const stream = new ReadableStream({
      pull() {
        // Never yields data.
      },
      cancel() {
        cancelCalls += 1;
        return new Promise(() => {});
      },
    });
    const timer = setTimeout(() => abortController.abort(), 5);
    const start = Date.now();
    try {
      await assert.rejects(
        () => readBoundedResponseBody(stream, 1024, "HangingCancel", abortController.signal),
        (err) => err?.name === "AbortError",
      );
      assert.ok(Date.now() - start < 1000, "abort must not block on a pending cancel() promise");
      assert.strictEqual(cancelCalls, 1, "cancel must be initiated exactly once");
      assert.strictEqual(stream.locked, false, "reader lock must be released");
    } finally {
      clearTimeout(timer);
    }
  });
});

// ===========================================================================
// 2. MiniMax convertToDataUri — streaming bounds and timer (#640)
// ===========================================================================

describe("MiniMax convertToDataUri — streaming bounds and timer (#640)", () => {
  const MINIMAX_CAP = 50 * 1024 * 1024;
  const CHUNK_64K = 64 * 1024;
  // 50 MiB = 800 * 64 KiB; 810 chunks = 50.625 MiB total if fully drained.
  const TOTAL_CHUNKS = 810;

  it("chunked oversize stream (no Content-Length) cancels at breaching chunk without arrayBuffer()", async () => {
    const { stream, state } = makeCountingChunkStream({ totalChunks: TOTAL_CHUNKS });
    const { response, spy } = makeStreamResponse({
      headers: { "content-type": "image/png" },
      body: stream,
    });
    await assert.rejects(
      () => convertToDataUri("https://example.test/oversize.png", { fetch: async () => response }),
      (err) => {
        assert.ok(err instanceof ValidationError, `expected ValidationError, got ${err?.name}: ${err?.message}`);
        assert.match(err.message, /too large/i);
        assert.match(err.help ?? "", /50 MiB/);
        return true;
      },
    );
    assert.strictEqual(spy.arrayBufferCalls, 0, "arrayBuffer() must never be called");
    assert.strictEqual(state.cancelled, true, "stream must be cancelled immediately on breach");
    assert.ok(
      state.servedBytes <= MINIMAX_CAP + 2 * CHUNK_64K,
      `expected read to stop at <= ${MINIMAX_CAP + 2 * CHUNK_64K} (breaching chunk + highWaterMark prefetch), served ${state.servedBytes}`,
    );
  });

  it("understated Content-Length stream exceeding 50 MiB cancels promptly without arrayBuffer()", async () => {
    const { stream, state } = makeCountingChunkStream({ totalChunks: TOTAL_CHUNKS });
    const { response, spy } = makeStreamResponse({
      headers: { "content-type": "image/png", "content-length": "16" },
      body: stream,
    });
    await assert.rejects(
      () => convertToDataUri("https://example.test/understated.png", { fetch: async () => response }),
      (err) => err instanceof ValidationError && /50 MiB/.test(err.help ?? ""),
    );
    assert.strictEqual(spy.arrayBufferCalls, 0, "arrayBuffer() must never be called");
    assert.strictEqual(state.cancelled, true, "stream must be cancelled immediately on breach");
    assert.ok(
      state.servedBytes <= MINIMAX_CAP + 2 * CHUNK_64K,
      `expected stop <= cap + 2 chunks (breaching + highWaterMark), served ${state.servedBytes}`,
    );
  });

  it("null, missing, or non-stream response body fails closed with ValidationError (never 0-byte data URI)", async () => {
    for (const badBody of [null, undefined, "not-a-stream", Buffer.from([1, 2])]) {
      const { response, spy } = makeStreamResponse({
        headers: { "content-type": "image/png" },
        body: badBody,
      });
      await assert.rejects(
        () => convertToDataUri("https://example.test/nobody.png", { fetch: async () => response }),
        (err) => {
          assert.ok(err instanceof ValidationError, `expected ValidationError, got ${err?.name}: ${err?.message}`);
          assert.strictEqual(err.code, "VALIDATION_ERROR");
          assert.ok(!(err instanceof TimeoutError) && !(err instanceof NetworkError));
          assert.match(err.help ?? "", /50 MiB/);
          return true;
        },
      );
      assert.strictEqual(spy.arrayBufferCalls, 0, "must not fall back to arrayBuffer()");
    }
  });

  it("mid-body non-abort stream failure maps to NetworkError", async () => {
    const stream = new ReadableStream({
      pull(controller) {
        controller.error(new TypeError("terminated"));
      },
    });
    const { response, spy } = makeStreamResponse({
      headers: { "content-type": "image/png" },
      body: stream,
    });
    await assert.rejects(
      () => convertToDataUri("https://example.test/drop.png", { fetch: async () => response }),
      (err) => err instanceof NetworkError && err.code === "NETWORK_ERROR",
    );
    assert.strictEqual(spy.arrayBufferCalls, 0);
  });

  it("slow-drip body read keeps abort timer armed past headers, aborts to TimeoutError, cancels stream, and clears timer once", async () => {
    const timer = makeManualTimer();
    let timerArmedWhenBodyPulled = null;
    let cancelled = false;
    let cancelCalls = 0;
    let fetchSignal;

    const stream = new ReadableStream({
      pull() {
        const timerId = timer.state.scheduled[0]?.id;
        timerArmedWhenBodyPulled = timer.state.isArmed(timerId);
        // Simulate a slow-drip body: never resolves until cancelled or timer fires.
        return new Promise((_resolve, reject) => {
          if (timerArmedWhenBodyPulled) {
            queueMicrotask(() => timer.state.fireAll());
          } else {
            // Base bug path: timer already cleared at headers; fail quickly without hanging.
            queueMicrotask(() => reject(new Error("TIMER_CLEARED_AT_HEADERS")));
          }
          fetchSignal?.addEventListener(
            "abort",
            () => {
              const e = new Error("aborted");
              e.name = "AbortError";
              reject(e);
            },
            { once: true },
          );
        });
      },
      cancel() {
        cancelCalls += 1;
        cancelled = true;
      },
    });

    const { response, spy } = makeStreamResponse({
      headers: { "content-type": "image/png" },
      body: stream,
    });

    await assert.rejects(
      () =>
        convertToDataUri("https://example.test/slow.png", {
          fetch: async (_url, init) => {
            fetchSignal = init.signal;
            return response;
          },
          setTimeout: timer.setTimeout,
          clearTimeout: timer.clearTimeout,
        }),
      (err) => err instanceof TimeoutError,
    );
    assert.strictEqual(spy.arrayBufferCalls, 0, "arrayBuffer() must never be called");
    assert.strictEqual(timerArmedWhenBodyPulled, true, "abort timer must stay armed during body read");
    assert.strictEqual(cancelled, true, "stream must be cancelled on timeout");
    assert.strictEqual(cancelCalls, 1, "stream must be cancelled once");
    assert.strictEqual(timer.state.clearCalls, 1, "abort timer must be cleared exactly once in finally");
  });

  it("valid small PNG/JPEG/WebP streams return exact base64 data URI without arrayBuffer()", async () => {
    const timer = makeManualTimer();
    for (const mime of ["image/png", "image/jpeg", "image/webp"]) {
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(PNG_BYTES.subarray(0, 4));
          controller.enqueue(PNG_BYTES.subarray(4));
          controller.close();
        },
      });
      const { response, spy } = makeStreamResponse({
        headers: { "content-type": mime },
        body: stream,
      });
      const out = await convertToDataUri("https://example.test/valid", {
        fetch: async () => response,
        setTimeout: timer.setTimeout,
        clearTimeout: timer.clearTimeout,
      });
      assert.strictEqual(out, `data:${mime};base64,${PNG_BYTES.toString("base64")}`);
      assert.strictEqual(spy.arrayBufferCalls, 0);
    }
    assert.strictEqual(timer.state.clearCalls, 3, "timer cleared once per fetch");
  });

  it("non-2xx response cancels body stream without calling text() or arrayBuffer()", async () => {
    const { stream, state } = makeCountingChunkStream({ totalChunks: 4 });
    let textCalls = 0;
    const { response, spy } = makeStreamResponse({
      ok: false,
      status: 500,
      headers: { "content-type": "text/plain" },
      body: stream,
      text: async () => {
        textCalls += 1;
        throw new Error("UNBOUNDED_TEXT_CALLED");
      },
    });
    await assert.rejects(
      () => convertToDataUri("https://example.test/error.png", { fetch: async () => response }),
      (err) => err instanceof ApiError && err.statusCode === 500,
    );
    assert.strictEqual(textCalls, 0, "must not buffer non-2xx body with text()");
    assert.strictEqual(spy.arrayBufferCalls, 0);
    assert.strictEqual(state.cancelled, true, "must cancel non-2xx response body");
  });

  it("non-2xx cloned Response returns ApiError promptly without blocking on sibling branch cancel", async () => {
    const original = new Response("error body", { status: 502 });
    const cloned = original.clone();
    const start = Date.now();
    await assert.rejects(
      () => convertToDataUri("https://example.test/cloned-error.png", { fetch: async () => cloned }),
      (err) => err instanceof ApiError && err.statusCode === 502,
    );
    assert.ok(Date.now() - start < 1000, "non-2xx error must not block on cloned Response cancel()");
    await original.body?.cancel().catch(() => {});
  });
});

// ===========================================================================
// 3. Z.AI adapter fallback & fetchImageSource/fetchVideoSource (#640)
// ===========================================================================

describe("Z.AI vision URL prefetch — streaming bounds, timer, and zero temp files (#640)", () => {
  const ZAI_IMAGE_CAP = 5 * 1024 * 1024;
  const ZAI_VIDEO_CAP = 8 * 1024 * 1024;
  const CHUNK_64K = 64 * 1024;

  it("real adapter fallback on chunked oversize image (no Content-Length) cancels promptly, skips arrayBuffer(), and leaves zero temp files", async (t) => {
    await withTempDir(t, async (tmpDir) => {
      await withIsolatedTmpdir(tmpDir, async () => {
        const before = await fs.readdir(tmpDir);
        const { stream, state } = makeCountingChunkStream({ totalChunks: 120 }); // ~7.5 MiB
        const { response, spy } = makeStreamResponse({
          headers: { "content-type": "image/png" },
          body: stream,
        });
        const factory = makeZaiClientFactory({
          errorsByName: () => new ApiError("image format error", 400),
        });
        const adapter = createZaiDescriptor({ clientFactory: factory }).create({
          env: { Z_AI_API_KEY: TEST_ZAI_KEY },
        });
        await withMockFetch(async () => response, async () => {
          await assert.rejects(
            () => adapter.vision.invoke(VISION_REQUEST),
            (err) => err instanceof ApiError && err.statusCode === 422 && /5 MiB/.test(err.message),
          );
        });
        const after = await fs.readdir(tmpDir);
        assert.deepEqual(after, before, "oversize fallback must leave zero temp files");
        assert.strictEqual(spy.arrayBufferCalls, 0, "arrayBuffer() must never be called");
        assert.strictEqual(state.cancelled, true, "stream must be cancelled immediately on breach");
        assert.ok(
          state.servedBytes <= ZAI_IMAGE_CAP + 2 * CHUNK_64K,
          `expected stop <= cap + 2 chunks (breaching + highWaterMark), served ${state.servedBytes}`,
        );
        assert.strictEqual(factory.created.length, 1, "no retry attempt after oversize prefetch");
      });
    });
  });

  it("real adapter fallback on understated Content-Length (>5 MiB) cancels promptly and leaves zero temp files", async (t) => {
    await withTempDir(t, async (tmpDir) => {
      await withIsolatedTmpdir(tmpDir, async () => {
        const before = await fs.readdir(tmpDir);
        const { stream, state } = makeCountingChunkStream({ totalChunks: 120 });
        const { response, spy } = makeStreamResponse({
          headers: { "content-type": "image/png", "content-length": "32" },
          body: stream,
        });
        const factory = makeZaiClientFactory({
          errorsByName: () => new ApiError("Z.AI request failed", 500),
        });
        const adapter = createZaiDescriptor({ clientFactory: factory }).create({
          env: { Z_AI_API_KEY: TEST_ZAI_KEY },
        });
        await withMockFetch(async () => response, async () => {
          await assert.rejects(
            () => adapter.vision.invoke(VISION_REQUEST),
            (err) => err instanceof ApiError && err.statusCode === 422 && /5 MiB/.test(err.message),
          );
        });
        assert.deepEqual(await fs.readdir(tmpDir), before);
        assert.strictEqual(spy.arrayBufferCalls, 0);
        assert.strictEqual(state.cancelled, true);
        assert.ok(state.servedBytes <= ZAI_IMAGE_CAP + 2 * CHUNK_64K);
      });
    });
  });

  it("fetchImageSource fails closed on null, missing, or non-stream body with ValidationError and leaves zero temp files", async (t) => {
    await withTempDir(t, async (tmpDir) => {
      await withIsolatedTmpdir(tmpDir, async () => {
        const before = await fs.readdir(tmpDir);
        for (const badBody of [null, undefined, "not-a-stream", Buffer.from([1, 2])]) {
          const { response, spy } = makeStreamResponse({
            headers: { "content-type": "image/png" },
            body: badBody,
          });
          await withMockFetch(async () => response, async () => {
            await assert.rejects(
              () => fetchImageSource("https://example.test/nobody.png"),
              (err) => {
                assert.ok(err instanceof ValidationError, `expected ValidationError, got ${err?.name}: ${err?.message}`);
                assert.strictEqual(err.code, "VALIDATION_ERROR");
                assert.ok(!(err instanceof TimeoutError) && !(err instanceof NetworkError));
                assert.match(err.help ?? "", /5 MiB/);
                return true;
              },
            );
          }, t);
          assert.strictEqual(spy.arrayBufferCalls, 0);
        }
        assert.deepEqual(await fs.readdir(tmpDir), before);
      }, t);
    });
  });

  it("fetchImageSource mid-body non-abort stream failure maps to NetworkError and leaves zero temp files", async (t) => {
    await withTempDir(t, async (tmpDir) => {
      await withIsolatedTmpdir(tmpDir, async () => {
        const before = await fs.readdir(tmpDir);
        const stream = new ReadableStream({
          pull(controller) {
            controller.error(new TypeError("terminated"));
          },
        });
        const { response, spy } = makeStreamResponse({
          headers: { "content-type": "image/png" },
          body: stream,
        });
        await withMockFetch(async () => response, async () => {
          await assert.rejects(
            () => fetchImageSource("https://example.test/drop.png"),
            (err) => err instanceof NetworkError && err.code === "NETWORK_ERROR",
          );
        }, t);
        assert.strictEqual(spy.arrayBufferCalls, 0);
        assert.deepEqual(await fs.readdir(tmpDir), before);
      }, t);
    });
  });

  it("fetchImageSource slow-drip keeps 30s abort timer armed during body read, throws TimeoutError, cancels stream, and leaves zero temp files", async (t) => {
    await withTempDir(t, async (tmpDir) => {
      await withIsolatedTmpdir(tmpDir, async () => {
        const before = await fs.readdir(tmpDir);
        let timerArmedWhenBodyPulled = null;
        let cancelled = false;
        let cancelCalls = 0;
        let fetchSignal;

        await withInterceptedTimeout(30_000, async (timerState) => {
          const stream = new ReadableStream({
            pull() {
              timerArmedWhenBodyPulled = !timerState.cleared;
              return new Promise((_resolve, reject) => {
                if (timerArmedWhenBodyPulled) {
                  queueMicrotask(() => timerState.fire());
                } else {
                  queueMicrotask(() => reject(new Error("TIMER_CLEARED_AT_HEADERS")));
                }
                fetchSignal?.addEventListener(
                  "abort",
                  () => {
                    const e = new Error("aborted");
                    e.name = "AbortError";
                    reject(e);
                  },
                  { once: true },
                );
              });
            },
            cancel() {
              cancelCalls += 1;
              cancelled = true;
            },
          });
          const { response, spy } = makeStreamResponse({
            headers: { "content-type": "image/png" },
            body: stream,
          });
          await withMockFetch(
            async (_url, init) => {
              fetchSignal = init.signal;
              return response;
            },
            async () => {
              await assert.rejects(
                () => fetchImageSource("https://example.test/slow.png"),
                (err) => err instanceof TimeoutError,
              );
            },
          );
          assert.strictEqual(spy.arrayBufferCalls, 0);
          assert.strictEqual(timerArmedWhenBodyPulled, true, "timer must stay armed across body read");
          assert.strictEqual(cancelled, true, "stream must be cancelled on timeout");
          assert.strictEqual(cancelCalls, 1);
          assert.strictEqual(timerState.clearCount, 1, "timer must be cleared once in finally");
        }, t);
        assert.deepEqual(await fs.readdir(tmpDir), before);
      }, t);
    });
  });

  it("fetchImageSource never-yielding stream aborts promptly (<1s) with TimeoutError and single cancel", async (t) => {
    await withTempDir(t, async (tmpDir) => {
      await withIsolatedTmpdir(tmpDir, async () => {
        const before = await fs.readdir(tmpDir);
        let cancelCalls = 0;
        const start = Date.now();
        await withInterceptedTimeout(30_000, async (timerState, realSet) => {
          const stream = new ReadableStream({
            pull() {
              // Never enqueues; triggers simulated timeout firing shortly after read begins.
              realSet(() => timerState.fire(), 10);
            },
            cancel() {
              cancelCalls += 1;
            },
          });
          const { response, spy } = makeStreamResponse({
            headers: { "content-type": "image/png" },
            body: stream,
          });
          await withMockFetch(async () => response, async () => {
            await assert.rejects(
              () => fetchImageSource("https://example.test/never-yield.png"),
              (err) => err instanceof TimeoutError,
            );
          }, t);
          assert.strictEqual(spy.arrayBufferCalls, 0);
          assert.strictEqual(cancelCalls, 1);
          assert.strictEqual(timerState.clearCount, 1);
        }, t);
        assert.ok(Date.now() - start < 1000, "abort must settle in <1s");
        assert.deepEqual(await fs.readdir(tmpDir), before);
      }, t);
    });
  });

  it("fetchVideoSource chunked oversize (>8 MiB) cancels promptly, throws ValidationError, and leaves zero temp files", async (t) => {
    await withTempDir(t, async (tmpDir) => {
      await withIsolatedTmpdir(tmpDir, async () => {
        const before = await fs.readdir(tmpDir);
        const { stream, state } = makeCountingChunkStream({ totalChunks: 160 }); // 10 MiB
        const { response, spy } = makeStreamResponse({
          headers: { "content-type": "video/mp4" },
          body: stream,
        });
        await withMockFetch(async () => response, async () => {
          await assert.rejects(
            () => fetchVideoSource("https://example.test/clip.mp4"),
            (err) => err instanceof ValidationError && /8 MiB/.test(err.message),
          );
        });
        assert.deepEqual(await fs.readdir(tmpDir), before);
        assert.strictEqual(spy.arrayBufferCalls, 0);
        assert.strictEqual(state.cancelled, true);
        assert.ok(state.servedBytes <= ZAI_VIDEO_CAP + 2 * CHUNK_64K);
      });
    });
  });

  it("valid small image and video controls write exact bytes without arrayBuffer()", async (t) => {
    await withTempDir(t, async (tmpDir) => {
      await withIsolatedTmpdir(tmpDir, async () => {
        for (const [fn, bytes, contentType, url, expectedExt] of [
          [fetchImageSource, PNG_BYTES, "image/png", "https://example.test/ok.png", ".png"],
          [fetchVideoSource, MP4_BYTES, "video/mp4", "https://example.test/ok.mp4", ".mp4"],
        ]) {
          const stream = new ReadableStream({
            start(controller) {
              controller.enqueue(bytes.subarray(0, 4));
              controller.enqueue(bytes.subarray(4));
              controller.close();
            },
          });
          const { response, spy } = makeStreamResponse({
            headers: { "content-type": contentType },
            body: stream,
          });
          let tempPath;
          try {
            await withMockFetch(async () => response, async () => {
              tempPath = await fn(url);
            });
            assert.strictEqual(spy.arrayBufferCalls, 0);
            assert.strictEqual(path.dirname(tempPath), tmpDir);
            assert.strictEqual(path.extname(tempPath), expectedExt);
            const written = await fs.readFile(tempPath);
            assert.deepEqual(written, bytes);
          } finally {
            if (tempPath) await fs.unlink(tempPath).catch(() => {});
          }
        }
        assert.deepEqual(await fs.readdir(tmpDir), []);
      });
    });
  });

  it("preserves declared Content-Length rejection, unsupported format rejection, and non-2xx ApiError with zero temp files", async (t) => {
    await withTempDir(t, async (tmpDir) => {
      await withIsolatedTmpdir(tmpDir, async () => {
        const before = await fs.readdir(tmpDir);

        // Declared Content-Length oversize.
        const declStream = makeCountingChunkStream({ totalChunks: 2 });
        const declResp = makeStreamResponse({
          headers: { "content-type": "image/png", "content-length": String(ZAI_IMAGE_CAP + 1) },
          body: declStream.stream,
        });
        await withMockFetch(async () => declResp.response, async () => {
          await assert.rejects(
            () => fetchImageSource("https://example.test/big.png"),
            (err) => err instanceof ValidationError && /5 MiB/.test(err.message),
          );
        });
        assert.strictEqual(declResp.spy.arrayBufferCalls, 0);

        // Unsupported format.
        const htmlResp = makeStreamResponse({
          headers: { "content-type": "text/html" },
          body: new ReadableStream({
            start(c) {
              c.enqueue(Buffer.from("<html/>"));
              c.close();
            },
          }),
        });
        await withMockFetch(async () => htmlResp.response, async () => {
          await assert.rejects(
            () => fetchImageSource("https://example.test/page"),
            (err) => err instanceof ValidationError && /Unsupported media format/.test(err.message),
          );
        });

        // Non-2xx ApiError.
        const errResp = makeStreamResponse({
          ok: false,
          status: 503,
          headers: { "content-type": "text/plain" },
          body: new ReadableStream({ start(c) { c.close(); } }),
        });
        await withMockFetch(async () => errResp.response, async () => {
          await assert.rejects(
            () => fetchImageSource("https://example.test/down.png"),
            (err) => err instanceof ApiError && err.statusCode === 503,
          );
        });

        assert.deepEqual(await fs.readdir(tmpDir), before);
      });
    });
  });
});

// ===========================================================================
// 4. Adjacent same-stream control (MiniMax + Z.AI)
// ===========================================================================

describe("Adjacent control — same oversize stream double on MiniMax and Z.AI (#640)", () => {
  it("both MiniMax and Z.AI cancel the identical stream double without calling arrayBuffer()", async (t) => {
    await withTempDir(t, async (tmpDir) => {
      await withIsolatedTmpdir(tmpDir, async () => {
        const mm = makeCountingChunkStream({ totalChunks: 810 });
        const mmResp = makeStreamResponse({
          headers: { "content-type": "image/png" },
          body: mm.stream,
        });
        await assert.rejects(
          () => convertToDataUri("https://example.test/adj.png", { fetch: async () => mmResp.response }),
          (err) => err instanceof ValidationError,
        );

        const zai = makeCountingChunkStream({ totalChunks: 120 });
        const zaiResp = makeStreamResponse({
          headers: { "content-type": "image/png" },
          body: zai.stream,
        });
        await withMockFetch(async () => zaiResp.response, async () => {
          await assert.rejects(
            () => fetchImageSource("https://example.test/adj.png"),
            (err) => err instanceof ValidationError,
          );
        });

        assert.strictEqual(mm.state.cancelled, true, "MiniMax cancelled stream");
        assert.strictEqual(zai.state.cancelled, true, "Z.AI cancelled stream");
        assert.strictEqual(mmResp.spy.arrayBufferCalls, 0);
        assert.strictEqual(zaiResp.spy.arrayBufferCalls, 0);
      });
    });
  });
});

// ===========================================================================
// 5. Full compiled CLI MiniMax witness (env -i + --import preload)
// ===========================================================================

describe("Compiled CLI MiniMax vision prefetch boundary (#640)", () => {
  async function runCliCase(mode, tmpDir) {
    const preloadPath = path.join(tmpDir, "preload.mjs");
    const receiptPath = path.join(tmpDir, `receipt-${mode}.json`);
    const configDir = path.join(tmpDir, "config");
    const cacheDir = path.join(tmpDir, "cache");
    const artifactsDir = path.join(tmpDir, "artifacts");
    const homeDir = path.join(tmpDir, "home");
    await Promise.all([
      fs.mkdir(configDir, { recursive: true }),
      fs.mkdir(cacheDir, { recursive: true }),
      fs.mkdir(artifactsDir, { recursive: true }),
      fs.mkdir(homeDir, { recursive: true }),
    ]);

    const preloadSource = `
import fs from "node:fs";
const mode = process.env.CLI_PROBE_MODE;
const receiptPath = process.env.CLI_PROBE_RECEIPT;
const receipt = {
  mode,
  imageCalls: 0,
  vlmCalls: 0,
  arrayBufferCalls: 0,
  cancelled: false,
  cancelCalls: 0,
  timerScheduled: 0,
  timerCleared: 0,
  timerArmedWhenBodyStarted: null,
  vlmImageUrl: null,
};
const writeReceipt = () => fs.writeFileSync(receiptPath, JSON.stringify(receipt));
writeReceipt();

const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;
const fakeTimers = new Map();
const clearedTimerIds = new Set();
let nextId = 700001;
globalThis.setTimeout = (cb, ms, ...args) => {
  if (ms === 30000) {
    const id = nextId++;
    receipt.timerScheduled += 1;
    fakeTimers.set(id, () => cb(...args));
    return id;
  }
  return realSetTimeout(cb, ms, ...args);
};
globalThis.clearTimeout = (id) => {
  if (fakeTimers.has(id)) {
    receipt.timerCleared += 1;
    clearedTimerIds.add(id);
    writeReceipt();
    return;
  }
  return realClearTimeout(id);
};
const isLatestTimerArmed = () => {
  if (fakeTimers.size === 0) return false;
  const lastId = Math.max(...fakeTimers.keys());
  return !clearedTimerIds.has(lastId);
};

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
globalThis.fetch = async (url, init = {}) => {
  const s = String(url);
  if (s.includes("/v1/coding_plan/vlm")) {
    receipt.vlmCalls += 1;
    const body = JSON.parse(String(init.body ?? "{}"));
    receipt.vlmImageUrl = body.image_url ?? null;
    writeReceipt();
    return new Response(
      JSON.stringify({ content: "cli-vision-ok", base_resp: { status_code: 0 } }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }
  receipt.imageCalls += 1;
  if (mode === "null-body") {
    writeReceipt();
    return {
      ok: true,
      status: 200,
      headers: { get: (n) => (n.toLowerCase() === "content-type" ? "image/png" : null) },
      body: null,
      text: async () => "",
      arrayBuffer: async () => {
        receipt.arrayBufferCalls += 1;
        writeReceipt();
        return new ArrayBuffer(0);
      },
    };
  }
  if (mode === "valid-png") {
    const body = new ReadableStream({
      start(c) { c.enqueue(PNG); c.close(); },
    });
    writeReceipt();
    return {
      ok: true,
      status: 200,
      headers: { get: (n) => (n.toLowerCase() === "content-type" ? "image/png" : null) },
      body,
      text: async () => "",
      arrayBuffer: async () => {
        receipt.arrayBufferCalls += 1;
        writeReceipt();
        throw new Error("UNBOUNDED_ARRAY_BUFFER_CALLED");
      },
    };
  }
  if (mode === "slow-drip") {
    const body = new ReadableStream({
      pull() {
        const armed = isLatestTimerArmed();
        receipt.timerArmedWhenBodyStarted =
          receipt.timerArmedWhenBodyStarted === null ? armed : receipt.timerArmedWhenBodyStarted && armed;
        writeReceipt();
        return new Promise((_resolve, reject) => {
          if (armed) {
            queueMicrotask(() => {
              const lastId = Math.max(...fakeTimers.keys());
              fakeTimers.get(lastId)?.();
            });
          } else {
            queueMicrotask(() => reject(new Error("TIMER_CLEARED_AT_HEADERS")));
          }
          init.signal?.addEventListener("abort", () => {
            const e = new Error("aborted");
            e.name = "AbortError";
            reject(e);
          }, { once: true });
        });
      },
      cancel() {
        receipt.cancelCalls += 1;
        receipt.cancelled = true;
        writeReceipt();
      },
    });
    writeReceipt();
    return {
      ok: true,
      status: 200,
      headers: { get: (n) => (n.toLowerCase() === "content-type" ? "image/png" : null) },
      body,
      text: async () => "",
      arrayBuffer: async () => {
        receipt.arrayBufferCalls += 1;
        receipt.timerArmedWhenBodyStarted = isLatestTimerArmed();
        writeReceipt();
        throw new Error("UNBOUNDED_ARRAY_BUFFER_CALLED");
      },
    };
  }
  throw new Error("Unexpected URL: " + s);
};
`;
    await fs.writeFile(preloadPath, preloadSource, "utf8");

    const result = await new Promise((resolve, reject) => {
      const child = spawn(
        process.execPath,
        [
          "--import",
          `file://${preloadPath}`,
          BIN_PATH,
          "--provider",
          "minimax",
          "vision",
          "analyze",
          "https://example.test/cli-pic.png",
        ],
        {
          cwd: PKG_ROOT,
          env: {
            PATH: process.env.PATH ?? "",
            HOME: homeDir,
            TMPDIR: tmpDir,
            LANG: "C.UTF-8",
            SCOUTLINE_CONFIG_DIR: configDir,
            SCOUTLINE_CACHE_DIR: cacheDir,
            SCOUTLINE_ARTIFACTS_DIR: artifactsDir,
            MINIMAX_API_KEY: "synthetic-minimax-cli-key",
            MINIMAX_BASE_URL: "https://minimax.test",
            CLI_PROBE_MODE: mode,
            CLI_PROBE_RECEIPT: receiptPath,
          },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      let stdout = "";
      let stderr = "";
      let settled = false;
      const deadline = setTimeout(() => {
        if (settled) return;
        settled = true;
        child.kill("SIGKILL");
        reject(new Error(`CLI child timed out after 10000ms (mode=${mode}); stderr=${stderr}; stdout=${stdout}`));
      }, 10_000);
      child.stdout.on("data", (chunk) => {
        stdout += chunk;
      });
      child.stderr.on("data", (chunk) => {
        stderr += chunk;
      });
      child.on("error", (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(deadline);
        reject(err);
      });
      child.on("close", (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(deadline);
        resolve({ code, stdout, stderr });
      });
    });
    const receipt = JSON.parse(await fs.readFile(receiptPath, "utf8"));
    return { ...result, receipt };
  }

  it("valid small PNG succeeds through compiled CLI without calling arrayBuffer()", async (t) => {
    await withTempDir(t, async (tmpDir) => {
      const { code, stdout, stderr, receipt } = await runCliCase("valid-png", tmpDir);
      assert.strictEqual(code, 0, `expected exit 0, got ${code}; stderr=${stderr}; stdout=${stdout}`);
      assert.strictEqual(receipt.arrayBufferCalls, 0);
      assert.strictEqual(receipt.vlmCalls, 1);
      assert.strictEqual(
        receipt.vlmImageUrl,
        `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString("base64")}`,
      );
    });
  });

  it("null-body response fails closed through compiled CLI without hitting VLM", async (t) => {
    await withTempDir(t, async (tmpDir) => {
      const { code, stderr, receipt } = await runCliCase("null-body", tmpDir);
      assert.notStrictEqual(code, 0, "null-body must fail closed");
      assert.strictEqual(receipt.arrayBufferCalls, 0);
      assert.strictEqual(receipt.vlmCalls, 0, "must never send a 0-byte image to VLM");
      assert.match(stderr, /VALIDATION_ERROR/);
    });
  });

  it("slow-drip response keeps timer armed past headers, aborts to TIMEOUT_ERROR, and cancels stream", async (t) => {
    await withTempDir(t, async (tmpDir) => {
      const { code, stderr, receipt } = await runCliCase("slow-drip", tmpDir);
      assert.notStrictEqual(code, 0, "slow-drip must fail");
      assert.strictEqual(receipt.arrayBufferCalls, 0);
      assert.strictEqual(receipt.timerArmedWhenBodyStarted, true, "timer must stay armed past headers");
      assert.strictEqual(receipt.cancelled, true, "stream must be cancelled on timeout");
      assert.strictEqual(receipt.vlmCalls, 0);
      assert.match(stderr, /TIMEOUT_ERROR/);
    });
  });
});
