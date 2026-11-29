/**
 * Brave Provider foundation tests (T1, brave-tech-plan §2, §5, §6).
 *
 * Verifies the Brave direct-HTTP transport skeleton:
 *   - Credentials: resolveBraveApiKey (present / whitespace-only / non-string);
 *     requireBraveApiKey throws ConfigurationError (exit 3) when missing;
 *     isBraveConfigured true/false.
 *   - Client getBraveJson: success → parsed JSON; request carries
 *     X-Subscription-Token + User-Agent + query string; timeout → TimeoutError;
 *     401/403 → AuthError; 429 → ApiError(429); 5xx → ApiError;
 *     NO raw Brave body leaks into thrown error messages.
 *   - Descriptor: id === "brave"; capabilities() advertises "search" +
 *     "diagnostics" (T5); create({env:{}}) returns an adapter with wired
 *     `search` and `diagnostics` objects (other slots undefined); create()
 *     constructs no transport (injected spy fetch is never called).
 *   - Search Capability (T2): web invoke normalizes web.results[];
 *     --topic news routes to /res/v1/news/search; controls mapped per
 *     the Brave mapping; contentSize rejected before fetch; missing key
 *     → ConfigurationError (exit 3); malformed → ApiError 500; no raw
 *     Brave body leaks into error messages.
 *
 * Tests inject a single fake `fetch` through
 * `BraveAdapterDependencies.transport`; the fake returns Response-shaped
 * objects (ok/status/json/text/headers/arrayBuffer). No real network is
 * touched.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as path from "node:path";

import { createBraveDescriptor } from "../dist/providers/brave/adapter.js";
import { withTempDir } from "./helpers/temp-dir.js";
import {
  resolveBraveApiKey,
  requireBraveApiKey,
  isBraveConfigured,
} from "../dist/providers/brave/credentials.js";
import {
  fetchBraveRateLimit,
  getBraveJson,
} from "../dist/providers/brave/client.js";
import { normalizeBraveQuota, BRAVE_QUOTA_CAVEAT } from "../dist/providers/brave/quota.js";
import {
  ApiError,
  AuthError,
  ConfigurationError,
  QuotaError,
  ScoutlineError,
  TimeoutError,
  UnsupportedOptionError,
} from "../dist/lib/errors.js";

const TEST_API_KEY = "brave-test-key-DO-NOT-LEAK";

// ---------------------------------------------------------------------------
// Fake fetch helpers
// ---------------------------------------------------------------------------

function makeResponse({ ok = true, status = 200, json, body = "", headers = {} } = {}) {
  return {
    ok,
    status,
    text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
    json: async () => json,
    headers: { get: (name) => headers[name] ?? null },
    arrayBuffer: async () => new ArrayBuffer(0),
  };
}

function makeErrorFetch(status, body) {
  return async () =>
    makeResponse({
      ok: false,
      status,
      body: body ?? '{"error":"upstream message that must not leak"}',
    });
}

function makeRecordingFetch(impl) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url: String(url), init });
    return impl(url, init);
  };
  return { fn, calls };
}

// ---------------------------------------------------------------------------
// Credentials
// ---------------------------------------------------------------------------

describe("Brave credentials", () => {
  it("resolveBraveApiKey returns undefined when env is empty", () => {
    assert.strictEqual(resolveBraveApiKey({}), undefined);
  });

  it("resolveBraveApiKey returns undefined for whitespace-only values", () => {
    assert.strictEqual(resolveBraveApiKey({ BRAVE_SEARCH_API_KEY: "   " }), undefined);
    assert.strictEqual(resolveBraveApiKey({ BRAVE_SEARCH_API_KEY: "\t\n" }), undefined);
  });

  it("resolveBraveApiKey returns undefined for non-string values", () => {
    assert.strictEqual(resolveBraveApiKey({ BRAVE_SEARCH_API_KEY: 0 }), undefined);
    assert.strictEqual(resolveBraveApiKey({ BRAVE_SEARCH_API_KEY: null }), undefined);
    assert.strictEqual(resolveBraveApiKey({ BRAVE_SEARCH_API_KEY: undefined }), undefined);
  });

  it("resolveBraveApiKey returns the raw value when present", () => {
    assert.strictEqual(resolveBraveApiKey({ BRAVE_SEARCH_API_KEY: "  sk-abc  " }), "  sk-abc  ");
  });

  it("requireBraveApiKey throws ConfigurationError (exit 3) when missing", () => {
    let thrown;
    try {
      requireBraveApiKey({});
    } catch (err) {
      thrown = err;
    }
    assert.ok(thrown instanceof ConfigurationError, "must be ConfigurationError");
    assert.strictEqual(thrown.exitCode, 3, "must use exit code 3");
    assert.ok(
      typeof thrown.message === "string" && thrown.message.includes("BRAVE_SEARCH_API_KEY"),
      "message must name the env var",
    );
    assert.ok(
      thrown.help && /BRAVE_SEARCH_API_KEY/.test(thrown.help),
      "help must include an export hint",
    );
  });

  it("requireBraveApiKey returns the resolved key when present", () => {
    assert.strictEqual(requireBraveApiKey({ BRAVE_SEARCH_API_KEY: TEST_API_KEY }), TEST_API_KEY);
  });

  it("isBraveConfigured reflects non-blank presence", () => {
    assert.strictEqual(isBraveConfigured({}), false);
    assert.strictEqual(isBraveConfigured({ BRAVE_SEARCH_API_KEY: "  " }), false);
    assert.strictEqual(isBraveConfigured({ BRAVE_SEARCH_API_KEY: TEST_API_KEY }), true);
  });
});

// ---------------------------------------------------------------------------
// getBraveJson — transport
// ---------------------------------------------------------------------------

describe("Brave client getBraveJson", () => {
  it("returns parsed JSON on a 2xx response", async () => {
    const payload = { results: [{ title: "ok" }] };
    const { fn, calls } = makeRecordingFetch(async () => makeResponse({ json: payload }));
    const out = await getBraveJson(TEST_API_KEY, "/res/v1/web/search", { q: "hi" }, { fetch: fn });
    assert.deepStrictEqual(out, payload);
    assert.strictEqual(calls.length, 1);
  });

  it("sends X-Subscription-Token, Accept: application/json, and the User-Agent", async () => {
    const { fn, calls } = makeRecordingFetch(async () => makeResponse({ json: {} }));
    await getBraveJson(TEST_API_KEY, "/res/v1/web/search", { q: "hi" }, { fetch: fn });
    const headers = calls[0].init.headers;
    assert.strictEqual(headers["X-Subscription-Token"], TEST_API_KEY);
    assert.strictEqual(headers.Accept, "application/json");
    assert.ok(
      typeof headers["User-Agent"] === "string" && headers["User-Agent"].startsWith("scoutline/"),
      "User-Agent must carry the scoutline version prefix",
    );
  });

  it("builds the query string with URL-encoded params", async () => {
    const { fn, calls } = makeRecordingFetch(async () => makeResponse({ json: {} }));
    await getBraveJson(
      TEST_API_KEY,
      "/res/v1/web/search",
      { q: "hello world", count: 5 },
      { fetch: fn },
    );
    const url = calls[0].url;
    assert.ok(url.startsWith("https://api.search.brave.com/res/v1/web/search?"), url);
    assert.ok(url.includes("q=hello%20world") || url.includes("q=hello+world"), url);
    assert.ok(/count=5/.test(url), url);
  });

  it("uses the X-Subscription-Token header (NOT Authorization: Bearer)", async () => {
    const { fn, calls } = makeRecordingFetch(async () => makeResponse({ json: {} }));
    await getBraveJson(TEST_API_KEY, "/res/v1/web/search", { q: "hi" }, { fetch: fn });
    const headers = calls[0].init.headers;
    assert.strictEqual(headers.Authorization, undefined, "must not send Authorization header");
  });

  it("throws TimeoutError when the AbortController fires", async () => {
    // Real fetch throws an AbortError when its AbortSignal fires; the
    // fake mirrors that by listening for `signal.aborted` and throwing
    // an AbortError, which the transport's `normalizeTransportError`
    // then maps to TimeoutError (with the configured duration).
    const fn = async (_url, init) => {
      return new Promise((_resolve, reject) => {
        const signal = init && init.signal;
        if (!signal) {
          reject(new Error("missing signal"));
          return;
        }
        if (signal.aborted) {
          const err = new Error("aborted");
          err.name = "AbortError";
          reject(err);
          return;
        }
        signal.addEventListener("abort", () => {
          const err = new Error("aborted");
          err.name = "AbortError";
          reject(err);
        });
      });
    };
    // Inject setTimeout to fire the abort immediately.
    const fakeSet = (fnToCall) => {
      fnToCall();
      return 0;
    };
    const fakeClear = () => {};
    const err = await getBraveJson(
      TEST_API_KEY,
      "/res/v1/web/search",
      { q: "hi" },
      { fetch: fn, setTimeout: fakeSet, clearTimeout: fakeClear, env: { BRAVE_TIMEOUT: "5000" } },
    ).then(
      () => null,
      (e) => e,
    );
    assert.ok(err instanceof TimeoutError, "must be TimeoutError");
    assert.strictEqual(err.durationMs, 5000);
  });

  it("maps a timeout during res.json() body read to TimeoutError (#54)", async () => {
    // Abort during the body read must keep TimeoutError classification (#54).
    const abortError = Object.assign(new Error("aborted"), { name: "AbortError" });
    const { fn } = makeRecordingFetch(async () => ({
      ok: true,
      status: 200,
      text: async () => "",
      json: async () => {
        throw abortError;
      },
      headers: { get: () => null },
    }));
    const err = await getBraveJson(
      TEST_API_KEY,
      "/res/v1/web/search",
      { q: "hi" },
      { fetch: fn, env: { BRAVE_TIMEOUT: "7000" } },
    ).then(
      () => null,
      (e) => e,
    );
    assert.ok(
      err instanceof TimeoutError,
      `must be TimeoutError, got ${err && err.constructor.name}: ${err && err.message}`,
    );
    assert.strictEqual(err.durationMs, 7000);
  });

  it("guard (#54): a genuine HTTP 500 status error still maps to ApiError with the real status", async () => {
    const { fn } = makeRecordingFetch(makeErrorFetch(500));
    const err = await getBraveJson(TEST_API_KEY, "/res/v1/x", { q: "hi" }, { fetch: fn }).then(
      () => null,
      (e) => e,
    );
    assert.ok(err instanceof ApiError && err.statusCode === 500);
    assert.ok(!(err instanceof TimeoutError), "a real 500 status must not classify as TimeoutError");
  });

  it("maps 401 to AuthError with the BRAVE_SEARCH_API_KEY help hint", async () => {
    const { fn } = makeRecordingFetch(makeErrorFetch(401));
    const err = await getBraveJson(TEST_API_KEY, "/res/v1/x", { q: "hi" }, { fetch: fn }).then(
      () => null,
      (e) => e,
    );
    assert.ok(err instanceof AuthError, "must be AuthError");
    assert.ok(err.help && /BRAVE_SEARCH_API_KEY/.test(err.help), "help must name the env var");
  });

  it("maps 403 to AuthError", async () => {
    const { fn } = makeRecordingFetch(makeErrorFetch(403));
    const err = await getBraveJson(TEST_API_KEY, "/res/v1/x", { q: "hi" }, { fetch: fn }).then(
      () => null,
      (e) => e,
    );
    assert.ok(err instanceof AuthError);
  });

  it("maps 429 to terminal QuotaError (BRAVE-1)", async () => {
    const { fn } = makeRecordingFetch(makeErrorFetch(429));
    const err = await getBraveJson(TEST_API_KEY, "/res/v1/x", { q: "hi" }, { fetch: fn }).then(
      () => null,
      (e) => e,
    );
    assert.ok(err instanceof QuotaError, "must be QuotaError");
    assert.strictEqual(err.retryable, false, "must be terminal (not retried)");
  });

  it("maps 5xx to ApiError with the real status", async () => {
    const { fn } = makeRecordingFetch(makeErrorFetch(500));
    const err = await getBraveJson(TEST_API_KEY, "/res/v1/x", { q: "hi" }, { fetch: fn }).then(
      () => null,
      (e) => e,
    );
    assert.ok(err instanceof ApiError && err.statusCode === 500);
  });

  it("does NOT leak the raw Brave body into the thrown error message", async () => {
    const bodyText = "leak-marker-DO-NOT-EMBED-this-string-into-errors";
    const { fn } = makeRecordingFetch(makeErrorFetch(500, bodyText));
    const err = await getBraveJson(TEST_API_KEY, "/res/v1/x", { q: "hi" }, { fetch: fn }).then(
      () => null,
      (e) => e,
    );
    assert.ok(err instanceof Error, "must throw");
    assert.ok(
      !err.message.includes(bodyText),
      `error message must not contain raw Brave body: ${err.message}`,
    );
    if (err.help) {
      assert.ok(!err.help.includes(bodyText), "error help must not contain raw Brave body");
    }
  });

  it("maps fetch network failure to NetworkError", async () => {
    const { fn } = makeRecordingFetch(async () => {
      throw new Error("fetch failed: ECONNREFUSED");
    });
    const err = await getBraveJson(TEST_API_KEY, "/res/v1/x", { q: "hi" }, { fetch: fn }).then(
      () => null,
      (e) => e,
    );
    assert.ok(err && err.constructor.name === "NetworkError", "must be NetworkError");
    assert.strictEqual(err.message, "Brave network error");
  });
});

// ---------------------------------------------------------------------------
// Descriptor
// ---------------------------------------------------------------------------

describe("Brave descriptor", () => {
  it("id is brave", () => {
    const descriptor = createBraveDescriptor();
    assert.strictEqual(descriptor.id, "brave");
  });

  it("capabilities() advertises search, diagnostics, and quota (T6)", () => {
    const descriptor = createBraveDescriptor();
    const caps = descriptor.capabilities();
    assert.ok(caps instanceof Set, "must be a Set");
    assert.strictEqual(caps.size, 3, "T6 advertises search + diagnostics + quota");
    assert.ok(caps.has("search"), "must advertise search");
    assert.ok(caps.has("diagnostics"), "must advertise diagnostics (T5)");
    assert.ok(caps.has("quota"), "must advertise quota (T6)");
  });

  it("isConfigured reflects BRAVE_SEARCH_API_KEY presence", () => {
    const descriptor = createBraveDescriptor();
    assert.strictEqual(descriptor.isConfigured({}), false);
    assert.strictEqual(descriptor.isConfigured({ BRAVE_SEARCH_API_KEY: "   " }), false);
    assert.strictEqual(descriptor.isConfigured({ BRAVE_SEARCH_API_KEY: TEST_API_KEY }), true);
  });

  it("create() returns { id: 'brave' } with wired search + diagnostics + quota capabilities", () => {
    const descriptor = createBraveDescriptor();
    const adapter = descriptor.create({ env: {} });
    assert.strictEqual(adapter.id, "brave");
    assert.strictEqual(typeof adapter.search, "object", "search must be wired in T2");
    assert.ok(adapter.search !== null, "search must not be null");
    assert.strictEqual(typeof adapter.diagnostics, "object", "diagnostics must be wired in T5");
    assert.ok(adapter.diagnostics !== null, "diagnostics must not be null");
    assert.strictEqual(typeof adapter.quota, "object", "quota must be wired in T6");
    assert.ok(adapter.quota !== null, "quota must not be null");
    // Other capability slots remain undefined (later tickets).
    for (const slot of ["reader", "crawl", "map", "research", "vision", "repository"]) {
      assert.strictEqual(adapter[slot], undefined, `${slot} slot must be undefined`);
    }
  });

  it("create() constructs no transport (injected spy fetch is never called)", () => {
    let calls = 0;
    const descriptor = createBraveDescriptor({
      transport: {
        fetch: async () => {
          calls += 1;
          throw new Error("transport.fetch must not run during create()");
        },
      },
    });
    descriptor.create({ env: {} });
    assert.strictEqual(calls, 0, "transport.fetch must not be invoked during descriptor.create()");
  });
});

// ---------------------------------------------------------------------------
// Search Capability (T2)
// ---------------------------------------------------------------------------

/**
 * Build an adapter whose transport records every fetch URL/init and
 * serves `fetchImpl`. The adapter is bound to an env carrying the test
 * API key so `invoke`/`cacheIdentity` can resolve credentials.
 */
