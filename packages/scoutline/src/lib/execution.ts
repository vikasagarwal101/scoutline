/**
 * Shared Execution Contract (DESIGN.md §10).
 *
 * Owns cache lookup, legacy read-through, retry policy, and local count
 * truncation for every Provider Capability. Capability Modules define
 * shared meaning; Adapters perform a single transport attempt; this
 * module is the single retry and cache-policy owner.
 *
 * Boundary rules (ARCHITECTURE.md §2):
 *   - May import capability types, Provider identity types, cache, and
 *     normalized errors.
 *   - Must NOT import a concrete Provider Adapter, UTCP, or `mmx-cli`.
 *   - Must NOT import command presentation or output mode modules.
 *
 * Order of operations for `executeSearch`:
 *   1. `capability.validate(request)`
 *   1b. Early return `[]` when the resolved count is `<= 0` (#230) —
 *       before cache identity, read, legacy read-through, invoke,
 *       consumption, and cache write.
 *   2. `capability.cacheIdentity(request, { legacyCount, count })`
 *   3. Read the provider-partitioned cache key
 *   4. Try and decode Adapter-supplied legacy candidates when applicable
 *   5. Invoke through `executeProviderOperation` (search also passes
 *      the optional count; Bocha and DeepSeek consume it)
 *   6. Retry only normalized retryable failures
 *   7. Cache the full normalized result
 *   8. Apply local count truncation
 */

import type { SearchCapability, SearchRequest, SearchSource } from "../capabilities/search.js";
import type { RepositoryOperation, RepositoryOperationKind } from "../capabilities/repository.js";
import type {
  ReaderCacheIdentity,
  ReaderFetchRequest,
  ReaderFetchResult,
  ReaderOperation,
  ReaderOperationKind,
} from "../capabilities/reader.js";
import { ScoutlineError, TimeoutError } from "./errors.js";
import { buildProviderCacheKey, type ResponseCache } from "./cache.js";
import type { ProviderCapability, ProviderId } from "../providers/types.js";
import type { ConsumptionSink, ConsumptionContext } from "./consumption.js";
import { emitConsumption, defaultAmountForCapability } from "./consumption.js";
import { getCapabilityMapping } from "./quota-mapping.js";

// ---------------------------------------------------------------------------
// Consumption category resolution (PB-T2 → PB-T3 seam)
// ---------------------------------------------------------------------------

/**
 * Resolve the snapshot category name a consumption event should target
 * for `(provider, capability)` by routing through PB-T3's mapping table.
 *
 * The four billable wrappers derive a {@link ConsumptionContext} at the
 * emission site. Pre-W1 they hardcoded the capability id (`"search"`,
 * `"reader"`, ...) as the `category`, which only matched the snapshot
 * category name for Tavily (whose endpoint names coincide with capability
 * ids). Z.AI stores categories as `"requests"`/`"tokens"` and Firecrawl
 * as `"Credits"`, so `writeConsumption`'s name match missed → only
 * `locallyUpdatedAt` advanced, no numeric decrement (W1).
 *
 * This helper uses the first static alias (or the provider-level
 * fallback) from {@link getCapabilityMapping} so the emitted category
 * matches the name the provider's normalizer wrote into the snapshot.
 *
 * For unmapped `(provider, capability)` pairs — observational
 * capabilities (`quota`/`diagnostics`), providers excluded from the
 * mapping table by policy (Brave/Exa), and MiniMax's empty-alias
 * sentinel — the capability id is returned unchanged. It matches no
 * snapshot category, so only `locallyUpdatedAt` advances, which is the
 * correct behavior for observational / non-spend capabilities.
 */
function resolveConsumptionCategory(provider: ProviderId, capabilityId: string): string {
  const mapping = getCapabilityMapping(provider, capabilityId as ProviderCapability);
  if (!mapping) return capabilityId;
  const alias = mapping.categoryAliases[0];
  if (alias) return alias;
  return mapping.providerFallbackCategory ?? capabilityId;
}

// ---------------------------------------------------------------------------
// Retry policy
// ---------------------------------------------------------------------------

/**
 * Retry policy for a single Provider operation. Defaults are applied
 * per-operation from {@link defaultRetryPolicy}.
 */
export interface RetryPolicy {
  maxRetries: number;
  baseDelayMs: number;
  maxDelayMs: number;
  jitterMs: number;
}

/**
 * Dependencies shared execution requires. `sleep` and `random` are
 * injected so retry backoff is deterministic under test.
 *
 * `consume` (PB-T2) is an OPTIONAL consumption sink. When present and
 * a billable wrapper supplies a {@link ConsumptionContext}, the retry
 * loop emits one event per `invoke()` attempt through this sink. When
 * absent (the default — and what every existing test passes), no event
 * is emitted and behavior is byte-for-byte identical to pre-PB-T2.
 * The sink is awaited; its failure is converted to a warning inside
 * the sink and never reaches the retry classifier.
 */
export interface ExecutionDependencies {
  readonly cache: ResponseCache;
  readonly sleep: (ms: number) => Promise<void>;
  readonly random: () => number;
  readonly consume?: ConsumptionSink;
  readonly now?: () => number;
}

