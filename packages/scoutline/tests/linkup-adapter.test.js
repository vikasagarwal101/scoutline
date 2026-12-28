/**
 * Linkup Adapter conformance tests.
 *
 * Verifies the Linkup direct-HTTP transport Adapter at the public seams:
 *   - Credentials: LINKUP_API_KEY trimming, presence, ConfigurationError
 *   - Search: `type` rejection before fetch, domain -> includeDomains,
 *     contentSize -> depth, Bearer auth, name/url/content normalization
 *   - Research: async submit/poll lifecycle — single POST /research,
 *     poll GET /research/:id to completion, model -> reasoningDepth
 *     mapping, failed-poll ApiError (no raw body), state-file resume
 *
 * Tests inject a fake `fetch` through descriptor transport deps; no real
 * network is touched.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  getLinkupApiKey,
  isLinkupConfigured,
  requireLinkupApiKey,
} from "../dist/providers/linkup/credentials.js";
import { createLinkupDescriptor } from "../dist/providers/linkup/adapter.js";
import {
  createLinkupResearch,
  fetchLinkupSearch,
  pollLinkupResearch,
} from "../dist/providers/linkup/client.js";
import { normalizeLinkupQuota } from "../dist/providers/linkup/quota.js";
import {
  computeAsyncJobStateHash,
  createInMemoryAsyncJobStateFile,
} from "../dist/lib/async-job-state.js";
import { LockTimeoutError, withAsyncFileLock } from "../dist/lib/async-file-lock.js";
import { withTempDir } from "./helpers/temp-dir.js";
import {
  ApiError,
  ConfigurationError,
  TimeoutError,
  UnsupportedOptionError,
} from "../dist/lib/errors.js";
import { PROVIDER_IDS } from "../dist/providers/types.js";
import { getProviderDescriptor } from "../dist/providers/registry.js";
import {
  getCapabilityMapping,
  getProviderAuthorityPolicy,
} from "../dist/lib/quota-mapping.js";

describe("Linkup credentials & transport timeout", () => {
  it("trims LINKUP_API_KEY and throws ConfigurationError when missing", () => {
    assert.equal(getLinkupApiKey({ LINKUP_API_KEY: " abc " }), "abc");
    assert.equal(isLinkupConfigured({}), false);
    assert.throws(() => requireLinkupApiKey({}), ConfigurationError);
  });

  it("caps oversized LINKUP_TIMEOUT to Node 32-bit integer maximum", async () => {
    const timerDelays = [];
    const customSetTimeout = (cb, ms) => {
      timerDelays.push(ms);
      return setTimeout(cb, 0);
    };

    await fetchLinkupSearch(
      "k",
      { q: "test" },
      {
        fetch: async () => ({
          ok: true,
          status: 200,
          json: async () => ({ results: [] }),
          text: async () => JSON.stringify({ results: [] }),
          headers: { get: () => null },
        }),
        setTimeout: customSetTimeout,
        clearTimeout: () => {},
        env: { LINKUP_TIMEOUT: "999999999999" },
      },
    );

    assert.equal(timerDelays.length, 1);
    assert.equal(timerDelays[0], 2147483647);
  });

  it("createLinkupResearch defaults outputType to sourcedAnswer", async () => {
    let sentBody = null;
    await createLinkupResearch(
      "k",
      { q: "research query" },
      {
        fetch: async (_url, init) => {
          sentBody = JSON.parse(init.body);
          return {
            ok: true,
            status: 200,
            json: async () => ({ id: "job-1", status: "pending" }),
            text: async () => JSON.stringify({ id: "job-1", status: "pending" }),
            headers: { get: () => null },
          };
        },
      },
    );

    assert.ok(sentBody);
    assert.equal(sentBody.q, "research query");
    assert.equal(sentBody.mode, "research");
    assert.equal(sentBody.outputType, "sourcedAnswer");
  });
});

describe("Linkup Search Adapter — validation and control mapping", () => {
  it("search validate rejects type before fetch", () => {
    let calls = 0;
    const adapter = createLinkupDescriptor({
      transport: { fetch: async () => { calls += 1; throw new Error("no"); } },
    }).create({ env: { LINKUP_API_KEY: "k" } });
    assert.ok(adapter.search);
    assert.throws(
      () => adapter.search.validate({ query: "q", controls: { type: "video" } }),
      (e) => e instanceof UnsupportedOptionError && e.provider === "linkup" && e.capability === "search" && e.option === "type",
    );
    assert.equal(calls, 0);
  });

  it("search invoke POSTs /v1/search and maps includeDomains with Bearer auth", async () => {
    const LINKUP_SEARCH_RAW = {
      results: [
        {
          name: "Linkup Documentation",
          url: "https://docs.linkup.so",
          content: "Linkup provides deep search APIs.",
          favicon: "https://docs.linkup.so/favicon.ico",
          type: "text",
        },
      ],
    };
    const calls = [];
    const adapter = createLinkupDescriptor({
      transport: {
        fetch: async (url, init) => {
          calls.push({ url: String(url), method: init?.method, headers: init?.headers, body: JSON.parse(init?.body) });
          return {
            ok: true,
            status: 200,
            json: async () => LINKUP_SEARCH_RAW,
            text: async () => JSON.stringify(LINKUP_SEARCH_RAW),
            headers: { get: () => null },
          };
        },
      },
    }).create({ env: { LINKUP_API_KEY: "k" } });

    const rows = await adapter.search.invoke({
      query: "linkup",
      controls: { domain: "linkup.so", contentSize: "high" },
    });

    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /\/v1\/search$/);
    assert.equal(calls[0].method, "POST");
    assert.equal(calls[0].headers["Authorization"] ?? calls[0].headers["authorization"], "Bearer k");
    assert.deepEqual(calls[0].body.includeDomains, ["linkup.so"]);
    assert.equal(calls[0].body.depth, "deep");
    assert.equal(rows[0].title, "Linkup Documentation");
    assert.equal(rows[0].url, "https://docs.linkup.so");
    assert.equal(rows[0].summary, "Linkup provides deep search APIs.");
  });

  it("search recency clamps month-end dates to valid target month end", async () => {
    let sentBody = null;
    const march31Epoch = Date.parse("2026-03-31T12:00:00.000Z");
    const adapter = createLinkupDescriptor({
      now: () => march31Epoch,
      transport: {
        fetch: async (_url, init) => {
          sentBody = JSON.parse(init?.body ?? "{}");
          return {
            ok: true,
            status: 200,
            json: async () => ({ results: [] }),
            text: async () => JSON.stringify({ results: [] }),
            headers: { get: () => null },
          };
        },
      },
    }).create({ env: { LINKUP_API_KEY: "k" } });

    await adapter.search.invoke({
      query: "recency test",
      controls: { recency: "oneMonth" },
    });

    assert.ok(sentBody);
    assert.equal(sentBody.fromDate, "2026-02-28");
    assert.equal(sentBody.toDate, "2026-03-31");
  });

  it("search recency clamps leap-year Feb 29 to Feb 28 for oneYear", async () => {
    let sentBody = null;
    const leapYearEpoch = Date.parse("2024-02-29T12:00:00.000Z");
    const adapter = createLinkupDescriptor({
      now: () => leapYearEpoch,
      transport: {
        fetch: async (_url, init) => {
          sentBody = JSON.parse(init?.body ?? "{}");
          return {
            ok: true,
            status: 200,
            json: async () => ({ results: [] }),
            text: async () => JSON.stringify({ results: [] }),
            headers: { get: () => null },
          };
        },
      },
    }).create({ env: { LINKUP_API_KEY: "k" } });

    await adapter.search.invoke({
      query: "leap recency test",
      controls: { recency: "oneYear" },
    });

    assert.ok(sentBody);
    assert.equal(sentBody.fromDate, "2023-02-28");
    assert.equal(sentBody.toDate, "2024-02-29");
  });

  it("search recency oneMonth uses UTC dates when local day differs from UTC day", async () => {
    let sentBody = null;
    // 2026-03-30T20:30Z is already 2026-03-31 locally in UTC+ zones: the
    // local-date overflow guard must reason on the same UTC timeline the
    // window is serialized with (fromDate 2026-02-28, not 2026-02-27).
    const epoch = Date.parse("2026-03-30T20:30:00.000Z");
    const adapter = createLinkupDescriptor({
      now: () => epoch,
      transport: {
        fetch: async (_url, init) => {
          sentBody = JSON.parse(init?.body ?? "{}");
          return jsonRes({ results: [] });
        },
      },
    }).create({ env: { LINKUP_API_KEY: "k" } });

    await adapter.search.invoke({ query: "utc window", controls: { recency: "oneMonth" } });

    assert.ok(sentBody);
    assert.equal(sentBody.fromDate, "2026-02-28");
    assert.equal(sentBody.toDate, "2026-03-30");
  });

  it("search recency oneYear uses UTC dates across leap-day boundaries", async () => {
    let sentBody = null;
    // 2028-02-28T20:30Z is 2028-02-29 locally in UTC+ zones: a local-time
    // year clamp would land on 2027-02-27 when serialized as UTC.
    const epoch = Date.parse("2028-02-28T20:30:00.000Z");
    const adapter = createLinkupDescriptor({
      now: () => epoch,
      transport: {
        fetch: async (_url, init) => {
          sentBody = JSON.parse(init?.body ?? "{}");
          return jsonRes({ results: [] });
        },
      },
    }).create({ env: { LINKUP_API_KEY: "k" } });

    await adapter.search.invoke({ query: "utc window", controls: { recency: "oneYear" } });

    assert.ok(sentBody);
    assert.equal(sentBody.fromDate, "2027-02-28");
    assert.equal(sentBody.toDate, "2028-02-28");
  });
});

describe("Linkup Reader Adapter — renderJs control", () => {
  it("reader.fetch POSTs /fetch with renderJs true", async () => {
    const raw = { markdown: "# Page", url: "https://example.test/page" };
    const calls = [];
    const adapter = createLinkupDescriptor({
      transport: { fetch: async (url, init) => {
        calls.push({ url: String(url), body: JSON.parse(init.body) });
        return { ok: true, status: 200, json: async () => raw, text: async () => JSON.stringify(raw), headers: { get: () => null } };
      } },
    }).create({ env: { LINKUP_API_KEY: "k" } });
    const result = await adapter.reader.fetch.invoke({ url: "https://example.test/page" });
    assert.match(calls[0].url, /\/v1\/fetch$/);
    assert.equal(calls[0].body.renderJs, true);
    assert.equal(result.schemaVersion, 1);
    assert.ok(result.content.length > 0);
    assert.equal(adapter.reader.fetch.kind, "reader-fetch");
  });

  it("reader.validate rejects controls Linkup cannot wire before transport access", () => {
    const adapter = createLinkupDescriptor().create({ env: { LINKUP_API_KEY: "k" } });
    const cases = [
      [{ url: "https://example.test/page", format: "text" }, "format"],
      [{ url: "https://example.test/page", retainImages: false }, "retainImages"],
      [{ url: "https://example.test/page", withLinksSummary: true }, "withLinksSummary"],
      [{ url: "https://example.test/page", noGfm: true }, "noGfm"],
      [{ url: "https://example.test/page", keepImgDataUrl: true }, "keepImgDataUrl"],
      [{ url: "https://example.test/page", withImagesSummary: true }, "withImagesSummary"],
    ];
    for (const [request, option] of cases) {
      assert.throws(
        () => adapter.reader.fetch.validate(request),
        (e) =>
          e instanceof UnsupportedOptionError &&
          e.provider === "linkup" &&
          e.capability === "reader" &&
          e.option === option,
        `expected validate() to reject ${option}`,
      );
    }
  });

  it("reader.invoke re-throws the control rejection before any transport access", async () => {
    let fetchCalls = 0;
    const adapter = createLinkupDescriptor({
      transport: {
        fetch: async () => {
          fetchCalls += 1;
          throw new Error("must not be reached");
        },
      },
    }).create({ env: { LINKUP_API_KEY: "k" } });
    await assert.rejects(
      () => adapter.reader.fetch.invoke({ url: "https://example.test/page", format: "text" }),
      (e) => e instanceof UnsupportedOptionError && e.option === "format",
    );
    assert.equal(fetchCalls, 0);
  });

  it("reader accepts control values that match its native output (markdown, retained images)", async () => {
    const raw = { markdown: "# Page", url: "https://example.test/page" };
    const calls = [];
    const adapter = createLinkupDescriptor({
      transport: {
        fetch: async (url, init) => {
          calls.push({ url: String(url), body: JSON.parse(init.body) });
          return jsonRes(raw);
        },
      },
    }).create({ env: { LINKUP_API_KEY: "k" } });
    const result = await adapter.reader.fetch.invoke({
      url: "https://example.test/page",
      format: "markdown",
      retainImages: true,
    });
    assert.equal(result.contentFormat, "markdown");
    assert.equal(calls.length, 1);
  });

  it("reader.fetch maps an explicit renderJs control onto the wire body", async () => {
    const raw = { markdown: "# Page", url: "https://example.test/page" };
    const calls = [];
    const adapter = createLinkupDescriptor({
      transport: {
        fetch: async (url, init) => {
          calls.push({ url: String(url), body: JSON.parse(init.body) });
          return jsonRes(raw);
        },
      },
    }).create({ env: { LINKUP_API_KEY: "k" } });
    await adapter.reader.fetch.invoke({ url: "https://example.test/page", renderJs: false });
    assert.equal(calls[0].body.renderJs, false);
  });

  it("reader.fetch wires --timeout to the client abort budget", async () => {
    const raw = { markdown: "# Page", url: "https://example.test/page" };
    const delays = [];
    const adapter = createLinkupDescriptor({
      transport: {
        fetch: async () => jsonRes(raw),
        setTimeout: (cb, ms) => {
          delays.push(ms);
          return 0;
        },
        clearTimeout: () => {},
      },
    }).create({ env: { LINKUP_API_KEY: "k" } });
    await adapter.reader.fetch.invoke({ url: "https://example.test/page", timeout: 17 });
    assert.ok(delays.length > 0, "expected the client to arm an abort timer");
    assert.equal(delays[delays.length - 1], 17000);
  });
});

// ---------------------------------------------------------------------------
// Research — async submit/poll lifecycle
// ---------------------------------------------------------------------------

/** Response double for the injected transport `fetch`. */
function jsonRes(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
    headers: { get: () => null },
  };
}

