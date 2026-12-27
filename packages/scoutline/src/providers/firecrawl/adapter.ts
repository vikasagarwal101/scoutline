/**
 * Firecrawl Provider Adapter (firecrawl tech-plan §1, D3–D6).
 *
 * Implements the Firecrawl Provider Descriptor with Search, Reader, Map,
 * async Crawl, Quota, and Diagnostics capabilities on top of the
 * direct-HTTP transport (`./client.ts`). The Adapter owns credentials,
 * transport lifecycle, Provider field mapping, and failure normalization;
 * shared execution owns cache and retry policy.
 *
 * Boundary rules (ARCHITECTURE.md §2):
 *   - May import capability types, normalized errors, Provider identity
 *     types, and the Adapter-local credential and transport Modules.
 *   - Must NOT import command presentation, output mode, or another
 *     Provider's Adapter.
 *
 * Field mapping (tech-plan D4/D5/D6; investigation §3.1–§3.4):
 *   Search data[].title       -> title
 *   Search data[].url         -> url
 *   Search data[].markdown    -> summary  (high content-size; else description)
 *   Search data[].description -> summary  (medium content-size fallback)
 *
 *   Scrape data.markdown|text -> content
 *   Scrape data.metadata.sourceURL -> finalUrl
 *   Scrape data.metadata.title     -> title  (better than Tavily's null)
 *
 *   Map links[]               -> urls
 */

import crypto from "node:crypto";

import type {
  ProviderAdapter,
  ProviderCapability,
  ProviderContext,
  ProviderDescriptor,
} from "../types.js";
import type { CacheIdentity } from "../../lib/execution.js";
import type {
  SearchCacheIdentity,
  SearchCapability,
  SearchControls,
  SearchRecency,
  SearchRequest,
  SearchSource,
} from "../../capabilities/search.js";
import type {
  ReaderCacheIdentity,
  ReaderCapability,
  ReaderFetchRequest,
  ReaderFetchResult,
  ReaderOperation,
} from "../../capabilities/reader.js";
import { decodeReaderFetchResult } from "../../capabilities/reader.js";
import type { MapCapability, MapOperation, MapRequest, MapResult } from "../../capabilities/map.js";
import { decodeMapResult } from "../../capabilities/map.js";
import type {
  CrawlCapability,
  CrawlOperation,
  CrawlPage,
  CrawlRequest,
  CrawlResult,
} from "../../capabilities/crawl.js";
import { decodeCrawlResult } from "../../capabilities/crawl.js";
import {
  assertAsyncJobStateKnobPair,
  computeAsyncJobStateHash,
  createProductionAsyncJobStateFile,
  type AsyncJobState,
  type AsyncJobStateFile,
} from "../../lib/async-job-state.js";
import { asyncJobStateDir } from "../../lib/cache.js";
import { parseZonedInstant } from "../../lib/parse-zoned-instant.js";
import {
  withAsyncFileLock,
  DEFAULT_LOCK_TIMEOUT_MS,
  DEFAULT_LOCK_STALE_MS,
  LockTimeoutError,
} from "../../lib/async-file-lock.js";
import { isTestIsolationViolation } from "../../lib/test-isolation.js";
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
import {
  createFirecrawlCrawl,
  fetchFirecrawlCrawlNext,
  fetchFirecrawlMap,
  fetchFirecrawlScrape,
  fetchFirecrawlSearch,
  listActiveFirecrawlCrawls,
  pollFirecrawlCrawl,
  type FirecrawlCrawlParams,
  type FirecrawlMapParams,
  type FirecrawlScrapeParams,
  type FirecrawlSearchParams,
  type FirecrawlTransportDeps,
} from "./client.js";
import { isFirecrawlConfigured, requireFirecrawlApiKey } from "./credentials.js";
import { createFirecrawlQuotaCapability } from "./quota.js";
import { createFirecrawlDiagnosticsCapability } from "./diagnostics.js";

// ---------------------------------------------------------------------------
// Credential + shape helpers
// ---------------------------------------------------------------------------

function credentialFingerprint(apiKey: string): string {
  return crypto.createHash("sha256").update(apiKey).digest("hex");
}