/**
 * Provider operations that share a single retry policy table.
 *
 * The four legacy values identify Provider Capabilities that have a
 * 1:1 Capability-to-operation mapping (`"search"`, `"vision"`, ...)
 * The three repository operations are composed from the P6-02
 * {@link RepositoryOperationKind} source of truth so a future change
 * to that union (e.g. adding a fourth repository kind) propagates
 * here without further manual upkeep. The reader operation is
 * composed from the Reader Migration {@link ReaderOperationKind}
 * source of truth for the same reason.
 */
export type ProviderOperation =
  | "search"
  | "vision"
  | "quota"
  | "diagnostics"
  | RepositoryOperationKind
  | ReaderOperationKind
  | "crawl"
  | "map"
  | "research"
  | "science-search"
  | "science-get";

const DEFAULT_BASE_DELAY_MS = 500;
const DEFAULT_MAX_DELAY_MS = 8000;
const DEFAULT_JITTER_MS = 250;

/**
 * Default retry policy per operation. Search, quota, diagnostics, the
 * three repository operations, the reader operation, and the two science
 * operations allow one retry; Vision allows two to preserve shipped Z.AI
 * behaviour. Base delay 500 ms, max delay 8000 ms, jitter up to 250 ms.
 *
 * The repository, reader, and science operations inherit the existing
 * single-retry non-Vision policy (DESIGN.md §18) without altering the
 * behaviour of Search/Vision/Quota/Diagnostics; the new values are
 * routed through the same default branch as Search/Quota/Diagnostics.
 */
export function defaultRetryPolicy(operation: ProviderOperation): RetryPolicy {
  const base = {
    baseDelayMs: DEFAULT_BASE_DELAY_MS,
    maxDelayMs: DEFAULT_MAX_DELAY_MS,
    jitterMs: DEFAULT_JITTER_MS,
  };
  switch (operation) {
    case "vision":
      return { ...base, maxRetries: 2 };
    case "search":
    case "quota":
    case "diagnostics":
    case "repository-search":
    case "repository-read-file":
    case "repository-list-directory":
    case "reader-fetch":
    case "science-search":
    case "science-get":
      return { ...base, maxRetries: 1 };
    case "crawl":
    case "research":
    case "map":
      // No retry — double-charge risk. All three are cost-bearing
      // operations whose create-POST must not be retried by shared
      // execution (crawl is per-page; research is per-request; map
      // charges per batch). The Adapter's invoke() owns the full
      // create→poll→state-file lifecycle; reclaim-on-miss (crawl)
      // / state-file resume (research) recover a lost create-POST on
      // the next user invocation rather than an automatic retry.
      // Map has no server-side state to reclaim, so retry would
      // strictly double-charge; the documented `--no-fallback` cost
      // guarantee of `1/1/1` per command depends on this default
      // (tech-plan D2 / §3; 0.11.0 review Fix 1).
      return { ...base, maxRetries: 0 };
  }
}

/**
 * Classify whether a normalized error is retryable for a Provider
 * operation. Authentication, validation, unsupported, content-policy,
 * and exhausted-quota failures are terminal. Normalized timeout,
 * network, HTTP 429, and any 5xx (statusCode 500..599, inclusive)
 * equivalents are retryable.
 *
 * The 5xx range is matched as a closed interval so Provider-encoded
 * statuses that the upstream gateway passes through verbatim (501,
 * 505, 599, etc.) retry exactly once, matching Design §18 and
 * FR-090. Other 4xx codes remain terminal.
 *
 * An explicit `retryable` option (`retryableExplicit === true`) wins
 * over the code-based default in both directions. Errors constructed
 * without an explicit `retryable` option follow the code-based default
 * below. Non-Scoutline errors never retry — Adapters must normalize
 * failures before they leave the Adapter boundary.
 */
function isOperationRetryableError(error: unknown): boolean {
  if (!(error instanceof ScoutlineError)) return false;
  // Explicit retryable option wins over code-based defaults in both directions.
  if (error.retryableExplicit) return error.retryable;
  switch (error.code) {
    case "TIMEOUT_ERROR":
    case "NETWORK_ERROR":
      return true;
    case "API_ERROR": {
      // Design §18 / FR-090: 429 and any 5xx (500..599 inclusive) retry
      // once. The interval is closed so encoded Provider statuses that
      // pass through verbatim (501, 505, 599, ...) match the contract.
      const status = error.statusCode;
      return status !== undefined && (status === 429 || (status >= 500 && status <= 599));
    }
    default:
      return false;
  }
}

/**
 * Provider-supplied retry delay hint on a normalized error, in
 * milliseconds. Only finite, non-negative values are honoured — an
 * absent, `NaN`, `Infinity`, or negative field degrades to `undefined`
 * so the caller falls back to the policy backoff. The upper bound is
 * NOT applied here; the caller caps the merged delay with
 * `policy.maxDelayMs` so a hostile header can never extend a backoff
 * past the operation's ceiling.
 *
 * QuotaError is deliberately not consulted: it never reaches this
 * reader, because the classifier rejects it as terminal before the
 * backoff is computed. The hint stays informational there.
 */