describe("Linkup Research Adapter — async polling lifecycle", () => {
  it("research.run.validate rejects unsupported options", () => {
    const adapter = createLinkupDescriptor().create({ env: { LINKUP_API_KEY: "k" } });
    assert.ok(adapter.research);

    assert.throws(
      () => adapter.research.run.validate({ query: "q", outputLength: "long" }),
      (e) => e instanceof UnsupportedOptionError && e.provider === "linkup" && e.option === "outputLength",
    );
    assert.throws(
      () => adapter.research.run.validate({ query: "q", citationFormat: "apa" }),
      (e) => e instanceof UnsupportedOptionError && e.provider === "linkup" && e.option === "citationFormat",
    );
    assert.throws(
      () => adapter.research.run.validate({ query: "q", domain: "example.com" }),
      (e) => e instanceof UnsupportedOptionError && e.provider === "linkup" && e.option === "domain",
    );
  });

  it("research.run submits once then polls to completion", async () => {
    const calls = [];
    const adapter = createLinkupDescriptor({
      transport: {
        fetch: async (url, init) => {
          calls.push({ url: String(url), method: init?.method ?? "GET" });
          if (String(url).endsWith("/research") && (init?.method ?? "GET") === "POST") {
            return jsonRes({ id: "job-1", status: "pending" });
          }
          if (String(url).includes("/research/job-1")) {
            return jsonRes({ status: "completed", markdown: "## Report", output: "## Report", sources: [{ name: "S", url: "https://example.test/s", snippet: "x" }] });
          }
          throw new Error(String(url));
        },
        setTimeout: (cb) => { setImmediate(cb); return 0; },
        clearTimeout: () => {},
      },
      researchStateFile: createInMemoryAsyncJobStateFile(),
      // #154: lock dir must not default to ~/.scoutline/research.
      researchStateDir: mkdtempSync(join(tmpdir(), "linkup-test-research-")),
    }).create({ env: { LINKUP_API_KEY: "k" } });
    const result = await adapter.research.run.invoke({ query: "q", model: "auto" });
    assert.equal(calls.filter((c) => c.method === "POST").length, 1);
    assert.ok(calls.some((c) => c.url.includes("/research/job-1")));
    assert.equal(result.schemaVersion, 1);
    assert.ok(result.report.includes("Report"));
    assert.equal(adapter.research.run.kind, "research-fetch");
  });

  it("research submit maps model to reasoningDepth (mini S, auto L, pro XL)", async () => {
    const bodies = [];
    const makeAdapter = () => createLinkupDescriptor({
      transport: {
        fetch: async (url, init) => {
          if ((init?.method ?? "GET") === "POST" && String(url).endsWith("/research")) {
            bodies.push(JSON.parse(init.body));
            return jsonRes({ id: "job-depth", status: "pending" });
          }
          return jsonRes({ status: "completed", output: { answer: "R", sources: [] } });
        },
        setTimeout: (cb) => { setImmediate(cb); return 0; },
        clearTimeout: () => {},
      },
      researchStateFile: createInMemoryAsyncJobStateFile(),
      // #154: lock dir must not default to ~/.scoutline/research.
      researchStateDir: mkdtempSync(join(tmpdir(), "linkup-test-research-")),
    }).create({ env: { LINKUP_API_KEY: "k" } });

    await makeAdapter().research.run.invoke({ query: "q", model: "mini" });
    await makeAdapter().research.run.invoke({ query: "q", model: "auto" });
    await makeAdapter().research.run.invoke({ query: "q", model: "pro" });

    assert.deepEqual(
      bodies.map((b) => b.reasoningDepth),
      ["S", "L", "XL"],
    );
    assert.equal(bodies[1].mode, "research");
    assert.equal(bodies[1].outputType, "sourcedAnswer");
    assert.equal(bodies[1].q, "q");
  });

  it("failed poll throws ApiError without raw body in message", async () => {
    const adapter = createLinkupDescriptor({
      transport: {
        fetch: async (url, init) => {
          if ((init?.method ?? "GET") === "POST" && String(url).endsWith("/research")) {
            return jsonRes({ id: "job-fail", status: "pending" });
          }
          return jsonRes({ status: "failed", error: "RAW_SECRET_BODY_DETAIL" });
        },
        setTimeout: (cb) => { setImmediate(cb); return 0; },
        clearTimeout: () => {},
      },
      researchStateFile: createInMemoryAsyncJobStateFile(),
      // #154: lock dir must not default to ~/.scoutline/research.
      researchStateDir: mkdtempSync(join(tmpdir(), "linkup-test-research-")),
    }).create({ env: { LINKUP_API_KEY: "k" } });
    await assert.rejects(
      adapter.research.run.invoke({ query: "q" }),
      (e) => e instanceof ApiError && !e.message.includes("RAW_SECRET_BODY_DETAIL"),
    );
  });

  it("pollLinkupResearch aborts in-flight fetch when externalSignal is aborted", async () => {
    const controller = new AbortController();
    controller.abort();

    await assert.rejects(
      pollLinkupResearch(
        "k",
        "task-123",
        {
          fetch: async (_url, init) => {
            if (init?.signal?.aborted) {
              const err = new Error("aborted");
              err.name = "AbortError";
              throw err;
            }
            return jsonRes({ status: "pending" });
          },
        },
        controller.signal,
      ),
      (e) => e instanceof TimeoutError,
    );
  });

  it("research.run resumes a persisted job without a second POST", async () => {
    const calls = [];
    const stateFile = createInMemoryAsyncJobStateFile();
    const adapter = createLinkupDescriptor({
      transport: {
        fetch: async (url, init) => {
          calls.push({ url: String(url), method: init?.method ?? "GET" });
          if (String(url).includes("/research/job-existing")) {
            return jsonRes({ status: "completed", output: { answer: "Resumed report", sources: [] } });
          }
          return jsonRes({ id: "job-new", status: "pending" });
        },
        setTimeout: (cb) => { setImmediate(cb); return 0; },
        clearTimeout: () => {},
      },
      researchStateFile: stateFile,
      // #154: lock dir must not default to ~/.scoutline/research.
      researchStateDir: mkdtempSync(join(tmpdir(), "linkup-test-research-")),
    }).create({ env: { LINKUP_API_KEY: "k" } });

    const identity = adapter.research.run.cacheIdentity({ query: "resume q", model: "auto" });
    const identityHash = computeAsyncJobStateHash({
      provider: identity.provider,
      capability: identity.capability,
      credentialFingerprint: identity.credentialFingerprint,
      request: identity.request,
    });
    await stateFile.write(identityHash, {
      requestId: "job-existing",
      identityHash,
      createdAt: new Date().toISOString(),
      status: "pending",
    });

    const result = await adapter.research.run.invoke({ query: "resume q", model: "auto" });
    assert.equal(calls.filter((c) => c.method === "POST").length, 0);
    assert.equal(result.report, "Resumed report");
    assert.equal(stateFile.store.size, 0);
  });

  it("research.run still polls the created task when state persistence fails (non-EEXIST)", async () => {
    const calls = [];
    const memory = createInMemoryAsyncJobStateFile();
    const failingWrite = {
      read: (h) => memory.read(h),
      write: async (h) => {
        const err = new Error(`EACCES: permission denied, open '${h}.json'`);
        err.code = "EACCES";
        throw err;
      },
      remove: (h) => memory.remove(h),
    };
    const adapter = createLinkupDescriptor({
      transport: {
        fetch: async (url, init) => {
          calls.push({ url: String(url), method: init?.method ?? "GET" });
          if (String(url).endsWith("/research") && (init?.method ?? "GET") === "POST") {
            return jsonRes({ id: "job-paid", status: "pending" });
          }
          if (String(url).includes("/research/job-paid")) {
            return jsonRes({
              status: "completed",
              output: { answer: "Paid report", sources: [] },
            });
          }
          throw new Error(String(url));
        },
        setTimeout: (cb) => { setImmediate(cb); return 0; },
        clearTimeout: () => {},
      },
      researchStateFile: failingWrite,
      // #154: lock dir must not default to ~/.scoutline/research.
      researchStateDir: mkdtempSync(join(tmpdir(), "linkup-test-research-")),
    }).create({ env: { LINKUP_API_KEY: "k" } });

    // The POST already succeeded (the task is paid for); losing its id on a
    // state-write failure would force a duplicate paid task on retry.
    const result = await adapter.research.run.invoke({ query: "paid task", model: "auto" });
    assert.equal(calls.filter((c) => c.method === "POST").length, 1);
    assert.equal(result.report, "Paid report");
  });
});