function resolveApiKey(env: NodeJS.ProcessEnv): string {
  return requireFirecrawlApiKey(env);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertHttpUrl(url: unknown): asserts url is string {
  if (typeof url !== "string" || url.length === 0) {
    throw new ValidationError("Firecrawl reader URL must be a non-empty string");
  }
  if (!/^https?:\/\//.test(url)) {
    throw new ValidationError("URL must start with http:// or https://");
  }
}

// ---------------------------------------------------------------------------
// Search control mapping (SearchControls → Firecrawl-native API params)
// ---------------------------------------------------------------------------

/**
 * Map `--recency` to Firecrawl's Google-style `tbs` time filter
 * (investigation §3.2). `noLimit` and absent recency omit the param.
 */
function mapRecencyToTbs(recency: SearchRecency): string | undefined {
  switch (recency) {
    case "oneDay":
      return "qdr:d";
    case "oneWeek":
      return "qdr:w";
    case "oneMonth":
      return "qdr:m";
    case "oneYear":
      return "qdr:y";
    case "noLimit":
      return undefined;
    default:
      return undefined;
  }
}

/**
 * Map Provider-neutral `SearchControls` to Firecrawl-native search params.
 *
 *   domain      -> includeDomains: [domain]
 *   recency     -> tbs (qdr:*)
 *   contentSize -> scrapeOptions.formats:["markdown"]  (high only)
 *   topic       -> sources: news → [{type:"news"}], else [{type:"web"}]
 *
 * `location` is rejected in `validate` (Z.AI-specific). `sources` always
 * carries a default of `[{type:"web"}]` per the investigation's
 * recommended default.
 */
function mapSearchControls(controls?: SearchControls): FirecrawlSearchParams {
  const topic = controls?.topic;
  const sources = [{ type: topic === "news" ? "news" : "web" }];
  const params: {
    sources: { type: string }[];
    includeDomains?: string[];
    tbs?: string;
    scrapeOptions?: { formats: string[] };
  } = { sources };
  if (controls?.domain) {
    params.includeDomains = [controls.domain];
  }
  if (controls?.recency) {
    const tbs = mapRecencyToTbs(controls.recency);
    if (tbs) params.tbs = tbs;
  }
  if (controls?.contentSize === "high") {
    params.scrapeOptions = { formats: ["markdown"] };
  }
  return params;
}

// ---------------------------------------------------------------------------
// Response normalization
// ---------------------------------------------------------------------------

/**
 * Normalize a raw Firecrawl search response into `SearchSource[]`.
 *
 * Firecrawl nests the result list under a source-type key inside `data`
 * (`data.web` for a web search, `data.news` for a news-topic search) rather
 * than as a flat `data` array. A flat `data` array is also accepted for
 * forward-compat.
 *
 *   data.web[].title        -> title
 *   data.web[].url          -> url
 *   data.web[].markdown     -> summary  (high content-size — richer)
 *   data.web[].description  -> summary  (medium fallback)
 *   data.web[].source|category -> source
 *
 * Any malformed shape is a retryable `ApiError` 500.
 */
function normalizeFirecrawlSearchResults(raw: unknown): readonly SearchSource[] {
  if (!isPlainObject(raw)) {
    throw new ApiError("Firecrawl search returned a malformed response", 500);
  }
  const data = raw.data;
  let results: unknown;
  if (Array.isArray(data)) {
    results = data;
  } else if (isPlainObject(data)) {
    // Results are keyed by source type (web for the default, news for a
    // news-topic search). Collect from web, falling back to news.
    const web = data.web;
    results =
      Array.isArray(web) && web.length > 0 ? web : Array.isArray(data.news) ? data.news : undefined;
  }
  if (!Array.isArray(results)) {
    throw new ApiError("Firecrawl search returned a malformed response", 500);
  }
  const out: SearchSource[] = [];
  for (const entry of results) {
    if (!isPlainObject(entry)) {
      throw new ApiError("Firecrawl search returned a malformed response", 500);
    }
    const title = entry.title;
    const url = entry.url;
    if (typeof title !== "string" || typeof url !== "string") {
      throw new ApiError("Firecrawl search returned a malformed response", 500);
    }
    // Prefer the scraped markdown (high content-size) over the bare
    // description (medium). An absent description is an empty summary.
    const markdown = typeof entry.markdown === "string" ? entry.markdown : undefined;
    const description = typeof entry.description === "string" ? entry.description : undefined;
    const summary = markdown ?? description ?? "";
    const source =
      typeof entry.source === "string"
        ? entry.source
        : typeof entry.category === "string"
          ? entry.category
          : undefined;
    const result: SearchSource = { title, url, summary };
    if (source !== undefined) result.source = source;
    out.push(result);
  }
  return out;
}

/**
 * Normalize a raw Firecrawl scrape response into a `ReaderFetchResult`.
 *
 *   data.markdown|text          -> content  (per requested format)
 *   data.metadata.sourceURL     -> finalUrl
 *   data.metadata.title         -> title    (null when absent/blank)
 *
 * Firecrawl returns a genuine title (better than Tavily's null). Any
 * malformed shape is a retryable `ApiError` 500.
 */
function normalizeFirecrawlScrapeResult(
  raw: unknown,
  request: ReaderFetchRequest,
): ReaderFetchResult {
  if (!isPlainObject(raw)) {
    throw new ApiError("Firecrawl scrape returned a malformed response", 500, {
      retryable: false,
    });
  }
  const data = raw.data;
  if (!isPlainObject(data)) {
    throw new ApiError("Firecrawl scrape returned a malformed response", 500, {
      retryable: false,
    });
  }
  const contentFormat: "markdown" | "text" = request.format ?? "markdown";
  const contentField = contentFormat === "text" ? "text" : "markdown";
  const content = data[contentField];
  if (typeof content !== "string" || content.trim().length === 0) {
    throw new ApiError("Firecrawl scrape returned a malformed response", 500, {
      retryable: false,
    });
  }
  const metadata = isPlainObject(data.metadata) ? data.metadata : {};
  const sourceURL =
    typeof metadata.sourceURL === "string" && metadata.sourceURL.length > 0
      ? metadata.sourceURL
      : undefined;
  const finalUrl = sourceURL ?? request.url;
  const rawTitle = typeof metadata.title === "string" ? metadata.title : undefined;
  const title = rawTitle !== undefined && rawTitle.trim().length > 0 ? rawTitle : null;

  return {
    schemaVersion: 1,
    url: request.url,
    finalUrl,
    title,
    content,
    contentFormat,
  };
}

/**
 * Normalize a raw Firecrawl map response into a `MapResult`.
 *
 *   links[].url -> urls   (links are objects {url, title}, not strings)
 *   baseUrl     -> the request URL
 *   totalUrls   -> links array length
 *
 * A bare-string `links[]` entry is also accepted for forward-compat. Any
 * malformed shape is a retryable `ApiError` 500.
 */
function normalizeFirecrawlMapResult(raw: unknown, request: MapRequest): MapResult {
  if (!isPlainObject(raw)) {
    throw new ApiError("Firecrawl map returned a malformed response", 500);
  }
  const links = raw.links;
  if (!Array.isArray(links)) {
    throw new ApiError("Firecrawl map returned a malformed response", 500);
  }
  const urls: string[] = [];
  for (const entry of links) {
    let url: unknown;
    if (typeof entry === "string") {
      url = entry;
    } else if (isPlainObject(entry)) {
      url = entry.url;
    }
    if (typeof url !== "string" || url.length === 0) {
      throw new ApiError("Firecrawl map returned a malformed response", 500);
    }
    urls.push(url);
  }
  return {
    schemaVersion: 1,
    baseUrl: request.url,
    urls,
    totalUrls: urls.length,
  };
}

// ---------------------------------------------------------------------------
// Failure normalization: stable public codes, no raw payloads (NFR-006)
// ---------------------------------------------------------------------------

/**
 * Resolve a stable HTTP-style status code for retry classification.
 * Explicit typed errors carry their own status; the fallback default is
 * 500 (transient). Mirrors the Tavily helper.
 */
function inferStatusCode(known?: number): number {
  if (typeof known === "number" && Number.isFinite(known)) return known;
  return 500;
}

/**
 * Status-keyed outward message for rewrapped Firecrawl ApiErrors. Curated
 * constants only — a raw Provider body embedded upstream never survives.
 */
function firecrawlApiErrorMessage(statusCode: number): string {
  if (statusCode === 429) return "Firecrawl rate limit exceeded";
  if (statusCode === 499) return "Firecrawl crawl job cancelled";
  return "Firecrawl request failed";
}

/**
 * Normalize a Provider failure with sanitized messages. Raw response
 * bodies never cross the adapter boundary. Mirrors `normalizeTavilyError`.
 */
function normalizeFirecrawlError(error: unknown): Error {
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
  // Provider response body embedded upstream never survives.
  if (error instanceof AuthError) {
    return new AuthError("Firecrawl authentication failed", "FIRECRAWL_API_KEY");
  }
  if (error instanceof NetworkError) {
    return new NetworkError("Firecrawl network error");
  }
  if (error instanceof TimeoutError) {
    return new TimeoutError(
      error.durationMs,
      "Try again or increase timeout with FIRECRAWL_TIMEOUT env var",
    );
  }
  if (error instanceof ApiError) {
    const statusCode = inferStatusCode(error.statusCode);
    const apiOptions = error.retryableExplicit ? { retryable: error.retryable } : undefined;
    return new ApiError(firecrawlApiErrorMessage(statusCode), statusCode, apiOptions);
  }
  const message = error instanceof Error ? error.message : String(error);
  const lower = message.toLowerCase();
  if (
    lower.includes("401") ||
    lower.includes("403") ||
    lower.includes("unauthorized") ||
    lower.includes("forbidden")
  ) {
    return new AuthError("Firecrawl authentication failed");
  }
  if (lower.includes("timeout") || lower.includes("timed out") || lower.includes("etimedout")) {
    return new TimeoutError(30000);
  }
  if (
    lower.includes("econnrefused") ||
    lower.includes("econnreset") ||
    lower.includes("network") ||
    lower.includes("enotfound") ||
    lower.includes("fetch failed")
  ) {
    return new NetworkError("Firecrawl network error");
  }
  if (lower.includes("429") || lower.includes("rate limit")) {
    return new ApiError("Firecrawl rate limit exceeded", 429);
  }
  return new ApiError("Firecrawl request failed", 500);
}

// ---------------------------------------------------------------------------
// Reader validation helpers
// ---------------------------------------------------------------------------

/** Z.AI-only reader options that Firecrawl does not accept. */
const UNSUPPORTED_READER_OPTIONS = [
  "withLinksSummary",
  "noGfm",
  "keepImgDataUrl",
  "withImagesSummary",
] as const;

function assertNoUnsupportedReaderOptions(request: ReaderFetchRequest): void {
  for (const key of UNSUPPORTED_READER_OPTIONS) {
    // Only reject when the user explicitly enabled the option (`true`).
    // The read command handler sets boolean options to `false` (not
    // `undefined`) when the flag is absent, so `!== undefined` would
    // over-reject. `false` means "user didn't pass the flag" → accept.
    if (request[key] === true) {
      throw new UnsupportedOptionError("firecrawl", "reader", key);
    }
  }
}

// ---------------------------------------------------------------------------
// Search Capability
// ---------------------------------------------------------------------------

interface FirecrawlSearchCapabilityOptions {
  readonly env: NodeJS.ProcessEnv;
  readonly transport?: FirecrawlTransportDeps;
}

function createFirecrawlSearchCapability(
  options: FirecrawlSearchCapabilityOptions,
): SearchCapability {
  const { env, transport } = options;

  const capability: SearchCapability = {
    validate(request: SearchRequest): void {
      if (!request || typeof request.query !== "string" || request.query.trim() === "") {
        throw new ValidationError(
          "Search query must contain at least one non-whitespace character",
        );
      }
      // Firecrawl supports domain, recency, contentSize, and topic.
      // location is Z.AI-specific and rejected before any transport call.
      // type is Brave-only — reject before any transport call so the
      // option-level fallback contract can continue past Firecrawl to the
      // capable provider (Review Fix 2).
      if (request.controls?.location !== undefined) {
        throw new UnsupportedOptionError("firecrawl", "search", "location");
      }
      if (request.controls?.type !== undefined) {
        throw new UnsupportedOptionError("firecrawl", "search", "type");
      }
      // Firecrawl sources are web/news only; --topic finance has no native
      // source mapping — reject as UnsupportedOptionError so the option-
      // level fallback contract can continue past Firecrawl to a Provider
      // that supports it (review Fix 2: previously a ValidationError that
      // short-circuited the executor and made the option silently fatal).
      if (request.controls?.topic === "finance") {
        throw new UnsupportedOptionError("firecrawl", "search", "topic");
      }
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
        provider: "firecrawl",
        capability: "search",
        credentialFingerprint: credentialFingerprint(apiKey),
        request: identityRequest,
      };
    },

    async invoke(request: SearchRequest): Promise<readonly SearchSource[]> {
      capability.validate(request);

      const apiKey = resolveApiKey(env);
      try {
        const params = mapSearchControls(request.controls);
        const raw = await fetchFirecrawlSearch(apiKey, request.query, params, transport);
        return normalizeFirecrawlSearchResults(raw);
      } catch (error) {
        throw normalizeFirecrawlError(error);
      }
    },
  };

  return capability;
}