function makeSearchAdapter(fetchImpl) {
  const { fn, calls } = makeRecordingFetch(fetchImpl);
  const descriptor = createBraveDescriptor({ transport: { fetch: fn }, onRateLimitHarvest: () => {} });
  const adapter = descriptor.create({ env: { BRAVE_SEARCH_API_KEY: TEST_API_KEY } });
  return { adapter, calls };
}

function emptyWebResponse() {
  return makeResponse({ json: { web: { results: [] } } });
}

describe("Brave Search Capability", () => {
  it("web invoke normalizes web.results[] into SearchSource[] (source + date)", async () => {
    const raw = {
      web: {
        results: [
          {
            title: "Example One",
            url: "https://example.test/one",
            description: "Summary one.",
            meta_url: { netloc: "example.test" },
            page_age: "2025-01-02T00:00:00Z",
          },
          {
            title: "Example Two",
            url: "https://example.test/two",
            description: "Summary two.",
          },
        ],
      },
    };
    const { adapter, calls } = makeSearchAdapter(async () => makeResponse({ json: raw }));
    const out = await adapter.search.invoke({ query: "hello" });
    assert.strictEqual(calls.length, 1);
    assert.ok(
      calls[0].url.startsWith("https://api.search.brave.com/res/v1/web/search?"),
      `web endpoint: ${calls[0].url}`,
    );
    assert.deepStrictEqual(
      [...out],
      [
        {
          title: "Example One",
          url: "https://example.test/one",
          summary: "Summary one.",
          source: "example.test",
          date: "2025-01-02T00:00:00Z",
        },
        { title: "Example Two", url: "https://example.test/two", summary: "Summary two." },
      ],
    );
  });

  it("news result date falls back to `age` when `page_age` is absent", async () => {
    const raw = {
      results: [
        {
          title: "News One",
          url: "https://news.test/one",
          description: "News summary.",
          meta_url: { netloc: "news.test" },
          age: "3 hours ago",
        },
      ],
    };
    const { adapter, calls } = makeSearchAdapter(async () => makeResponse({ json: raw }));
    const out = await adapter.search.invoke({ query: "hello", controls: { topic: "news" } });
    assert.ok(
      calls[0].url.startsWith("https://api.search.brave.com/res/v1/news/search?"),
      `news endpoint: ${calls[0].url}`,
    );
    assert.deepStrictEqual(
      [...out],
      [
        {
          title: "News One",
          url: "https://news.test/one",
          summary: "News summary.",
          source: "news.test",
          date: "3 hours ago",
        },
      ],
    );
  });

  it("maps recency oneWeek to freshness=pw", async () => {
    const { adapter, calls } = makeSearchAdapter(emptyWebResponse);
    await adapter.search.invoke({ query: "q", controls: { recency: "oneWeek" } });
    assert.ok(/freshness=pw/.test(calls[0].url), calls[0].url);
  });

  it("maps location us to country=US", async () => {
    const { adapter, calls } = makeSearchAdapter(emptyWebResponse);
    await adapter.search.invoke({ query: "q", controls: { location: "us" } });
    assert.ok(/country=US/.test(calls[0].url), calls[0].url);
  });

  it("maps location cn to country=CN", async () => {
    const { adapter, calls } = makeSearchAdapter(emptyWebResponse);
    await adapter.search.invoke({ query: "q", controls: { location: "cn" } });
    assert.ok(/country=CN/.test(calls[0].url), calls[0].url);
  });

  it("appends site:<domain> to the query for --domain", async () => {
    const { adapter, calls } = makeSearchAdapter(emptyWebResponse);
    await adapter.search.invoke({ query: "rust async", controls: { domain: "example.com" } });
    assert.ok(calls[0].url.includes(encodeURIComponent("site:example.com")), calls[0].url);
  });

  it("appends the finance keyword for --topic finance and stays on the web endpoint", async () => {
    const { adapter, calls } = makeSearchAdapter(emptyWebResponse);
    await adapter.search.invoke({ query: "tesla", controls: { topic: "finance" } });
    assert.ok(calls[0].url.includes(encodeURIComponent("tesla financial")), calls[0].url);
    assert.ok(calls[0].url.includes("/res/v1/web/search"), calls[0].url);
  });

  // -------------------------------------------------------------------------
  // T4: --content-size high → LLM Context (grounding.generic[])
  // -------------------------------------------------------------------------

  function llmContextResponse(entries) {
    return async () => makeResponse({ json: { grounding: { generic: entries } } });
  }

  it("contentSize:high routes to /res/v1/llm/context and joins snippets with blank line", async () => {
    const raw = {
      grounding: {
        generic: [
          {
            title: "Passage One",
            url: "https://ctx.test/one",
            snippets: ["First passage.", "Second passage for the same source."],
          },
          {
            title: "Passage Two",
            url: "https://ctx.test/two",
            snippets: ["Solo passage."],
          },
        ],
      },
    };
    const { adapter, calls } = makeSearchAdapter(async () => makeResponse({ json: raw }));
    const out = await adapter.search.invoke({
      query: "deep learning",
      controls: { contentSize: "high" },
    });
    assert.strictEqual(calls.length, 1);
    assert.ok(
      calls[0].url.startsWith("https://api.search.brave.com/res/v1/llm/context?"),
      `llm context endpoint: ${calls[0].url}`,
    );
    assert.deepStrictEqual(
      [...out],
      [
        {
          title: "Passage One",
          url: "https://ctx.test/one",
          summary: "First passage.\n\nSecond passage for the same source.",
        },
        { title: "Passage Two", url: "https://ctx.test/two", summary: "Solo passage." },
      ],
    );
    // LLM Context entries carry no source/date — none synthesized.
    assert.strictEqual(out[0].source, undefined);
    assert.strictEqual(out[0].date, undefined);
  });

  it("high --topic news routes to LLM Context with NO 'latest news' keyword (topic overridden)", async () => {
    const { adapter, calls } = makeSearchAdapter(llmContextResponse([]));
    await adapter.search.invoke({
      query: "tesla",
      controls: { contentSize: "high", topic: "news" },
    });
    assert.ok(
      calls[0].url.startsWith("https://api.search.brave.com/res/v1/llm/context?"),
      `must route to LLM Context, not news: ${calls[0].url}`,
    );
    // The q= must be the plain query — no ` latest news` appended.
    assert.ok(calls[0].url.includes(encodeURIComponent("tesla")), `clean q: ${calls[0].url}`);
    assert.ok(!calls[0].url.includes("news"), `no news keyword on high path: ${calls[0].url}`);
  });

  it("high --topic finance routes to LLM Context with NO 'financial' keyword (topic suppressed)", async () => {
    const { adapter, calls } = makeSearchAdapter(llmContextResponse([]));
    await adapter.search.invoke({
      query: "tesla",
      controls: { contentSize: "high", topic: "finance" },
    });
    assert.ok(
      calls[0].url.startsWith("https://api.search.brave.com/res/v1/llm/context?"),
      `must route to LLM Context, not web: ${calls[0].url}`,
    );
    // The critical M4 correctness rule: no ` financial` appended on high path.
    assert.ok(calls[0].url.includes(encodeURIComponent("tesla")), `clean q: ${calls[0].url}`);
    assert.ok(
      !calls[0].url.includes("financial"),
      `no finance keyword on high path: ${calls[0].url}`,
    );
  });

  it("high --domain example.com applies site: filter but still suppresses the topic keyword", async () => {
    const { adapter, calls } = makeSearchAdapter(llmContextResponse([]));
    await adapter.search.invoke({
      query: "rust async",
      controls: { contentSize: "high", domain: "example.com", topic: "finance" },
    });
    assert.ok(
      calls[0].url.startsWith("https://api.search.brave.com/res/v1/llm/context?"),
      calls[0].url,
    );
    assert.ok(
      calls[0].url.includes(encodeURIComponent("site:example.com")),
      `domain still applied on high path: ${calls[0].url}`,
    );
    assert.ok(
      !calls[0].url.includes("financial"),
      `no finance keyword on high path even with --domain: ${calls[0].url}`,
    );
  });

  it("high forwards country/freshness to LLM Context (no silent filter drop)", async () => {
    const { adapter, calls } = makeSearchAdapter(llmContextResponse([]));
    await adapter.search.invoke({
      query: "q",
      controls: { contentSize: "high", recency: "oneWeek", location: "us" },
    });
    assert.ok(calls[0].url.includes("/res/v1/llm/context?"), calls[0].url);
    // recency/location map to freshness/country and ARE forwarded (the
    // high path no longer silently drops them); count never reaches the adapter.
    assert.ok(/country=US/.test(calls[0].url), `country forwarded on high path: ${calls[0].url}`);
    assert.ok(
      /freshness=pw/.test(calls[0].url),
      `freshness forwarded on high path: ${calls[0].url}`,
    );
    assert.ok(!/count=/.test(calls[0].url), `no count on high path: ${calls[0].url}`);
  });

  it("contentSize:medium is a no-op depth and stays on the web endpoint", async () => {
    const { adapter, calls } = makeSearchAdapter(emptyWebResponse);
    await adapter.search.invoke({ query: "q", controls: { contentSize: "medium" } });
    assert.ok(
      calls[0].url.startsWith("https://api.search.brave.com/res/v1/web/search?"),
      `medium must NOT route to LLM Context: ${calls[0].url}`,
    );
  });

  it("contentSize high vs medium vs absent produce different cache identities", () => {
    const { adapter } = makeSearchAdapter(emptyWebResponse);
    const high = adapter.search.cacheIdentity({ query: "q", controls: { contentSize: "high" } });
    const medium = adapter.search.cacheIdentity({
      query: "q",
      controls: { contentSize: "medium" },
    });
    const absent = adapter.search.cacheIdentity({ query: "q" });
    assert.notDeepStrictEqual(high.request, medium.request, "high ≠ medium");
    assert.notDeepStrictEqual(high.request, absent.request, "high ≠ absent");
    assert.notDeepStrictEqual(medium.request, absent.request, "medium ≠ absent");
  });

  it("throws ApiError 500 on a malformed LLM Context response (generic not array)", async () => {
    const { adapter } = makeSearchAdapter(async () =>
      makeResponse({ json: { grounding: { generic: "not-an-array" } } }),
    );
    let thrown;
    try {
      await adapter.search.invoke({ query: "q", controls: { contentSize: "high" } });
    } catch (err) {
      thrown = err;
    }
    assert.ok(thrown instanceof ApiError && thrown.statusCode === 500);
  });

  it("throws ApiError 500 when an LLM Context entry is missing snippets", async () => {
    const raw = { grounding: { generic: [{ title: "t", url: "https://x.test" }] } };
    const { adapter } = makeSearchAdapter(async () => makeResponse({ json: raw }));
    let thrown;
    try {
      await adapter.search.invoke({ query: "q", controls: { contentSize: "high" } });
    } catch (err) {
      thrown = err;
    }
    assert.ok(thrown instanceof ApiError && thrown.statusCode === 500);
  });

  it("video invoke routes to /res/v1/videos/search and normalizes top-level results[] (extras dropped)", async () => {
    // Video-shaped fixture carries Brave-only fields (duration/views/
    // creator/thumbnail) which the shared entry parser must DROP.
    const raw = {
      results: [
        {
          title: "Cat Video",
          url: "https://video.test/cat",
          description: "A cat plays piano.",
          meta_url: { netloc: "video.test" },
          page_age: "2025-03-04T05:06:07Z",
          duration: "PT4M13S",
          views: 12345,
          creator: "pianocat",
          thumbnail: "https://img.test/cat.jpg",
        },
        {
          title: "Dog Clip",
          url: "https://video.test/dog",
          description: "A dog runs.",
          age: "2 days ago",
          thumbnail: "https://img.test/dog.jpg",
        },
      ],
    };
    const { adapter, calls } = makeSearchAdapter(async () => makeResponse({ json: raw }));
    const out = await adapter.search.invoke({ query: "cats", controls: { type: "video" } });
    assert.strictEqual(calls.length, 1);
    assert.ok(
      calls[0].url.startsWith("https://api.search.brave.com/res/v1/videos/search?"),
      `video endpoint: ${calls[0].url}`,
    );
    assert.deepStrictEqual(
      [...out],
      [
        {
          title: "Cat Video",
          url: "https://video.test/cat",
          summary: "A cat plays piano.",
          source: "video.test",
          date: "2025-03-04T05:06:07Z",
        },
        {
          title: "Dog Clip",
          url: "https://video.test/dog",
          summary: "A dog runs.",
          date: "2 days ago",
        },
      ],
    );
  });

  it("video normalizer reads top-level results[] (NOT web.results[]) and throws 500 on malformed", async () => {
    // A web-shaped body ({ web: { results: [] } }) must NOT be valid
    // for the video normalizer — it expects top-level results[].
    const { adapter } = makeSearchAdapter(async () =>
      makeResponse({ json: { web: { results: [] } } }),
    );
    let thrown;
    try {
      await adapter.search.invoke({ query: "q", controls: { type: "video" } });
    } catch (err) {
      thrown = err;
    }
    assert.ok(thrown instanceof ApiError && thrown.statusCode === 500);
  });

  it("rejects type:video + contentSize before any fetch (type×contentSize combination guard)", async () => {
    let fetchCalls = 0;
    const { adapter } = makeSearchAdapter(async () => {
      fetchCalls += 1;
      return emptyWebResponse();
    });
    let thrown;
    try {
      await adapter.search.invoke({ query: "q", controls: { type: "video", contentSize: "high" } });
    } catch (err) {
      thrown = err;
    }
    assert.ok(thrown instanceof UnsupportedOptionError, "must be UnsupportedOptionError");
    assert.ok(/brave/i.test(thrown.message) && /contentSize/.test(thrown.message), thrown.message);
    assert.strictEqual(fetchCalls, 0, "fetch must not be called for an unsupported control");
  });

  it("rejects type:video + topic before any fetch (type×topic combination guard, mirrors the CLI parse gate)", async () => {
    let fetchCalls = 0;
    const { adapter } = makeSearchAdapter(async () => {
      fetchCalls += 1;
      return emptyWebResponse();
    });
    let thrown;
    try {
      await adapter.search.invoke({ query: "q", controls: { type: "video", topic: "news" } });
    } catch (err) {
      thrown = err;
    }
    assert.ok(thrown instanceof UnsupportedOptionError, "must be UnsupportedOptionError");
    assert.ok(/brave/i.test(thrown.message) && /topic/.test(thrown.message), thrown.message);
    assert.strictEqual(fetchCalls, 0, "fetch must not be called for an unsupported control");
  });

  it("type:video takes precedence over web (no topic) and does not append the finance keyword", async () => {
    const { adapter, calls } = makeSearchAdapter(async () =>
      makeResponse({ json: { results: [] } }),
    );
    await adapter.search.invoke({ query: "cats", controls: { type: "video" } });
    // Routed to the video endpoint, not web.
    assert.ok(
      calls[0].url.startsWith("https://api.search.brave.com/res/v1/videos/search?"),
      calls[0].url,
    );
    // Video has no topic axis; the plain query is sent as q= (no
    // "financial" keyword appended by applyQueryMutators).
    assert.ok(
      calls[0].url.includes(encodeURIComponent("cats")),
      `q must be the plain query: ${calls[0].url}`,
    );
    assert.ok(!calls[0].url.includes("financial"), `no finance keyword: ${calls[0].url}`);
  });

  it("cache identity partitions by type (video vs web for the same query)", () => {
    const { adapter } = makeSearchAdapter(emptyWebResponse);
    const video = adapter.search.cacheIdentity({ query: "cats", controls: { type: "video" } });
    const web = adapter.search.cacheIdentity({ query: "cats" });
    assert.strictEqual(video.provider, "brave");
    assert.deepStrictEqual(video.request.controls, { type: "video" });
    assert.strictEqual(web.request.controls, undefined);
    assert.notDeepStrictEqual(video.request, web.request);
  });

  it("rejects an empty/whitespace query with ValidationError before any fetch", async () => {
    let fetchCalls = 0;
    const { adapter } = makeSearchAdapter(async () => {
      fetchCalls += 1;
      return emptyWebResponse();
    });
    for (const query of ["", "   ", "\t\n"]) {
      let thrown;
      try {
        await adapter.search.invoke({ query });
      } catch (err) {
        thrown = err;
      }
      assert.ok(thrown, "must throw for an empty query");
      assert.strictEqual(thrown.constructor.name, "ValidationError");
    }
    assert.strictEqual(fetchCalls, 0, "no fetch for an invalid query");
  });

  it("invoke throws ConfigurationError (exit 3) when the key is missing", async () => {
    const { fn } = makeRecordingFetch(emptyWebResponse);
    const descriptor = createBraveDescriptor({ transport: { fetch: fn } });
    const adapter = descriptor.create({ env: {} });
    let thrown;
    try {
      await adapter.search.invoke({ query: "q" });
    } catch (err) {
      thrown = err;
    }
    assert.ok(thrown instanceof ConfigurationError, "must be ConfigurationError");
    assert.strictEqual(thrown.exitCode, 3);
  });

  it("throws ApiError 500 on a malformed web response (missing results)", async () => {
    const { adapter } = makeSearchAdapter(async () => makeResponse({ json: { web: {} } }));
    let thrown;
    try {
      await adapter.search.invoke({ query: "q" });
    } catch (err) {
      thrown = err;
    }
    assert.ok(thrown instanceof ApiError && thrown.statusCode === 500);
  });

  it("throws ApiError 500 when a result entry is missing description", async () => {
    const raw = { web: { results: [{ title: "t", url: "https://x.test" }] } };
    const { adapter } = makeSearchAdapter(async () => makeResponse({ json: raw }));
    let thrown;
    try {
      await adapter.search.invoke({ query: "q" });
    } catch (err) {
      thrown = err;
    }
    assert.ok(thrown instanceof ApiError && thrown.statusCode === 500);
  });

  it("does NOT leak the raw Brave body into the adapter error message", async () => {
    const bodyText = "leak-marker-DO-NOT-EMBED-into-adapter-errors";
    const { adapter } = makeSearchAdapter(makeErrorFetch(500, bodyText));
    let thrown;
    try {
      await adapter.search.invoke({ query: "q" });
    } catch (err) {
      thrown = err;
    }
    assert.ok(thrown instanceof Error, "must throw");
    assert.ok(
      !thrown.message.includes(bodyText),
      `error message must not contain raw Brave body: ${thrown.message}`,
    );
    if (thrown.help) {
      assert.ok(!thrown.help.includes(bodyText), "error help must not contain raw Brave body");
    }
  });

  it("cacheIdentity echoes the full controls and partitions by credential", () => {
    const { adapter } = makeSearchAdapter(emptyWebResponse);
    const a = adapter.search.cacheIdentity({ query: "q", controls: { recency: "oneWeek" } });
    assert.strictEqual(a.provider, "brave");
    assert.strictEqual(a.capability, "search");
    assert.strictEqual(a.request.query, "q");
    assert.deepStrictEqual(a.request.controls, { recency: "oneWeek" });
    assert.ok(!("legacyCandidates" in a), "no legacyCandidates");

    // Different controls → different request payload.
    const b = adapter.search.cacheIdentity({ query: "q", controls: { recency: "oneDay" } });
    assert.notDeepStrictEqual(a.request.controls, b.request.controls);
  });
});