// ---------------------------------------------------------------------------
// Quota + Diagnostics (GET /credits/balance)
// ---------------------------------------------------------------------------

describe("Linkup Quota + Diagnostics Adapters — credits balance", () => {
  it("quota.invoke maps balance to credits remaining without inventing a limit", async () => {
    const adapter = createLinkupDescriptor({
      transport: { fetch: async (url) => {
        assert.match(String(url), /\/credits\/balance$/);
        return jsonRes({ balance: 42 });
      } },
    }).create({ env: { LINKUP_API_KEY: "k" } });
    const dash = await adapter.quota.invoke();
    assert.equal(dash.provider, "linkup");
    assert.equal(dash.status, "ok");
    assert.equal(dash.categories[0].name, "credits");
    assert.equal(dash.categories[0].unit, "USD");
    assert.equal(dash.categories[0].current.remaining, 42);
    assert.equal(dash.categories[0].current.remainingPercent, undefined);
  });

  it("normalizeLinkupQuota preserves negative balances without throwing QUOTA_ERROR", () => {
    const dash = normalizeLinkupQuota({ balance: -15.5 });
    assert.equal(dash.provider, "linkup");
    assert.equal(dash.status, "ok");
    assert.equal(dash.categories[0].name, "credits");
    assert.equal(dash.categories[0].current.remaining, -15.5);
    assert.equal(dash.categories[0].current.remainingPercent, undefined);
  });

  it("create() does not fetch and advertises quota + diagnostics capabilities", async () => {
    let calls = 0;
    const descriptor = createLinkupDescriptor({
      transport: { fetch: async () => { calls += 1; return jsonRes({ balance: 1 }); } },
    });
    const adapter = descriptor.create({ env: { LINKUP_API_KEY: "k" } });
    assert.equal(calls, 0);
    assert.ok(adapter.quota);
    assert.ok(adapter.diagnostics);
    assert.ok(descriptor.capabilities().has("quota"));
    assert.ok(descriptor.capabilities().has("diagnostics"));
  });

  it("diagnostics.invoke probes GET /credits/balance and never POSTs", async () => {
    const calls = [];
    const adapter = createLinkupDescriptor({
      transport: { fetch: async (url, init) => {
        calls.push({ url: String(url), method: init?.method ?? "GET" });
        return jsonRes({ balance: 42 });
      } },
    }).create({ env: { LINKUP_API_KEY: "k" } });
    await adapter.diagnostics.invoke({ probe: true });
    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /\/credits\/balance$/);
    assert.equal(calls[0].method, "GET");
  });

  it("diagnostics.invoke skips the transport when probe is false", async () => {
    let calls = 0;
    const adapter = createLinkupDescriptor({
      transport: { fetch: async () => { calls += 1; return jsonRes({ balance: 1 }); } },
    }).create({ env: { LINKUP_API_KEY: "k" } });
    await adapter.diagnostics.invoke({ probe: false });
    assert.equal(calls, 0);
  });
});