// ---------------------------------------------------------------------------
// Reader Capability
// ---------------------------------------------------------------------------

interface FirecrawlReaderCapabilityOptions {
  readonly env: NodeJS.ProcessEnv;
  readonly transport?: FirecrawlTransportDeps;
}

function createFirecrawlReaderCapability(
  options: FirecrawlReaderCapabilityOptions,
): ReaderCapability {
  const { env, transport } = options;

  const fetch: ReaderOperation<ReaderFetchRequest, ReaderFetchResult> = {
    kind: "reader-fetch",

    validate(request: ReaderFetchRequest): void {
      assertHttpUrl(request.url);
      assertNoUnsupportedReaderOptions(request);
    },

    cacheIdentity(
      request: ReaderFetchRequest,
    ): ReaderCacheIdentity<ReaderFetchRequest, ReaderFetchResult> {
      const apiKey = resolveApiKey(env);
      return {
        provider: "firecrawl",
        capability: "reader",
        operation: "reader-fetch",
        credentialFingerprint: credentialFingerprint(apiKey),
        request,
        legacyCandidates: [],
      };
    },

    decodeCached(value: unknown): ReaderFetchResult | null {
      return decodeReaderFetchResult(value);
    },

    async invoke(request: ReaderFetchRequest): Promise<ReaderFetchResult> {
      fetch.validate(request);

      const apiKey = resolveApiKey(env);
      try {
        const formats = request.format === "text" ? ["text"] : ["markdown"];
        // retainImages is set only when --no-images is passed (read.ts),
        // so `=== false` is exactly the "strip images" case. Inverted to
        // Firecrawl's removeBase64Images.
        const params: FirecrawlScrapeParams = {
          formats,
          proxy: "basic",
          ...(request.retainImages === false ? { removeBase64Images: true } : {}),
        };
        // CC-4 (#68): wire --timeout to the client abort budget via a
        // per-request FIRECRAWL_TIMEOUT override (the /v2/scrape body
        // `timeout` param would require a client change).
        const requestDeps: FirecrawlTransportDeps | undefined =
          request.timeout !== undefined
            ? {
                ...transport,
                env: { FIRECRAWL_TIMEOUT: String(Math.round(request.timeout * 1000)) },
              }
            : transport;
        const raw = await fetchFirecrawlScrape(apiKey, request.url, params, requestDeps, {
          nonRetryableMalformed: true,
        });
        return normalizeFirecrawlScrapeResult(raw, request);
      } catch (error) {
        throw normalizeFirecrawlError(error);
      }
    },
  };

  return { fetch };
}