// ---------------------------------------------------------------------------
// PB-T1: Passive harvest — onResponseHeaders callback on fetchBraveSearch
// ---------------------------------------------------------------------------

describe("Brave passive harvest (PB-T1 — fetchBraveSearch onResponseHeaders)", () => {
  // A web-search response that also carries the four X-RateLimit-* headers.
  function webResponseWithRateHeaders(headers = {}) {
    return () =>
      makeResponse({
        json: { web: { results: [] } },
        headers,
      });
  }

  const RATE_HEADERS = {
    "X-RateLimit-Limit": "1, 15000",
    "X-RateLimit-Policy": "1;w=1, 15000;w=2592000",
    "X-RateLimit-Remaining": "1, 14500",
    "X-RateLimit-Reset": "1, 1296000",
  };

  it("fetchBraveSearch invokes onRateLimitHeaders with the four X-RateLimit-* values on 2xx", async () => {
    let captured = null;
    const { fn } = makeRecordingFetch(webResponseWithRateHeaders(RATE_HEADERS));
    // Import fetchBraveSearch from dist (not re-imported at top level to
    // keep the existing test structure clean).
    const { fetchBraveSearch } = await import("../dist/providers/brave/client.js");
    await fetchBraveSearch(TEST_API_KEY, "hello", undefined, { fetch: fn }, async (headers) => {
      captured = headers;
    });
    assert.deepStrictEqual(captured, {
      limit: "1, 15000",
      policy: "1;w=1, 15000;w=2592000",
      remaining: "1, 14500",
      reset: "1, 1296000",
    });
  });

  it("callback is NOT invoked on a non-2xx response (error path drains + throws first)", async () => {
    let invoked = false;
    const { fn } = makeRecordingFetch(makeErrorFetch(401));
    const { fetchBraveSearch } = await import("../dist/providers/brave/client.js");
    let thrown;
    try {
      await fetchBraveSearch(TEST_API_KEY, "hi", undefined, { fetch: fn }, async () => {
        invoked = true;
      });
    } catch (err) {
      thrown = err;
    }
    assert.ok(thrown instanceof AuthError, "non-2xx throws AuthError");
    assert.ok(!invoked, "callback must NOT fire on non-2xx");
  });

  it("callback error is swallowed — search success is NOT converted to a failure", async () => {
    const { fn, calls } = makeRecordingFetch(webResponseWithRateHeaders(RATE_HEADERS));
    const { fetchBraveSearch } = await import("../dist/providers/brave/client.js");
    // The callback throws; the search must still succeed.
    const result = await fetchBraveSearch(
      TEST_API_KEY,
      "hi",
      undefined,
      { fetch: fn },
      async () => {
        throw new Error("harvest write blew up");
      },
    );
    // The search result is returned unchanged — the callback error
    // was caught and swallowed by the transport.
    assert.deepStrictEqual(result, { web: { results: [] } });
    assert.strictEqual(calls.length, 1, "fetch was called exactly once");
  });

  it("callback is awaited (the store write completes before fetchBraveSearch resolves)", async () => {
    let resolved = false;
    const { fn } = makeRecordingFetch(webResponseWithRateHeaders(RATE_HEADERS));
    const { fetchBraveSearch } = await import("../dist/providers/brave/client.js");
    await fetchBraveSearch(TEST_API_KEY, "hi", undefined, { fetch: fn }, async () => {
      await new Promise((r) => setTimeout(r, 10));
      resolved = true;
    });
    assert.ok(resolved, "callback completed before fetchBraveSearch resolved");
  });

  it("omitting the callback is a no-op (backward-compatible default)", async () => {
    const { fn } = makeRecordingFetch(webResponseWithRateHeaders(RATE_HEADERS));
    const { fetchBraveSearch } = await import("../dist/providers/brave/client.js");
    const result = await fetchBraveSearch(TEST_API_KEY, "hi", undefined, { fetch: fn });
    assert.deepStrictEqual(result, { web: { results: [] } });
  });

  it("news/video/llm-context endpoints do NOT invoke the harvest callback", async () => {
    let invoked = false;
    const harvest = async () => {
      invoked = true;
    };
    const { fn: newsFn } = makeRecordingFetch(webResponseWithRateHeaders(RATE_HEADERS));
    const { fn: videoFn } = makeRecordingFetch(webResponseWithRateHeaders(RATE_HEADERS));
    const { fn: llmFn } = makeRecordingFetch(webResponseWithRateHeaders(RATE_HEADERS));
    const { fetchBraveNewsSearch, fetchBraveVideoSearch, fetchBraveLlmContext } =
      await import("../dist/providers/brave/client.js");
    // These sibling wrappers do NOT accept the callback parameter.
    await fetchBraveNewsSearch(TEST_API_KEY, "hi", undefined, { fetch: newsFn });
    await fetchBraveVideoSearch(TEST_API_KEY, "hi", undefined, { fetch: videoFn });
    await fetchBraveLlmContext(TEST_API_KEY, "hi", undefined, { fetch: llmFn });
    assert.ok(!invoked, "sibling endpoints must not invoke the harvest callback");
  });
});

