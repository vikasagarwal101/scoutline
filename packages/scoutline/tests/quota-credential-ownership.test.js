import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { buildQuotaDashboard } from "../dist/commands/quota.js";

const fingerprint = (key) => createHash("sha256").update(key).digest("hex");

test("a fresh snapshot belonging to another credential cannot hide a failed quota probe", async () => {
  const failure = new Error("synthetic quota failure");
  const descriptor = {
    id: "tavily",
    credentialEnvVars: ["TAVILY_API_KEY"],
    isConfigured: () => true,
    capabilities: () => new Set(["quota"]),
    create: () => ({ quota: { invoke: async () => { throw failure; } } }),
  };
  await assert.rejects(buildQuotaDashboard({
    allProviders: false,
    effectiveProvider: "tavily",
    descriptors: [descriptor],
    env: { TAVILY_API_KEY: "synthetic-account-b" },
    sleep: async () => {}, random: () => 0,
    quotaSnapshot: { version: 1, quota: { tavily: {
      observedAt: 1000,
      credentialFingerprint: fingerprint("synthetic-account-a"),
      categories: [{ name: "search", unit: "requests", current: { remainingPercent: 0 } }],
    } } },
    now: () => 1000,
  }), failure);
});

test("routing treats another credential's exhausted snapshot as neutral", async () => {
  const { resolveEffectiveProvider } = await import("../dist/providers/selection.js");
  const descriptors = ["tavily", "brave"].map((id) => ({
    id, credentialEnvVars: [id === "tavily" ? "TAVILY_API_KEY" : "BRAVE_SEARCH_API_KEY"],
    isConfigured: () => true, capabilities: () => new Set(["search"]),
  }));
  const state = { version: 1, quota: { tavily: {
    observedAt: 1000, credentialFingerprint: fingerprint("synthetic-account-a"),
    categories: [{ name: "search", unit: "requests", current: { remainingPercent: 0 } }],
  } } };
  assert.equal(resolveEffectiveProvider({ env: { TAVILY_API_KEY: "synthetic-account-b", BRAVE_SEARCH_API_KEY: "synthetic-brave" }, capabilityId: "search", descriptors, registryOrder: ["tavily", "brave"], quotaSnapshot: state, now: 1000 }), "tavily");
});

test("doctor does not report or rank another credential's exhausted snapshot", async () => {
  const { buildDiagnosticsReport } = await import("../dist/commands/doctor.js");
  const descriptor = { id: "tavily", credentialEnvVars: ["TAVILY_API_KEY"], isConfigured: () => true,
    capabilities: () => new Set(["search", "quota", "diagnostics"]),
    create: () => ({ diagnostics: { invoke: async () => ({}) } }) };
  const report = await buildDiagnosticsReport({ noTools: false, effectiveProvider: "tavily", descriptors: [descriptor],
    env: { TAVILY_API_KEY: "synthetic-account-b" }, sleep: async () => {}, random: () => 0, now: () => 1000,
    quotaSnapshot: { version: 1, quota: { tavily: { observedAt: 1000,
      credentialFingerprint: fingerprint("synthetic-account-a"),
      categories: [{ name: "search", unit: "requests", current: { remainingPercent: 0 } }] } } } });
  const row = report.providers.find((entry) => entry.provider === "tavily");
  assert.equal(row.availability, "ok");
  assert.deepEqual(row.quota, { source: "none", authoritative: false });
  assert.ok(report.availableProviders.includes("tavily"));
});

test("a successful refresh publishes its owner without carrying another account's pending usage", async () => {
  const { createInMemoryQuotaStore, refreshQuotaSnapshots } = await import("../dist/lib/quota-store.js");
  const store = createInMemoryQuotaStore({ version: 1, quota: { tavily: { observedAt: 1,
    credentialFingerprint: fingerprint("synthetic-account-a"), locallyUpdatedAt: 2,
    decrementedSinceObserved: { search: 4 },
    categories: [{ name: "search", unit: "requests", current: { used: 5, limit: 100 } }] } } });
  const descriptor = { id: "tavily", credentialEnvVars: ["TAVILY_API_KEY"], isConfigured: () => true,
    capabilities: () => new Set(["quota"]), create: () => ({ quota: { invoke: async () => ({ categories: [
      { name: "search", unit: "requests", current: { used: 1, limit: 100 } },
    ] }) } }) };
  await refreshQuotaSnapshots({ descriptors: [descriptor], env: { TAVILY_API_KEY: "synthetic-account-b" }, store, force: true, now: () => 1000 });
  const result = (await store.read()).quota.tavily;
  assert.equal(result.credentialFingerprint, fingerprint("synthetic-account-b"));
  assert.equal(result.categories[0].current.used, 1);
  assert.equal(result.decrementedSinceObserved, undefined);
});

test("quota identity follows each provider's actual trim and alias resolution", async () => {
  const { quotaCredentialFingerprint: identify } = await import("../dist/lib/quota-identity.js");
  assert.equal(identify({ id: "jina" }, { JINA_API_KEY: "  synthetic-jina  " }), fingerprint("synthetic-jina"));
  assert.equal(identify({ id: "searchapi" }, { SEARCHAPI_API_KEY: "  ", SERPAPI_API_KEY: "  synthetic-search  " }), fingerprint("synthetic-search"));
  assert.equal(identify({ id: "tavily" }, { TAVILY_API_KEY: "  synthetic-tavily  " }), fingerprint("  synthetic-tavily  "));
  assert.equal(identify({ id: "zai" }, { Z_AI_API_KEY: " ", ZAI_API_KEY: "synthetic-alias" }), fingerprint("synthetic-alias"));
  assert.equal(identify({ id: "unknown", credentialEnvVars: ["FAKE_KEY"] }, { FAKE_KEY: "synthetic" }), undefined);
});

test("refresh retains the credential view used by its in-flight probe", async () => {
  const { createInMemoryQuotaStore, refreshQuotaSnapshots } = await import("../dist/lib/quota-store.js");
  const env = { TAVILY_API_KEY: "synthetic-account-a" };
  const store = createInMemoryQuotaStore();
  const descriptor = { id: "tavily", isConfigured: () => true, capabilities: () => new Set(["quota"]),
    create: ({ env: captured }) => ({ quota: { invoke: async () => {
      assert.equal(captured.TAVILY_API_KEY, "synthetic-account-a");
      env.TAVILY_API_KEY = "synthetic-account-b";
      assert.equal(captured.TAVILY_API_KEY, "synthetic-account-a");
      return { categories: [] };
    } } }) };
  await refreshQuotaSnapshots({ descriptors: [descriptor], env, store, force: true });
  assert.equal((await store.read()).quota.tavily?.credentialFingerprint, fingerprint("synthetic-account-a"));
});