// ---------------------------------------------------------------------------
// Map Capability
// ---------------------------------------------------------------------------

/**
 * Map Provider-neutral `MapRequest` to Firecrawl-native map params.
 *
 *   limit           -> limit
 *   instructions    -> search
 *
 * `depth`, `breadth`, `selectPaths`, and `excludePaths` have NO native
 * Firecrawl /v2/map equivalent (map is discovery-only) and are omitted
 * (tech-plan D6).
 */
function mapMapControls(request: MapRequest): FirecrawlMapParams {
  const params: { limit?: number; search?: string } = {};
  if (request.limit !== undefined) params.limit = request.limit;
  if (request.instructions !== undefined) params.search = request.instructions;
  return params;
}

interface FirecrawlMapCapabilityOptions {
  readonly env: NodeJS.ProcessEnv;
  readonly transport?: FirecrawlTransportDeps;
}

function createFirecrawlMapCapability(options: FirecrawlMapCapabilityOptions): MapCapability {
  const { env, transport } = options;

  const fetch: MapOperation = {
    kind: "map-fetch",

    validate(request: MapRequest): void {
      assertHttpUrl(request.url);
      if (request.limit !== undefined && request.limit <= 0) {
        throw new ValidationError("Map limit must be greater than 0");
      }
      // Firecrawl /v2/map supports only url, limit, and search(instructions).
      // depth/breadth/selectPaths/excludePaths have no native map equivalent
      // (Tavily map supports them) — reject rather than silently discard.
      if (request.depth !== undefined) {
        throw new UnsupportedOptionError("firecrawl", "map", "depth");
      }
      if (request.breadth !== undefined) {
        throw new UnsupportedOptionError("firecrawl", "map", "breadth");
      }
      if (request.selectPaths !== undefined) {
        throw new UnsupportedOptionError("firecrawl", "map", "selectPaths");
      }
      if (request.excludePaths !== undefined) {
        throw new UnsupportedOptionError("firecrawl", "map", "excludePaths");
      }
    },

    cacheIdentity(request: MapRequest): CacheIdentity<MapRequest, MapResult> {
      const apiKey = resolveApiKey(env);
      return {
        provider: "firecrawl",
        capability: "map",
        credentialFingerprint: credentialFingerprint(apiKey),
        request,
      };
    },

    decodeCached(value: unknown): MapResult | null {
      return decodeMapResult(value);
    },

    async invoke(request: MapRequest): Promise<MapResult> {
      fetch.validate(request);

      const apiKey = resolveApiKey(env);
      try {
        const params = mapMapControls(request);
        const raw = await fetchFirecrawlMap(apiKey, request.url, params, transport);
        return normalizeFirecrawlMapResult(raw, request);
      } catch (error) {
        throw normalizeFirecrawlError(error);
      }
    },
  };

  return { fetch };
}

// ---------------------------------------------------------------------------
// Crawl Capability — async create→poll→resume (tech-plan D2)
// ---------------------------------------------------------------------------

const DEFAULT_CRAWL_POLL_INTERVAL_MS = 2000;
/** Safety bound on `next`-cursor traversal for very large crawls. */
const MAX_CRAWL_NEXT_ITERATIONS = 500;
/** Reclaim-on-miss staleness guard — don't adopt jobs older than this. */
const CRAWL_RECLAIM_STALE_MS = 24 * 60 * 60 * 1000;

/** Split a comma-separated path-pattern string into a trimmed array. */
function splitPathPatterns(value: string | undefined): readonly string[] | undefined {
  if (value === undefined || value.trim() === "") return undefined;
  return value
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function isEexistError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as NodeJS.ErrnoException).code === "EEXIST"
  );
}

