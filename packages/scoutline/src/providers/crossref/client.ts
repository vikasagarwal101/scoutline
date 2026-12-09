/**
 * Crossref direct HTTP transport.
 *
 * GETs against `https://api.crossref.org/works` (DESIGN D2 supplier
 * table) consuming JSON. Crossref is keyless — no credential model
 * exists (`credentialEnvVars: []`; mailto is politeness, not a
 * credential). The polite-pool contact rides the User-Agent itself —
 * the Crossref convention (UA-carried mailto), unlike OpenAlex's
 * query-param convention — so the house `USER_AGENT` carries a
 * `mailto:` contact on every request, unconditionally.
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

export const CROSSREF_WORKS_URL = "https://api.crossref.org/works";
const DEFAULT_TIMEOUT_MS = 30000;
/**
 * House UA with the polite-pool contact (DESIGN D2 politeness bullet):
 * Crossref reads the `mailto:` contact out of the User-Agent, so every
 * request lands in the polite pool. Keyless posture — unconditional.
 */
const USER_AGENT = `scoutline/${VERSION} (mailto:scoutline@localhost)`;

/** Injectable transport dependencies (fetch, timers, env). */
export interface CrossrefTransportDeps {
  readonly fetch?: ProviderQuotaFetch;
  readonly setTimeout?: typeof setTimeout;
  readonly clearTimeout?: typeof clearTimeout;
  readonly env?: NodeJS.ProcessEnv;
}

/** `CROSSREF_TIMEOUT` override, clamped through the shared seam (#234). */
export function resolveTimeoutMs(env: NodeJS.ProcessEnv): number {
  const raw = parseInt(env.CROSSREF_TIMEOUT || String(DEFAULT_TIMEOUT_MS), 10);
  return clampTimeoutMs(raw, DEFAULT_TIMEOUT_MS);
}

/**
 * Layer 1 — HTTP-status mapping, before the body is consumed. 401/403
 * → AuthError; 408/504 → TimeoutError; other 4xx/5xx → ApiError with
 * the real status preserved for the shared retry classifier.
 */
function mapStatusError(status: number, timeoutMs: number, hintMs?: number): Error {
  if (status === 401 || status === 403) {
    return new AuthError("Crossref rejected the request");
  }
  if (status === 408 || status === 504) {
    return new TimeoutError(timeoutMs);
  }
  if (status === 429) {
    return new QuotaError(
      "Crossref rate-limited — keyless service; retry later",
      undefined,
      retryHintOptions(hintMs),
    );
  }
  return new ApiError("Crossref request failed", status, retryHintOptions(hintMs));
}

/**
 * Percent-encode one entity-route path segment, preserving `/` at the
 * caller. Encodes the URL-delimiter characters (`?`, `#`) and a stray
 * `%` (keeps the segment unambiguous); leaves the DOI-legal punctuation
 * (`: . - _ ~`) readable.
 */
function encodePathSegment(segment: string): string {
  // Dot-only segments are double-encoded (review): `new URL`
  // normalizes an unencoded `..` away (`/works/../x` → `/works/x`),
  // silently addressing the WRONG entity. %252E survives URL parsing
  // as the literal segment `..`.
  if (segment === "." || segment === "..") {
    return segment.replaceAll(".", "%252E");
  }
  return segment.replace(/[?#%]/g, (c) => encodeURIComponent(c));
}

/**
 * Core GET. `params` carries Crossref-native query parameters (query,
 * query.author, query.container-title, filter, rows — the Adapter maps
 * Provider-neutral science requests into these); `path` addresses an
 * entity route for identifier-addressed gets (e.g. `10.1038/...`).
 * Returns the parsed JSON document. No internal retry — shared
 * execution owns retry policy.
 */
export async function fetchCrossrefJson(
  params: Record<string, string>,
  deps: CrossrefTransportDeps = {},
  signal?: AbortSignal,
  path = "",
): Promise<unknown> {
  const f = deps.fetch ?? getGlobalFetch<ProviderQuotaFetch>();
  const setT = deps.setTimeout ?? setTimeout;
  const clearT = deps.clearTimeout ?? clearTimeout;
  const env = deps.env ?? process.env;
  const timeoutMs = resolveTimeoutMs(env);
  // Entity-route path segments are percent-encoded (review): a DOI
  // suffix containing `?` or `#` would otherwise be truncated into the
  // query/fragment by `new URL`. `/` separators are preserved.
  const url = new URL(
    `${CROSSREF_WORKS_URL}${
      path ? `/${path.replace(/^\/+/, "").split("/").map(encodePathSegment).join("/")}` : ""
    }`,
  );
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  return await boundedScienceGet({
    supplier: "Crossref", url, userAgent: USER_AGENT, format: "json",
    timeoutMs, signal, mapStatusError, fetch: f, setTimeout: setT, clearTimeout: clearT,
  });
}