test("consumption respects owner and does not replace newer observations", async () => {
  const { createInMemoryQuotaStore } = await import("../dist/lib/quota-store.js");
  const a = fingerprint("synthetic-account-a"), b = fingerprint("synthetic-account-b");
  const store = createInMemoryQuotaStore({ version: 1, quota: { tavily: { observedAt: 100,
    credentialFingerprint: a, categories: [{ name: "search", unit: "requests", current: { used: 1, limit: 100 } }] } } });
  const delta = { category: "search", unit: "requests", amount: { kind: "exact", value: 1 } };
  await store.writeConsumption("tavily", delta, 101, a);
  assert.equal((await store.read()).quota.tavily.credentialFingerprint, a);
  assert.equal((await store.read()).quota.tavily.categories[0].current.used, 2);
  await store.writeConsumption("tavily", delta, 102, b);
  let snapshot = (await store.read()).quota.tavily;
  assert.equal(snapshot.credentialFingerprint, b);
  assert.equal(snapshot.observedAt, 0);
  await store.writeObserved("tavily", { observedAt: 104, credentialFingerprint: b, categories: [] });
  await store.writeConsumption("tavily", delta, 103, a);
  snapshot = (await store.read()).quota.tavily;
  assert.equal(snapshot.credentialFingerprint, b);
  assert.equal(snapshot.observedAt, 104);
});

test("search consumption carries captured identity to the quota sink", async () => {
  const { executeSearch } = await import("../dist/lib/execution.js");
  const { createQuotaStoreConsumptionSink } = await import("../dist/lib/consumption.js");
  const { createInMemoryQuotaStore } = await import("../dist/lib/quota-store.js");
  const owner = fingerprint("synthetic-account-a");
  const store = createInMemoryQuotaStore({ version: 1, quota: { tavily: { observedAt: 100,
    credentialFingerprint: owner, categories: [{ name: "search", unit: "requests", current: { used: 1, limit: 100 } }] } } });
  const capability = { validate() {}, cacheIdentity: () => ({ provider: "tavily", capability: "search", credentialFingerprint: owner, request: { query: "synthetic" } }), invoke: async () => [] };
  const cache = { get: async () => null, set: async () => {} };
  await executeSearch(capability, { query: "synthetic" }, { noCache: true }, { cache, sleep: async () => {}, random: () => 0, now: () => 101, consume: createQuotaStoreConsumptionSink({ store }) });
  const snapshot = (await store.read()).quota.tavily;
  assert.equal(snapshot.credentialFingerprint, owner);
  assert.equal(snapshot.categories[0].current.used, 2);
});

test("an older observation does not erase newer consumption for another credential", async () => {
  const { createInMemoryQuotaStore } = await import("../dist/lib/quota-store.js");
  const a = fingerprint("synthetic-account-a"), b = fingerprint("synthetic-account-b");
  const store = createInMemoryQuotaStore();
  await store.writeConsumption("tavily", { category: "search", unit: "requests", amount: { kind: "exact", value: 1 } }, 102, b);
  await store.writeObserved("tavily", { observedAt: 101, credentialFingerprint: a, categories: [] });
  const snapshot = (await store.read()).quota.tavily;
  assert.equal(snapshot.credentialFingerprint, b);
  assert.equal(snapshot.decrementedSinceObserved.search, 1);
});

test("main owns credential view across asynchronous search cache and accounting", async () => {
  const { main } = await import("../dist/index.js");
  const { createTavilyDescriptor } = await import("../dist/providers/tavily/adapter.js");
  const { hermeticMainDeps } = await import("./helpers/hermetic-main.js");
  const original = { TAVILY_API_KEY: "synthetic-account-a" };
  let authorization; const events = []; let stderr = "";
  const descriptor = createTavilyDescriptor({ transport: { fetch: async (_url, options) => {
    authorization = options.headers.Authorization;
    return Response.json({ results: [] });
  } } });
  const invocation = { stdoutIsTTY: false, stdinIsTTY: false, environmentOutputMode: "data",
    readStdin: async () => "", writeStdout() {}, writeStderr: value => { stderr += value; },
    runQuietly: async fn => fn(), setExitCode() {} };
  const cache = { get: async () => { original.TAVILY_API_KEY = "synthetic-account-b"; return null; }, set: async () => {} };
  const code = await main(["search", "synthetic", "--provider", "tavily"], hermeticMainDeps({
    invocation, env: original, providerDescriptors: [descriptor], searchCache: cache,
    consume: { record: async event => { events.push(event); original.TAVILY_API_KEY = "synthetic-account-b"; } },
  }));
  assert.equal(code, 0, stderr);
  assert.equal(authorization, "Bearer synthetic-account-a");
  assert.equal(events.length, 1);
  assert.equal(events[0].credentialFingerprint, fingerprint("synthetic-account-a"));
});

test("legacy and mismatched entries are neutral while matching exhaustion ranks lower; pins and routing win", async () => {
  const { resolveEffectiveProvider } = await import("../dist/providers/selection.js");
  const env = { TAVILY_API_KEY: "synthetic-account-a", BRAVE_SEARCH_API_KEY: "synthetic-brave" };
  const descriptors = ["tavily", "brave"].map(id => ({ id, isConfigured: () => true, capabilities: () => new Set(["search"]) }));
  const entry = { observedAt: 1000, categories: [{ name: "search", unit: "requests", current: { remainingPercent: 0 } }] };
  const resolve = (snapshot, options = {}) => resolveEffectiveProvider({ env, capabilityId: "search", descriptors,
    registryOrder: ["tavily", "brave"], quotaSnapshot: snapshot, now: 1000, ...options });
  assert.equal(resolve({ version: 1, quota: { tavily: entry } }), "tavily");
  const matching = { version: 1, quota: { tavily: { ...entry, credentialFingerprint: fingerprint("synthetic-account-a") } } };
  assert.equal(resolve(matching), "brave");
  assert.equal(resolve(matching, { explicitProvider: "tavily" }), "tavily");
  assert.equal(resolve(matching, { routing: { search: ["tavily"] } }), "tavily");
  assert.equal(resolve(undefined), "zai");
});