function resolveCrawlPollIntervalMs(env: NodeJS.ProcessEnv | undefined): number {
  const raw = env?.FIRECRAWL_CRAWL_POLL_INTERVAL_MS;
  const parsed = parseInt(raw ?? "", 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_CRAWL_POLL_INTERVAL_MS;
}

/**
 * Abortable sleep built from the injected timers. When `signal` aborts
 * (the command handler's `--timeout`), the pending timer is cleared and
 * the promise rejects with a `TimeoutError` so the poll loop unwinds
 * promptly. Mirrors the research poll loop's `makeSleep`.
 */
function makeCrawlSleep(
  deps: FirecrawlTransportDeps | undefined,
  signal?: AbortSignal,
): (ms: number) => Promise<void> {
  const setT = deps?.setTimeout ?? setTimeout;
  const clearT = deps?.clearTimeout ?? clearTimeout;
  return (ms: number) =>
    new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new TimeoutError(0, "Crawl polling aborted"));
        return;
      }
      if (ms <= 0) {
        setImmediate(() => {
          if (signal?.aborted) {
            reject(new TimeoutError(0, "Crawl polling aborted"));
            return;
          }
          resolve();
        });
        return;
      }
      const onAbort = (): void => {
        clearT(id);
        reject(new TimeoutError(0, "Crawl polling aborted"));
      };
      const id = setT(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      signal?.addEventListener("abort", onAbort);
    });
}

/**
 * Map a Provider-neutral `CrawlRequest` into Firecrawl-native /v2/crawl
 * body fields. `breadth` has no Firecrawl equivalent (rejected in
 * `validate`); `proxy` is pinned to `"basic"` (D9 cost-safety) and nests
 * under `scrapeOptions` (crawl nests scrape fields; `/scrape` takes
 * `proxy` top-level). `format` nests under `scrapeOptions.formats`.
 */
function mapCrawlControls(request: CrawlRequest): FirecrawlCrawlParams {
  const contentFormat = request.format ?? "markdown";
  const params: {
    maxDiscoveryDepth?: number;
    limit?: number;
    includePaths?: readonly string[];
    excludePaths?: readonly string[];
    scrapeOptions: { formats: readonly string[]; proxy: "basic" };
  } = { scrapeOptions: { formats: [contentFormat], proxy: "basic" } };
  // Firecrawl maxDiscoveryDepth is 0-based (root = depth 0; N crawls root
  // + N hops). CLI --depth is 1-based with 1 = single page (root only), so
  // subtract 1 (--depth 1 -> maxDiscoveryDepth 0 = root only).
  if (request.depth !== undefined) params.maxDiscoveryDepth = request.depth - 1;
  if (request.limit !== undefined) params.limit = request.limit;
  const includePaths = splitPathPatterns(request.selectPaths);
  if (includePaths !== undefined) params.includePaths = includePaths;
  const excludePaths = splitPathPatterns(request.excludePaths);
  if (excludePaths !== undefined) params.excludePaths = excludePaths;
  return params;
}

/**
 * Normalize a batch of Firecrawl crawl page objects into `CrawlPage[]`.
 *
 *   data[].metadata.sourceURL -> url
 *   data[].markdown|text      -> content
 *
 * Any malformed entry is a retryable `ApiError` 500.
 */
function normalizeCrawlPages(data: readonly unknown[], request: CrawlRequest): CrawlPage[] {
  const contentFormat: "markdown" | "text" = request.format ?? "markdown";
  const contentField = contentFormat === "text" ? "text" : "markdown";
  const pages: CrawlPage[] = [];
  for (const entry of data) {
    if (!isPlainObject(entry)) {
      throw new ApiError("Firecrawl crawl returned a malformed response", 500);
    }
    const metadata = isPlainObject(entry.metadata) ? entry.metadata : {};
    const url = metadata.sourceURL;
    const content = entry[contentField];
    if (
      typeof url !== "string" ||
      url.length === 0 ||
      typeof content !== "string" ||
      content.length === 0
    ) {
      throw new ApiError("Firecrawl crawl returned a malformed response", 500);
    }
    pages.push({ url, content, contentFormat });
  }
  return pages;
}

/**
 * Collect the full crawl result from a completed poll, following the
 * pagination cursor `next` to exhaustion for large sets (each batch
 * distinct — no dedup needed; tech-plan D2 / G0 #1). Bounded by a
 * max-iteration guard against a runaway cursor.
 */
async function collectCrawlResult(
  poll: { readonly data?: readonly unknown[]; readonly next?: string },
  apiKey: string,
  request: CrawlRequest,
  transport: FirecrawlTransportDeps | undefined,
): Promise<CrawlResult> {
  const pages: CrawlPage[] = [];
  if (poll.data) pages.push(...normalizeCrawlPages(poll.data, request));
  let next = poll.next;
  let guard = 0;
  while (next !== undefined) {
    guard += 1;
    if (guard > MAX_CRAWL_NEXT_ITERATIONS) {
      throw new ApiError("Firecrawl crawl pagination exceeded the safety limit", 500);
    }
    const page = await fetchFirecrawlCrawlNext(apiKey, next, transport);
    if (page.data) pages.push(...normalizeCrawlPages(page.data, request));
    next = page.next;
  }
  return { schemaVersion: 1, baseUrl: request.url, pages, totalPages: pages.length };
}

/**
 * Unordered array equality for path-filter matching. `undefined` expected
 * means "no constraint requested" (always compatible).
 */
function stringArrayEqualUnordered(a: unknown, expected: readonly string[] | undefined): boolean {
  if (expected === undefined) return true;
  if (!Array.isArray(a)) return false;
  return JSON.stringify([...(a as unknown[])].sort()) === JSON.stringify([...expected].sort());
}

/**
 * Best-effort compatibility check between an active-job `options` blob and
 * the params this request would send. The server echoes the request
 * options; verifying the cost-bearing fields (limit, maxDiscoveryDepth, path
 * filters, scrapeOptions.formats) is a strong signal it is the same job.
 * Missing or differently-shaped options → not compatible (safer to create
 * fresh than to mis-adopt a different crawl and return the wrong pages).
 * Depth equality is exact and symmetric (#50): a request without --depth
 * must NOT adopt a job whose echoed options carry an explicit
 * maxDiscoveryDepth — the server's default discovery depth differs from
 * the explicit one, so the two jobs are differently-scoped.
 */