// ---------------------------------------------------------------------------
// PB-T1: Default harvest — createBraveDescriptor wires the store write
// ---------------------------------------------------------------------------

describe("Brave default harvest (PB-T1 — createBraveDescriptor default)", () => {
  it("the default harvest normalizes headers and writes a snapshot to state.json", async (t) => {
    await withTempDir(t, async (dir) => {
      // Point SCOUTLINE_CONFIG_DIR at the temp dir so the default
      // harvest's writeQuotaSnapshot resolves state.json under it.
      const prevConfigDir = process.env.SCOUTLINE_CONFIG_DIR;
      process.env.SCOUTLINE_CONFIG_DIR = dir;
      try {
        const { fn } = makeRecordingFetch(async () =>
          makeResponse({
            json: { web: { results: [] } },
            headers: {
              "X-RateLimit-Limit": "1, 15000",
              "X-RateLimit-Policy": "1;w=1, 15000;w=2592000",
              "X-RateLimit-Remaining": "1, 14500",
              "X-RateLimit-Reset": "1, 1296000",
            },
          }),
        );
        // No explicit onRateLimitHarvest — the production default runs.
        const descriptor = createBraveDescriptor({ transport: { fetch: fn } });
        const adapter = descriptor.create({ env: { BRAVE_SEARCH_API_KEY: TEST_API_KEY, SCOUTLINE_CONFIG_DIR: dir } });

        await adapter.search.invoke({ query: "hello" });

        // The default harvest wrote a snapshot to state.json.
        const { createDefaultQuotaStore } = await import("../dist/lib/quota-store.js");
        const store = createDefaultQuotaStore({ filePath: path.join(dir, "state.json") });
        const state = await store.read();
        assert.ok(state.quota.brave, "brave snapshot was written by the default harvest");
        const { createHash } = await import("node:crypto");
        assert.equal(state.quota.brave.credentialFingerprint, createHash("sha256").update(TEST_API_KEY).digest("hex"));
        assert.ok(
          state.quota.brave.categories.length > 0,
          "at least one category normalized from the headers",
        );
        assert.strictEqual(state.quota.brave.categories[0].unit, "requests");
        assert.ok(
          typeof state.quota.brave.observedAt === "number" && state.quota.brave.observedAt > 0,
          "observedAt is a positive epoch ms",
        );
      } finally {
        if (prevConfigDir === undefined) delete process.env.SCOUTLINE_CONFIG_DIR;
        else process.env.SCOUTLINE_CONFIG_DIR = prevConfigDir;
      }
    });
  });

  it("a harvest callback error does NOT convert a successful search into a failure", async () => {
    const { fn } = makeRecordingFetch(async () =>
      makeResponse({
        json: { web: { results: [] } },
        headers: {
          "X-RateLimit-Limit": "1, 15000",
          "X-RateLimit-Policy": "1;w=1, 15000;w=2592000",
          "X-RateLimit-Remaining": "1, 14500",
          "X-RateLimit-Reset": "1, 1296000",
        },
      }),
    );
    const descriptor = createBraveDescriptor({
      transport: { fetch: fn },
      onRateLimitHarvest: async () => {
        throw new Error("store write exploded");
      },
    });
    const adapter = descriptor.create({ env: { BRAVE_SEARCH_API_KEY: TEST_API_KEY } });
    // The search must succeed despite the harvest error.
    const results = await adapter.search.invoke({ query: "hello" });
    assert.deepStrictEqual([...results], []);
  });

  it("the default harvest tolerates incomplete headers", async (t) => {
    await withTempDir(t, async (dir) => {
      const { fn, calls } = makeRecordingFetch(async () =>
        makeResponse({
          json: { web: { results: [] } },
          headers: { "X-RateLimit-Limit": "15000" },
        }),
      );
      const descriptor = createBraveDescriptor({ transport: { fetch: fn } });
      const adapter = descriptor.create({ env: { BRAVE_SEARCH_API_KEY: TEST_API_KEY, SCOUTLINE_CONFIG_DIR: dir } });
      await adapter.search.invoke({ query: "hello" });
      assert.strictEqual(calls.length, 1);
      const { stat } = await import("node:fs/promises");
      await assert.rejects(stat(path.join(dir, "state.json")), { code: "ENOENT" });
    });
  });
});

