/**
 * arXiv direct HTTP transport.
 *
 * Performs GETs against the arXiv Atom query endpoint
 * (`https://export.arxiv.org/api/query`). Keyless — no credential
 * model exists for arXiv (DESIGN D2 supplier table) — so there is no
 * credentials.ts: the adapter pins `credentialEnvVars: []` directly.
 * The response body is consumed as TEXT via `text()`: Atom is XML,
 * never JSON. No internal retry — shared execution owns retry policy.
 * Fetch and timers are injectable for tests; the house `USER_AGENT`
 * rides every request (D2 politeness).
 *
 * Boundary rules (ARCHITECTURE.md §2):
 *   - This client owns the wire request and HTTP status policy; the shared
 *     Science Supplier GET owns the bounded response lifecycle.
 *   - Must NOT perform response field normalization — the Adapter owns
 *     parsing. This module returns the raw XML string.
 */
import pkg from "../../../package.json" with { type: "json" };
import { retryHintOptions } from "../../lib/retry-after.js";
import { ApiError, AuthError, QuotaError, TimeoutError } from "../../lib/errors.js";
import { boundedScienceGet } from "../science-supplier-get.js";
import type { ProviderQuotaFetch } from "../types.js";
import { getGlobalFetch } from "../types.js";
import { clampTimeoutMs } from "../../lib/timeout.js";

const { version: VERSION } = pkg;

export const ARXIV_QUERY_URL = "https://export.arxiv.org/api/query";
const DEFAULT_TIMEOUT_MS = 30000;
const USER_AGENT = `scoutline/${VERSION}`;

/** Injectable transport dependencies (fetch, timers, env). */
export interface ArxivTransportDeps {
  readonly fetch?: ProviderQuotaFetch;
  readonly setTimeout?: typeof setTimeout;
  readonly clearTimeout?: typeof clearTimeout;
  readonly env?: NodeJS.ProcessEnv;
}

/** `ARXIV_TIMEOUT` override, clamped through the shared seam (#234). */
export function resolveTimeoutMs(env: NodeJS.ProcessEnv): number {
  const raw = parseInt(env.ARXIV_TIMEOUT || String(DEFAULT_TIMEOUT_MS), 10);
  return clampTimeoutMs(raw, DEFAULT_TIMEOUT_MS);
}

/**
 * arXiv-native query params (API field names). The Adapter maps the
 * Provider-neutral science requests into these before calling
 * {@link fetchArxivQuery}; the transport never imports a capability
 * contract.
 */
export interface ArxivQueryParams {
  /** Free-text search expression, e.g. `all:attention`. */
  readonly search_query?: string;
  /** Comma-separated arXiv id list for identifier-addressed fetches. */
  readonly id_list?: string;
  /** Zero-based first result offset. */
  readonly start?: number;
  /** Page bound; the diagnostics probe pins 1 (D2 round-3). */
  readonly max_results?: number;
}

/**
 * Layer 1 — HTTP-status mapping. Runs BEFORE the body is consumed; on
 * a non-2xx response the body is discarded and a typed error thrown.
 * 401/403 → AuthError; 408/504 → TimeoutError; other 4xx/5xx → ApiError
 * with the real status preserved for the shared retry classifier.
 */
function mapStatusError(status: number, timeoutMs: number, hintMs?: number): Error {
  if (status === 401 || status === 403) {
    return new AuthError("arXiv rejected the request");
  }
  if (status === 408 || status === 504) {
    return new TimeoutError(timeoutMs);
  }
  if (status === 429) {
    return new QuotaError(
      "arXiv rate-limited — keyless service; retry later",
      undefined,
      retryHintOptions(hintMs),
    );
  }
  return new ApiError("arXiv request failed", status, retryHintOptions(hintMs));
}

/**
 * Core GET. Sends the query params, maps a non-2xx status, and returns
 * the response body as text (the Atom XML document — `json()` is never
 * called). An external `signal` chains into the timeout controller so a
 * caller abort rejects the in-flight fetch immediately (house
 * AbortSignal threading rule, D4b).
 */
export async function fetchArxivQuery(
  params: ArxivQueryParams,
  deps: ArxivTransportDeps = {},
  signal?: AbortSignal,
): Promise<string> {
  const f = deps.fetch ?? getGlobalFetch<ProviderQuotaFetch>();
  const setT = deps.setTimeout ?? setTimeout;
  const clearT = deps.clearTimeout ?? clearTimeout;
  const env = deps.env ?? process.env;
  const timeoutMs = resolveTimeoutMs(env);
  const url = new URL(ARXIV_QUERY_URL);
  if (params.search_query !== undefined) url.searchParams.set("search_query", params.search_query);
  if (params.id_list !== undefined) url.searchParams.set("id_list", params.id_list);
  if (params.start !== undefined) url.searchParams.set("start", String(params.start));
  if (params.max_results !== undefined) {
    url.searchParams.set("max_results", String(params.max_results));
  }
  return await boundedScienceGet({
    supplier: "arXiv", url, userAgent: USER_AGENT, format: "text",
    timeoutMs, signal, mapStatusError, fetch: f, setTimeout: setT, clearTimeout: clearT,
  });
}