test("cached operations preserve same-owner consumption", async () => {
  const { executeCachedOperation } = await import("../dist/lib/execution.js");
  const { createQuotaStoreConsumptionSink } = await import("../dist/lib/consumption.js");
  const { createInMemoryQuotaStore } = await import("../dist/lib/quota-store.js");
  const owner = fingerprint("synthetic-account-a");
  const store = createInMemoryQuotaStore({ version: 1, quota: { firecrawl: { observedAt: 100,
    credentialFingerprint: owner, categories: [{ name: "Credits", unit: "credits", current: { used: 1, limit: 100 } }] } } });
  const operation = { kind: "crawl", validate() {}, cacheIdentity: () => ({ provider: "firecrawl", capability: "crawl", credentialFingerprint: owner, request: {} }), decodeCached: () => null, invoke: async () => ({}) };
  await executeCachedOperation(operation, {}, { noCache: true }, { cache: { get: async () => null, set: async () => {} }, sleep: async () => {}, random: () => 0, now: () => 101, consume: createQuotaStoreConsumptionSink({ store }) });
  assert.equal((await store.read()).quota.firecrawl.locallyUpdatedAt, 101);
});

test("search emits owned consumption per attempt but never for zero count, cache hit, or pre-abort", async () => {
  const { executeSearch } = await import("../dist/lib/execution.js");
  const { NetworkError } = await import("../dist/lib/errors.js");
  const owner = fingerprint("synthetic-account-a"); let invokes = 0; const events = [];
  const capability = { validate() {}, cacheIdentity: () => ({ provider: "tavily", capability: "search", credentialFingerprint: owner, request: {} }),
    invoke: async () => { invokes++; if (invokes === 1) throw new NetworkError("synthetic"); return []; } };
  const deps = { cache: { get: async () => null, set: async () => {} }, sleep: async () => {}, random: () => 0, now: () => 1, consume: { record: async e => events.push(e) } };
  await executeSearch(capability, { query: "x" }, { noCache: true }, deps);
  assert.equal(invokes, 2); assert.deepEqual(events.map(e => [e.attempt, e.credentialFingerprint]), [[1, owner], [2, owner]]);
  events.length = 0; invokes = 0;
  await executeSearch(capability, { query: "x" }, { count: 0 }, deps);
  await executeSearch(capability, { query: "x" }, {}, { ...deps, cache: { get: async () => [], set: async () => {} } });
  const controller = new AbortController(); controller.abort();
  await assert.rejects(executeSearch(capability, { query: "x" }, { noCache: true, signal: controller.signal }, deps));
  assert.equal(invokes, 0); assert.deepEqual(events, []);
});

test("usage ledger does not serialize quota ownership metadata", async () => {
  const { emptyUsageLedger, mergeEventIntoLedger } = await import("../dist/lib/usage-ledger.js");
  const owner = fingerprint("synthetic-account-a");
  const ledger = mergeEventIntoLedger(emptyUsageLedger(), { provider: "tavily", capabilityId: "search", credentialFingerprint: owner, amount: { kind: "estimate", value: 1 }, attempt: 1, at: 1000 });
  assert.equal(ledger.days["1970-01-01"].tavily.search.attempts, 1);
  assert.ok(!JSON.stringify(ledger).includes(owner));
  assert.ok(!JSON.stringify(ledger).includes("credentialFingerprint"));
});

test("requirements lazy snapshot uses captured credential for ownership and selection", async () => {
  const { main } = await import("../dist/index.js");
  const { hermeticMainDeps } = await import("./helpers/hermetic-main.js");
  const contract = { schemaVersion: 1, question: "Synthetic?", requirements: { x: { question: "Synthetic?", schema: { enum: ["supported", "refuted", "disputed"] } } }, limits: { maxSearchAttempts: 1, deadlineMs: 5000 } };
  for (const [oldKey, expected] of [["synthetic-account-a", "zai"], ["synthetic-account-b", "tavily"]]) {
    const env = { Z_AI_API_KEY: "synthetic-account-b", TAVILY_API_KEY: "synthetic-tavily", TYPESAFE_API_KEY: "synthetic-judge", SCOUTLINE_JUDGE: "typesafe", SCOUTLINE_JUDGE_TRANSMIT: "1" };
    let selected, reads = 0, stderr = "";
    const descriptors = ["zai", "tavily"].map(id => ({ id, isConfigured: () => true, capabilities: () => new Set(["search"]) }));
    const deps = hermeticMainDeps({ env, providerDescriptors: descriptors,
      readRequirementsQuotaSnapshot: async () => { reads++; env.Z_AI_API_KEY = "synthetic-account-a"; return { version: 1, quota: { zai: { observedAt: Date.now(), credentialFingerprint: fingerprint(oldKey), categories: [{ name: "requests", unit: "requests", current: { remainingPercent: 0 } }] } } }; },
      requirementsRuntime: context => { selected = context.provider; throw new Error("synthetic-stop-before-transport"); },
      invocation: { stdoutIsTTY: false, stdinIsTTY: false, environmentOutputMode: "data", readStdin: async () => "", writeStdout() {}, writeStderr: s => { stderr += s; }, runQuietly: async fn => fn(), setExitCode() {} },
    });
    const code = await main(["investigate", "--requirements-json", JSON.stringify(contract), "--no-cache"], deps);
    assert.equal(code, 1, stderr); assert.equal(reads, 1); assert.equal(selected, expected);
  }
});