function providerRetryHintMs(error: unknown): number | undefined {
  if (!(error instanceof ScoutlineError)) return undefined;
  const hint = error.retryAfterMs;
  if (typeof hint !== "number" || !Number.isFinite(hint) || hint < 0) return undefined;
  return hint;
}

// ---------------------------------------------------------------------------
// Abortable backoff sleep (issue #47)
// ---------------------------------------------------------------------------

/**
 * Backoff sleep raced against the caller's `AbortSignal` (issue #47).
 *
 * When `signal` is undefined — or never aborts — behavior is byte-for-byte
 * `sleep(ms)`: the injected sleep drives the wait, tests stay
 * deterministic. When the signal aborts mid-sleep, the returned promise
 * rejects immediately with an abort-classified `TimeoutError` (matching
 * the repo convention: adapters and the retry loop classify caller
 * cancellation as `TimeoutError`), instead of letting a multi-second
 * backoff run to completion after the caller is gone.
 *
 * If the sleep wins the race (resolves before the abort lands), the
 * promise resolves normally and the caller's existing post-sleep
 * `signal.aborted` re-check decides — the original invoke error is
 * rethrown there, preserving pre-existing semantics for that ordering.
 */
function abortableSleep(
  sleep: (ms: number) => Promise<void>,
  ms: number,
  signal: AbortSignal | undefined,
): Promise<void> {
  if (signal === undefined) return sleep(ms);
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const abort = (): void => {
      if (settled) return;
      settled = true;
      reject(new TimeoutError(0, "Provider operation was aborted during backoff"));
    };
    signal.addEventListener("abort", abort, { once: true });
    sleep(ms).then(
      () => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", abort);
        resolve();
      },
      (err: unknown) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", abort);
        reject(err);
      },
    );
  });
}

/**
 * Generic uncached retry wrapper. Performs no I/O of its own; the
 * caller supplies the invoke thunk and the cache strategy. Each
 * outward Provider operation has exactly one retry wrapper; Adapter
 * transport methods perform one attempt and never retry internally.
 *
 * PB-T2 — Consumption emission (the execution seam):
 *   - When `dependencies.consume` AND `consumption` are both supplied,
 *     one {@link ConsumptionEvent} is emitted **per `invoke()` call**
 *     (success or failure), BEFORE the invoke runs. Wrappers that have
 *     already returned on a cache hit never reach this loop, so cache
 *     hits emit no event. `quota` / `diagnostics` call this function
 *     directly with no `consumption` argument, so observational
 *     handlers emit nothing.
 *   - When either is absent (the default), zero events are emitted
 *     and behavior is byte-for-byte identical to pre-PB-T2.
 *   - The sink promise is awaited; its rejection is converted to a
 *     warning inside the sink and never reaches the retry classifier.
 *
 * The 5th parameter is additive and optional; existing 4-arg callers
 * (Quota, Doctor, and every pre-PB-T2 test) compile and behave
 * unchanged.
 *
 * Cancellation (issue #47): a pre-aborted `signal` rejects BEFORE the
 * consumption emission and the invoke — a caller that is already gone
 * performs no Provider work, no consumption event, and no backoff. An
 * abort that lands mid-backoff unwinds the sleep immediately
 * (`abortableSleep`) instead of running it to completion.
 *
 * Provider retry hint: an error carrying a finite, non-negative
 * `retryAfterMs` (parsed by an Adapter from `Retry-After` /
 * `X-RateLimit-Retry-After`) raises the backoff to
 * `min(maxDelayMs, max(policy backoff + jitter, retryAfterMs))`. An
 * absent field leaves the sleep byte-identical to the policy value.
 * Only retryable-class errors reach this point, so a hint on a
 * terminal `QuotaError` is never consumed.
 */