describe("Linkup registry and quota mapping", () => {
  it("PROVIDER_IDS includes linkup", () => {
    assert.ok(
      PROVIDER_IDS.includes("linkup"),
      "PROVIDER_IDS must include the linkup provider id",
    );
  });

  it("production registry resolves the linkup descriptor with all five capabilities", () => {
    const descriptor = getProviderDescriptor("linkup");
    assert.equal(descriptor.id, "linkup");
    const caps = descriptor.capabilities();
    assert.equal(caps.size, 5, "search/reader/research/quota/diagnostics — nothing more");
    for (const capability of ["search", "reader", "research", "quota", "diagnostics"]) {
      assert.ok(caps.has(capability), `linkup must advertise ${capability}`);
    }
    assert.ok(descriptor.isConfigured({ LINKUP_API_KEY: "k" }));
    assert.equal(descriptor.isConfigured({}), false);
  });

  it("linkup authority policy is always-unknown with a reason", () => {
    const policy = getProviderAuthorityPolicy("linkup");
    assert.ok(policy, "linkup must have an authority-policy row");
    assert.equal(policy.kind, "always-unknown");
    assert.match(policy.reason, /credit remaining balance/i);
  });

  it("linkup is not in CAPABILITY_MAPPINGS (always-unknown tier)", () => {
    for (const capability of ["search", "reader", "research"]) {
      const mapping = getCapabilityMapping("linkup", capability);
      assert.equal(mapping, undefined);
    }
  });
});

// ---------------------------------------------------------------------------
// Research state ownership and abort guards (#595)
// ---------------------------------------------------------------------------