function crawlOptionsCompatible(options: unknown, params: FirecrawlCrawlParams): boolean {
  if (!isPlainObject(options)) return false;
  // Check the v2 field name (maxDiscoveryDepth). The server echoes the
  // request body, so after the F-1 fix it echoes maxDiscoveryDepth.
  // Strict equality covers every direction (#50): mismatched explicit
  // depths, an echoed depth against a depth-less request, and a missing
  // echoed depth against an explicit-depth request are all incompatible;
  // only equal values (including both absent) are compatible.
  if (options.maxDiscoveryDepth !== params.maxDiscoveryDepth) return false;
  if (params.limit !== undefined && options.limit !== params.limit) return false;
  const expectedFormats = params.scrapeOptions?.formats;
  const so = options.scrapeOptions;
  if (expectedFormats !== undefined && isPlainObject(so) && Array.isArray(so.formats)) {
    const got = JSON.stringify([...(so.formats as unknown[])].sort());
    const want = JSON.stringify([...expectedFormats].sort());
    if (got !== want) return false;
  }
  // Path filters determine which pages are crawled (cost AND result
  // content) — a mismatched filter would adopt a differently-scoped crawl.
  if (!stringArrayEqualUnordered(options.includePaths, params.includePaths)) return false;
  if (!stringArrayEqualUnordered(options.excludePaths, params.excludePaths)) return false;
  return true;
}

/**
 * Reclaim-on-miss: find an in-flight job matching this request by `url`
 * (with a `createdAt` recency guard against adopting stale jobs, and a
 * best-effort options check when the server echoes them). A missing or
 * unparseable timestamp is treated as stale (skipped) so a zombie entry
 * is never adopted. Returns the job id, or `undefined` when no match exists.
 *
 * Reads `createdAt` (the v2 wire field) with a `created_at` fallback for
 * backward compatibility (F-5).
 */
function matchActiveCrawl(
  active: readonly {
    id: string;
    url?: string;
    createdAt?: string;
    created_at?: string;
    options?: unknown;
  }[],
  request: CrawlRequest,
  params: FirecrawlCrawlParams,
): string | undefined {
  const now = Date.now();
  for (const entry of active) {
    if (entry.url !== request.url) continue;
    const tsRaw = typeof entry.createdAt === "string" ? entry.createdAt : entry.created_at;
    const ts = typeof tsRaw === "string" ? parseZonedInstant(tsRaw) : NaN;
    if (!Number.isFinite(ts) || now - ts > CRAWL_RECLAIM_STALE_MS) continue;
    if (entry.options !== undefined && !crawlOptionsCompatible(entry.options, params)) continue;
    return entry.id;
  }
  return undefined;
}

/**
 * Persist a crawl job id in the state file (atomic `wx` create). On EEXIST
 * (a concurrent invocation already persisted a job for this request), read
 * and return its id instead — the concurrent job is the one to poll.
 */