export async function executeProviderOperation<T>(
  operation: ProviderOperation,
  invoke: () => Promise<T>,
  dependencies: Pick<ExecutionDependencies, "sleep" | "random" | "consume" | "now">,
  retryPolicy?: RetryPolicy,
  consumption?: ConsumptionContext,
  signal?: AbortSignal,
): Promise<T> {
  const policy = retryPolicy ?? defaultRetryPolicy(operation);
  const sink = dependencies.consume;
  const now = dependencies.now ?? Date.now;
  let attempt = 0;
  for (;;) {
    // Caller-initiated cancellation is terminal — never invoke (issue
    // #47). Aborts are classified as TimeoutError, matching how the
    // adapters classify caller cancellation.
    if (signal?.aborted) {
      throw new TimeoutError(0, "Provider operation was aborted before invoke");
    }
    // PB-T2: emit BEFORE invoke. One event per loop iteration = one
    // event per invoke() call. Cache hits never reach here (wrappers
    // return before invoking). A retrying failure emits once per
    // attempt.
    if (sink && consumption) {
      await emitConsumption(sink, consumption, attempt + 1, now);
    }
    try {
      return await invoke();
    } catch (error) {
      // Caller-initiated cancellation is terminal — never retry.
      if (signal?.aborted) throw error;
      if (attempt >= policy.maxRetries) throw error;
      if (!isOperationRetryableError(error)) throw error;
      const backoff = Math.min(policy.maxDelayMs, policy.baseDelayMs * Math.pow(2, attempt));
      const jitter = Math.floor(dependencies.random() * policy.jitterMs);
      // A Provider retry hint is a FLOOR over the policy backoff, never a
      // replacement: the wait is the larger of the two, bounded by the
      // policy ceiling so a hostile header cannot extend it. Without a
      // hint the computed delay is exactly the policy value.
      const hint = providerRetryHintMs(error);
      // #197 review: cap the HINT only, not the merged delay — the
      // no-hint path lets backoff+jitter exceed maxDelayMs, so capping
      // the merge could pull the sleep BELOW what the same attempt
      // would have slept without a hint (the floor must be
      // unconditional). The cap still bounds hostile header values.
      const delay =
        hint === undefined
          ? backoff + jitter
          : Math.max(backoff + jitter, Math.min(policy.maxDelayMs, hint));
      // Abortable backoff (issue #47): an abort mid-sleep rejects
      // immediately instead of outliving the caller.
      await abortableSleep(dependencies.sleep, delay, signal);
      // Re-check after backoff: signal may have aborted during sleep.
      if (signal?.aborted) throw error;
      attempt += 1;
    }
  }
}

// ---------------------------------------------------------------------------
// Search execution
// ---------------------------------------------------------------------------

/**
 * Apply command-level count truncation to a normalized result. Count
 * is meaning local to the command Module: zero returns an empty list,
 * a positive count slices, and an absent count returns everything.
 */
function applyCount(
  result: readonly SearchSource[],
  count: number | undefined,
): readonly SearchSource[] {
  if (count === undefined) return result;
  if (count <= 0) return [];
  return result.slice(0, count);
}

/**
 * Execute a normalized Search through the shared pipeline:
 * validate → cache identity → new-key read → optional legacy
 * read-through → invoke with retry → cache the full result → apply
 * count truncation.
 *
 * Count stays a local concern for every Adapter except Bocha (#211).
 * The count is OFFERED to every Adapter through the cacheIdentity
 * compatibility options and the third invoke argument; only Bocha
 * consumes it (forwarding it to the wire and partitioning its cache
 * entries by it). Every other Adapter ignores both channels, so for
 * them the count enters neither the cache identity request nor the
 * Provider request — for Z.AI it reaches the Adapter only as
 * `legacyCount`, to reconstruct old keys.
 */
export async function executeSearch(
  capability: SearchCapability,
  request: SearchRequest,
  options: { count?: number; noCache?: boolean; retryPolicy?: RetryPolicy; signal?: AbortSignal },
  dependencies: ExecutionDependencies,
): Promise<readonly SearchSource[]> {
  // 1. Validate Capability request.
  capability.validate(request);

  // 1b. Issue #230: a resolved count <= 0 guarantees an empty result
  //     after applyCount. Return before cache identity, cache read,
  //     legacy read-through, invoke, consumption, and cache write — a
  //     guaranteed slice-to-empty must not bill a provider call or
  //     persist a cache entry. Validation still runs first: count 0 is
  //     a no-op, not a license to skip request validation.
  if (options.count !== undefined && options.count <= 0) {
    return [];
  }

  // 2. Adapter-owned cache identity (after validation).
  const identity = capability.cacheIdentity(request, {
    legacyCount: options.count,
    count: options.count,
  });

  // 3. Read the provider-partitioned cache key.
  const newKey = buildProviderCacheKey({
    provider: identity.provider,
    capability: identity.capability,
    credentialFingerprint: identity.credentialFingerprint,
    request: identity.request,
  });

  if (!options.noCache) {
    const cached = (await dependencies.cache.get(newKey)) as readonly SearchSource[] | null;
    if (cached !== null) {
      return applyCount(cached, options.count);
    }

    // 4. Adapter-owned legacy candidates (Z.AI only). Invalid raw data
    //    is a miss; a valid hit populates the new key but the legacy
    //    file is never changed or deleted.
    if (identity.legacyCandidates) {
      for (const candidate of identity.legacyCandidates) {
        const raw = await dependencies.cache.get(candidate.key);
        if (raw === null) continue;
        const decoded = candidate.decode(raw);
        if (decoded !== null) {
          await dependencies.cache.set(newKey, decoded);
          return applyCount(decoded, options.count);
        }
      }
    }
  }

  // 5 + 6. Invoke through executeProviderOperation; retryable failures
  //        are retried with backoff driven by the injected sleep+random.
  //
  // PB-T2: when a consumption sink is wired, derive a ConsumptionContext
  //        from the cache identity (provider + canonical capability id)
  //        and pass it through. The category is routed through PB-T3's
  //        mapping table (W1) so it matches the provider-specific snapshot
  //        category name (ZAI `"requests"`, Firecrawl `"Credits"`, Tavily
  //        endpoint names) rather than the raw capability id. The default
  //        amount is the honest per-capability estimate (Search = 1
  //        estimated request). Cache hits returned above emit nothing.
  const consumption: ConsumptionContext | undefined =
    dependencies.consume !== undefined
      ? {
          provider: identity.provider,
          credentialFingerprint: identity.credentialFingerprint,
          capabilityId: "search",
          category: resolveConsumptionCategory(identity.provider, "search"),
          unit: "requests",
          amount: defaultAmountForCapability("search"),
        }
      : undefined;
  const result = await executeProviderOperation(
    "search",
    () => capability.invoke(request, options.signal, options.count),
    dependencies,
    options.retryPolicy,
    consumption,
    options.signal,
  );

  // 7. Cache the full normalized result before count is applied.
  if (!options.noCache) {
    await dependencies.cache.set(newKey, result);
  }

  // 8. Local count truncation.
  return applyCount(result, options.count);
}