// ---------------------------------------------------------------------------
// Diagnostics Capability (T5)
// ---------------------------------------------------------------------------

describe("Brave Diagnostics Capability", () => {
  it("invoke({probe:true}) resolves and issues exactly one /res/v1/web/search with q=scoutline-doctor-probe", async () => {
    const { adapter, calls } = makeSearchAdapter(emptyWebResponse);
    await adapter.diagnostics.invoke({ probe: true });
    assert.strictEqual(calls.length, 1, "probe must issue exactly one fetch");
    assert.ok(
      calls[0].url.startsWith("https://api.search.brave.com/res/v1/web/search?"),
      `web endpoint: ${calls[0].url}`,
    );
    assert.ok(
      calls[0].url.includes(encodeURIComponent("scoutline-doctor-probe")),
      `stub query: ${calls[0].url}`,
    );
  });

  it("invoke({probe:false}) resolves without any fetch call", async () => {
    let fetchCalls = 0;
    const { adapter } = makeSearchAdapter(async () => {
      fetchCalls += 1;
      return emptyWebResponse();
    });
    await adapter.diagnostics.invoke({ probe: false });
    assert.strictEqual(fetchCalls, 0, "probe:false must not touch the network");
  });

  it("invoke({probe:true}) with a 401 throws sanitized AuthError (no raw body leak)", async () => {
    const bodyText = "leak-marker-DO-NOT-EMBED-in-diagnostics-auth";
    const { adapter } = makeSearchAdapter(makeErrorFetch(401, bodyText));
    let thrown;
    try {
      await adapter.diagnostics.invoke({ probe: true });
    } catch (err) {
      thrown = err;
    }
    assert.ok(thrown instanceof AuthError, "must be AuthError");
    assert.ok(
      !thrown.message.includes(bodyText),
      `error message must not contain raw Brave body: ${thrown.message}`,
    );
    if (thrown.help) {
      assert.ok(!thrown.help.includes(bodyText), "help must not contain raw Brave body");
    }
  });

  it("invoke({probe:true}) with a 500 throws ApiError with no raw body in the message", async () => {
    const bodyText = "leak-marker-DO-NOT-EMBED-in-diagnostics-500";
    const { adapter } = makeSearchAdapter(makeErrorFetch(500, bodyText));
    let thrown;
    try {
      await adapter.diagnostics.invoke({ probe: true });
    } catch (err) {
      thrown = err;
    }
    assert.ok(thrown instanceof ApiError, "must be ApiError");
    assert.ok(
      !thrown.message.includes(bodyText),
      `error message must not contain raw Brave body: ${thrown.message}`,
    );
    if (thrown.help) {
      assert.ok(!thrown.help.includes(bodyText), "help must not contain raw Brave body");
    }
  });

  it("missing key throws ConfigurationError (exit 3) BEFORE any fetch", async () => {
    let fetchCalls = 0;
    const { fn } = makeRecordingFetch(async () => {
      fetchCalls += 1;
      return emptyWebResponse();
    });
    const descriptor = createBraveDescriptor({ transport: { fetch: fn } });
    const adapter = descriptor.create({ env: {} });
    let thrown;
    try {
      await adapter.diagnostics.invoke({ probe: true });
    } catch (err) {
      thrown = err;
    }
    assert.ok(thrown instanceof ConfigurationError, "must be ConfigurationError");
    assert.strictEqual(thrown.exitCode, 3);
    assert.strictEqual(fetchCalls, 0, "fetch must not be called when the key is missing");
  });
});

