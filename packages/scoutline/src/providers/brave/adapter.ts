/**
 * Brave Provider Adapter (brave-tech-plan §2, §5, §6).
 *
 * T2 wires the Search Capability (web + news). The descriptor
 * advertises `"search"` and `create()` returns an Adapter whose
 * `search` Capability owns credentials, transport, Provider field
 * mapping, and failure normalization. Credentials, the direct-HTTP GET
 * transport, and the header-bearing fetch seam come from T1; later
 * tickets widen the capability set (reader, etc.). T5 wires the
 * Diagnostics Capability (one-query doctor probe); T6 wires the Quota
 * Capability (1-query rate-limit-header probe with a spend caveat).
 *
 * Boundary rules (ARCHITECTURE.md §2):
 *   - May import capability types, normalized errors, Provider identity
 *     types, and the Adapter-local credential and transport Modules.
 *   - Must NOT import command presentation, output mode, or another
 *     Provider's Adapter.
 */

import crypto from "node:crypto";

import type {
  ProviderAdapter,
  ProviderCapability,
  ProviderContext,
  ProviderDescriptor,
} from "../types.js";
import type {
  SearchCacheIdentity,
  SearchCapability,
  SearchControls,
  SearchRecency,
  SearchRequest,
  SearchSource,
} from "../../capabilities/search.js";
import {
  ApiError,
  AuthError,
  ConfigurationError,
  NetworkError,
  QuotaError,
  TimeoutError,
  UnsupportedOptionError,
  ValidationError,
} from "../../lib/errors.js";
import { applySearchTopic } from "../../lib/search-topic.js";
import { retryHintOptionsFromError } from "../../lib/retry-after.js";
import { requireBraveApiKey, isBraveConfigured } from "./credentials.js";
import {
  fetchBraveSearch,
  fetchBraveNewsSearch,
  fetchBraveVideoSearch,
  fetchBraveLlmContext,
  type BraveSearchParams,
  type BraveTransportDeps,
} from "./client.js";
import { createBraveDiagnosticsCapability } from "./diagnostics.js";
import { createBraveQuotaCapability, normalizeBraveQuota } from "./quota.js";
import type { BraveRateLimitHeaders } from "./client.js";
import {
  createDefaultQuotaStore,
  quotaObservationToken,
  type QuotaStore,
  type QuotaObservationToken,
  type ProviderQuotaSnapshot,
} from "../../lib/quota-store.js";

/**
 * Dependencies the Brave Adapter accepts. The unified `transport`
 * seam carries `fetch` and timer injection; the Search Capability
 * threads it through to the direct-HTTP transport.
 *
 * `onRateLimitHarvest` (PB-T1) is the passive-harvest callback invoked
 * with Brave's `X-RateLimit-*` headers after every successful web
 * search. Production wires a default that normalizes the headers via
 * `normalizeBraveQuota` and writes a raw-category snapshot to
 * `~/.scoutline/state.json` through the quota store; the write is
 * awaited (so it survives the bin's immediate `process.exit`) and
 * fail-open (a write error is isolated to a stderr warning and never
 * converts the search success into a fallback). Tests inject a double
 * to keep harvest assertions hermetic. `undefined` disables the
 * harvest (used by tests that only exercise search-result
 * normalization).
 */
export interface BraveAdapterDependencies {
  /** Optional transport injection (fetch, timers, env). */
  readonly transport?: BraveTransportDeps;
  /**
   * Optional passive-harvest callback fired with Brave's
   * `X-RateLimit-*` headers after a successful web search. Production
   * wires a default (see {@link createDefaultBraveHarvest}); tests
   * inject a recorder or `undefined` to disable.
   */
  readonly onRateLimitHarvest?: (headers: BraveRateLimitHeaders) => Promise<void> | void;
}

// ---------------------------------------------------------------------------
// Provider-owned credential fingerprint
// ---------------------------------------------------------------------------