// ---------------------------------------------------------------------------
// Repository execution (DESIGN.md §18, §10)
// ---------------------------------------------------------------------------

/**
 * Options for {@link executeRepositoryOperation}. `noCache` bypasses
 * the provider-partitioned cache and the legacy read-through cache
 * for both reads and writes; it never bypasses validation, identity,
 * invoke, or retry semantics. `retryPolicy` overrides the default
 * single-retry non-Vision policy from {@link defaultRetryPolicy}.
 */
export interface ExecuteRepositoryOptions {
  noCache?: boolean;
  retryPolicy?: RetryPolicy;
  /**
   * Cooperative-cancellation signal forwarded to `operation.invoke`. When
   * aborted, a supporting Adapter stops early. Unsupported operations
   * ignore it.
   */
  signal?: AbortSignal;
}

/**
 * Generic cache + retry executor for every cacheable Repository
 * Capability operation (Search, Read File, Directory Listing).
 *
 * The observable order is fixed and exhaustively enumerated in
 * DESIGN.md §18:
 *
 *   1. `operation.validate(request)` — throws `ValidationError`
 *      synchronously before any cache or Adapter work.
 *   2. `operation.cacheIdentity(request)` — Adapter computes the
 *      provider-partitioned cache key and ordered legacy candidates
 *      from the validated request and a single resolved credential.
 *   3. Read the provider-partitioned cache key and pass the raw value
 *      through `operation.decodeCached`. A valid decode returns
 *      immediately; `null` is a miss; malformed values never propagate
 *      through a generic cast.
 *   4. For each legacy candidate, in declaration order, read the
 *      legacy key and pass it through the candidate's `decode`. A
 *      valid legacy hit is written through to the normalized key
 *      (the legacy file is never changed or deleted) and returned.
 *      A malformed legacy value is a miss.
 *   5. `operation.invoke(request)` is wrapped through
 *      `executeProviderOperation` with the existing single-retry
 *      non-Vision policy. Each retry creates a fresh Adapter
 *      transport attempt; cache hits create no transport.
 *   6. The normalized result is written to the provider-partitioned
 *      cache key.
 *
 * `--no-cache` skips steps 3, 4, and 6. It never skips validation
 * (1), identity (2), invoke (5), or retry semantics.
 *
 * `executeRepositoryOperation` imports no Z.AI, MiniMax, MCP, UTCP,
 * command-output, BFS, selection, or presentation module.
 */
export async function executeRepositoryOperation<Request, Result>(
  operation: RepositoryOperation<Request, Result>,
  request: Request,
  options: ExecuteRepositoryOptions,
  dependencies: ExecutionDependencies,
): Promise<Result> {
  // 1. Validate Capability request.
  operation.validate(request);

  // 2. Adapter-owned cache identity (after validation). The Adapter
  //    resolves its credential exactly once and returns legacy
  //    candidates alongside the full fingerprint and canonical
  //    request. Candidate construction performs no ambient
  //    environment read.
  const identity = operation.cacheIdentity(request);

  // 3. Provider-partitioned cache key.
  //
  // The key namespace is `<capability>-<operation>` rather than the
  // umbrella Capability alone, so File and Directory operations —
  // which share the `{ repository, path }` request shape — cannot
  // collide. This composes the existing `buildProviderCacheKey` slot
  // without mutating `buildProviderCacheKey` or its existing callers
  // (Search, Vision, Quota, Diagnostics still pass a single Capability
  // name). The canonical request object is unchanged; only the
  // capability argument gains the operation suffix.
  const newKey = buildProviderCacheKey({
    provider: identity.provider,
    capability: `${identity.capability}-${identity.operation}`,
    credentialFingerprint: identity.credentialFingerprint,
    request: identity.request,
  });

  if (!options.noCache) {
    const raw = await dependencies.cache.get(newKey);
    if (raw !== null) {
      const decoded = operation.decodeCached(raw);
      if (decoded !== null) {
        return decoded;
      }
      // Malformed normalized value: treat as a miss and fall through.
    }

    // 4. Ordered legacy candidates. Each candidate's decode is
    //    total — invalid raw data is a miss. A valid legacy hit
    //    populates the new key but the legacy file is never
    //    changed or deleted.
    for (const candidate of identity.legacyCandidates) {
      const legacyRaw = await dependencies.cache.get(candidate.key);
      if (legacyRaw === null) continue;
      const decoded = candidate.decode(legacyRaw);
      if (decoded !== null) {
        await dependencies.cache.set(newKey, decoded);
        return decoded;
      }
    }
  }

  // 5. Retry-wrapped invoke. Auth, Validation, Unsupported, and
  //    exhausted Quota failures are terminal; transient timeout,
  //    network, and 5xx/429-equivalent failures get one retry.
  //
  // PB-T2: when a sink is wired, derive a ConsumptionContext from the
  //        adapter-owned cache identity. The canonical capability id is
  //        the descriptor capability (`repository-exploration`); the
  //        category is routed through PB-T3's mapping table (W1) so it
  //        matches the provider-specific snapshot category name. Cache
  //        hits returned above emit nothing.
  const consumption: ConsumptionContext | undefined =
    dependencies.consume !== undefined
      ? {
          provider: identity.provider,
          credentialFingerprint: identity.credentialFingerprint,
          capabilityId: "repository-exploration",
          category: resolveConsumptionCategory(identity.provider, "repository-exploration"),
          unit: "requests",
          amount: defaultAmountForCapability("repository-exploration"),
        }
      : undefined;
  const result = await executeProviderOperation(
    // `operation.kind` is `RepositoryOperationKind`, which is
    // composed into `ProviderOperation` directly — no cast needed
    // and a future kind union change propagates automatically.
    operation.kind,
    () => operation.invoke(request, options.signal),
    dependencies,
    options.retryPolicy,
    consumption,
    options.signal,
  );

  // 6. Cache the full normalized result before returning.
  if (!options.noCache) {
    await dependencies.cache.set(newKey, result);
  }

  return result;
}