describe("Linkup Research state ownership and abort guards (#595)", () => {
  function identityHashFor(adapter, query, model) {
    const request = model === undefined ? { query } : { query, model };
    const identity = adapter.research.run.cacheIdentity(request);
    return computeAsyncJobStateHash({
      provider: identity.provider,
      capability: identity.capability,
      credentialFingerprint: identity.credentialFingerprint,
      request: identity.request,
    });
  }

  function makeJobState(requestId, identityHash) {
    return {
      requestId,
      identityHash,
      createdAt: "2026-12-28T00:00:00.000Z",
      status: "pending",
    };
  }

  function immediateTimer(cb) {
    setImmediate(cb);
    return 0;
  }

  it("stale completed poll for task A preserves successor B, returns A report, and next invoke resumes B without POST", async (t) => {
    await withTempDir(t, async (dir) => {
      const stateFile = createInMemoryAsyncJobStateFile();
      const pollInFlight = Promise.withResolvers();
      const releasePoll = Promise.withResolvers();
      const ledger = [];
      const adapter = createLinkupDescriptor({
        researchStateDir: dir,
        researchStateFile: stateFile,
        transport: {
          setTimeout: immediateTimer,
          clearTimeout: () => {},
          fetch: async (url, init) => {
            const method = init?.method ?? "GET";
            const pathname = new URL(url).pathname;
            ledger.push([method, pathname]);
            if (method === "GET" && pathname.endsWith("/research/task-A")) {
              pollInFlight.resolve();
              await releasePoll.promise;
              return jsonRes({
                status: "completed",
                output: { answer: "report-A", sources: [] },
              });
            }
            if (method === "GET" && pathname.endsWith("/research/task-B")) {
              return jsonRes({
                status: "completed",
                output: { answer: "report-B", sources: [] },
              });
            }
            throw new Error(`unexpected ${method} ${pathname}`);
          },
        },
      }).create({ env: { LINKUP_API_KEY: "k" } });

      const query = "stale completed vs successor";
      const hash = identityHashFor(adapter, query);
      await stateFile.write(hash, makeJobState("task-A", hash));

      const firstRun = adapter.research.run.invoke({ query });
      await pollInFlight.promise;
      await stateFile.replace(hash, makeJobState("task-B", hash));
      releasePoll.resolve();

      const firstResult = await firstRun;
      assert.equal(firstResult.report, "report-A");
      assert.equal((await stateFile.read(hash))?.requestId, "task-B");

      const secondResult = await adapter.research.run.invoke({ query });
      assert.equal(secondResult.report, "report-B");
      assert.equal(ledger.filter(([m]) => m === "POST").length, 0);
      assert.equal(await stateFile.read(hash), null);
    }, { prefix: "linkup-595-" });
  });

  it("stale failed poll for task A preserves successor B and still throws ApiError", async (t) => {
    await withTempDir(t, async (dir) => {
      const stateFile = createInMemoryAsyncJobStateFile();
      const pollInFlight = Promise.withResolvers();
      const releasePoll = Promise.withResolvers();
      const adapter = createLinkupDescriptor({
        researchStateDir: dir,
        researchStateFile: stateFile,
        transport: {
          setTimeout: immediateTimer,
          clearTimeout: () => {},
          fetch: async (url, init) => {
            const method = init?.method ?? "GET";
            const pathname = new URL(url).pathname;
            if (method === "GET" && pathname.endsWith("/research/task-A")) {
              pollInFlight.resolve();
              await releasePoll.promise;
              return jsonRes({ status: "failed" });
            }
            throw new Error(`unexpected ${method} ${pathname}`);
          },
        },
      }).create({ env: { LINKUP_API_KEY: "k" } });

      const query = "stale failed vs successor";
      const hash = identityHashFor(adapter, query);
      await stateFile.write(hash, makeJobState("task-A", hash));

      const run = adapter.research.run.invoke({ query });
      await pollInFlight.promise;
      await stateFile.replace(hash, makeJobState("task-B", hash));
      releasePoll.resolve();

      await assert.rejects(
        run,
        (e) => e instanceof ApiError && e.statusCode === 500 && /failed/i.test(e.message),
      );
      assert.equal((await stateFile.read(hash))?.requestId, "task-B");
    }, { prefix: "linkup-595-" });
  });

  it("stale second not_found poll preserves successor B and still throws ApiError", async (t) => {
    await withTempDir(t, async (dir) => {
      const stateFile = createInMemoryAsyncJobStateFile();
      const secondPollInFlight = Promise.withResolvers();
      const releaseSecondPoll = Promise.withResolvers();
      const adapter = createLinkupDescriptor({
        researchStateDir: dir,
        researchStateFile: stateFile,
        transport: {
          setTimeout: immediateTimer,
          clearTimeout: () => {},
          fetch: async (url, init) => {
            const method = init?.method ?? "GET";
            const pathname = new URL(url).pathname;
            if (method === "POST") {
              return jsonRes({ id: "task-A2", status: "pending" });
            }
            if (method === "GET" && pathname.endsWith("/research/task-A1")) {
              return jsonRes({}, 404);
            }
            if (method === "GET" && pathname.endsWith("/research/task-A2")) {
              secondPollInFlight.resolve();
              await releaseSecondPoll.promise;
              return jsonRes({}, 404);
            }
            throw new Error(`unexpected ${method} ${pathname}`);
          },
        },
      }).create({ env: { LINKUP_API_KEY: "k" } });

      const query = "stale second 404 vs successor";
      const hash = identityHashFor(adapter, query);
      await stateFile.write(hash, makeJobState("task-A1", hash));

      const run = adapter.research.run.invoke({ query });
      await secondPollInFlight.promise;
      await stateFile.replace(hash, makeJobState("task-B", hash));
      releaseSecondPoll.resolve();

      await assert.rejects(
        run,
        (e) =>
          e instanceof ApiError &&
          e.statusCode === 500 &&
          /not found after recreation/i.test(e.message),
      );
      assert.equal((await stateFile.read(hash))?.requestId, "task-B");
    }, { prefix: "linkup-595-" });
  });

  it("completed poll for task A does not wait behind a live lock holder and preserves successor B", async (t) => {
    await withTempDir(t, async (dir) => {
      const stateFile = createInMemoryAsyncJobStateFile();
      const pollInFlight = Promise.withResolvers();
      const releasePoll = Promise.withResolvers();
      const waits = [];
      const adapter = createLinkupDescriptor({
        researchStateDir: dir,
        researchStateFile: stateFile,
        transport: {
          setTimeout: (cb, ms) => {
            if (ms <= 500) waits.push(ms);
            return setTimeout(cb, ms);
          },
          clearTimeout,
          fetch: async (url, init) => {
            const method = init?.method ?? "GET";
            const pathname = new URL(url).pathname;
            if (method === "GET" && pathname.endsWith("/research/task-A")) {
              pollInFlight.resolve();
              await releasePoll.promise;
              return jsonRes({
                status: "completed",
                output: { answer: "report-A", sources: [] },
              });
            }
            throw new Error(`unexpected ${method} ${pathname}`);
          },
        },
      }).create({ env: { LINKUP_API_KEY: "k" } });

      const query = "completed under live lock";
      const hash = identityHashFor(adapter, query);
      await stateFile.write(hash, makeJobState("task-A", hash));

      const held = Promise.withResolvers();
      const release = Promise.withResolvers();
      const run = adapter.research.run.invoke({ query });
      await pollInFlight.promise;
      const holder = withAsyncFileLock(
        dir,
        hash,
        async () => {
          await stateFile.replace(hash, makeJobState("task-B", hash));
          held.resolve();
          await release.promise;
        },
        { timeoutMs: 5000, staleMs: 600000, timeoutLabel: "synthetic holder" },
      );

      await held.promise;
      try {
        releasePoll.resolve();
        const result = await run;
        assert.equal(result.report, "report-A");
        assert.deepEqual(waits, []);
        assert.equal((await stateFile.read(hash))?.requestId, "task-B");
      } finally {
        releasePoll.resolve();
        release.resolve();
        await holder;
      }
    }, { prefix: "linkup-595-" });
  });

  it("abort after recreation state removal skips POST and restores prior state", async (t) => {
    await withTempDir(t, async (dir) => {
      const backing = createInMemoryAsyncJobStateFile();
      const controller = new AbortController();
      const ledger = [];
      let removeCalls = 0;
      const stateFile = {
        read: (h) => backing.read(h),
        write: (h, s) => backing.write(h, s),
        remove: async (h) => {
          removeCalls += 1;
          await backing.remove(h);
          controller.abort();
        },
      };
      const adapter = createLinkupDescriptor({
        researchStateDir: dir,
        researchStateFile: stateFile,
        transport: {
          setTimeout: immediateTimer,
          clearTimeout: () => {},
          fetch: async (url, init) => {
            const method = init?.method ?? "GET";
            const pathname = new URL(url).pathname;
            ledger.push([method, pathname]);
            if (method === "GET" && pathname.endsWith("/research/task-old")) {
              return jsonRes({}, 404);
            }
            if (method === "POST") {
              return jsonRes({ id: "task-new", status: "pending" });
            }
            throw new Error(`unexpected ${method} ${pathname}`);
          },
        },
      }).create({ env: { LINKUP_API_KEY: "k" } });

      const query = "abort after recreation remove";
      const hash = identityHashFor(adapter, query);
      await backing.write(hash, makeJobState("task-old", hash));

      await assert.rejects(
        adapter.research.run.invoke({ query }, controller.signal),
        (e) => e instanceof TimeoutError,
      );
      assert.equal(removeCalls, 1);
      assert.equal(ledger.filter(([m]) => m === "POST").length, 0);
      assert.equal((await backing.read(hash))?.requestId, "task-old");
    }, { prefix: "linkup-595-" });
  });

  it("abort after recreation state removal does not overwrite a concurrent successor", async (t) => {
    await withTempDir(t, async (dir) => {
      const backing = createInMemoryAsyncJobStateFile();
      const controller = new AbortController();
      const ledger = [];
      let removeCalls = 0;
      const stateFile = {
        read: (h) => backing.read(h),
        write: (h, s) => backing.write(h, s),
        remove: async (h) => {
          removeCalls += 1;
          await backing.remove(h);
          await backing.write(h, makeJobState("task-B", h));
          controller.abort();
        },
      };
      const adapter = createLinkupDescriptor({
        researchStateDir: dir,
        researchStateFile: stateFile,
        transport: {
          setTimeout: immediateTimer,
          clearTimeout: () => {},
          fetch: async (url, init) => {
            const method = init?.method ?? "GET";
            const pathname = new URL(url).pathname;
            ledger.push([method, pathname]);
            if (method === "GET" && pathname.endsWith("/research/task-old")) {
              return jsonRes({}, 404);
            }
            if (method === "POST") {
              return jsonRes({ id: "task-new", status: "pending" });
            }
            throw new Error(`unexpected ${method} ${pathname}`);
          },
        },
      }).create({ env: { LINKUP_API_KEY: "k" } });

      const query = "abort after remove eexist";
      const hash = identityHashFor(adapter, query);
      await backing.write(hash, makeJobState("task-old", hash));

      await assert.rejects(
        adapter.research.run.invoke({ query }, controller.signal),
        (e) => e instanceof TimeoutError,
      );
      assert.equal(removeCalls, 1);
      assert.equal(ledger.filter(([m]) => m === "POST").length, 0);
      assert.equal((await backing.read(hash))?.requestId, "task-B");
    }, { prefix: "linkup-595-" });
  });

  it("abort between recreation lock read and removal skips remove and POST", async (t) => {
    await withTempDir(t, async (dir) => {
      const backing = createInMemoryAsyncJobStateFile();
      const controller = new AbortController();
      const ledger = [];
      let readCount = 0;
      let removeCalls = 0;
      const stateFile = {
        read: async (h) => {
          readCount += 1;
          const saved = await backing.read(h);
          if (readCount === 2) controller.abort();
          return saved;
        },
        write: (h, s) => backing.write(h, s),
        remove: async (h) => {
          removeCalls += 1;
          await backing.remove(h);
        },
      };
      const adapter = createLinkupDescriptor({
        researchStateDir: dir,
        researchStateFile: stateFile,
        transport: {
          setTimeout: immediateTimer,
          clearTimeout: () => {},
          fetch: async (url, init) => {
            const method = init?.method ?? "GET";
            const pathname = new URL(url).pathname;
            ledger.push([method, pathname]);
            if (method === "GET" && pathname.endsWith("/research/task-old")) {
              return jsonRes({}, 404);
            }
            if (method === "POST") {
              return jsonRes({ id: "task-new", status: "pending" });
            }
            throw new Error(`unexpected ${method} ${pathname}`);
          },
        },
      }).create({ env: { LINKUP_API_KEY: "k" } });

      const query = "abort after recreation read";
      const hash = identityHashFor(adapter, query);
      await backing.write(hash, makeJobState("task-old", hash));

      await assert.rejects(
        adapter.research.run.invoke({ query }, controller.signal),
        (e) => e instanceof TimeoutError,
      );
      assert.equal(readCount, 2);
      assert.equal(removeCalls, 0);
      assert.equal(ledger.filter(([m]) => m === "POST").length, 0);
      assert.equal((await backing.read(hash))?.requestId, "task-old");
    }, { prefix: "linkup-595-" });
  });

  it("abort during initial create lock read skips POST", async (t) => {
    await withTempDir(t, async (dir) => {
      const backing = createInMemoryAsyncJobStateFile();
      const controller = new AbortController();
      const ledger = [];
      let readCount = 0;
      const stateFile = {
        read: async (h) => {
          readCount += 1;
          const saved = await backing.read(h);
          if (readCount === 2) controller.abort();
          return saved;
        },
        write: (h, s) => backing.write(h, s),
        remove: (h) => backing.remove(h),
      };
      const adapter = createLinkupDescriptor({
        researchStateDir: dir,
        researchStateFile: stateFile,
        transport: {
          setTimeout: immediateTimer,
          clearTimeout: () => {},
          fetch: async (url, init) => {
            const method = init?.method ?? "GET";
            ledger.push([method, new URL(url).pathname]);
            return jsonRes({ id: "task-new", status: "pending" });
          },
        },
      }).create({ env: { LINKUP_API_KEY: "k" } });

      const query = "abort initial create read";
      const hash = identityHashFor(adapter, query);

      await assert.rejects(
        adapter.research.run.invoke({ query }, controller.signal),
        (e) => e instanceof TimeoutError,
      );
      assert.equal(readCount, 2);
      assert.equal(ledger.filter(([m]) => m === "POST").length, 0);
      assert.equal(await backing.read(hash), null);
    }, { prefix: "linkup-595-" });
  });

  it("abort while waiting for initial create lock rejects and skips POST", async (t) => {
    await withTempDir(t, async (dir) => {
      const stateFile = createInMemoryAsyncJobStateFile();
      const controller = new AbortController();
      const waiting = Promise.withResolvers();
      const ledger = [];
      const adapter = createLinkupDescriptor({
        researchStateDir: dir,
        researchStateFile: stateFile,
        transport: {
          setTimeout: (cb, ms) => {
            if (ms <= 500) waiting.resolve();
            return setTimeout(cb, ms);
          },
          clearTimeout,
          fetch: async (url, init) => {
            ledger.push([init?.method ?? "GET", new URL(url).pathname]);
            return jsonRes({ id: "task-new", status: "pending" });
          },
        },
      }).create({ env: { LINKUP_API_KEY: "k" } });

      const query = "abort initial lock wait";
      const hash = identityHashFor(adapter, query);
      const held = Promise.withResolvers();
      const release = Promise.withResolvers();
      const holder = withAsyncFileLock(
        dir,
        hash,
        async () => {
          held.resolve();
          await release.promise;
        },
        { timeoutMs: 5000, staleMs: 600000, timeoutLabel: "synthetic holder" },
      );

      await held.promise;
      try {
        const run = adapter.research.run.invoke({ query }, controller.signal);
        await waiting.promise;
        controller.abort();
        await assert.rejects(run, LockTimeoutError);
        assert.equal(ledger.filter(([m]) => m === "POST").length, 0);
        assert.equal(await stateFile.read(hash), null);
      } finally {
        release.resolve();
        await holder;
      }
    }, { prefix: "linkup-595-" });
  });

  it("abort while waiting for recreation lock rejects, retains prior state, and skips POST", async (t) => {
    await withTempDir(t, async (dir) => {
      const stateFile = createInMemoryAsyncJobStateFile();
      const controller = new AbortController();
      const pollStarted = Promise.withResolvers();
      const releasePoll = Promise.withResolvers();
      const waiting = Promise.withResolvers();
      const ledger = [];
      const adapter = createLinkupDescriptor({
        researchStateDir: dir,
        researchStateFile: stateFile,
        transport: {
          setTimeout: (cb, ms) => {
            if (ms <= 500 && ledger.some(([m]) => m === "GET")) waiting.resolve();
            return setTimeout(cb, ms);
          },
          clearTimeout,
          fetch: async (url, init) => {
            const method = init?.method ?? "GET";
            const pathname = new URL(url).pathname;
            ledger.push([method, pathname]);
            if (method === "GET" && pathname.endsWith("/research/task-old")) {
              pollStarted.resolve();
              await releasePoll.promise;
              return jsonRes({}, 404);
            }
            return jsonRes({ id: "task-new", status: "pending" });
          },
        },
      }).create({ env: { LINKUP_API_KEY: "k" } });

      const query = "abort recreation lock wait";
      const hash = identityHashFor(adapter, query);
      await stateFile.write(hash, makeJobState("task-old", hash));

      const held = Promise.withResolvers();
      const release = Promise.withResolvers();
      const run = adapter.research.run.invoke({ query }, controller.signal);
      await pollStarted.promise;
      const holder = withAsyncFileLock(
        dir,
        hash,
        async () => {
          held.resolve();
          await release.promise;
        },
        { timeoutMs: 5000, staleMs: 600000, timeoutLabel: "synthetic holder" },
      );
      await held.promise;
      try {
        releasePoll.resolve();
        await waiting.promise;
        controller.abort();
        await assert.rejects(run, LockTimeoutError);
        assert.equal(ledger.filter(([m]) => m === "POST").length, 0);
        assert.equal((await stateFile.read(hash))?.requestId, "task-old");
      } finally {
        releasePoll.resolve();
        release.resolve();
        await holder;
      }
    }, { prefix: "linkup-595-" });
  });

  it("pre-aborted invoke makes no POST or GET requests", async (t) => {
    await withTempDir(t, async (dir) => {
      for (const seeded of [false, true]) {
        const stateFile = createInMemoryAsyncJobStateFile();
        const ledger = [];
        const adapter = createLinkupDescriptor({
          researchStateDir: dir,
          researchStateFile: stateFile,
          transport: {
            setTimeout: immediateTimer,
            clearTimeout: () => {},
            fetch: async (url, init) => {
              ledger.push([init?.method ?? "GET", new URL(url).pathname]);
              return jsonRes({ id: "task-x", status: "pending" });
            },
          },
        }).create({ env: { LINKUP_API_KEY: "k" } });
        const query = `pre-aborted-${seeded}`;
        const hash = identityHashFor(adapter, query);
        if (seeded) await stateFile.write(hash, makeJobState("task-seed", hash));
        const controller = new AbortController();
        controller.abort();
        await assert.rejects(
          adapter.research.run.invoke({ query }, controller.signal),
          seeded ? TimeoutError : LockTimeoutError,
        );
        assert.deepEqual(ledger, []);
      }
    }, { prefix: "linkup-595-" });
  });

  it("terminal completed poll without successor removes state and returns report", async (t) => {
    await withTempDir(t, async (dir) => {
      const stateFile = createInMemoryAsyncJobStateFile();
      const ledger = [];
      let polls = 0;
      const adapter = createLinkupDescriptor({
        researchStateDir: dir,
        researchStateFile: stateFile,
        transport: {
          setTimeout: immediateTimer,
          clearTimeout: () => {},
          fetch: async (url, init) => {
            const method = init?.method ?? "GET";
            const pathname = new URL(url).pathname;
            ledger.push([method, pathname]);
            if (method === "POST") return jsonRes({ id: "job-1", status: "pending" });
            polls += 1;
            if (polls === 1) return jsonRes({ status: "pending" });
            return jsonRes({ status: "completed", output: { answer: "clean-ok", sources: [] } });
          },
        },
      }).create({ env: { LINKUP_API_KEY: "k" } });

      const query = "clean no successor";
      const hash = identityHashFor(adapter, query);
      const result = await adapter.research.run.invoke({ query });
      assert.equal(result.report, "clean-ok");
      assert.equal(ledger.filter(([m]) => m === "POST").length, 1);
      assert.equal(ledger.filter(([m]) => m === "GET").length, 2);
      assert.equal(await stateFile.read(hash), null);
    }, { prefix: "linkup-595-" });
  });

  it("terminal failed poll without successor removes state and throws ApiError", async (t) => {
    await withTempDir(t, async (dir) => {
      const stateFile = createInMemoryAsyncJobStateFile();
      const adapter = createLinkupDescriptor({
        researchStateDir: dir,
        researchStateFile: stateFile,
        transport: {
          setTimeout: immediateTimer,
          clearTimeout: () => {},
          fetch: async (_url, init) => {
            if ((init?.method ?? "GET") === "POST") {
              return jsonRes({ id: "job-fail", status: "pending" });
            }
            return jsonRes({ status: "failed", error: "secret" });
          },
        },
      }).create({ env: { LINKUP_API_KEY: "k" } });

      const query = "failed no successor";
      const hash = identityHashFor(adapter, query);
      await assert.rejects(
        adapter.research.run.invoke({ query }),
        (e) => e instanceof ApiError && e.statusCode === 500 && !e.message.includes("secret"),
      );
      assert.equal(await stateFile.read(hash), null);
    }, { prefix: "linkup-595-" });
  });

  it("not_found once without abort recreates task and completes with empty state", async (t) => {
    await withTempDir(t, async (dir) => {
      const stateFile = createInMemoryAsyncJobStateFile();
      const ledger = [];
      let posts = 0;
      const adapter = createLinkupDescriptor({
        researchStateDir: dir,
        researchStateFile: stateFile,
        transport: {
          setTimeout: immediateTimer,
          clearTimeout: () => {},
          fetch: async (url, init) => {
            const method = init?.method ?? "GET";
            const pathname = new URL(url).pathname;
            ledger.push([method, pathname]);
            if (method === "POST") {
              posts += 1;
              return jsonRes({ id: `job-${posts}`, status: "pending" });
            }
            if (pathname.endsWith("/job-1")) return jsonRes({}, 404);
            return jsonRes({
              status: "completed",
              output: { answer: "recreated-ok", sources: [] },
            });
          },
        },
      }).create({ env: { LINKUP_API_KEY: "k" } });

      const query = "not found once control";
      const hash = identityHashFor(adapter, query);
      const result = await adapter.research.run.invoke({ query });
      assert.equal(result.report, "recreated-ok");
      assert.equal(ledger.filter(([m]) => m === "POST").length, 2);
      assert.equal(ledger.filter(([m]) => m === "GET").length, 2);
      assert.equal(await stateFile.read(hash), null);
    }, { prefix: "linkup-595-" });
  });

  it("stale completed poll leaves empty state untouched", async (t) => {
    await withTempDir(t, async (dir) => {
      const stateFile = createInMemoryAsyncJobStateFile();
      const adapter = createLinkupDescriptor({
        researchStateDir: dir,
        researchStateFile: stateFile,
        transport: {
          setTimeout: immediateTimer,
          clearTimeout: () => {},
          fetch: async (url, init) => {
            if ((init?.method ?? "GET") === "GET" && new URL(url).pathname.endsWith("/research/task-A")) {
              return jsonRes({
                status: "completed",
                output: { answer: "report-empty", sources: [] },
              });
            }
            throw new Error(`unexpected ${init?.method} ${url}`);
          },
        },
      }).create({ env: { LINKUP_API_KEY: "k" } });

      const query = "stale completed empty state";
      const hash = identityHashFor(adapter, query);
      await stateFile.write(hash, makeJobState("task-A", hash));
      const origRead = stateFile.read.bind(stateFile);
      let cleared = false;
      stateFile.read = async (h) => {
        const val = await origRead(h);
        if (!cleared) {
          cleared = true;
          await stateFile.remove(h);
        }
        return val;
      };
      const result = await adapter.research.run.invoke({ query });
      assert.equal(result.report, "report-empty");
      assert.equal(await stateFile.read(hash), null);
    }, { prefix: "linkup-595-" });
  });
});