test("rotation preserves provider refresh cadence without attributing the old snapshot", async (t) => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os"); const { join } = await import("node:path");
  const { createDefaultQuotaStore, refreshQuotaSnapshots } = await import("../dist/lib/quota-store.js");
  const dir = await mkdtemp(join(tmpdir(), "quota-cadence-")); t.after(() => rm(dir, { recursive: true, force: true }));
  const filePath = join(dir, "state.json");
  const store = createDefaultQuotaStore({ filePath });
  const a = fingerprint("synthetic-account-a"), b = fingerprint("synthetic-account-b");
  await store.writeObserved("tavily", { observedAt: 1000, credentialFingerprint: a, categories: [{ name: "search", unit: "requests", current: { used: 9, limit: 10 } }] });
  await store.writeConsumption("tavily", { category: "search", unit: "requests", amount: { kind: "exact", value: 1 } }, 1001, b);
  const state = await createDefaultQuotaStore({ filePath }).read();
  assert.equal(state.quota.tavily.observedAt, 0);
  assert.equal(state.quota.tavily.credentialFingerprint, b);
  assert.equal(state.quota.tavily.decrementedSinceObserved.search, 1);
  let calls = 0;
  const descriptor = { id: "tavily", isConfigured: () => true, capabilities: () => new Set(["quota"]), create: () => ({ quota: { invoke: async () => { calls++; return { categories: [{ name: "search", unit: "requests", current: { used: 0, limit: 10 } }] }; } } }) };
  const options = { descriptors: [descriptor], env: { TAVILY_API_KEY: "synthetic-account-b" }, store, thresholdMs: 100, now: () => 1050 };
  await refreshQuotaSnapshots(options); assert.equal(calls, 0);
  await refreshQuotaSnapshots({ ...options, force: true }); assert.equal(calls, 1);
  assert.equal((await store.read()).quota.tavily.credentialFingerprint, b);
  assert.equal((await store.read()).quota.tavily.categories[0].current.used, 1);
  // Repeat the transition and allow the original cadence to expire.
  await store.writeObserved("tavily", { observedAt: 2000, credentialFingerprint: a, categories: [] });
  await store.writeConsumption("tavily", { category: "search", unit: "requests", amount: { kind: "exact", value: 1 } }, 2001, b);
  await refreshQuotaSnapshots({ ...options, now: () => 2101 }); assert.equal(calls, 2);
  assert.equal((await store.read()).quota.tavily.credentialFingerprint, b);
  assert.equal((await store.read()).quota.tavily.categories[0].current.used, 2);
});

test("an owner-matched consumption scaffold is never an authoritative quota observation", async () => {
  let calls = 0;
  const descriptor = { id: "tavily", isConfigured: () => true, capabilities: () => new Set(["quota"]), create: () => ({ quota: { invoke: async () => { calls++; return { provider: "tavily", status: "ok", categories: [] }; } } }) };
  const dashboard = await buildQuotaDashboard({ allProviders: false, effectiveProvider: "tavily", descriptors: [descriptor], env: { TAVILY_API_KEY: "synthetic-account-b" }, sleep: async () => {}, random: () => 0, now: () => 1001,
    quotaSnapshot: { version: 1, quota: { tavily: { observedAt: 0, lastProviderObservedAt: 1000, credentialFingerprint: fingerprint("synthetic-account-b"), categories: [] } } } });
  assert.equal(calls, 1); assert.equal(dashboard.providers[0].quotaSource.source, "live");
});

test("untrusted malformed identity strings cannot be persisted as ownership", async () => {
  const { createInMemoryQuotaStore } = await import("../dist/lib/quota-store.js");
  const store = createInMemoryQuotaStore();
  await store.writeObserved("tavily", { observedAt: 1, credentialFingerprint: "invalid-id", categories: [] });
  assert.equal((await store.read()).quota.tavily.credentialFingerprint, undefined);
  assert.ok(!JSON.stringify(await store.read()).includes("invalid-id"));
});

test("legacy unowned quota state is neutral and follows the existing cadence", async () => {
  const { createInMemoryQuotaStore, refreshQuotaSnapshots } = await import("../dist/lib/quota-store.js");
  const state = { version: 1, quota: { tavily: { observedAt: 1000, categories: [{ name: "search", unit: "requests", current: { remainingPercent: 0 } }] } } };
  const store = createInMemoryQuotaStore(state); let calls = 0;
  const descriptor = { id: "tavily", isConfigured: () => true, capabilities: () => new Set(["quota"]), create: () => ({ quota: { invoke: async () => { calls++; throw new Error("synthetic unavailable"); } } }) };
  await refreshQuotaSnapshots({ descriptors: [descriptor], env: { TAVILY_API_KEY: "synthetic-account-b" }, store, now: () => 1050, thresholdMs: 100 });
  assert.equal(calls, 0);
  await assert.rejects(buildQuotaDashboard({ allProviders: false, effectiveProvider: "tavily", descriptors: [descriptor], env: { TAVILY_API_KEY: "synthetic-account-b" }, sleep: async () => {}, random: () => 0, now: () => 1050, quotaSnapshot: state }), /synthetic unavailable/);
  assert.equal(calls, 1);
});

test("an in-flight refresh cannot overwrite later cross-account consumption and uses completion for cadence", async () => {
  const { createInMemoryQuotaStore, refreshQuotaSnapshots } = await import("../dist/lib/quota-store.js");
  const a = fingerprint("synthetic-account-a"), b = fingerprint("synthetic-account-b");
  const store = createInMemoryQuotaStore(); let clock = 100;
  const descriptor = { id: "tavily", isConfigured: () => true, capabilities: () => new Set(["quota"]), create: () => ({ quota: { invoke: async () => {
    await store.writeConsumption("tavily", { category: "search", unit: "requests", amount: { kind: "exact", value: 1 } }, 101, b);
    clock = 102; return { categories: [] };
  } } }) };
  await refreshQuotaSnapshots({ descriptors: [descriptor], env: { TAVILY_API_KEY: "synthetic-account-a" }, store, force: true, now: () => clock });
  assert.equal((await store.read()).quota.tavily.credentialFingerprint, b);
  const cleanStore = createInMemoryQuotaStore(); clock = 200;
  const cleanDescriptor = { ...descriptor, create: () => ({ quota: { invoke: async () => { clock = 210; return { categories: [] }; } } }) };
  await refreshQuotaSnapshots({ descriptors: [cleanDescriptor], env: { TAVILY_API_KEY: "synthetic-account-a" }, store: cleanStore, force: true, now: () => clock });
  assert.equal((await cleanStore.read()).quota.tavily.observedAt, 210);
  assert.equal((await cleanStore.read()).quota.tavily.credentialFingerprint, a);
});