// ---------------------------------------------------------------------------
// Reader execution (DESIGN.md §18, reader-migration-core-flows,
// reader-migration-tech-plan Ticket 04).
// ---------------------------------------------------------------------------

/**
 * Options for {@link executeReaderOperation}. `noCache` bypasses the
 * provider-partitioned cache and the legacy read-through cache for
 * both reads and writes; it never bypasses validation, identity,
 * invoke, or retry semantics. `retryPolicy` overrides the default
 * single-retry non-Vision policy from {@link defaultRetryPolicy}.
 */
export interface ExecuteReaderOptions {
  noCache?: boolean;
  retryPolicy?: RetryPolicy;
  /**
   * Cooperative-cancellation signal forwarded to `operation.invoke`. When
   * aborted, a supporting Adapter stops early. Unsupported operations
   * ignore it.
   */
  signal?: AbortSignal;
}

/**
 * Generic cache + retry executor for the Reader Capability's
 * `reader-fetch` operation. Structurally identical to
 * {@link executeRepositoryOperation}; the two are duplicated rather
 * than shared because factoring them would widen this ticket's
 * scope (modifying repository.ts further). Future consolidation is
 * a separate refactor.
 *
 * The observable order is fixed:
 *
 *   1. `operation.validate(request)` — throws `ValidationError`
 *      synchronously before any cache or Adapter work.
 *   2. `operation.cacheIdentity(request)` — Adapter computes the
 *      provider-partitioned cache key and ordered legacy candidates
 *      from the validated request and a single resolved credential.
 *   3. Read the provider-partitioned cache key and pass the raw
 *      value through `operation.decodeCached`. A valid decode
 *      returns immediately; `null` is a miss; malformed values
 *      never propagate through a generic cast.
 *   4. For each legacy candidate, in declaration order, read the
 *      legacy key and pass it through the candidate's `decode`. A
 *      valid legacy hit is written through to the normalized key
 *      (the legacy file is never changed or deleted) and returned.
 *      A malformed legacy value is a miss.
 *   5. `operation.invoke(request)` is wrapped through
 *      `executeProviderOperation` with the single-retry non-Vision
 *      policy. Each retry creates a fresh Adapter transport attempt;
 *      cache hits create no transport.
 *   6. The normalized result is written to the provider-partitioned
 *      cache key.
 *
 * `--no-cache` skips steps 3, 4, and 6. It never skips validation
 * (1), identity (2), invoke (5), or retry semantics.
 *
 * `executeReaderOperation` imports no Z.AI, MiniMax, MCP, UTCP,
 * command-output, selection, or presentation module.
 */