async function persistCrawlId(
  stateFile: AsyncJobStateFile,
  identityHash: string,
  id: string,
): Promise<string> {
  const state: AsyncJobState = {
    requestId: id,
    identityHash,
    createdAt: new Date().toISOString(),
    status: "pending",
  };
  try {
    await stateFile.write(identityHash, state);
    return id;
  } catch (err) {
    if (isEexistError(err)) {
      const existing = await stateFile.read(identityHash);
      return existing !== null ? existing.requestId : id;
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Concurrent-create lock (cost-safety — review C3)
// ---------------------------------------------------------------------------

/**
 * Serialize the listActive→create→persist critical section per request so two
 * concurrent identical crawls can't both POST (and charge) a job — the second
 * waits, then resumes the first's persisted job (or reclaims it from
 * `/active`) instead of re-POSTing.
 *
 * Delegates to the shared {@link withAsyncFileLock} helper. When `stateDir`
 * is undefined (in-memory test mode), the lock is a no-op.
 */
async function withCrawlLock<T>(
  stateDir: string | undefined,
  identityHash: string,
  fn: () => Promise<T>,
  deps: FirecrawlTransportDeps | undefined,
): Promise<T> {
  return withAsyncFileLock(stateDir, identityHash, fn, {
    timeoutMs: DEFAULT_LOCK_TIMEOUT_MS,
    staleMs: DEFAULT_LOCK_STALE_MS,
    setTimeout: deps?.setTimeout,
    timeoutLabel: "Firecrawl crawl",
  });
}

/**
 * Reclaim an in-flight job whose create-POST response was lost, or create a
 * fresh one. On a state-file miss, GET /v2/crawl/active and adopt a matching
 * job; else POST /v2/crawl and persist the id. The whole listActive→create→
 * persist sequence runs under {@link withCrawlLock} so concurrent identical
 * invocations serialize (the second resumes or reclaims the first's job
 * instead of re-POSTing). The state file is re-read first, under the lock: a
 * caller reads it before waiting, and the previous holder may have persisted
 * a job for this same request since (#334). The create POST is zero-retry at
 * the shared-execution layer.
 */
async function reclaimOrCreateCrawlJob(
  apiKey: string,
  request: CrawlRequest,
  identityHash: string,
  params: FirecrawlCrawlParams,
  stateFile: AsyncJobStateFile,
  transport: FirecrawlTransportDeps | undefined,
  stateDir: string | undefined,
  failedId?: string,
  failedIds: ReadonlySet<string> = new Set(),
  mayAdopt = true,
  mayRecreate = true,
): Promise<{ id: string; adopted: boolean; replacementAttempted: boolean }> {
  return withCrawlLock(
    stateDir,
    identityHash,
    async () => {
      const persisted = await stateFile.read(identityHash);
      if (failedId !== undefined) {
        if (persisted !== null && persisted.requestId !== failedId) {
          // A different owner must never be deleted, even when it is known
          // missing or this invocation has exhausted its adoption budget.
          if (!mayAdopt || failedIds.has(persisted.requestId)) {
            throw new ApiError("Firecrawl crawl successor could not be resumed", 500);
          }
          return { id: persisted.requestId, adopted: true, replacementAttempted: false };
        }
        if (persisted === null) {
          throw new ApiError("Firecrawl crawl job could not be found after recreate", 500);
        }
      } else if (persisted !== null) {
        return { id: persisted.requestId, adopted: false, replacementAttempted: false };
      }

      // Do not remove the owned record until there is an allowed transition.
      const active = mayAdopt ? await listActiveFirecrawlCrawls(apiKey, transport) : [];
      const matched = matchActiveCrawl(active.filter((job) => !failedIds.has(job.id)), request, params);
      if (matched !== undefined) {
        if (failedId !== undefined) await stateFile.remove(identityHash);
        return { id: await persistCrawlId(stateFile, identityHash, matched), adopted: failedId !== undefined, replacementAttempted: false };
      }
      if (failedId !== undefined && !mayRecreate) {
        throw new ApiError("Firecrawl crawl job could not be found after recreate", 500);
      }
      if (failedId !== undefined) await stateFile.remove(identityHash);
      const created = await createFirecrawlCrawl(apiKey, request.url, params, transport);
      const selectedId = await persistCrawlId(stateFile, identityHash, created.id);
      if (failedId !== undefined && selectedId !== created.id && !mayAdopt) {
        throw new ApiError("Firecrawl crawl successor could not be resumed", 500);
      }
      return {
        id: selectedId,
        adopted: failedId !== undefined && selectedId !== created.id,
        replacementAttempted: failedId !== undefined,
      };
    },
    transport,
  );
}

interface FirecrawlCrawlCapabilityOptions {
  readonly env: NodeJS.ProcessEnv;
  readonly transport?: FirecrawlTransportDeps;
  readonly stateFile: AsyncJobStateFile;
  /** Disk dir for the create-lock; undefined in tests (no-op lock). */
  readonly stateDir?: string;
}

function createFirecrawlCrawlCapability(options: FirecrawlCrawlCapabilityOptions): CrawlCapability {
  const { env, transport, stateFile, stateDir } = options;

  const fetch: CrawlOperation = {
    kind: "crawl-fetch",

    validate(request: CrawlRequest): void {
      assertHttpUrl(request.url);
      // breadth has no Firecrawl equivalent (D9) — reject, don't ignore.
      if (request.breadth !== undefined) {
        throw new UnsupportedOptionError("firecrawl", "crawl", "breadth");
      }
      // No Firecrawl /v2/crawl equivalent — reject rather than accept-and-drop (#87).
      if (request.instructions !== undefined) {
        throw new UnsupportedOptionError("firecrawl", "crawl", "instructions");
      }
      if (request.contentSize !== undefined) {
        throw new UnsupportedOptionError("firecrawl", "crawl", "contentSize");
      }
      if (request.timeout !== undefined) {
        throw new UnsupportedOptionError("firecrawl", "crawl", "timeout");
      }
      if (request.depth !== undefined) {
        // F-7: Firecrawl's v2 docs document maxDiscoveryDepth as an integer
        // with no upper bound, but this adapter caps at 5 as a deliberate
        // cost-safety measure (tech-plan D9 — each depth level multiplies
        // credit consumption). The cap is documented in the crawl command's
        // --depth help text ("Crawl depth, 1-5").
        if (!Number.isInteger(request.depth) || request.depth < 1 || request.depth > 5) {
          throw new ValidationError("Crawl depth must be an integer between 1 and 5");
        }
      }
      if (request.limit !== undefined && request.limit <= 0) {
        throw new ValidationError("Crawl limit must be greater than 0");
      }
    },

    cacheIdentity(request: CrawlRequest): CacheIdentity<CrawlRequest, CrawlResult> {
      const apiKey = resolveApiKey(env);
      return {
        provider: "firecrawl",
        capability: "crawl",
        credentialFingerprint: credentialFingerprint(apiKey),
        request,
      };
    },

    decodeCached(value: unknown): CrawlResult | null {
      return decodeCrawlResult(value);
    },

    async invoke(request: CrawlRequest, signal?: AbortSignal): Promise<CrawlResult> {
      fetch.validate(request);

      const apiKey = resolveApiKey(env);
      const credFingerprint = credentialFingerprint(apiKey);
      const identityHash = computeAsyncJobStateHash({
        provider: "firecrawl",
        capability: "crawl",
        credentialFingerprint: credFingerprint,
        request,
      });
      const params = mapCrawlControls(request);
      const pollIntervalMs = resolveCrawlPollIntervalMs(env);
      const sleep = makeCrawlSleep(transport, signal);

      try {
        // Never wait behind a live creator after earning a terminal outcome.
        // Reap at most one stale lock and retry immediately without sleeping.
        const removeOwnedState = async (jobId: string): Promise<void> => {
          let entered = false;
          try {
            await withAsyncFileLock(stateDir, identityHash, async () => {
              entered = true;
              const state = await stateFile.read(identityHash);
              if (state?.requestId === jobId) await stateFile.remove(identityHash);
            }, {
              timeoutMs: DEFAULT_LOCK_TIMEOUT_MS,
              staleMs: DEFAULT_LOCK_STALE_MS,
              setTimeout: transport?.setTimeout,
              timeoutLabel: "Firecrawl crawl",
              noWait: true,
              reapStaleOnNoWait: true,
            });
          } catch (error) {
            if (!entered && error instanceof LockTimeoutError) return;
            throw error;
          }
        };
        // 1. Resume: an in-flight job for this request was already persisted
        //    (Ctrl-C / crash mid-poll). Poll it instead of creating a second
        //    one (double-charge prevention).
        const existing = await stateFile.read(identityHash);
        let id: string;
        if (existing !== null) {
          id = existing.requestId;
        } else {
          // 2. Reclaim-on-miss or create (zero-retry create; wx-flag write).
          id = (await reclaimOrCreateCrawlJob(
            apiKey,
            request,
            identityHash,
            params,
            stateFile,
            transport,
            stateDir,
          )).id;
        }

        // 3. Poll status to terminal, then collect the result once. We do
        //    NOT accumulate data[] across pre-completion polls — the
        //    completed response carries the full set (G0 #1).
        let recreated = false;
        let adopted = false;
        const failedIds = new Set<string>();
        for (;;) {
          if (signal?.aborted) {
            throw new TimeoutError(0, "Crawl polling aborted");
          }
          const poll = await pollFirecrawlCrawl(apiKey, id, transport);

          if (poll.status === "completed") {
            // Collect FIRST, remove only on success. If collection throws
            // (a malformed page, a pagination/network blip), the state file
            // stays so a re-run re-polls this already-completed (and paid-
            // for) job instead of POSTing a second, doubly-charging one.
            const result = await collectCrawlResult(poll, apiKey, request, transport);
            await removeOwnedState(id);
            return result;
          }
          if (poll.status === "failed") {
            await removeOwnedState(id);
            throw new ApiError("Firecrawl crawl job failed", 500);
          }
          if (poll.status === "cancelled") {
            // F-3: "cancelled" is a documented terminal poll status. Drop
            // state and throw a typed terminal — 499 is the standard
            // client-closed-request code, keeping the retry classifier clean.
            await removeOwnedState(id);
            throw new ApiError("Firecrawl crawl job cancelled", 499);
          }
          if (poll.status === "not_found") {
            // Server-side job disappeared — drop state and create fresh,
            // but at most once. A pathological server that 404s every
            // freshly-created job would otherwise loop and re-POST
            // indefinitely (each POST charges credits).
            failedIds.add(id);
            const recovery = await reclaimOrCreateCrawlJob(
              apiKey,
              request,
              identityHash,
              params,
              stateFile,
              transport,
              stateDir,
              id,
              failedIds,
              !adopted,
              !recreated,
            );
            // A concurrent writer can win persistence after selection (or
            // the provider can reuse an ID). Never poll a known missing ID.
            if (failedIds.has(recovery.id)) {
              throw new ApiError("Firecrawl crawl successor could not be resumed", 500);
            }
            id = recovery.id;
            adopted ||= recovery.adopted;
            recreated ||= recovery.replacementAttempted;
            continue;
          }
          // scraping: sleep and poll again. The state file already holds
          // the id (the load-bearing field for resume).
          await sleep(pollIntervalMs);
        }
      } catch (error) {
        if (isTestIsolationViolation(error)) throw error;
        throw normalizeFirecrawlError(error);
      }
    },
  };

  return { fetch };
}

// ---------------------------------------------------------------------------
// Descriptor factory
// ---------------------------------------------------------------------------

/**
 * Dependencies the Firecrawl Adapter accepts. The unified `transport`
 * seam carries `fetch` and timer injection; `crawlStateFile` is the
 * async-job-state port the async Crawl Capability uses for
 * resume-on-restart (tech-plan D2). Production defaults to the on-disk
 * implementation under `~/.scoutline/crawl/`; tests inject in-memory
 * doubles to exercise the lifecycle deterministically.
 */
export interface FirecrawlAdapterDependencies {
  readonly transport?: FirecrawlTransportDeps;
  readonly crawlStateFile?: AsyncJobStateFile;
  /** Disk dir for the crawl create-lock; defaults to asyncJobStateDir("crawl"). */
  readonly crawlStateDir?: string;
}

/**
 * Build the Firecrawl Provider Descriptor. Advertises the full Firecrawl
 * capability set. `create()` wires all six capabilities — Search, Reader,
 * Map, async Crawl (create→poll→resume + reclaim-on-miss), Quota
 * (`unit:"credits"`), and Diagnostics (single-scrape probe). Construction
 * is side-effect-free; the transport is invoked per Capability call.
 */
export function createFirecrawlDescriptor(
  dependencies?: FirecrawlAdapterDependencies,
): ProviderDescriptor {
  // #158: half-paired state knobs reject at construction — the lock dir
  // cannot be derived from an in-memory state file.
  assertAsyncJobStateKnobPair(
    "firecrawl",
    "crawlStateFile",
    "crawlStateDir",
    dependencies?.crawlStateFile !== undefined,
    dependencies?.crawlStateDir !== undefined,
  );
  const transport = dependencies?.transport;

  return {
    id: "firecrawl",
    isConfigured(env: NodeJS.ProcessEnv): boolean {
      return isFirecrawlConfigured(env);
    },
    capabilities(): ReadonlySet<ProviderCapability> {
      return new Set<ProviderCapability>([
        "search",
        "reader",
        "crawl",
        "map",
        "quota",
        "diagnostics",
      ]);
    },
    create(context: ProviderContext): ProviderAdapter {
      // #159: state-seam defaults resolve at create()-time, not at
      // descriptor construction — the registry constructs this factory's
      // result at MODULE IMPORT, so a construction-time string capture
      // would freeze asyncJobStateDir against the import-time env and
      // never see a SCOUTLINE_CACHE_DIR set later.
      const crawlStateDir = dependencies?.crawlStateDir ?? asyncJobStateDir("crawl");
      const crawlStateFile =
        dependencies?.crawlStateFile ?? createProductionAsyncJobStateFile(crawlStateDir);
      const search = createFirecrawlSearchCapability({ env: context.env, transport });
      const reader = createFirecrawlReaderCapability({ env: context.env, transport });
      const crawl = createFirecrawlCrawlCapability({
        env: context.env,
        transport,
        stateFile: crawlStateFile,
        stateDir: crawlStateDir,
      });
      const map = createFirecrawlMapCapability({ env: context.env, transport });
      const quota = createFirecrawlQuotaCapability({ env: context.env, transport });
      const diagnostics = createFirecrawlDiagnosticsCapability({ env: context.env, transport });
      return { id: "firecrawl", search, reader, crawl, map, quota, diagnostics };
    },
    // Provider-fallback Ticket 02 — see ProviderDescriptor.credentialEnvVars.
    credentialEnvVars: ["FIRECRAWL_API_KEY"],
  };
}