test("a successful losing refresh advances only the provider cadence marker", async () => {
  const { createInMemoryQuotaStore, refreshQuotaSnapshots } = await import("../dist/lib/quota-store.js");
  const a = fingerprint("synthetic-account-a"), b = fingerprint("synthetic-account-b");
  const store = createInMemoryQuotaStore({ version: 1, quota: { tavily: { observedAt: 800, credentialFingerprint: a, categories: [] } } });
  let clock = 1000, bCalls = 0;
  const aDescriptor = { id: "tavily", isConfigured: () => true, capabilities: () => new Set(["quota"]), create: () => ({ quota: { invoke: async () => {
    await store.writeConsumption("tavily", { category: "search", unit: "requests", amount: { kind: "exact", value: 1 } }, 1001, b);
    clock = 1010; return { categories: [{ name: "search", unit: "requests", current: { used: 99, limit: 100 } }] };
  } } }) };
  await refreshQuotaSnapshots({ descriptors: [aDescriptor], env: { TAVILY_API_KEY: "synthetic-account-a" }, store, force: true, now: () => clock });
  const pending = (await store.read()).quota.tavily;
  assert.equal(pending.credentialFingerprint, b); assert.equal(pending.observedAt, 0);
  assert.deepEqual(pending.categories, []); assert.equal(pending.decrementedSinceObserved.search, 1);
  assert.equal(pending.lastProviderObservedAt, 1010);
  const bDescriptor = { ...aDescriptor, create: () => ({ quota: { invoke: async () => { bCalls++; return { categories: [] }; } } }) };
  const options = { descriptors: [bDescriptor], env: { TAVILY_API_KEY: "synthetic-account-b" }, store, thresholdMs: 100, now: () => 1011 };
  await refreshQuotaSnapshots(options); assert.equal(bCalls, 0);
  await refreshQuotaSnapshots({ ...options, now: () => 1111 }); assert.equal(bCalls, 1);
});

test("local consumption and failed refresh do not advance the successful cadence marker", async () => {
  const { createInMemoryQuotaStore, refreshQuotaSnapshots } = await import("../dist/lib/quota-store.js");
  const a = fingerprint("synthetic-account-a"), b = fingerprint("synthetic-account-b");
  const store = createInMemoryQuotaStore({ version: 1, quota: { tavily: { observedAt: 800, credentialFingerprint: a, categories: [] } } });
  const delta = { category: "search", unit: "requests", amount: { kind: "exact", value: 1 } };
  await store.writeConsumption("tavily", delta, 1001, b);
  await store.writeConsumption("tavily", delta, 1002, b);
  assert.equal((await store.read()).quota.tavily.lastProviderObservedAt, 800);
  const descriptor = { id: "tavily", isConfigured: () => true, capabilities: () => new Set(["quota"]), create: () => ({ quota: { invoke: async () => { throw new Error("synthetic failure"); } } }) };
  await refreshQuotaSnapshots({ descriptors: [descriptor], env: { TAVILY_API_KEY: "synthetic-account-b" }, store, force: true, now: () => 1010 });
  const snapshot = (await store.read()).quota.tavily;
  assert.equal(snapshot.lastProviderObservedAt, 800); assert.equal(snapshot.decrementedSinceObserved.search, 2);
});

test("sequential cross-owner consumption at the same millisecond is retained", async () => {
  const { createInMemoryQuotaStore } = await import("../dist/lib/quota-store.js");
  const a = fingerprint("synthetic-account-a"), b = fingerprint("synthetic-account-b");
  const store = createInMemoryQuotaStore({ version: 1, quota: { tavily: { observedAt: 1000, credentialFingerprint: a, categories: [] } } });
  await store.writeConsumption("tavily", { category: "search", unit: "requests", amount: { kind: "exact", value: 1 } }, 1000, b);
  const actual = (await store.read()).quota.tavily;
  assert.equal(actual.credentialFingerprint, a); assert.equal(actual.dormantAccounting[b].decrementedSinceObserved.search, 1);
});

test("a refresh cannot overwrite a different owner recorded at its start millisecond", async () => {
  const { createInMemoryQuotaStore, refreshQuotaSnapshots } = await import("../dist/lib/quota-store.js");
  const a = fingerprint("synthetic-account-a"), b = fingerprint("synthetic-account-b");
  const store = createInMemoryQuotaStore({ version: 1, quota: { tavily: { observedAt: 900, credentialFingerprint: a, categories: [] } } });
  let clock = 1000;
  const descriptor = { id: "tavily", isConfigured: () => true, capabilities: () => new Set(["quota"]), create: () => ({ quota: { invoke: async () => {
    await store.writeConsumption("tavily", { category: "search", unit: "requests", amount: { kind: "exact", value: 1 } }, 1000, b);
    clock = 1001; return { categories: [] };
  } } }) };
  await refreshQuotaSnapshots({ descriptors: [descriptor], env: { TAVILY_API_KEY: "synthetic-account-a" }, store, force: true, now: () => clock });
  const actual = (await store.read()).quota.tavily;
  assert.equal(actual.credentialFingerprint, b); assert.equal(actual.decrementedSinceObserved.search, 1);
});

test("a delayed Brave harvest cannot replace a newer different-owner observation", async (t) => {
  const { mkdtemp, rm } = await import("node:fs/promises"); const { tmpdir } = await import("node:os"); const { join } = await import("node:path");
  const { createBraveDescriptor } = await import("../dist/providers/brave/adapter.js");
  const { createDefaultQuotaStore } = await import("../dist/lib/quota-store.js");
  const dir = await mkdtemp(join(tmpdir(), "brave-owner-")); t.after(() => rm(dir, { recursive: true, force: true }));
  const previous = process.env.SCOUTLINE_CONFIG_DIR, realNow = Date.now; let clock = 1000;
  process.env.SCOUTLINE_CONFIG_DIR = dir; Date.now = () => clock;
  try {
    let release, entered; const arrived = new Promise(resolve => { entered = resolve; }); const gate = new Promise(resolve => { release = resolve; });
    const descriptor = createBraveDescriptor({ transport: { fetch: async () => { entered(); await gate; return Response.json({ web: { results: [] } }, { headers: { "X-RateLimit-Limit": "10", "X-RateLimit-Policy": "10;w=86400", "X-RateLimit-Remaining": "1", "X-RateLimit-Reset": "100" } }); } } });
    const task = descriptor.create({ env: { BRAVE_SEARCH_API_KEY: "synthetic-account-a", SCOUTLINE_CONFIG_DIR: dir } }).search.invoke({ query: "synthetic" });
    await arrived; const store = createDefaultQuotaStore({ filePath: join(dir, "state.json") });
    const b = fingerprint("synthetic-account-b"); clock = 1001;
    await store.writeObserved("brave", { observedAt: clock, credentialFingerprint: b, categories: [{ name: "daily", unit: "requests", current: { used: 2, limit: 10 } }] });
    clock = 1002; release(); await task;
    const snapshot = (await store.read()).quota.brave;
    assert.equal(snapshot.credentialFingerprint, b); assert.equal(snapshot.observedAt, 1001); assert.equal(snapshot.categories[0].current.used, 2);
    let release2, entered2; const arrived2 = new Promise(resolve => { entered2 = resolve; }); const gate2 = new Promise(resolve => { release2 = resolve; });
    const descriptor2 = createBraveDescriptor({ transport: { fetch: async () => { entered2(); await gate2; return Response.json({ web: { results: [] } }, { headers: { "X-RateLimit-Limit": "10", "X-RateLimit-Policy": "10;w=86400", "X-RateLimit-Remaining": "1", "X-RateLimit-Reset": "100" } }); } } });
    const task2 = descriptor2.create({ env: { BRAVE_SEARCH_API_KEY: "synthetic-account-a", SCOUTLINE_CONFIG_DIR: dir } }).search.invoke({ query: "synthetic" });
    await arrived2; clock = 1003;
    await store.writeConsumption("brave", { category: "daily", unit: "requests", amount: { kind: "exact", value: 1 } }, clock, b);
    clock = 1004; release2(); await task2;
    const after = (await store.read()).quota.brave;
    assert.equal(after.credentialFingerprint, b); assert.equal(after.observedAt, 1001);
    assert.equal(after.decrementedSinceObserved.daily, 1); assert.equal(after.lastProviderObservedAt, 1004);

  } finally { Date.now = realNow; if (previous === undefined) delete process.env.SCOUTLINE_CONFIG_DIR; else process.env.SCOUTLINE_CONFIG_DIR = previous; }
});