export async function executeReaderOperation(
  operation: ReaderOperation<ReaderFetchRequest, ReaderFetchResult>,
  request: ReaderFetchRequest,
  options: ExecuteReaderOptions,
  dependencies: ExecutionDependencies,
): Promise<ReaderFetchResult> {
  // 1. Validate Capability request.
  operation.validate(request);

  // 2. Adapter-owned cache identity (after validation). The Adapter
  //    resolves its credential exactly once and returns legacy
  //    candidates alongside the full fingerprint and canonical
  //    request. Candidate construction performs no ambient
  //    environment read.
  const identity: ReaderCacheIdentity<ReaderFetchRequest, ReaderFetchResult> =
    operation.cacheIdentity(request);

  // 3. Provider-partitioned cache key.
  //
  // The key namespace is `${capability}-${operation}` rather than the
  // umbrella Capability alone, mirroring the repository convention so
  // future Reader operations cannot collide. The capability argument
  // gains the operation suffix.
  const newKey = buildProviderCacheKey({
    provider: identity.provider,
    capability: `${identity.capability}-${identity.operation}`,
    credentialFingerprint: identity.credentialFingerprint,
    request: identity.request,
  });

  if (!options.noCache) {
    const raw = await dependencies.cache.get(newKey);
    if (raw !== null) {
      const decoded = operation.decodeCached(raw);
      if (decoded !== null) {
        return decoded;
      }
      // Malformed normalized value: treat as a miss and fall through.
    }

    // 4. Ordered legacy candidates. Each candidate's decode is
    //    total — invalid raw data is a miss. A valid legacy hit
    //    populates the new key but the legacy file is never
    //    changed or deleted.
    for (const candidate of identity.legacyCandidates) {
      const legacyRaw = await dependencies.cache.get(candidate.key);
      if (legacyRaw === null) continue;
      const decoded = candidate.decode(legacyRaw);
      if (decoded !== null) {
        await dependencies.cache.set(newKey, decoded);
        return decoded;
      }
    }
  }

  // 5. Retry-wrapped invoke. Auth, Validation, Unsupported, and
  //    exhausted Quota failures are terminal; transient timeout,
  //    network, and 5xx/429-equivalent failures get one retry.
  //
  // PB-T2: when a sink is wired, derive a ConsumptionContext from the
  //        adapter-owned cache identity. Canonical capability id is
  //        `reader`; the category is routed through PB-T3's mapping table
  //        (W1) so it matches the provider-specific snapshot category name
  //        (ZAI `"requests"`, Tavily `"extract"`, Firecrawl `"Credits"`).
  //        Cache hits returned above emit nothing.
  const consumption: ConsumptionContext | undefined =
    dependencies.consume !== undefined
      ? {
          provider: identity.provider,
          credentialFingerprint: identity.credentialFingerprint,
          capabilityId: "reader",
          category: resolveConsumptionCategory(identity.provider, "reader"),
          unit: "requests",
          amount: defaultAmountForCapability("reader"),
        }
      : undefined;
  const result = await executeProviderOperation(
    operation.kind,
    () => operation.invoke(request, options.signal),
    dependencies,
    options.retryPolicy,
    consumption,
    options.signal,
  );

  // 6. Cache the full normalized result before returning.
  if (!options.noCache) {
    await dependencies.cache.set(newKey, result);
  }

  return result;
}

// ---------------------------------------------------------------------------
// Generic cached operation execution (tech-plan §4)
// ---------------------------------------------------------------------------

/**
 * Identity used to read and write a provider-partitioned cache entry for
 * a generic {@link CachedOperation}. `credentialFingerprint` is the full
 * lowercase SHA-256 hex digest of the resolved credential; `request` is
 * the normalized Capability request.
 *
 * Unlike {@link ReaderCacheIdentity} and the repository identity, this
 * shape carries NO `operation` field and NO `legacyCandidates` — the new
 * capabilities (crawl, map, research) have no v0.2 legacy cache entries
 * to read through (tech-plan §4 / D2).
 */
export interface CacheIdentity<Request, Result> {
  readonly provider: ProviderId;
  readonly capability: string;
  readonly credentialFingerprint: string;
  readonly request: Readonly<Request>;
}

/**
 * Generic cached operation descriptor for capabilities built on the
 * simplified execution wrapper (crawl, map, research). Same surface as
 * {@link RepositoryOperation} and {@link ReaderOperation} — `validate`,
 * `cacheIdentity`, `decodeCached`, `invoke` — minus the legacy-candidate
 * machinery.
 */
export interface CachedOperation<Request, Result> {
  readonly kind: string;
  /**
   * Validate the request before any Provider access. Throws
   * `ValidationError` for missing required fields and
   * `UnsupportedOptionError` for Provider-specific options the Adapter
   * does not accept.
   */
  validate(request: Request): void;
  /**
   * Build the cache identity for a request. Called only after `validate`
   * succeeds.
   */
  cacheIdentity(request: Request): CacheIdentity<Request, Result>;
  /**
   * Total decoder for cached normalized entries. Accepts `unknown`,
   * validates shape, returns the typed result or `null`. NEVER throws.
   */
  decodeCached(value: unknown): Result | null;
  /**
   * Invoke the Provider and return the normalized result. The Adapter
   * closes its transport and never retries inside this method; shared
   * execution owns retry policy.
   *
   * `signal` is an OPTIONAL cooperative-cancellation channel. When a
   * caller threads an `AbortSignal` through `executeCachedOperation`, the
   * Adapter MAY observe it (e.g. in a long-running poll loop) to stop
   * early and release pending timers so the process can exit. Operations
   * that have nothing to abort (crawl, map) simply ignore it.
   */
  invoke(request: Request, signal?: AbortSignal): Promise<Result>;
}

