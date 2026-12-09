/**
 * Europe PMC direct HTTP transport.
 *
 * GETs against the REST search endpoint
 * `https://www.ebi.ac.uk/europepmc/webservices/rest/search` (DESIGN D2
 * supplier table) consuming JSON. `format=json` is LOAD-BEARING and set
 * on every call: the endpoint defaults to XML. Europe PMC is keyless —
 * no credential model exists (`credentialEnvVars: []`).
 *
 * Politeness (DESIGN D2 politeness bullet): every request sends the
 * plain house `USER_AGENT` (`scoutline/${VERSION}`). The mailto-bearing
 * variants are OpenAlex (query param) and Crossref (UA-carried)
 * specifics — Europe PMC carries neither.
 *
 * Boundary rules (ARCHITECTURE.md §2):
 *   - This client owns the wire request and HTTP status policy; the shared
 *     Science Supplier GET owns the bounded response lifecycle.
 *   - Must NOT perform response field normalization — the Adapter owns
 *     parsing. This module returns the parsed JSON document as unknown.
 */
import pkg from "../../../package.json" with { type: "json" };
import { retryHintOptions } from "../../lib/retry-after.js";
import { ApiError, AuthError, QuotaError, TimeoutError } from "../../lib/errors.js";
import { boundedScienceGet } from "../science-supplier-get.js";
import type { ProviderQuotaFetch } from "../types.js";
import { getGlobalFetch } from "../types.js";
import { clampTimeoutMs } from "../../lib/timeout.js";

const { version: VERSION } = pkg;

export const EUROPEPMC_SEARCH_URL = "https://www.ebi.ac.uk/europepmc/webservices/rest/search";
const DEFAULT_TIMEOUT_MS = 30000;
/** Plain house UA (DESIGN D2 politeness bullet; no mailto variant here). */
const USER_AGENT = `scoutline/${VERSION}`;

/** Injectable transport dependencies (fetch, timers, env). */
export interface EuropepmcTransportDeps {
  readonly fetch?: ProviderQuotaFetch;
  readonly setTimeout?: typeof setTimeout;
  readonly clearTimeout?: typeof clearTimeout;
  readonly env?: NodeJS.ProcessEnv;
}

/** `EUROPEPMC_TIMEOUT` override, clamped through the shared seam (#234). */
export function resolveTimeoutMs(env: NodeJS.ProcessEnv): number {
  const raw = parseInt(env.EUROPEPMC_TIMEOUT || String(DEFAULT_TIMEOUT_MS), 10);
  return clampTimeoutMs(raw, DEFAULT_TIMEOUT_MS);
}

/**
 * Layer 1 — HTTP-status mapping, before the body is consumed. 401/403
 * → AuthError; 408/504 → TimeoutError; other 4xx/5xx → ApiError with
 * the real status preserved for the shared retry classifier.
 */
function mapStatusError(status: number, timeoutMs: number, hintMs?: number): Error {
  if (status === 401 || status === 403) {
    return new AuthError("Europe PMC rejected the request");
  }
  if (status === 408 || status === 504) {
    return new TimeoutError(timeoutMs);
  }
  if (status === 429) {
    return new QuotaError(
      "Europe PMC rate-limited — keyless service; retry later",
      undefined,
      retryHintOptions(hintMs),
    );
  }
  return new ApiError("Europe PMC request failed", status, retryHintOptions(hintMs));
}

/**
 * Core GET against the search endpoint. `params` carries the composed
 * EuropePMC query terms (`query`, `pageSize`) — the Adapter maps
 * Provider-neutral science requests into them; `format=json` is forced
 * here because the endpoint defaults to XML. Single GET, no entity
 * route. Returns the parsed JSON document. No internal retry — shared
 * execution owns retry policy.
 */
export async function fetchEuropepmcJson(
  params: Record<string, string>,
  deps: EuropepmcTransportDeps = {},
  signal?: AbortSignal,
): Promise<unknown> {
  const f = deps.fetch ?? getGlobalFetch<ProviderQuotaFetch>();
  const setT = deps.setTimeout ?? setTimeout;
  const clearT = deps.clearTimeout ?? clearTimeout;
  const env = deps.env ?? process.env;
  const timeoutMs = resolveTimeoutMs(env);
  const url = new URL(EUROPEPMC_SEARCH_URL);
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  url.searchParams.set("format", "json");
  // `core` result type (review): the default `lite` set omits
  // `abstractText`, so the adapter could never populate
  // `ScienceWork.summary`. `core` keeps the abstract in every record.
  url.searchParams.set("resultType", "core");
  return await boundedScienceGet({
    supplier: "Europe PMC", url, userAgent: USER_AGENT, format: "json",
    timeoutMs, signal, mapStatusError, fetch: f, setTimeout: setT, clearTimeout: clearT,
  });
}