test("a same-millisecond forced refresh replaces an unchanged prior owner", async () => {
  const { createInMemoryQuotaStore, refreshQuotaSnapshots } = await import("../dist/lib/quota-store.js");
  const a = fingerprint("synthetic-account-a"), b = fingerprint("synthetic-account-b");
  const store = createInMemoryQuotaStore({ version: 1, quota: { tavily: { observedAt: 1000, credentialFingerprint: a, categories: [] } } });
  const descriptor = { id: "tavily", isConfigured: () => true, capabilities: () => new Set(["quota"]), create: () => ({ quota: { invoke: async () => ({ categories: [{ name: "search", unit: "requests", current: { used: 1, limit: 10 } }] }) } }) };
  await refreshQuotaSnapshots({ descriptors: [descriptor], env: { TAVILY_API_KEY: "synthetic-account-b" }, store, force: true, now: () => 1000 });
  const actual = (await store.read()).quota.tavily;
  assert.equal(actual.credentialFingerprint, b); assert.equal(actual.categories[0].current.used, 1);
});

test("legacy and missing snapshots gain ordering versions on the first write", async () => {
  const { createInMemoryQuotaStore, quotaObservationToken } = await import("../dist/lib/quota-store.js");
  const a = fingerprint("synthetic-account-a"), b = fingerprint("synthetic-account-b");
  for (const initial of [{ version: 1, quota: {} }, { version: 1, quota: { tavily: { observedAt: 1, categories: [] } } }]) {
    const store = createInMemoryQuotaStore(initial);
    const token = quotaObservationToken(await store.read(), "tavily");
    await store.writeConsumption("tavily", { category: "search", unit: "requests", amount: { kind: "exact", value: 1 } }, 1000, b);
    await store.writeObserved("tavily", { observedAt: 1000, credentialFingerprint: a, categories: [] }, 1000, token);
    const snapshot = (await store.read()).quota.tavily;
    assert.equal(snapshot.credentialFingerprint, b); assert.equal(snapshot.decrementedSinceObserved.search, 1);
    assert.match(snapshot.snapshotVersion, /^[0-9a-f-]{36}$/);
  }
});

test("cadence-only publication does not change a captured provider-state version", async () => {
  const { createInMemoryQuotaStore, quotaObservationToken } = await import("../dist/lib/quota-store.js");
  const a = fingerprint("synthetic-account-a"), b = fingerprint("synthetic-account-b");
  const store = createInMemoryQuotaStore();
  await store.writeConsumption("tavily", { category: "search", unit: "requests", amount: { kind: "exact", value: 1 } }, 1000, b);
  const before = quotaObservationToken(await store.read(), "tavily");
  await store.writeObserved("tavily", { observedAt: 1001, credentialFingerprint: a, categories: [] }, 999, { present: false });
  const after = quotaObservationToken(await store.read(), "tavily");
  assert.deepEqual(after, before);
  await store.writeObserved("tavily", { observedAt: 1002, credentialFingerprint: a, categories: [] }, 1001, before);
  assert.equal((await store.read()).quota.tavily.credentialFingerprint, a);
});

test("a live quota fallback cannot publish over a newer different-owner consumption", async () => {
  const { createInMemoryQuotaStore } = await import("../dist/lib/quota-store.js");
  const a = fingerprint("synthetic-account-a"), b = fingerprint("synthetic-account-b");
  const store = createInMemoryQuotaStore({ version: 1, quota: { tavily: { observedAt: 1, credentialFingerprint: a, categories: [] } } });
  let entered, release; const arrived = new Promise(resolve => { entered = resolve; }); const gate = new Promise(resolve => { release = resolve; });
  const descriptor = { id: "tavily", isConfigured: () => true, capabilities: () => new Set(["quota"]), create: () => ({ quota: { invoke: async () => {
    entered(); await gate; return { provider: "tavily", status: "ok", categories: [] };
  } } }) };
  const task = buildQuotaDashboard({ allProviders: false, effectiveProvider: "tavily", descriptors: [descriptor], env: { TAVILY_API_KEY: "synthetic-account-a" }, sleep: async () => {}, random: () => 0, now: () => 1000, thresholdMs: 100,
    quotaSnapshot: await store.read(), quotaStore: store });
  await arrived;
  await store.writeConsumption("tavily", { category: "search", unit: "requests", amount: { kind: "exact", value: 1 } }, 1000, b);
  release(); const dashboard = await task;
  assert.equal(dashboard.providers[0].quotaSource.source, "live");
  const snapshot = (await store.read()).quota.tavily;
  assert.equal(snapshot.credentialFingerprint, b); assert.equal(snapshot.observedAt, 0);
  assert.equal(snapshot.decrementedSinceObserved.search, 1);
});