/**
 * Options for {@link executeCachedOperation}. `noCache` bypasses the
 * provider-partitioned cache for both reads and writes; it never bypasses
 * validation, identity, invoke, or retry semantics. `retryPolicy`
 * overrides the default policy from {@link defaultRetryPolicy}.
 */
export interface ExecuteCachedOptions {
  noCache?: boolean;
  retryPolicy?: RetryPolicy;
  /**
   * Cooperative-cancellation signal forwarded to `operation.invoke`. When
   * aborted, a supporting Adapter (currently research's poll loop) stops
   * early and releases pending timers so a CLI that has already timed out
   * can exit cleanly instead of staying alive on a lingering `setTimeout`.
   * Unsupported operations ignore it.
   */
  signal?: AbortSignal;
}

/**
 * Simplified generic cache + retry executor for capabilities without
 * legacy cache entries (crawl, map, research). Mirrors the observable
 * ordering of {@link executeReaderOperation} but omits the
 * legacy-candidate loop (tech-plan §4 / D2).
 *
 * The observable order is fixed:
 *
 *   1. `operation.validate(request)` — throws `ValidationError`
 *      synchronously before any cache or Adapter work.
 *   2. `operation.cacheIdentity(request)` — Adapter computes the
 *      provider-partitioned cache key from the validated request and
 *      a single resolved credential.
 *   3. Read the provider-partitioned cache key and pass the raw value
 *      through `operation.decodeCached`. A valid decode returns
 *      immediately; `null` is a miss; malformed values never propagate.
 *   4. `operation.invoke(request)` is wrapped through
 *      `executeProviderOperation` with the default retry policy derived
 *      from `identity.capability` (which is a valid `ProviderOperation`
 *      member for every capability using this wrapper). Each retry
 *      creates a fresh Adapter transport attempt; cache hits create no
 *      transport.
 *   5. The normalized result is written to the provider-partitioned
 *      cache key.
 *
 * `--no-cache` skips steps 3 and 5. It never skips validation (1),
 * identity (2), invoke (4), or retry semantics.
 */
export async function executeCachedOperation<Request, Result>(
  operation: CachedOperation<Request, Result>,
  request: Request,
  options: ExecuteCachedOptions,
  dependencies: ExecutionDependencies,
): Promise<Result> {
  // 1. Validate Capability request.
  operation.validate(request);

  // 2. Adapter-owned cache identity (after validation).
  const identity = operation.cacheIdentity(request);

  // 3. Provider-partitioned cache key. The key namespace is
  //    `${capability}-${operation.kind}` (mirrors the reader/repository
  //    convention) so future operations under the same capability cannot
  //    collide: `crawl-crawl-fetch`, `map-map-fetch`, etc.
  const newKey = buildProviderCacheKey({
    provider: identity.provider,
    capability: `${identity.capability}-${operation.kind}`,
    credentialFingerprint: identity.credentialFingerprint,
    request: identity.request,
  });

  if (!options.noCache) {
    const raw = await dependencies.cache.get(newKey);
    if (raw !== null) {
      const decoded = operation.decodeCached(raw);
      if (decoded !== null) {
        return decoded;
      }
      // Malformed normalized value: treat as a miss and fall through.
    }
  }

  // 4. Retry-wrapped invoke. The capability name in the cache identity
  //    ("crawl", "map", "research") IS a valid ProviderOperation member
  //    and drives the default retry policy. Auth, Validation,
  //    Unsupported, and exhausted Quota failures are terminal; transient
  //    timeout, network, and 5xx/429-equivalent failures get the
  //    operation-specific retry count.
  //
  // PB-T2: when a sink is wired, derive a ConsumptionContext from the
  //        adapter-owned cache identity. The category is routed through
  //        PB-T3's mapping table (W1) so it matches the provider-specific
  //        snapshot category name (Firecrawl `"Credits"`, Tavily endpoint
  //        names) rather than the raw capability id. Cost model:
  //          - `crawl`  → unknown (per-page credits, count varies)
  //          - `map`    → estimate 1 (single batch cost)
  //          - `research` → unknown (4–250 credits, request-dependent)
  //        Cache hits returned above emit nothing.
  const capabilityId = identity.capability;
  const consumption: ConsumptionContext | undefined =
    dependencies.consume !== undefined
      ? {
          provider: identity.provider,
          credentialFingerprint: identity.credentialFingerprint,
          capabilityId,
          category: resolveConsumptionCategory(identity.provider, capabilityId),
          ...(capabilityId === "crawl"
            ? { unit: "credits" as const }
            : capabilityId === "map"
              ? { unit: "credits" as const }
              : capabilityId === "research"
                ? { unit: "credits" as const }
                : {}),
          amount: defaultAmountForCapability(capabilityId),
        }
      : undefined;
  const result = await executeProviderOperation(
    identity.capability as ProviderOperation,
    () => operation.invoke(request, options.signal),
    dependencies,
    options.retryPolicy,
    consumption,
    options.signal,
  );

  // 5. Cache the full normalized result before returning.
  if (!options.noCache) {
    await dependencies.cache.set(newKey, result);
  }

  return result;
}