// ---------------------------------------------------------------------------
// Research not_found adopt vs recreation budget (#670)
// ---------------------------------------------------------------------------

describe("Linkup Research not_found adopt vs recreation budget (#670)", () => {
  // Local inline wrapper models peer publishing between poll 404 and lock
  // read; no shared helper in tests/helpers/ wraps AsyncJobStateFile swaps.
  function makeLinkupAdoptScenario(dir, { swapOn = {}, notFoundIds = new Set() } = {}) {
    const inner = createInMemoryAsyncJobStateFile();
    const removedIds = [];
    const pendingSwaps = [];
    const stateFile = {
      async read(h) {
        const s = await inner.read(h);
        if (pendingSwaps.length > 0 && s !== null) {
          const nextId = pendingSwaps.shift();
          const swapped = { ...s, requestId: nextId };
          await inner.replace(h, swapped);
          return swapped;
        }
        return s;
      },
      write: (h, s) => inner.write(h, s),
      remove: async (h) => {
        const cur = await inner.read(h);
        removedIds.push(cur?.requestId ?? null);
        return inner.remove(h);
      },
    };
    const posts = [];
    const gets = [];
    const adapter = createLinkupDescriptor({
      researchStateDir: dir,
      researchStateFile: stateFile,
      transport: {
        setTimeout: (cb) => {
          setImmediate(cb);
          return 0;
        },
        clearTimeout: () => {},
        env: { LINKUP_TIMEOUT: "5000", LINKUP_RESEARCH_POLL_INTERVAL_MS: "0" },
        fetch: async (url, init) => {
          const method = init?.method ?? "GET";
          const u = String(url);
          if (method === "POST" && u.endsWith("/research")) {
            const n = posts.length + 1;
            const id = n === 1 ? "task-A" : `task-C${n}`;
            posts.push(id);
            return jsonRes({ id, status: "pending" });
          }
          const id = u.split("/research/")[1];
          gets.push(id);
          if (swapOn[id]) pendingSwaps.push(swapOn[id]);
          if (notFoundIds.has(id)) return new Response("nf", { status: 404 });
          return jsonRes({
            status: "completed",
            output: { answer: `report-for-${id}`, sources: [] },
          });
        },
      },
    }).create({ env: { LINKUP_API_KEY: "k" } });
    const identity = adapter.research.run.cacheIdentity({ query: "q" });
    const hash = computeAsyncJobStateHash({
      provider: identity.provider,
      capability: identity.capability,
      credentialFingerprint: identity.credentialFingerprint,
      request: identity.request,
    });
    return { adapter, inner, hash, posts, gets, removedIds };
  }

  it("adopt-then-404 creates one replacement task C2 and resolves C2's report", async (t) => {
    await withTempDir(t, async (dir) => {
      const s = makeLinkupAdoptScenario(dir, {
        swapOn: { "task-A": "task-B" },
        notFoundIds: new Set(["task-A", "task-B"]),
      });
      const result = await s.adapter.research.run.invoke({ query: "q" });
      assert.equal(result.report, "report-for-task-C2");
      assert.deepEqual(s.posts, ["task-A", "task-C2"]);
      assert.deepEqual(s.gets, ["task-A", "task-B", "task-C2"]);
      assert.equal(await s.inner.read(s.hash), null);
    }, { prefix: "linkup-670-" });
  });

  it("adopt-then-404 followed by second adopt D does not delete peer state or POST", async (t) => {
    await withTempDir(t, async (dir) => {
      const s = makeLinkupAdoptScenario(dir, {
        swapOn: { "task-A": "task-B", "task-B": "task-D" },
        notFoundIds: new Set(["task-A", "task-B"]),
      });
      const result = await s.adapter.research.run.invoke({ query: "q" });
      assert.equal(result.report, "report-for-task-D");
      assert.deepEqual(s.posts, ["task-A"]);
      assert.deepEqual(s.gets, ["task-A", "task-B", "task-D"]);
      assert.deepEqual(s.removedIds, ["task-D"]);
    }, { prefix: "linkup-670-" });
  });

  it("adopt-then-404 then own-recreated C2 also 404s terminates after one replacement POST", async (t) => {
    await withTempDir(t, async (dir) => {
      const s = makeLinkupAdoptScenario(dir, {
        swapOn: { "task-A": "task-B" },
        notFoundIds: new Set(["task-A", "task-B", "task-C2"]),
      });
      await assert.rejects(
        () => s.adapter.research.run.invoke({ query: "q" }),
        (e) =>
          e instanceof ApiError &&
          e.statusCode === 500 &&
          e.retryable === false &&
          /not found after recreation/i.test(e.message),
      );
      assert.deepEqual(s.posts, ["task-A", "task-C2"]);
      assert.deepEqual(s.gets, ["task-A", "task-B", "task-C2"]);
      assert.equal(await s.inner.read(s.hash), null);
    }, { prefix: "linkup-670-" });
  });

  it("adopt-then-completed resolves B's report without replacement POST", async (t) => {
    await withTempDir(t, async (dir) => {
      const s = makeLinkupAdoptScenario(dir, {
        swapOn: { "task-A": "task-B" },
        notFoundIds: new Set(["task-A"]),
      });
      const result = await s.adapter.research.run.invoke({ query: "q" });
      assert.equal(result.report, "report-for-task-B");
      assert.deepEqual(s.posts, ["task-A"]);
      assert.deepEqual(s.gets, ["task-A", "task-B"]);
      assert.deepEqual(s.removedIds, ["task-B"]);
    }, { prefix: "linkup-670-" });
  });

  it("own-recreate-baseline creates one replacement task C2 and resolves C2's report", async (t) => {
    await withTempDir(t, async (dir) => {
      const s = makeLinkupAdoptScenario(dir, {
        notFoundIds: new Set(["task-A"]),
      });
      const result = await s.adapter.research.run.invoke({ query: "q" });
      assert.equal(result.report, "report-for-task-C2");
      assert.deepEqual(s.posts, ["task-A", "task-C2"]);
      assert.deepEqual(s.gets, ["task-A", "task-C2"]);
      assert.deepEqual(s.removedIds, ["task-A", "task-C2"]);
    }, { prefix: "linkup-670-" });
  });
});