test("disk rotation preserves pending usage through partial and complete acknowledgement", async (t) => {
  const { mkdtemp, rm, readFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os"); const { join } = await import("node:path");
  const { createDefaultQuotaStore } = await import("../dist/lib/quota-store.js");
  const dir = await mkdtemp(join(tmpdir(), "quota-rotation-")); t.after(() => rm(dir, { recursive: true, force: true }));
  const filePath = join(dir, "state.json"); const store = () => createDefaultQuotaStore({ filePath });
  const a = fingerprint("synthetic-account-a"), b = fingerprint("synthetic-account-b");
  const categories = (used) => [{ name: "search", unit: "requests", current: { used, limit: 100 } }];
  await store().writeObserved("tavily", { observedAt: 100, credentialFingerprint: a, categories: categories(10) });
  await store().writeConsumption("tavily", { category: "search", amount: { kind: "exact", value: 3 } }, 101, a);
  await store().writeObserved("tavily", { observedAt: 102, credentialFingerprint: b, categories: categories(50) });
  let state = (await store().read()).quota.tavily;
  assert.equal(state.categories[0].current.used, 50); assert.equal(state.dormantAccounting[a].decrementedSinceObserved.search, 3);
  assert.doesNotMatch(await readFile(filePath, "utf8"), /synthetic-account/);
  for (const [time, used, pending] of [[103, 11, 2], [104, 11, 2], [105, 13, undefined]]) {
    await store().writeObserved("tavily", { observedAt: time, credentialFingerprint: a, categories: categories(used) });
    state = (await store().read()).quota.tavily;
    assert.equal(state.categories[0].current.used, 13); assert.equal(state.decrementedSinceObserved?.search, pending);
  }
});

test("disk equal-time foreign debit preserves observation in both write orders", async (t) => {
  const { mkdtemp, rm } = await import("node:fs/promises"); const { tmpdir } = await import("node:os"); const { join } = await import("node:path");
  const { createDefaultQuotaStore, quotaObservationToken } = await import("../dist/lib/quota-store.js");
  const dir = await mkdtemp(join(tmpdir(), "quota-tie-")); t.after(() => rm(dir, { recursive: true, force: true }));
  const a = fingerprint("synthetic-account-a"), b = fingerprint("synthetic-account-b");
  const delta = { category: "search", amount: { kind: "exact", value: 1 } };
  const observed = { observedAt: 100, credentialFingerprint: b, categories: [{ name: "search", unit: "requests", current: { used: 2, limit: 10 } }] };
  for (const order of ["observation-first", "debit-first"]) {
    const store = createDefaultQuotaStore({ filePath: join(dir, order) });
    if (order === "debit-first") { await store.writeConsumption("tavily", delta, 100, a); await store.writeObserved("tavily", observed); }
    else { await store.writeObserved("tavily", observed); const token = quotaObservationToken(await store.read(), "tavily"); await store.writeConsumption("tavily", delta, 100, a); assert.deepEqual(quotaObservationToken(await store.read(), "tavily"), token); }
    let state = (await store.read()).quota.tavily;
    assert.equal(state.credentialFingerprint, b); assert.equal(state.categories[0].current.used, 2);
    assert.equal(state.dormantAccounting[a].decrementedSinceObserved.search, 1);
    await store.writeConsumption("tavily", delta, 100, b);
    state = (await store.read()).quota.tavily;
    assert.equal(state.categories[0].current.used, 3); assert.equal(state.decrementedSinceObserved.search, 1);
  }
});

test("disk admission tokens ignore dormant debits but reject stale foreign probes after active writes", async (t) => {
  const { mkdtemp, rm } = await import("node:fs/promises"); const { tmpdir } = await import("node:os"); const { join } = await import("node:path");
  const { createDefaultQuotaStore, quotaObservationToken } = await import("../dist/lib/quota-store.js");
  const dir = await mkdtemp(join(tmpdir(), "quota-token-")); t.after(() => rm(dir, { recursive: true, force: true }));
  const store = createDefaultQuotaStore({ filePath: join(dir, "state.json") });
  const a = fingerprint("synthetic-account-a"), b = fingerprint("synthetic-account-b");
  const delta = { category: "search", amount: { kind: "exact", value: 1 } };
  const snapshot = (key, time, used) => ({ observedAt: time, credentialFingerprint: key, categories: [{ name: "search", unit: "requests", current: { used, limit: 10 } }] });
  await store.writeObserved("tavily", snapshot(b, 100, 2));
  const before = quotaObservationToken(await store.read(), "tavily");
  await store.writeConsumption("tavily", delta, 100, a);
  await store.writeObserved("tavily", snapshot(b, 101, 2), 100, before);
  let state = (await store.read()).quota.tavily;
  assert.equal(state.credentialFingerprint, b); assert.equal(state.dormantAccounting[a].decrementedSinceObserved.search, 1);
  const stale = quotaObservationToken(await store.read(), "tavily");
  await store.writeConsumption("tavily", delta, 102, b);
  await store.writeObserved("tavily", snapshot(a, 103, 0), 101, stale);
  state = (await store.read()).quota.tavily;
  assert.equal(state.credentialFingerprint, b); assert.equal(state.categories[0].current.used, 3);
  assert.equal(state.dormantAccounting[a].decrementedSinceObserved.search, 1);
});

test("disk parser retains only flat, matching pending dormant entries", async (t) => {
  const { mkdtemp, rm, writeFile } = await import("node:fs/promises"); const { tmpdir } = await import("node:os"); const { join } = await import("node:path");
  const { createDefaultQuotaStore } = await import("../dist/lib/quota-store.js");
  const dir = await mkdtemp(join(tmpdir(), "quota-parse-")); t.after(() => rm(dir, { recursive: true, force: true }));
  const filePath = join(dir, "state.json"), a = fingerprint("a"), b = fingerprint("b"), c = fingerprint("c");
  const entry = (id) => ({ observedAt: 1, credentialFingerprint: id, categories: [], decrementedSinceObserved: { search: 1 } });
  await writeFile(filePath, JSON.stringify({ version: 1, quota: { tavily: { ...entry(b), dormantAccounting: { [a]: { ...entry(a), dormantAccounting: { [c]: entry(c) } }, [b]: entry(b), [c]: entry(a), bad: entry(a) } } } }));
  const state = (await createDefaultQuotaStore({ filePath }).read()).quota.tavily;
  assert.deepEqual(Object.keys(state.dormantAccounting), [a]); assert.equal(state.dormantAccounting[a].dormantAccounting, undefined);
});

test("active quota, doctor and ranking outputs exclude dormant accounting", async (t) => {
  const { mkdtemp, rm } = await import("node:fs/promises"); const { tmpdir } = await import("node:os"); const { join } = await import("node:path");
  const { createDefaultQuotaStore } = await import("../dist/lib/quota-store.js");
  const { buildDiagnosticsReport } = await import("../dist/commands/doctor.js");
  const { resolveEffectiveProvider } = await import("../dist/providers/selection.js");
  const dir = await mkdtemp(join(tmpdir(), "quota-output-")); t.after(() => rm(dir, { recursive: true, force: true }));
  const store = createDefaultQuotaStore({ filePath: join(dir, "state.json") });
  const a = fingerprint("synthetic-account-a"), b = fingerprint("synthetic-account-b");
  await store.writeConsumption("tavily", { category: "search", amount: { kind: "exact", value: 1 } }, 99, a);
  await store.writeObserved("tavily", { observedAt: 100, credentialFingerprint: b, categories: [{ name: "search", unit: "requests", current: { used: 2, limit: 10, remainingPercent: 80 } }] });
  const state = await store.read(); assert.ok(state.quota.tavily.dormantAccounting[a]);
  const descriptor = { id: "tavily", credentialEnvVars: ["TAVILY_API_KEY"], isConfigured: () => true, capabilities: () => new Set(["search", "quota", "diagnostics"]), create: () => ({ diagnostics: { invoke: async () => ({}) } }) };
  const env = { TAVILY_API_KEY: "synthetic-account-b" };
  const common = { effectiveProvider: "tavily", descriptors: [descriptor], env, quotaSnapshot: state, sleep: async () => {}, random: () => 0, now: () => 100 };
  const dashboard = await buildQuotaDashboard({ ...common, allProviders: false });
  const report = await buildDiagnosticsReport({ ...common, noTools: false });
  const selected = resolveEffectiveProvider({ env, capabilityId: "search", descriptors: [descriptor], registryOrder: ["tavily"], quotaSnapshot: state, now: 100 });
  assert.equal(dashboard.providers[0].quotaSource.authoritative, true); assert.equal(selected, "tavily");
  assert.equal(report.providers.find((row) => row.provider === "tavily").quota.authoritative, true);
  assert.doesNotMatch(JSON.stringify({ dashboard, report, selected }), new RegExp(`${a}|dormantAccounting`));
});

test("disk unowned observations preserve displaced pending accounting only when admitted", async (t) => {
  const { mkdtemp, rm } = await import("node:fs/promises"); const { tmpdir } = await import("node:os"); const { join } = await import("node:path");
  const { createDefaultQuotaStore, quotaObservationToken } = await import("../dist/lib/quota-store.js");
  const dir = await mkdtemp(join(tmpdir(), "quota-unowned-")); t.after(() => rm(dir, { recursive: true, force: true }));
  const a = fingerprint("synthetic-account-a"), b = fingerprint("synthetic-account-b");
  const categories = (used) => [{ name: "search", unit: "requests", current: { used, limit: 100 } }];
  const delta = { category: "search", amount: { kind: "exact", value: 2 } };
  for (const incoming of [undefined, "malformed-fingerprint"]) {
    const store = createDefaultQuotaStore({ filePath: join(dir, incoming ?? "missing") });
    await store.writeObserved("tavily", { observedAt: 10, credentialFingerprint: b, categories: categories(5) });
    await store.writeConsumption("tavily", delta, 11, b);
    await store.writeObserved("tavily", { observedAt: 12, credentialFingerprint: a, categories: categories(10) });
    await store.writeConsumption("tavily", delta, 13, a);
    const stale = quotaObservationToken(await store.read(), "tavily");
    await store.writeConsumption("tavily", delta, 14, a);
    await store.writeObserved("tavily", { observedAt: 15, credentialFingerprint: incoming, categories: categories(1) }, 13, stale);
    let state = (await store.read()).quota.tavily;
    assert.equal(state.credentialFingerprint, a); assert.equal(state.decrementedSinceObserved.search, 4);
    assert.equal(state.dormantAccounting[b].decrementedSinceObserved.search, 2);
    const current = quotaObservationToken(await store.read(), "tavily");
    await store.writeObserved("tavily", { observedAt: 16, credentialFingerprint: incoming, categories: categories(1) }, 16, current);
    state = (await store.read()).quota.tavily;
    assert.equal(state.credentialFingerprint, undefined); assert.equal(state.categories[0].current.used, 1);
    assert.equal(state.dormantAccounting[a].decrementedSinceObserved.search, 4);
    assert.equal(state.dormantAccounting[b].decrementedSinceObserved.search, 2);
    await store.writeObserved("tavily", { observedAt: 17, credentialFingerprint: a, categories: categories(11) });
    state = (await store.read()).quota.tavily;
    assert.equal(state.categories[0].current.used, 14); assert.equal(state.decrementedSinceObserved.search, 3);
    assert.equal(state.dormantAccounting[b].decrementedSinceObserved.search, 2);
  }
});

test("disk equal-time matching debit is accounted for in either order", async (t) => {
  const { mkdtemp, rm } = await import("node:fs/promises"); const { tmpdir } = await import("node:os"); const { join } = await import("node:path");
  const { createDefaultQuotaStore } = await import("../dist/lib/quota-store.js");
  const dir = await mkdtemp(join(tmpdir(), "quota-matching-tie-")); t.after(() => rm(dir, { recursive: true, force: true }));
  const owner = fingerprint("synthetic-account-b");
  const delta = { category: "search", amount: { kind: "exact", value: 1 } };
  const observed = { observedAt: 100, credentialFingerprint: owner, categories: [{ name: "search", unit: "requests", current: { used: 2, limit: 10 } }] };
  for (const order of ["observation-first", "debit-first"]) {
    const store = createDefaultQuotaStore({ filePath: join(dir, order) });
    if (order === "debit-first") { await store.writeConsumption("tavily", delta, 100, owner); await store.writeObserved("tavily", observed); }
    else { await store.writeObserved("tavily", observed); await store.writeConsumption("tavily", delta, 100, owner); }
    const state = (await store.read()).quota.tavily;
    assert.equal(state.credentialFingerprint, owner); assert.equal(state.categories[0].current.used, 3);
    assert.equal(state.decrementedSinceObserved.search, 1);
  }
});