// ---------------------------------------------------------------------------
// Quota Capability (T6)
// ---------------------------------------------------------------------------

/**
 * A factory returning a 2xx response carrying the four Brave
 * `X-RateLimit-*` headers. The probe only reads headers (the body is
 * drained), so the JSON is a throwaway web-shaped stub. Returns an
 * async function (not a response object) so it can be passed straight
 * to `makeSearchAdapter`, matching `makeErrorFetch`/`emptyWebResponse`.
 */
function makeRateLimitResponse(headers) {
  return async () => makeResponse({ json: { web: { results: [] } }, headers });
}

describe("Brave Quota Capability", () => {
  it("invoke() returns one monthly category (per-second dropped) with the spend caveat", async () => {
    const { adapter, calls } = makeSearchAdapter(
      makeRateLimitResponse({
        "X-RateLimit-Policy": "1;w=1, 15000;w=2592000",
        "X-RateLimit-Limit": "1, 15000",
        "X-RateLimit-Remaining": "0, 14523",
        "X-RateLimit-Reset": "1, 1419704",
      }),
    );
    const result = await adapter.quota.invoke();

    // Exactly one probe request to /res/v1/web/search with q=scoutline-quota-probe.
    assert.strictEqual(calls.length, 1, "probe must issue exactly one fetch");
    assert.ok(
      calls[0].url.startsWith("https://api.search.brave.com/res/v1/web/search?"),
      `web endpoint: ${calls[0].url}`,
    );
    assert.ok(
      calls[0].url.includes(encodeURIComponent("scoutline-quota-probe")),
      `stub probe query: ${calls[0].url}`,
    );

    // Shape: provider, status, a single "monthly" category, warnings.
    assert.strictEqual(result.provider, "brave");
    assert.strictEqual(result.status, "ok");
    assert.strictEqual(result.categories.length, 1, "per-second window is dropped");
    const category = result.categories[0];
    assert.strictEqual(category.name, "monthly");
    assert.strictEqual(category.unit, "requests");
    const current = category.current;
    assert.strictEqual(current.used, 477, "used = limit - remaining");
    assert.strictEqual(current.limit, 15000);
    assert.strictEqual(current.remaining, 14523);
    assert.strictEqual(current.remainingPercent, 96.8, "remainingPercent clamped + rounded");
    assert.strictEqual(current.durationSeconds, 2592000, "largest window duration");
    assert.ok(typeof current.resetsAt === "string" && current.resetsAt.length > 0, "resetsAt ISO");

    // The spend caveat is attached via the generic warnings channel.
    assert.ok(Array.isArray(result.warnings), "warnings must be an array");
    assert.ok(result.warnings.includes(BRAVE_QUOTA_CAVEAT), "caveat must be present");
  });

  it("selects the LARGEST window even when it is not the last policy entry", async () => {
    const { adapter } = makeSearchAdapter(
      makeRateLimitResponse({
        // Monthly window declared FIRST; per-second second.
        "X-RateLimit-Policy": "15000;w=2592000, 1;w=1",
        "X-RateLimit-Limit": "15000, 1",
        "X-RateLimit-Remaining": "14523, 0",
        "X-RateLimit-Reset": "1419704, 1",
      }),
    );
    const result = await adapter.quota.invoke();
    assert.strictEqual(result.categories.length, 1);
    const current = result.categories[0].current;
    assert.strictEqual(current.limit, 15000, "selected the monthly window");
    assert.strictEqual(current.used, 477);
    assert.strictEqual(current.durationSeconds, 2592000);
  });

  it("throws QUOTA_ERROR when X-RateLimit-Policy is missing", async () => {
    const { adapter } = makeSearchAdapter(
      makeRateLimitResponse({
        "X-RateLimit-Policy": null,
        "X-RateLimit-Limit": "1, 15000",
        "X-RateLimit-Remaining": "0, 14523",
        "X-RateLimit-Reset": "1, 1419704",
      }),
    );
    let thrown;
    try {
      await adapter.quota.invoke();
    } catch (err) {
      thrown = err;
    }
    assert.ok(thrown instanceof ScoutlineError, "must be a ScoutlineError");
    assert.strictEqual(thrown.code, "QUOTA_ERROR");
  });

  it("throws QUOTA_ERROR when X-RateLimit-Policy is malformed", async () => {
    const { adapter } = makeSearchAdapter(
      makeRateLimitResponse({
        "X-RateLimit-Policy": "not-a-valid-policy",
        "X-RateLimit-Limit": "1, 15000",
        "X-RateLimit-Remaining": "0, 14523",
        "X-RateLimit-Reset": "1, 1419704",
      }),
    );
    let thrown;
    try {
      await adapter.quota.invoke();
    } catch (err) {
      thrown = err;
    }
    assert.ok(thrown instanceof ScoutlineError);
    assert.strictEqual(thrown.code, "QUOTA_ERROR");
  });

  it("throws QUOTA_ERROR (never crashes) when arrays do not align for the largest window", async () => {
    const { adapter } = makeSearchAdapter(
      makeRateLimitResponse({
        // Two policy windows, but Limit has only the per-second entry —
        // the monthly (index 1) limit is indeterminate.
        "X-RateLimit-Policy": "1;w=1, 15000;w=2592000",
        "X-RateLimit-Limit": "1",
        "X-RateLimit-Remaining": "0, 14523",
        "X-RateLimit-Reset": "1, 1419704",
      }),
    );
    let thrown;
    try {
      await adapter.quota.invoke();
    } catch (err) {
      thrown = err;
    }
    assert.ok(thrown instanceof ScoutlineError, "must not crash");
    assert.strictEqual(thrown.code, "QUOTA_ERROR");
  });

  it("maps a 401 probe to AuthError with no raw body leak", async () => {
    const bodyText = "leak-marker-DO-NOT-EMBED-in-quota-auth";
    const { adapter } = makeSearchAdapter(makeErrorFetch(401, bodyText));
    let thrown;
    try {
      await adapter.quota.invoke();
    } catch (err) {
      thrown = err;
    }
    assert.ok(thrown instanceof AuthError, "must be AuthError");
    assert.ok(
      !thrown.message.includes(bodyText),
      `error message must not contain raw Brave body: ${thrown.message}`,
    );
    if (thrown.help) {
      assert.ok(!thrown.help.includes(bodyText), "help must not contain raw Brave body");
    }
  });

  it("missing key throws ConfigurationError (exit 3) BEFORE any fetch", async () => {
    let fetchCalls = 0;
    const makeResp = makeRateLimitResponse({
      "X-RateLimit-Policy": "1;w=1, 15000;w=2592000",
      "X-RateLimit-Limit": "1, 15000",
      "X-RateLimit-Remaining": "0, 14523",
      "X-RateLimit-Reset": "1, 1419704",
    });
    const { fn } = makeRecordingFetch(async () => {
      fetchCalls += 1;
      return makeResp();
    });
    const descriptor = createBraveDescriptor({ transport: { fetch: fn } });
    const adapter = descriptor.create({ env: {} });
    let thrown;
    try {
      await adapter.quota.invoke();
    } catch (err) {
      thrown = err;
    }
    assert.ok(thrown instanceof ConfigurationError, "must be ConfigurationError");
    assert.strictEqual(thrown.exitCode, 3);
    assert.strictEqual(fetchCalls, 0, "fetch must not be called when the key is missing");
  });
});