function credentialFingerprint(apiKey: string): string {
  return crypto.createHash("sha256").update(apiKey).digest("hex");
}

function resolveApiKey(env: NodeJS.ProcessEnv): string {
  return requireBraveApiKey(env);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// ---------------------------------------------------------------------------
// Validation (FR-012): reject unsupported controls before any API access
// ---------------------------------------------------------------------------

/**
 * Controls the Brave Search Adapter does NOT accept as individuals.
 * Every control (`domain`/`recency`/`location`/`topic`/`type`/
 * `contentSize`) is now honored here — `contentSize:"high"` routes to
 * the LLM Context endpoint (T4), and `medium`/default is a no-op depth
 * on the web path. Brave therefore has NO per-control reject-list.
 *
 * The one Brave-specific constraint is a COMBINATION — `type:"video"`
 * has no depth mode, so `type:"video"` + `contentSize` is incompatible.
 * That is enforced separately as a combination guard in {@link validate}
 * (it fires BEFORE dispatch, naming `contentSize` as the offending
 * option, since `contentSize` is meaningful in general but not on the
 * video path).
 */
const UNSUPPORTED_CONTROLS = [] as const;

function assertNoUnsupportedControls(request: SearchRequest): void {
  const controls = request.controls;
  if (!controls) return;
  for (const key of UNSUPPORTED_CONTROLS) {
    if (controls[key] !== undefined) {
      throw new UnsupportedOptionError("brave", "search", key);
    }
  }
}

/**
 * Brave-specific combination guards for the `type:"video"` path. Video
 * results have no depth mode and no editorial topic axis, so
 * `type:"video"` combined with `contentSize` OR `topic` is rejected
 * BEFORE dispatch. Each error names the incompatible option
 * (`contentSize` / `topic`) — both are individually accepted elsewhere.
 * The `type`×`topic` rule mirrors the CLI parse-time gate so the
 * adapter contract holds for programmatic callers too, not just the CLI.
 */
function assertNoVideoCombinations(request: SearchRequest): void {
  const controls = request.controls;
  if (controls?.type !== "video") return;
  if (controls.contentSize !== undefined) {
    throw new UnsupportedOptionError("brave", "search", "contentSize");
  }
  if (controls.topic !== undefined) {
    throw new UnsupportedOptionError("brave", "search", "topic");
  }
}

// ---------------------------------------------------------------------------
// Control mapping (SearchControls → Brave-native API params + query mutators)
// ---------------------------------------------------------------------------

function mapRecencyToFreshness(recency: SearchRecency): string | undefined {
  switch (recency) {
    case "oneDay":
      return "pd";
    case "oneWeek":
      return "pw";
    case "oneMonth":
      return "pm";
    case "oneYear":
      return "py";
    case "noLimit":
      return undefined;
    default:
      return undefined;
  }
}

/**
 * Map the param-bearing controls into Brave-native API fields. Query-
 * mutating controls (`domain`, `topic:"finance"`) are handled separately
 * in `invoke` via {@link applyQueryMutators}; `topic:"news"` is an
 * endpoint switch, not a param.
 */
function mapSearchControls(controls?: SearchControls): BraveSearchParams | undefined {
  if (!controls) return undefined;
  const params: { country?: string; freshness?: string } = {};
  if (controls.recency) {
    const freshness = mapRecencyToFreshness(controls.recency);
    if (freshness) params.freshness = freshness;
  }
  if (controls.location) {
    params.country = controls.location === "us" ? "US" : "CN";
  }
  if (params.country === undefined && params.freshness === undefined) return undefined;
  return params;
}

/**
 * Apply the query-mutating controls to `query` BEFORE dispatch (not as
 * API params). `domain` appends a `site:<domain>` operator (Brave has no
 * dedicated domain param); `topic:"finance"` appends the finance keyword
 * via the shared helper. `topic:"news"` is NOT a query mutation — it is
 * an endpoint switch handled by the dispatcher.
 *
 * `suppressTopic` drops the `topic:"finance"` keyword appendage while
 * keeping the `domain` operator. The LLM Context (`high`) path sets it:
 * `high` overrides `topic` (it routes to LLM Context regardless of
 * `--topic`), so the editorial topic keyword must NOT pollute the
 * passage-extraction query. Domain is a filter and still applies on the
 * high path, so it is preserved.
 */
function applyQueryMutators(
  query: string,
  controls?: SearchControls,
  suppressTopic = false,
): string {
  let effective = query;
  if (controls?.domain) {
    effective = `${effective} site:${controls.domain}`;
  }
  if (!suppressTopic && controls?.topic === "finance") {
    effective = applySearchTopic(effective, "finance");
  }
  return effective;
}

// ---------------------------------------------------------------------------
// Response normalization
// ---------------------------------------------------------------------------

/**
 * Normalize one Brave result entry into a `SearchSource`.
 *
 *   title       -> title
 *   url         -> url
 *   description -> summary
 *   meta_url.netloc -> source (only when present and string)
 *   page_age ?? age  -> date (only when present and string)
 *
 * A missing/non-string title/url/description is a malformed response.
 */
function normalizeBraveResultEntry(entry: unknown): SearchSource {
  if (!isPlainObject(entry)) {
    throw new ApiError("Brave search returned a malformed response", 500);
  }
  const title = entry.title;
  const url = entry.url;
  const description = entry.description;
  if (typeof title !== "string" || typeof url !== "string" || typeof description !== "string") {
    throw new ApiError("Brave search returned a malformed response", 500);
  }
  const source: SearchSource = { title, url, summary: description };
  const metaUrl = entry.meta_url;
  if (isPlainObject(metaUrl) && typeof metaUrl.netloc === "string") {
    source.source = metaUrl.netloc;
  }
  let dateValue: string | undefined;
  if (typeof entry.page_age === "string") {
    dateValue = entry.page_age;
  } else if (typeof entry.age === "string") {
    dateValue = entry.age;
  }
  if (dateValue !== undefined) {
    source.date = dateValue;
  }
  return source;
}

/**
 * Normalize a raw Brave WEB search response into `SearchSource[]`.
 * Reads `raw.web.results[]`. Any malformed shape is a retryable
 * `ApiError` 500.
 */
function normalizeBraveWebResults(raw: unknown): readonly SearchSource[] {
  if (!isPlainObject(raw)) {
    throw new ApiError("Brave search returned a malformed response", 500);
  }
  const web = raw.web;
  if (!isPlainObject(web)) {
    throw new ApiError("Brave search returned a malformed response", 500);
  }
  const results = web.results;
  if (!Array.isArray(results)) {
    throw new ApiError("Brave search returned a malformed response", 500);
  }
  const out: SearchSource[] = [];
  for (const entry of results) {
    out.push(normalizeBraveResultEntry(entry));
  }
  return out;
}

/**
 * Normalize a raw Brave NEWS or VIDEO search response into
 * `SearchSource[]`. Both responses use the same top-level `raw.results[]`
 * wrapper (NOT nested under `web`), so they share one normalizer.
 * Brave-only video fields (`duration`/`views`/`creator`/`thumbnail`) are
 * naturally DROPPED — the shared {@link normalizeBraveResultEntry} reads
 * only `title`/`url`/`description`/`meta_url.netloc`/`page_age`/`age`
 * (ADR-0001). Any malformed shape is a retryable `ApiError` 500.
 */
function normalizeBraveTopLevelResults(raw: unknown): readonly SearchSource[] {
  if (!isPlainObject(raw)) {
    throw new ApiError("Brave search returned a malformed response", 500);
  }
  const results = raw.results;
  if (!Array.isArray(results)) {
    throw new ApiError("Brave search returned a malformed response", 500);
  }
  const out: SearchSource[] = [];
  for (const entry of results) {
    out.push(normalizeBraveResultEntry(entry));
  }
  return out;
}

/**
 * Normalize a raw Brave LLM Context response into `SearchSource[]`.
 * Reads `raw.grounding.generic[]`; each entry carries `title`/`url` and
 * a `snippets` array of extracted passages. Passages are joined with a
 * blank line into `summary`. LLM Context entries do NOT carry
 * `meta_url.netloc` or `page_age`/`age` (the web/news/video shape), so
 * `source`/`date` are not synthesized here. Any malformed shape is a
 * retryable `ApiError` 500.
 */
function normalizeBraveLlmContextResults(raw: unknown): readonly SearchSource[] {
  if (!isPlainObject(raw)) {
    throw new ApiError("Brave search returned a malformed response", 500);
  }
  const grounding = raw.grounding;
  if (!isPlainObject(grounding)) {
    throw new ApiError("Brave search returned a malformed response", 500);
  }
  const generic = grounding.generic;
  if (!Array.isArray(generic)) {
    throw new ApiError("Brave search returned a malformed response", 500);
  }
  const out: SearchSource[] = [];
  for (const entry of generic) {
    if (!isPlainObject(entry)) {
      throw new ApiError("Brave search returned a malformed response", 500);
    }
    const title = entry.title;
    const url = entry.url;
    const snippets = entry.snippets;
    if (
      typeof title !== "string" ||
      typeof url !== "string" ||
      !Array.isArray(snippets) ||
      snippets.some((s) => typeof s !== "string")
    ) {
      throw new ApiError("Brave search returned a malformed response", 500);
    }
    out.push({ title, url, summary: snippets.join("\n\n") });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Failure normalization: stable public codes, no raw payloads (NFR-006)
// ---------------------------------------------------------------------------

/**
 * Resolve a stable HTTP-style status code for retry classification.
 * Explicit terminal client errors (400, 404, 410, 422) map to their
 * real codes; transient failures map to a representative status in the
 * retryable set (429 or any 5xx 500..599 inclusive, per DESIGN.md §18 /
 * FR-090). Unknown failures default to 500 (transient). When the caller
 * already carries a numeric status (a typed ApiError), that status is
 * honoured directly.
 */
function inferStatusCode(lower: string, known?: number): number {
  if (typeof known === "number" && Number.isFinite(known)) return known;
  if (lower.includes("404") || lower.includes("not found")) return 404;
  if (lower.includes("400") || lower.includes("bad request")) return 400;
  if (lower.includes("410") || lower.includes("gone")) return 410;
  if (lower.includes("422") || lower.includes("unprocessable")) return 422;
  if (lower.includes("500") || lower.includes("internal")) return 500;
  if (lower.includes("502") || lower.includes("bad gateway")) return 502;
  if (lower.includes("503") || lower.includes("service unavailable")) return 503;
  if (lower.includes("504") || lower.includes("gateway timeout")) return 504;
  return 500;
}

/**
 * Status-keyed outward message for rewrapped Brave ApiErrors. The rewrap
 * does not echo upstream `error.message` — a future change embedding a
 * raw Provider body in an ApiError message would leak through
 * normalization, the cache, and stdout. Curated constants only.
 */
function braveApiErrorMessage(statusCode: number): string {
  if (statusCode === 429) return "Brave rate limit exceeded";
  return "Brave request failed";
}

/**
 * Normalize a Provider failure with sanitized messages. Raw response
 * bodies never cross the adapter boundary. Same pattern as
 * `normalizeTavilyError` / `normalizeMiniMaxError`.
 */
function normalizeBraveError(error: unknown): Error {
  // QuotaError pass-through — terminal retry guarantee preserved.
  if (error instanceof QuotaError) return error;

  // Configuration/option/validation errors carry clean, human-authored
  // messages and are safe to surface verbatim.
  if (
    error instanceof ValidationError ||
    error instanceof UnsupportedOptionError ||
    error instanceof ConfigurationError
  ) {
    return error;
  }
  // Re-wrap typed transport errors with sanitized messages so a raw
  // Provider response body embedded upstream never survives. Code +
  // statusCode (retry signal) are preserved.
  if (error instanceof AuthError) {
    return new AuthError("Brave authentication failed", "BRAVE_SEARCH_API_KEY");
  }
  if (error instanceof NetworkError) {
    return new NetworkError("Brave network error");
  }
  if (error instanceof TimeoutError) {
    return new TimeoutError(
      error.durationMs,
      "Try again or increase timeout with BRAVE_TIMEOUT env var",
      retryHintOptionsFromError(error),
    );
  }
  // Every ApiError rewrap below forwards the inbound hint: a retryable
  // class that reaches the shared executor must still carry it (#186
  // P3b). The TimeoutError rewrap above forwards it too (#205) — the
  // class is now a retry-hint carrier; `AuthError` / `NetworkError`
  // take no options parameter by design.
  const hintOptions = retryHintOptionsFromError(error);
  if (error instanceof ApiError) {
    const statusCode = inferStatusCode("", error.statusCode);
    return new ApiError(braveApiErrorMessage(statusCode), statusCode, hintOptions);
  }
  const message = error instanceof Error ? error.message : String(error);
  const lower = message.toLowerCase();
  if (
    lower.includes("401") ||
    lower.includes("403") ||
    lower.includes("unauthorized") ||
    lower.includes("forbidden")
  ) {
    return new AuthError("Brave authentication failed");
  }
  if (lower.includes("timeout") || lower.includes("timed out") || lower.includes("etimedout")) {
    // Fallback branch: the transport wraps real timeouts into a typed
    // TimeoutError (which carries the configured duration) before they
    // reach this point. This untyped-message heuristic is rarely hit, so
    // a constant default is fine and keeps process.env out of the
    // normalization path (test isolation).
    return new TimeoutError(30000);
  }
  if (
    lower.includes("econnrefused") ||
    lower.includes("econnreset") ||
    lower.includes("network") ||
    lower.includes("enotfound") ||
    lower.includes("fetch failed")
  ) {
    return new NetworkError("Brave network error");
  }
  if (lower.includes("429") || lower.includes("rate limit")) {
    return new ApiError("Brave rate limit exceeded", 429, hintOptions);
  }
  return new ApiError("Brave request failed", inferStatusCode(lower), hintOptions);
}

// ---------------------------------------------------------------------------
// Search Capability
// ---------------------------------------------------------------------------

interface BraveSearchCapabilityOptions {
  readonly env: NodeJS.ProcessEnv;
  readonly transport?: BraveTransportDeps;
  /**
   * Optional passive-harvest callback wired through to
   * `fetchBraveSearch` as its `onRateLimitHeaders` parameter. The
   * callback fires after a 2xx web-search response; the transport
   * catches and swallows any error so a harvest failure never
   * converts a search success into a fallback. The callback is
   * awaited so a store write survives the bin's immediate
   * `process.exit`.
   */
  readonly onRateLimitHarvest?: (headers: BraveRateLimitHeaders) => Promise<void> | void;
}

function createBraveSearchCapability(options: BraveSearchCapabilityOptions): SearchCapability {
  const { env, transport, onRateLimitHarvest } = options;

  const capability: SearchCapability = {
    validate(request: SearchRequest): void {
      if (!request || typeof request.query !== "string" || request.query.trim() === "") {
        throw new ValidationError(
          "Search query must contain at least one non-whitespace character",
        );
      }
      // Brave supports domain, recency, location, topic, and contentSize
      // (contentSize:"high" → LLM Context in T4; medium/default is a
      // no-op depth on the web path). type:"video" combined with
      // contentSize or topic is rejected as incompatible before any
      // transport call.
      assertNoUnsupportedControls(request);
      assertNoVideoCombinations(request);
    },

    cacheIdentity(request: SearchRequest): SearchCacheIdentity {
      const apiKey = resolveApiKey(env);
      const identityRequest: { query: string; controls?: SearchControls } = {
        query: request.query,
      };
      if (request.controls) {
        identityRequest.controls = request.controls;
      }
      return {
        provider: "brave",
        capability: "search",
        credentialFingerprint: credentialFingerprint(apiKey),
        request: identityRequest,
        // Brave never probes legacy keys — no legacyCandidates.
      };
    },

    async invoke(request: SearchRequest): Promise<readonly SearchSource[]> {
      // Validate before any credential access or transport call.
      capability.validate(request);

      const apiKey = resolveApiKey(env);
      try {
        // Dispatch precedence: video > high > news > web.
        //   - `video` (type:"video") stays the top branch (the
        //     type×contentSize combination is already rejected in
        //     validate, so `isVideo` and `isHigh` never co-occur).
        //   - `high` (contentSize:"high") routes to LLM Context and
        //     OVERRIDES `topic`: a `high + topic:news|finance` request
        //     goes to LLM Context, NOT news/keyword-append.
        //   - `news` (topic:"news") is the news endpoint switch.
        //   - everything else falls through to web search.
        const isVideo = request.controls?.type === "video";
        const isHigh = !isVideo && request.controls?.contentSize === "high";
        const isNews = !isVideo && !isHigh && request.controls?.topic === "news";

        // Query-mutating controls are applied to the query BEFORE
        // dispatch; param-bearing controls (recency/location) are mapped
        // separately. The high path MUST suppress the `topic:finance`
        // keyword appendage (`high` overrides topic, so the editorial
        // keyword must not pollute the passage-extraction query); the
        // `domain` operator is a filter and still applies on every path.
        const effectiveQuery = isHigh
          ? applyQueryMutators(request.query, request.controls, true)
          : applyQueryMutators(request.query, request.controls);
        const params = mapSearchControls(request.controls);

        // The high path forwards `params` (country/freshness) to LLM
        // Context too, so a `high` search honors `--recency`/`--location`
        // rather than silently dropping them (consistent with the other
        // paths). See fetchBraveLlmContext for the live gate on whether
        // LLM Context honors these.
        // Only the default web-search harvest consults the quota store.
        // Capture its visible version before transport, never on cache hits
        // or when a caller supplied (including isolated) harvest callback.
        let harvest = onRateLimitHarvest;
        if (!isVideo && !isHigh && !isNews && harvest === undefined) {
          try {
            const store = createDefaultQuotaStore({ env });
            const token = quotaObservationToken(await store.read(), "brave");
            harvest = createDefaultBraveHarvest(
              credentialFingerprint(apiKey), store, token, Date.now(),
            );
          } catch {
            // A state read must not affect the search itself.
          }
        }
        const raw = isVideo
          ? await fetchBraveVideoSearch(apiKey, effectiveQuery, params, transport)
          : isHigh
            ? await fetchBraveLlmContext(apiKey, effectiveQuery, params, transport)
            : isNews
              ? await fetchBraveNewsSearch(apiKey, effectiveQuery, params, transport)
              : await fetchBraveSearch(
                  apiKey,
                  effectiveQuery,
                  params,
                  transport,
                  harvest,
                );
        return isVideo
          ? normalizeBraveTopLevelResults(raw)
          : isHigh
            ? normalizeBraveLlmContextResults(raw)
            : isNews
              ? normalizeBraveTopLevelResults(raw)
              : normalizeBraveWebResults(raw);
      } catch (error) {
        throw normalizeBraveError(error);
      }
    },
  };

  return capability;
}

// ---------------------------------------------------------------------------
// Passive harvest default (PB-T1)
// ---------------------------------------------------------------------------

/**
 * Build the production passive-harvest callback for Brave rate-limit
 * headers. Normalizes the four `X-RateLimit-*` headers via the SAME
 * `normalizeBraveQuota` the explicit quota probe uses (so the
 * harvested snapshot matches the probed snapshot's category shape
 * exactly), then writes a raw-category snapshot to the quota store
 * through the quota store. The write advances `observedAt`
 * only; `locallyUpdatedAt` is preserved by the store (PB-T2 advances
 * it).
 *
 * Fail-open: any error (header parse failure, store write failure) is
 * caught and routed to a stderr notice. The returned callback never
 * rejects, so the transport's `try/catch` around the callback is
 * belt-and-suspenders — a harvest failure cannot convert a search
 * success into a fallback.
 *
 * `now` is injectable so tests can assert deterministic `observedAt` /
 * `resetsAt` values without touching `Date.now`.
 */
function createDefaultBraveHarvest(
  fingerprint: string,
  store: QuotaStore,
  token: QuotaObservationToken,
  startedAt: number,
  now: () => number = Date.now,
): (headers: BraveRateLimitHeaders) => Promise<void> {
  return async (headers) => {
    // Skip silently when no rate-limit headers are present — Brave
    // does not always attach them (e.g. metered plans, proxy
    // gateways). An absent header set is the common case, not an
    // error worth a stderr notice.
    if (
      headers.policy === null &&
      headers.limit === null &&
      headers.remaining === null &&
      headers.reset === null
    ) {
      return;
    }
    try {
      const result = normalizeBraveQuota(headers, now);
      const snapshot: ProviderQuotaSnapshot = {
        observedAt: now(),
        credentialFingerprint: fingerprint,
        categories: result.categories,
      };
      await store.writeObserved("brave", snapshot, startedAt, token);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      process.stderr.write(`scoutline: brave quota harvest failed: ${message}\n`);
    }
  };
}

// ---------------------------------------------------------------------------
// Descriptor factory
// ---------------------------------------------------------------------------

/**
 * Build the Brave Provider Descriptor. The descriptor advertises the
 * Search (T2), Diagnostics (T5), and Quota (T6) capabilities and
 * constructs an Adapter whose `search`/`diagnostics`/`quota`
 * Capabilities own credentials, transport, Provider field mapping, and
 * failure normalization. Construction is side-effect-free; the
 * transport is invoked per Capability call. Tests pass `transport`
 * (typically a fake-fetch wrapper); production uses the no-argument
 * factory which resolves to the global `fetch` and timers inside the
 * transport Module.
 *
 * PB-T1: the no-argument factory wires the production passive-harvest
 * callback ({@link createDefaultBraveHarvest}) so every successful web
 * search writes a rate-limit snapshot to `state.json`. Tests inject
 * `onRateLimitHarvest` (or `undefined` to disable) through
 * `BraveAdapterDependencies`.
 */
export function createBraveDescriptor(dependencies?: BraveAdapterDependencies): ProviderDescriptor {
  const transport = dependencies?.transport;
  const onRateLimitHarvest = dependencies?.onRateLimitHarvest;

  return {
    id: "brave",
    isConfigured(env: NodeJS.ProcessEnv): boolean {
      return isBraveConfigured(env);
    },
    capabilities(): ReadonlySet<ProviderCapability> {
      // T2 wires search; T5 wires diagnostics; T6 wires quota. Later
      // tickets (reader) widen this set in lockstep with the matching
      // Adapter slots.
      return new Set<ProviderCapability>(["search", "diagnostics", "quota"]);
    },
    create(context: ProviderContext): ProviderAdapter {
      const search = createBraveSearchCapability({
        env: context.env,
        transport,
        onRateLimitHarvest,
      });
      const diagnostics = createBraveDiagnosticsCapability({ env: context.env, transport });
      const quota = createBraveQuotaCapability({ env: context.env, transport });
      return { id: "brave", search, diagnostics, quota };
    },
    // Provider-fallback Ticket 02 — see ProviderDescriptor.credentialEnvVars.
    credentialEnvVars: ["BRAVE_SEARCH_API_KEY"],
  };
}