// ---------------------------------------------------------------------------
// Quota normalizer (pure)
// ---------------------------------------------------------------------------

describe("Brave quota normalizer (normalizeBraveQuota)", () => {
  it("parses the largest window into a monthly category with the caveat", () => {
    const out = normalizeBraveQuota({
      policy: "1;w=1, 15000;w=2592000",
      limit: "1, 15000",
      remaining: "0, 14523",
      reset: "1, 1419704",
    });
    assert.strictEqual(out.provider, "brave");
    assert.strictEqual(out.status, "ok");
    assert.strictEqual(out.categories.length, 1);
    assert.strictEqual(out.categories[0].name, "monthly");
    assert.deepStrictEqual(
      {
        used: out.categories[0].current.used,
        limit: out.categories[0].current.limit,
        remaining: out.categories[0].current.remaining,
        remainingPercent: out.categories[0].current.remainingPercent,
        durationSeconds: out.categories[0].current.durationSeconds,
      },
      {
        used: 477,
        limit: 15000,
        remaining: 14523,
        remainingPercent: 96.8,
        durationSeconds: 2592000,
      },
    );
    assert.ok(out.warnings.includes(BRAVE_QUOTA_CAVEAT));
  });

  it("derives resetsAt from the injected clock (now + reset seconds)", () => {
    const FIXED_NOW = Date.UTC(2026, 0, 1, 0, 0, 0); // 2026-01-01T00:00:00.000Z
    const out = normalizeBraveQuota(
      {
        policy: "15000;w=2592000",
        limit: "15000",
        remaining: "14523",
        reset: "100",
      },
      () => FIXED_NOW,
    );
    // resetsAtEpochMs = FIXED_NOW + 100*1000ms; deterministic via the
    // injected clock rather than the global Date.now().
    assert.strictEqual(
      out.categories[0].current.resetsAt,
      new Date(FIXED_NOW + 100 * 1000).toISOString(),
    );
  });

  it("clamps used to [0, limit] when remaining exceeds limit", () => {
    const out = normalizeBraveQuota({
      policy: "15000;w=2592000",
      limit: "15000",
      remaining: "20000",
      reset: "100",
    });
    assert.strictEqual(out.categories[0].current.used, 0, "clamped up to 0");
    assert.strictEqual(out.categories[0].current.remaining, 15000);
  });

  it("falls back to a non-zero-limit window when the largest is limit=0 (metered plan)", () => {
    // Brave's metered plan reports the monthly window as limit=0/remaining=0
    // (no fixed cap). The normalizer must skip it and surface the largest
    // window that carries a real cap (here the per-second rate window),
    // rather than throwing QUOTA_ERROR.
    const out = normalizeBraveQuota({
      policy: "50;w=1, 0;w=2678400",
      limit: "50, 0",
      remaining: "49, 0",
      reset: "1, 653730",
    });
    assert.strictEqual(out.categories[0].current.limit, 50);
    assert.strictEqual(out.categories[0].current.used, 1);
    assert.strictEqual(out.categories[0].current.remaining, 49);
    assert.strictEqual(out.categories[0].name, "rate_limit");
    assert.ok(out.warnings.includes(BRAVE_QUOTA_CAVEAT));
  });

  it("selects the largest window by duration regardless of policy order (#58b pin)", () => {
    const out = normalizeBraveQuota({
      policy: "15000;w=2592000, 1;w=1",
      limit: "15000, 1",
      remaining: "14523, 0",
      reset: "1419704, 1",
    });
    assert.strictEqual(out.categories[0].name, "monthly");
    assert.strictEqual(out.categories[0].current.limit, 15000);
    assert.strictEqual(out.categories[0].current.remaining, 14523);
    assert.strictEqual(out.categories[0].current.durationSeconds, 2592000);
  });

  it("throws QUOTA_ERROR for a missing policy", () => {
    assert.throws(
      () => normalizeBraveQuota({ policy: null, limit: "1", remaining: "0", reset: "1" }),
      (err) => err instanceof ScoutlineError && err.code === "QUOTA_ERROR",
    );
  });

  it("throws QUOTA_ERROR for a malformed policy entry", () => {
    assert.throws(
      () =>
        normalizeBraveQuota({
          policy: "15000;w=2592000, garbage",
          limit: "15000, 1",
          remaining: "14523, 0",
          reset: "1419704, 1",
        }),
      (err) => err instanceof ScoutlineError && err.code === "QUOTA_ERROR",
    );
  });
});


// ---------------------------------------------------------------------------
// Retry-After / rate-limit hint seam — Lane P P3 (#186)
// ---------------------------------------------------------------------------

describe("Brave retry-hint seam — every status-map site reads the Response headers (#186 P3)", () => {
  // GROUND: Brave documents `X-RateLimit-Policy` as a CSV of windows
  // (`"<limit>;w=<sec>"`) with `X-RateLimit-Limit` / `-Remaining` /
  // `-Reset` as comma-separated arrays ALIGNED by index, and `-Reset` as
  // SECONDS UNTIL that window resets (relative, never epoch). Once the
  // window has been exhausted the MOST-CONSTRAINED window is the one that
  // governs when we may come back — so the hint is the MAX across the CSV,
  // not the first element. These pins are the producer end of #186: the
  // shared executor already honours the parsed value (P1).
  const TWO_WINDOWS = {
    "X-RateLimit-Policy": "1;w=1, 15000;w=2592000",
    "X-RateLimit-Limit": "1, 15000",
    "X-RateLimit-Remaining": "0, 14999",
  };

  function hintHeaders(pairs) {
    const lower = new Map(
      Object.entries(pairs).map(([k, v]) => [k.toLowerCase(), v]),
    );
    return { get: (name) => lower.get(String(name).toLowerCase()) ?? null };
  }

  function hintFetch(status, headers) {
    return async () => ({
      ok: false,
      status,
      headers: hintHeaders(headers),
      text: async () => "",
      json: async () => ({}),
      arrayBuffer: async () => new ArrayBuffer(0),
    });
  }

  function thrown(promise) {
    return promise.then(() => null, (e) => e);
  }

  it("a retryable 5xx with X-RateLimit-Reset: 2 surfaces retryAfterMs 2000 on the ApiError", async () => {
    const err = await thrown(
      getBraveJson(
        TEST_API_KEY,
        "/res/v1/web/search",
        { q: "x" },
        { fetch: hintFetch(500, { ...TWO_WINDOWS, "X-RateLimit-Reset": "2" }) },
      ),
    );
    assert.ok(err instanceof ApiError, "5xx keeps the pinned ApiError class");
    assert.equal(err.statusCode, 500);
    assert.equal(err.retryAfterMs, 2000, "relative reset seconds convert to ms");
  });

  it("the CSV Reset contributes the MAX across aligned windows (1, 30 → 30000)", async () => {
    const err = await thrown(
      getBraveJson(
        TEST_API_KEY,
        "/res/v1/web/search",
        { q: "x" },
        { fetch: hintFetch(500, { ...TWO_WINDOWS, "X-RateLimit-Reset": "1, 30" }) },
      ),
    );
    assert.ok(err instanceof ApiError);
    assert.equal(
      err.retryAfterMs,
      30000,
      "the most-constrained window governs, not the first CSV element",
    );
  });

  it("absent hint headers → the field stays absent and the message is byte-identical", async () => {
    const bare = await thrown(
      getBraveJson(TEST_API_KEY, "/res/v1/web/search", { q: "x" }, { fetch: hintFetch(500, {}) }),
    );
    const hinted = await thrown(
      getBraveJson(
        TEST_API_KEY,
        "/res/v1/web/search",
        { q: "x" },
        { fetch: hintFetch(500, { ...TWO_WINDOWS, "X-RateLimit-Reset": "2" }) },
      ),
    );
    assert.ok(bare instanceof ApiError);
    assert.equal(bare.retryAfterMs, undefined, "absent headers contribute no field");
    assert.equal(hinted.message, bare.message, "the hint never reaches the message");
  });

  it("the quota-probe path (fetchBraveRateLimit) reads the hint too", async () => {
    const err = await thrown(
      fetchBraveRateLimit(TEST_API_KEY, {
        fetch: hintFetch(500, { ...TWO_WINDOWS, "X-RateLimit-Reset": "4" }),
      }),
    );
    assert.ok(err instanceof ApiError, "the 5xx class is unchanged on the probe path");
    assert.equal(err.retryAfterMs, 4000);
  });

  it("a 504 with Retry-After: 2 surfaces retryAfterMs 2000 on the TimeoutError (#205)", async () => {
    // #205: Brave's documented 504 gateway timeout now forwards the
    // parsed Retry-After. Message and duration are byte-identical to the
    // no-hint throw — only the option field is added.
    const hinted = await thrown(
      getBraveJson(TEST_API_KEY, "/res/v1/web/search", { q: "x" }, {
        fetch: hintFetch(504, { "Retry-After": "2" }),
      }),
    );
    const bare = await thrown(
      getBraveJson(TEST_API_KEY, "/res/v1/web/search", { q: "x" }, { fetch: hintFetch(504, {}) }),
    );
    assert.ok(hinted instanceof TimeoutError, "the 504 class is unchanged");
    assert.ok(bare instanceof TimeoutError);
    assert.equal(hinted.retryAfterMs, 2000, "the parsed Retry-After lands on the timeout");
    assert.equal(hinted.message, bare.message, "the hint never reaches the message");
    assert.equal(hinted.durationMs, bare.durationMs, "the duration is preserved");
  });

  it("a 408 with Retry-After: 2 surfaces retryAfterMs 2000 on the TimeoutError (#205)", async () => {
    const err = await thrown(
      getBraveJson(TEST_API_KEY, "/res/v1/web/search", { q: "x" }, {
        fetch: hintFetch(408, { "Retry-After": "2" }),
      }),
    );
    assert.ok(err instanceof TimeoutError, "the 408 class is unchanged");
    assert.equal(err.retryAfterMs, 2000);
    assert.equal(err.code, "TIMEOUT_ERROR");
  });

  it("a 429 QuotaError carries the hint informationally (class + terminal ruling unchanged)", async () => {
    const adapter = createBraveDescriptor({
      transport: {
        fetch: hintFetch(429, { ...TWO_WINDOWS, "X-RateLimit-Reset": "30" }),
      },
      onRateLimitHarvest: () => {},
    }).create({ env: { BRAVE_SEARCH_API_KEY: TEST_API_KEY } });
    await assert.rejects(
      adapter.search.invoke({ query: "x" }),
      (e) => {
        assert.ok(e instanceof QuotaError, "the honest 429 class is unchanged");
        assert.equal(e.retryAfterMs, 30000, "the hint lands as an informational field");
        assert.equal(e.retryable, false, "the #140 terminal ruling is untouched by the hint");
        return true;
      },
    );
  });
});

// ---------------------------------------------------------------------------
// Retry-hint forwarding across the adapter boundary — Lane P P3b (#186)
// ---------------------------------------------------------------------------

describe("Brave retry-hint forwarding — the adapter rewrap keeps the parsed hint (#186 P3b)", () => {
  // GROUND: the transport attaches the parsed hint to its OWN error (P3),
  // but `normalizeBraveError` builds a FRESH ApiError. Without an explicit
  // forward the hint dies at that boundary, so a 5xx driven through the
  // PRODUCTION search path reaches the shared executor hint-less and the
  // parsed `X-RateLimit-Reset` is inert. These pins drive the whole way:
  // injected transport -> search.invoke -> normalizeBraveError -> caller.
  function hintHeaders(pairs) {
    const lower = new Map(
      Object.entries(pairs).map(([k, v]) => [k.toLowerCase(), v]),
    );
    return { get: (name) => lower.get(String(name).toLowerCase()) ?? null };
  }

  function hintFetch(status, headers) {
    return async () => ({
      ok: false,
      status,
      headers: hintHeaders(headers),
      text: async () => "",
      json: async () => ({}),
      arrayBuffer: async () => new ArrayBuffer(0),
    });
  }

  function adapterOver(fetchImpl) {
    return createBraveDescriptor({ transport: { fetch: fetchImpl }, onRateLimitHarvest: () => {} }).create({
      env: { BRAVE_SEARCH_API_KEY: TEST_API_KEY },
    });
  }

  function thrown(promise) {
    return promise.then(() => null, (e) => e);
  }

  const TWO_WINDOWS = {
    "X-RateLimit-Policy": "1;w=1, 15000;w=2592000",
    "X-RateLimit-Limit": "1, 15000",
    "X-RateLimit-Remaining": "0, 14999",
  };

  it("search.invoke: a 503 with X-RateLimit-Reset: 2 surfaces retryAfterMs 2000 on the normalized error", async () => {
    const adapter = adapterOver(hintFetch(503, { ...TWO_WINDOWS, "X-RateLimit-Reset": "2" }));
    const err = await thrown(adapter.search.invoke({ query: "x" }));
    assert.ok(err instanceof ApiError, "the normalized class is unchanged");
    assert.equal(err.statusCode, 503);
    assert.equal(
      err.retryAfterMs,
      2000,
      "the parsed hint must survive the adapter rewrap (P3b)",
    );
  });

  it("search.invoke: a scalar Retry-After also survives the rewrap", async () => {
    const adapter = adapterOver(hintFetch(503, { "Retry-After": "3" }));
    const err = await thrown(adapter.search.invoke({ query: "x" }));
    assert.ok(err instanceof ApiError);
    assert.equal(err.retryAfterMs, 3000);
  });

  it("search.invoke: absent hint headers → field absent AND message byte-identical", async () => {
    const bare = await thrown(adapterOver(hintFetch(503, {})).search.invoke({ query: "x" }));
    const hinted = await thrown(
      adapterOver(hintFetch(503, { ...TWO_WINDOWS, "X-RateLimit-Reset": "2" })).search.invoke({
        query: "x",
      }),
    );
    assert.ok(bare instanceof ApiError);
    assert.equal(bare.retryAfterMs, undefined, "an absent hint materializes no field");
    assert.equal(hinted.message, bare.message, "the hint never reaches the message");
    assert.equal(hinted.statusCode, bare.statusCode);
  });

  it("the verbatim outward messages are unchanged by the forwarding", async () => {
    const fivexx = await thrown(adapterOver(hintFetch(503, {})).search.invoke({ query: "x" }));
    assert.equal(fivexx.message, "Brave request failed");
    const quota = await thrown(
      adapterOver(hintFetch(429, { "Retry-After": "30" })).search.invoke({ query: "x" }),
    );
    assert.ok(quota instanceof QuotaError, "the 429 class is unchanged");
    assert.equal(quota.message, "Brave quota exhausted. Check your Brave plan rate limits.");
    assert.equal(quota.retryAfterMs, 30000, "the informational field still lands on the pass-through");
    assert.equal(quota.retryable, false, "the #140 terminal ruling is untouched");
  });

  it("search.invoke: a 504 TimeoutError's hint survives the adapter rewrap (#205)", async () => {
    // P3b pattern: injected transport -> search.invoke -> normalizeBraveError
    // -> caller. The rewrap builds a FRESH TimeoutError, so without an
    // explicit forward the parsed hint dies at that boundary.
    const adapter = adapterOver(hintFetch(504, { "Retry-After": "2" }));
    const err = await thrown(adapter.search.invoke({ query: "x" }));
    assert.ok(err instanceof TimeoutError, "the rewrapped class is unchanged");
    assert.equal(
      err.retryAfterMs,
      2000,
      "the parsed hint must survive the TimeoutError rewrap (P3b)",
    );
    assert.equal(err.message, "Request timed out after 30000ms");
  });
});
