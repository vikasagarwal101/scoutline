/**
 * MCP (Model Context Protocol) client for Z.AI services using the direct MCP SDK
 *
 * Supports four MCP servers:
 * - Vision: Image and video analysis (stdio)
 * - ZRead: GitHub repository exploration
 * - Web Search: Real-time web search
 * - Web Reader: Web page content extraction
 */

import { DirectCodeModeClient } from "./code-mode-mcp.js";
import type { Tool } from "./mcp-tool.js";
import {
  buildMcpRegistration,
  buildToolCacheConfig,
  resolveVisionMcpConfig,
  getMcpToolName,
  projectInternalToolName,
  MCP_MANUAL_NAME,
} from "./mcp-config.js";
import {
  ApiError,
  AuthError,
  ConfigurationError,
  NetworkError,
  TimeoutError,
  ValidationError,
} from "./errors.js";
import { loadConfig, getApiKey, getMcpEndpoints } from "./config.js";
import { buildCacheKey, readCache, writeCache } from "./cache.js";
import { readToolCache, writeToolCache, type ToolCacheConfig } from "./tool-cache.js";
import { redactSecrets, redactTool, configuredSecrets } from "./redact.js";
import type { ReaderRawResponse } from "../capabilities/reader.js";
import { clampTimeoutMs } from "./timeout.js";

// Retry/timeout defaults resolved per-instance from the invocation-local
// env (options.env ?? process.env) in the constructor — not frozen at
// module import time. See ticket 1.7.

/** Fallbacks when the corresponding env var is unset. */
const FALLBACK_TIMEOUT_MS = 30_000;
/**
 * #117 / PR #125 review — upper bound for the failure-path auth probe.
 * The probe runs only after initialization already failed, so it must
 * not add the full request timeout to that failure; auth rejections
 * answer fast, and a slow/unreachable probe endpoint is simply
 * inconclusive (null → today's error shape).
 */
const PROBE_TIMEOUT_MS = 5_000;
/**
 * #128 — provenance sentinel stamped on the ApiError constructed when
 * registerManual reports failure (`result.success === false`). The
 * failure-path auth probe is allowed to classify ONLY this error class;
 * factory/transport-thrown ApiErrors stay untagged so they fail fast
 * with the original error and zero probe network requests.
 */
const REGISTRATION_FAILURE = Symbol("zaiMcpRegistrationFailure");

/** Build the registerManual-failure ApiError carrying the probe sentinel. */
function newRegistrationFailureError(): ApiError {
  const error = new ApiError("MCP tool registration failed", 500);
  Object.defineProperty(error, REGISTRATION_FAILURE, { value: true });
  return error;
}

/** True only for errors built by {@link newRegistrationFailureError}. */
function isRegistrationFailureError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as Record<symbol, unknown>)[REGISTRATION_FAILURE] === true
  );
}
const FALLBACK_RETRY_BASE_MS = 500;
const FALLBACK_RETRY_MAX_MS = 8_000;
const FALLBACK_RETRY_JITTER_MS = 250;

/**
 * Parse an env-var string into a finite integer, falling back to a
 * safe default on undefined, empty, or non-numeric input.
 */
function parseIntOrDefault(value: string | undefined, fallback: number): number {
  if (value === undefined || value === "") return fallback;
  const parsed = parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/**
 * Resolve the Z.AI MCP request timeout from `Z_AI_TIMEOUT` (#214):
 * parse with the env fallback, then clamp to the setTimeout 32-bit
 * signed maximum so an out-of-range override cannot surface in
 * TimeoutError metadata unclamped.
 */
export function resolveZaiMcpTimeoutMs(env: NodeJS.ProcessEnv): number {
  return clampTimeoutMs(parseIntOrDefault(env.Z_AI_TIMEOUT, FALLBACK_TIMEOUT_MS), FALLBACK_TIMEOUT_MS);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ZRead response types
export interface ZReadSearchResult {
  title: string;
  content: string;
  url?: string;
  type?: string;
}

// Web Search response types
export interface WebSearchResult {
  refer: string;
  title: string;
  link: string;
  media: string;
  content: string;
  icon: string;
  publish_date?: string;
}

/**
 * Minimal structural surface of the MCP client consumed by
 * {@link ZaiMcpClient}. Production uses the DirectCodeModeClient legacy
 * adapter. The `close` method is optional because test doubles may omit it;
 * the production client always has it.
 * This keeps the lib → providers dependency direction intact (no import
 * of the providers port) while avoiding an `as unknown as` cast at the
 * adapter boundary.
 */
interface McpUtcpClient {
  registerManual(template: unknown): Promise<{ success: boolean; errors: string[] }>;
  getTools(): Promise<Tool[]>;
  callTool(name: string, args: Record<string, unknown>): Promise<unknown>;
  /** Optional: the real UtcpClient has it; test doubles may omit it. */
  close?(): Promise<void>;
}

/**
 * Constructor options for {@link ZaiMcpClient}.
 *
 * `utcpFactory` retains its historical name as a behaviour-preserving
 * injection seam: when omitted the production path uses the direct MCP SDK.
 * Tests inject a fake to avoid touching process globals.
 *
 * `disableRetry` (P2-03) lets the Z.AI Search Adapter hand retry policy
 * to shared execution. When omitted, the client retains its existing
 * direct-client retry behaviour.
 */
export interface ZaiMcpClientOptions {
  enableVision?: boolean;
  noCache?: boolean;
  disableRetry?: boolean;
  utcpFactory?: () => Promise<McpUtcpClient>;
  /**
   * T2b — Credential view: the resolved env (injected env + file keys)
   * captured at handler dispatch. When omitted, ambient `process.env`
   * is used so existing direct constructors keep working. When supplied,
   * the credential, mode, base URL, retry knobs, cache fingerprint, and
   * configured-secret scrub set all derive from this view rather than
   * `process.env`.
   */
  env?: NodeJS.ProcessEnv;
}

/**
 * Unified MCP client for all Z.AI MCP services
 */
export class ZaiMcpClient {
  private client: McpUtcpClient | null = null;
  private initPromise: Promise<void> | null = null;
  private isInitialized = false;
  private registeredToolCacheConfig: ToolCacheConfig | null = null;
  private options: ZaiMcpClientOptions;
  // 1.7: resolved from invocation-local env at construction time.
  private readonly timeoutMs: number;
  private readonly retryBaseMs: number;
  private readonly retryMaxMs: number;
  private readonly retryJitterMs: number;

  constructor(options: ZaiMcpClientOptions = {}) {
    this.options = options;
    const env = options.env ?? process.env;
    this.timeoutMs = resolveZaiMcpTimeoutMs(env);
    this.retryBaseMs = parseIntOrDefault(env.ZAI_MCP_RETRY_BASE_MS, FALLBACK_RETRY_BASE_MS);
    this.retryMaxMs = parseIntOrDefault(env.ZAI_MCP_RETRY_MAX_MS, FALLBACK_RETRY_MAX_MS);
    this.retryJitterMs = parseIntOrDefault(env.ZAI_MCP_RETRY_JITTER_MS, FALLBACK_RETRY_JITTER_MS);
  }

  /**
   * Initialize the UTCP client and register all MCP servers
   */
  private async init(): Promise<void> {
    if (this.isInitialized) return;

    if (this.initPromise) {
      return this.initPromise;
    }

    this.initPromise = this._doInit();
    return this.initPromise;
  }

  private async _doInit(): Promise<void> {
    try {
      const factory: () => Promise<McpUtcpClient> = this.options.utcpFactory || (async () => {
        const direct = new DirectCodeModeClient();
        return {
          registerManual: (template: unknown) => direct.registerLegacyManual(
            template as Parameters<DirectCodeModeClient["registerLegacyManual"]>[0],
          ),
          getTools: () => direct.getTools(),
          callTool: (name: string, args: Record<string, unknown>) => direct.callTool(name, args),
          close: () => direct.close(),
        };
      });
      this.client = await factory();
      // T2b: pass the captured env (if any) so the registration template
      // authorises with the resolved credential rather than ambient state,
      // and capture the exact ToolCacheConfig registered so later cache
      // writes stay bound to the live client's profile.
      const { template, toolCacheConfig } = buildMcpRegistration({
        enableVision: this.options.enableVision,
        env: this.options.env,
      });
      const result = await this.client.registerManual(template);

      if (!result.success) {
        // Registration errors may carry raw Provider response bodies.
        // Never copy them into either the public error or process stderr.
        // #128: the error carries the probe provenance sentinel — the
        // ONLY ApiError class probeAuthStatusOnFailure may classify.
        throw newRegistrationFailureError();
      }

      this.registeredToolCacheConfig = toolCacheConfig;
      this.isInitialized = true;
    } catch (error) {
      // #143 / PR #142 round 2 twin (code-mode 8b3a824): the single-flight
      // guard stays armed for the WHOLE failure path — including the auth
      // probe's await — and is cleared in the finally below, once _doInit
      // has fully settled. Clearing it here would let a concurrent caller
      // start a duplicate registration + probe while this one is pending.

      // NFR-001 + Fixup C — B8: a missing or invalid credential surfaces
      // as ConfigurationError (exit 3). The dispatched handler must fail
      // fast, BEFORE making any real network call — including the #117
      // probe below. Propagating the typed ConfigurationError directly
      // also keeps the public envelope's `code` field correct — wrapping
      // it as ApiError would lie about the failure class.
      if (error instanceof ConfigurationError) {
        throw error;
      }

      if (error instanceof ApiError) {
        // #117 — the registerManual failure arrives here as an opaque
        // ApiError whose message no longer carries the Provider's body —
        // frequently a 200-wrapped auth rejection ({"code":401,...})
        // whose VALUES zod dropped (only keys survive), so no
        // message-based classifier can ever see it. One cheap
        // authenticated probe against the endpoint the client was going
        // to use recovers the real status. Runs ONLY on this
        // already-failed path — success never pays for it — and its own
        // failure must never mask the original error.
        // #128 — provenance gate: ONLY the registerManual-failure class
        // (sentinel-tagged) may probe; a factory/transport-thrown
        // ApiError keeps its own status and fails fast with zero probe
        // network requests, because a 401/403 probe answer would say
        // nothing about that failure's cause.
        const probedStatus = isRegistrationFailureError(error)
          ? await this.probeAuthStatusOnFailure()
          : null;
        if (probedStatus !== null) {
          // NFR-006: the probe body was read for classification only; the
          // public message is static credential guidance, never body text.
          throw new AuthError(
            "Z.AI MCP authentication failed: token expired or incorrect — check Z_AI_API_KEY, the configured API key, or GLM Coding Plan status",
            "Z_AI_API_KEY",
          );
        }
        // A factory may reject with a typed ApiError whose message embeds a
        // raw Provider body. Preserve only the status used for retry
        // classification and replace the message at this outward boundary.
        throw new ApiError("MCP initialization failed", error.statusCode ?? 500);
      }

      if (error instanceof Error) {
        if (
          error.message.includes("401") ||
          error.message.includes("403") ||
          error.message.includes("auth")
        ) {
          // NFR-006: do not embed the underlying message — it may carry a
          // raw Provider response body. The stable code is the classifier.
          throw new AuthError("Authentication failed");
        }
        if (error.message.includes("timeout") || error.message.includes("ETIMEDOUT")) {
          throw new TimeoutError(this.timeoutMs);
        }
        if (
          error.message.includes("ECONNREFUSED") ||
          error.message.includes("network") ||
          error.message.includes("fetch")
        ) {
          throw new NetworkError("MCP network error");
        }
      }

      throw new ApiError("MCP initialization failed", 500);
    } finally {
      // Cleared only once the attempt has fully settled (success or
      // classified failure) — retry-on-next-call semantics unchanged;
      // only the in-flight window is closed (twin: code-mode 8b3a824).
      this.initPromise = null;
    }
  }

  /**
   * #117 — classify the real HTTP status behind an initialization failure
   * with ONE cheap authenticated `initialize` against the MCP endpoint the
   * client was going to use (the same request and Bearer credential the
   * registration template carries).
   *
   * Z.AI rejects bad credentials as a JSON body (`{"code":401,...}`)
   * inside HTTP 200, and UTCP's registration error collection drops the
   * body's values, so the status must be re-read here. Classification
   * reads the HTTP status and the body's numeric `code` field ONLY — no
   * byte of the body ever reaches the public error message (NFR-006).
   *
   * Returns 401/403 when the failure is an auth rejection, `null` when
   * the probe is inconclusive (any other status, unreachable endpoint,
   * unparsable body, missing credential) so the caller keeps today's
   * error shape. Runs exclusively on the already-failed init path.
   */
  private async probeAuthStatusOnFailure(): Promise<number | null> {
    try {
      const env = this.options.env ?? process.env;
      const apiKey = getApiKey(env);
      const response = await fetch(getMcpEndpoints().WEB_SEARCH, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: "scoutline-auth-probe",
          method: "initialize",
          params: {
            protocolVersion: "2025-03-26",
            capabilities: {},
            clientInfo: { name: "scoutline-auth-probe", version: "0.0.0" },
          },
        }),
        // PR #125 review: the probe must never delay an already-failing
        // command by the full request timeout — auth rejections answer
        // fast, so a short bound keeps classification quality while
        // capping the added latency on inconclusive probes.
        signal: AbortSignal.timeout(Math.min(PROBE_TIMEOUT_MS, this.timeoutMs)),
      });
      // PR #125 review: undici retains the connection until the body is
      // consumed or cancelled — release it on every exit that does not
      // read the body.
      const releaseBody = async () => {
        await response.body?.cancel().catch(() => {});
      };
      if (response.status === 401 || response.status === 403) {
        await releaseBody();
        return response.status;
      }
      if (response.status === 200) {
        // Z.AI wraps auth rejections in HTTP 200 (issue #117): classify
        // from the body's numeric `code` only — never its message text.
        const body = (await response.json().catch(() => null)) as { code?: unknown } | null;
        if (typeof body?.code === "number" && (body.code === 401 || body.code === 403)) {
          return body.code;
        }
        return null;
      }
      await releaseBody();
      return null;
    } catch {
      // Best-effort diagnostics on an already-failing path: a failed probe
      // must never mask the original initialization error.
      return null;
    }
  }

  /**
   * Call an MCP tool
   */
  private async callTool<T>(toolName: string, args: Record<string, unknown>): Promise<T> {
    // Cache check (unless caller disabled it for this client instance).
    // Vision tool calls are never cached — they're expensive, rarely repeated,
    // and accept arbitrary image inputs.
    const cacheable = !this.options.noCache && !toolName.includes(".vision.");
    if (cacheable) {
      const key = buildCacheKey(toolName, args, this.options.env);
      // N6: thread the invocation env so an isolated client reads its
      // per-process cache/isolated/<pid>-<token>/ subtree, not the shared cache/.
      const hit = (await readCache(key, this.options.env)) as T | null;
      if (hit !== null) return hit;
      try {
        const result = await this.callToolUncached<T>(toolName, args);
        // F2 (code-review-baseline): scrub the response before it is
        // persisted to the response cache AND before it is returned, so
        // credential-shaped fields never reach the on-disk cache
        // (cleartext-at-rest leak) and never propagate past the client
        // boundary. Mirrors `writeToolCache`'s `redactTool` scrub. A
        // no-op for normalised Capability data (no credential fields).
        // T2b: scrub against the captured env's configured secrets so a
        // file-only key is redacted identically to an ambient one.
        const safe = redactSecrets(result, configuredSecrets(this.options.env)) as T;
        await writeCache(key, safe, this.options.env);
        return safe;
      } catch (err) {
        throw err;
      }
    }
    return this.callToolUncached<T>(toolName, args);
  }

  private async callToolUncached<T>(toolName: string, args: Record<string, unknown>): Promise<T> {
    const maxRetries = this.options.disableRetry ? 0 : this.getRetryCount(toolName);
    let attempt = 0;

    while (true) {
      await this.init();

      if (!this.client) {
        throw new ApiError("MCP client not initialized", 500);
      }

      try {
        const result = await this.client.callTool(toolName, args);

        // The result might be a string or already parsed object
        if (typeof result === "string") {
          try {
            return JSON.parse(result) as T;
          } catch {
            return result as unknown as T;
          }
        }

        return result as T;
      } catch (error) {
        attempt += 1;

        if (attempt <= maxRetries && this.isRetriableError(error)) {
          await this.close().catch(() => {});
          const backoff = Math.min(
            this.retryMaxMs,
            this.retryBaseMs * Math.pow(2, attempt - 1),
          );
          const jitter = Math.floor(Math.random() * this.retryJitterMs);
          await sleep(backoff + jitter);
          continue;
        }

        if (error instanceof Error) {
          if (error.message.includes("401") || error.message.includes("403")) {
            // NFR-006: the underlying message may carry a raw Provider
            // response body; surface only the stable code for classification.
            throw new AuthError("Authentication failed");
          }
          if (error.message.includes("timeout") || error.message.includes("ETIMEDOUT")) {
            throw new TimeoutError(this.timeoutMs);
          }
          if (error.message.includes("ECONNREFUSED") || error.message.includes("network")) {
            throw new NetworkError("MCP network error");
          }
          if (error.message.includes("-500") || error.message.includes("Unexpected system error")) {
            // B6b: an unexpected-system failure is a 500-equivalent and
            // MUST be retryable. Emit statusCode 500 (never a negative
            // code the execution layer can't match) with a clean message.
            throw new ApiError("MCP unexpected system error", 500);
          }
        }

        throw new ApiError("MCP tool call failed", 500);
      }
    }
  }

  private getRetryCount(toolName: string): number {
    const env = this.options.env ?? process.env;
    const globalRetries = parseInt(env.ZAI_MCP_RETRY_COUNT || "1", 10);
    if (toolName.includes(".vision.")) {
      const visionRetriesRaw =
        env.ZAI_MCP_VISION_RETRY_COUNT || env.Z_AI_RETRY_COUNT;
      if (visionRetriesRaw !== undefined) {
        const parsed = parseInt(visionRetriesRaw, 10);
        return Number.isFinite(parsed) ? parsed : 0;
      }
      return 2;
    }
    return Number.isFinite(globalRetries) ? globalRetries : 0;
  }

  private isRetriableError(error: unknown): boolean {
    if (error instanceof AuthError || error instanceof ValidationError) {
      return false;
    }

    const message = error instanceof Error ? error.message : String(error);
    const normalized = message.toLowerCase();

    if (normalized.includes("401") || normalized.includes("403") || normalized.includes("auth")) {
      return false;
    }

    return (
      normalized.includes("timeout") ||
      normalized.includes("timed out") ||
      normalized.includes("etimedout") ||
      normalized.includes("econnrefused") ||
      normalized.includes("econnreset") ||
      normalized.includes("network") ||
      normalized.includes("fetch") ||
      normalized.includes("internal network failure") ||
      normalized.includes("unexpected system error") ||
      normalized.includes("http 500") ||
      normalized.includes("http 502") ||
      normalized.includes("http 503") ||
      normalized.includes("http 504") ||
      normalized.includes("rate limit") ||
      normalized.includes("429") ||
      normalized.includes("-500")
    );
  }

  /**
   * Build the tool-cache config (D4 — adapter encapsulates the
   * config + endpoints + vision-resolution inputs that the extracted
   * `tool-cache.ts` needs to compute a stable key). Owned here because
   * the inputs come from this class's options and the shared config
   * module; the extracted module stays pure of `loadConfig` / `getMcpEndpoints`.
   *
   * T2b: `loadConfig` and `resolveVisionMcpConfig` consult the captured env
   * so tool-cache identity follows the exact same invocation env,
   * `enableVision` precedence, and effective vision server profile as
   * registration.
   */
  private getToolCacheConfig(): ToolCacheConfig {
    const config = loadConfig(this.options.env);
    const vision = resolveVisionMcpConfig({
      enableVision: this.options.enableVision,
      env: this.options.env,
    });
    return buildToolCacheConfig(config, getMcpEndpoints(), vision);
  }

  /**
   * List all discovered tools from registered MCP servers.
   *
   * Returns the PUBLIC projected view: internal UTCP names (e.g.
   * `scoutline_zai.search.web_search_prime`) are rewritten to the
   * stable dotted form (e.g. `scoutline.zai.search.web_search_prime`).
   * The private unprojected discovery list is retained for invocation
   * through {@link getTool} / {@link resolveToolName}.
   */
  async listTools(refresh: boolean = false): Promise<Tool[]> {
    const tools = await this.discoverTools(refresh);
    return tools.map((tool) => ({ ...tool, name: projectInternalToolName(tool.name) }));
  }

  /**
   * Private unprojected discovery list. Tools keep their exact UTCP
   * names so {@link getTool} can resolve public aliases back to the
   * internal invocation identity.
   *
   * Tool-cache I/O is delegated to the extracted {@link tool-cache.ts}
   * module (D1 — owns its I/O directly against the `tools/` subdir).
   */
  private async discoverTools(refresh: boolean = false): Promise<Tool[]> {
    if (!refresh) {
      const cached = await readToolCache(
        this.registeredToolCacheConfig ?? this.getToolCacheConfig(),
        this.options.env,
      );
      if (cached) {
        return cached;
      }
    }

    await this.init();
    if (!this.client) {
      throw new ApiError("MCP client not initialized", 500);
    }
    // Fresh programmatic reads must match the already-redacted warm cache and
    // CLI surfaces. Authenticated templates stay private to the transport.
    const secrets = configuredSecrets(this.options.env);
    const tools = (await this.client.getTools()).map((tool) => redactTool(tool, secrets));
    await writeToolCache(
      this.registeredToolCacheConfig ?? this.getToolCacheConfig(),
      tools,
      secrets,
      this.options.env,
    );
    return tools;
  }

  /**
   * Find a tool by exact internal name, public dotted name, or leaf
   * suffix. Resolution order:
   *   1. Exact discovered name (e.g. `scoutline_zai.search.web_search_prime`).
   *   2. Public dotted name (e.g. `scoutline.zai.search.web_search_prime`):
   *      derive the provider-relative suffix after the public prefix and
   *      match exactly one discovered name ending in `.<suffix>`. Zero or
   *      multiple matches fail.
   *   3. Legacy short-suffix fallback: exactly one discovered name ending in
   *      `.<name>` (e.g. for callers that pass only `web_search_prime`).
   *      Zero or multiple matches fail, as in step 2.
   *
   * Public names never replace the private discovered-name record — the
   * returned {@link Tool} always carries its internal UTCP name.
   */
  async getTool(toolName: string): Promise<Tool | undefined> {
    let tools = await this.discoverTools(false);
    let found = this.findToolByResolvedName(tools, toolName);
    if (found) return found;

    tools = await this.discoverTools(true);
    return this.findToolByResolvedName(tools, toolName);
  }

  private findToolByResolvedName(tools: Tool[], name: string): Tool | undefined {
    // 1. Exact internal name wins before any aliasing.
    const exact = tools.find((tool) => tool.name === name);
    if (exact) return exact;

    // 2. Public prefix → suffix match. Exactly one discovered name must
    //    end in `.<suffix>`; zero or multiple matches fail.
    const publicPrefix = `${MCP_MANUAL_NAME}.`;
    if (name.startsWith(publicPrefix)) {
      const suffix = name.slice(publicPrefix.length);
      const matches = tools.filter((tool) => tool.name.endsWith(`.${suffix}`));
      if (matches.length === 1) return matches[0];
      return undefined;
    }

    // 3. Legacy short-suffix fallback for callers that pass only a leaf
    //    or partial name. Like the public-prefix arm, exactly one discovered
    //    name must end in `.<name>`; zero or multiple matches fail rather
    //    than silently picking the first of several tools sharing a leaf.
    const leafMatches = tools.filter((tool) => tool.name.endsWith(`.${name}`));
    return leafMatches.length === 1 ? leafMatches[0] : undefined;
  }

  /**
   * Resolve a tool name, accepting full names or suffixes
   */
  async resolveToolName(toolName: string): Promise<string> {
    const tool = await this.getTool(toolName);
    if (!tool) {
      throw new ApiError(`Unknown tool: ${toolName}`, 400);
    }
    return tool.name;
  }

  /**
   * Call a tool by full name or suffix.
   *
   * The return type is `T | string` because the underlying transport may
   * return a bare string that is not valid JSON (e.g. an MCP error
   * envelope like `"MCP error -500: ..."`). Callers that expect a
   * structured `T` must narrow at the boundary.
   */
  async callToolRaw<T>(toolName: string, args: Record<string, unknown>): Promise<T | string> {
    const resolved = await this.resolveToolName(toolName);
    return this.callTool<T>(resolved, args);
  }

  /**
   * P6-01A: invoke a tool while preserving the public dotted tool name as
   * the cache identity, then resolve to the internal sanitized identity
   * only on a cache miss.
   *
   * The legacy v0.2 repository cache contract (P0–P2) keyed entries under
   * the public dotted name and returned them before any transport work.
   * A naive `callToolRaw` migration routes through `resolveToolName` first,
   * which forces discovery, registration, and `init()` even when a v0.2
   * hit is present. This helper restores the legacy cache identity and
   * skips discovery on hits while keeping the translation fix for misses.
   *
   * Other callers (`callTool`, `callToolRaw`, Vision, Search, Reader, raw
   * tools) are unchanged.
   */
  private async callToolWithPublicCacheIdentity<T>(
    publicToolName: string,
    args: Record<string, unknown>,
  ): Promise<T> {
    const cacheable = !this.options.noCache && !publicToolName.includes(".vision.");
    if (!cacheable) {
      // No-cache path: resolve the internal identity and invoke directly.
      const internal = await this.resolveToolName(publicToolName);
      return this.callToolUncached<T>(internal, args);
    }
    const key = buildCacheKey(publicToolName, args, this.options.env);
    // N6: same isolation threading as callTool above.
    const hit = (await readCache(key, this.options.env)) as T | null;
    if (hit !== null) return hit;
    const internal = await this.resolveToolName(publicToolName);
    try {
      const result = await this.callToolUncached<T>(internal, args);
      // F2: scrub before persist + return (see callTool above).
      // T2b: configuredSecrets against the captured env so a file-only
      // key is the secret scrubbed against, not just ambient values.
      const safe = redactSecrets(result, configuredSecrets(this.options.env)) as T;
      await writeCache(key, safe, this.options.env);
      return safe;
    } catch (err) {
      throw err;
    }
  }

  // ============ ZRead Methods ============

  /**
   * Search documentation and code in a GitHub repository
   */
  async zreadSearch(repo: string, query: string, language?: "zh" | "en"): Promise<string> {
    // P6-01 / P6-01A: route through `callToolWithPublicCacheIdentity` so
    //   - the public dotted name is preserved as the cache identity
    //     (legacy v0.2 cache hits still return without transport work);
    //   - on a cache miss the public name is resolved to the discovered
    //     internal UTCP identity before invocation (fixes the public-name
    //     translation regression);
    // The legacy `ZReadMcpClient.searchDoc` wrapper delegates here.
    return this.callToolWithPublicCacheIdentity<string>(getMcpToolName("zread", "search_doc"), {
      repo_name: repo,
      query,
      ...(language && { language }),
    });
  }

  /**
   * Get the directory structure of a GitHub repository
   */
  async zreadTree(repo: string, dirPath?: string): Promise<string> {
    // P6-01 / P6-01A: see `zreadSearch` for the cache identity and
    // translation rationale. The legacy `ZReadMcpClient.getRepoStructure`
    // wrapper delegates here.
    return this.callToolWithPublicCacheIdentity<string>(
      getMcpToolName("zread", "get_repo_structure"),
      { repo_name: repo, ...(dirPath && { dir_path: dirPath }) },
    );
  }

  /**
   * Read a file from a GitHub repository
   */
  async zreadFile(repo: string, path: string): Promise<string> {
    // P6-01 / P6-01A: see `zreadSearch` for the cache identity and
    // translation rationale. The legacy `ZReadMcpClient.readFile` wrapper
    // delegates here.
    return this.callToolWithPublicCacheIdentity<string>(getMcpToolName("zread", "read_file"), {
      repo_name: repo,
      file_path: path,
    });
  }

  // ============ Web Search Methods ============

  /**
   * Search the web using WebSearchPrime
   */
  async webSearch(params: {
    query: string;
    count?: number;
    domainFilter?: string;
    recencyFilter?: "oneDay" | "oneWeek" | "oneMonth" | "oneYear" | "noLimit";
    contentSize?: "medium" | "high";
    location?: "cn" | "us";
  }): Promise<WebSearchResult[]> {
    const args: Record<string, unknown> = {
      search_query: params.query,
    };

    if (params.count) {
      args.count = params.count;
    }
    if (params.domainFilter) {
      args.search_domain_filter = params.domainFilter;
    }
    if (params.recencyFilter) {
      args.search_recency_filter = params.recencyFilter;
    }
    if (params.contentSize) {
      args.content_size = params.contentSize;
    }
    if (params.location) {
      args.location = params.location;
    }

    return this.callToolWithPublicCacheIdentity<WebSearchResult[]>(
      getMcpToolName("search", "web_search_prime"),
      args,
    );
  }

  // ============ Web Reader Methods ============

  /**
   * Read and parse web page content
   */
  async webRead(params: {
    url: string;
    timeout?: number;
    noCache?: boolean;
    format?: "markdown" | "text";
    retainImages?: boolean;
    withLinksSummary?: boolean;
    noGfm?: boolean;
    keepImgDataUrl?: boolean;
    withImagesSummary?: boolean;
  }): Promise<ReaderRawResponse> {
    const args: Record<string, unknown> = {
      url: params.url,
    };

    if (params.timeout !== undefined) {
      args.timeout = params.timeout;
    }
    if (params.noCache !== undefined) {
      args.no_cache = params.noCache;
    }
    if (params.format) {
      args.return_format = params.format;
    }
    if (params.retainImages !== undefined) {
      args.retain_images = params.retainImages;
    }
    if (params.withLinksSummary !== undefined) {
      args.with_links_summary = params.withLinksSummary;
    }
    if (params.noGfm !== undefined) {
      args.no_gfm = params.noGfm;
    }
    if (params.keepImgDataUrl !== undefined) {
      args.keep_img_data_url = params.keepImgDataUrl;
    }
    if (params.withImagesSummary !== undefined) {
      args.with_images_summary = params.withImagesSummary;
    }

    // Reader Migration Ticket 02: route through
    // `callToolWithPublicCacheIdentity` so:
    //   - the public dotted name is preserved as the cache identity
    //     (legacy v0.2 reader cache hits still return without any
    //     transport work, matching the v0.2 contract);
    //   - on a cache miss the public name is resolved to the discovered
    //     internal UTCP identity before invocation (fixes the
    //     public-name translation regression where UTCP rejected the
    //     dotted name with "Tool not found in UTCP manual").
    // Mirrors the P6-01A fix applied to `zreadSearch` / `zreadTree` /
    // `zreadFile`. The TypeScript return type widens from
    // `Promise<string>` to `Promise<ReaderRawResponse>` to honestly
    // reflect the runtime shape of the Z.AI WebReader MCP response
    // (structured object on success; bare string for MCP-level error
    // envelopes like `"MCP error -500: ..."`).
    return this.callToolWithPublicCacheIdentity<ReaderRawResponse>(
      getMcpToolName("reader", "webReader"),
      args,
    );
  }

  // ============ Vision Methods ============

  async visionAnalyze(params: { imageSource: string; prompt: string }): Promise<string> {
    return this.callToolWithPublicCacheIdentity<string>(getMcpToolName("vision", "analyze_image"), {
      image_source: params.imageSource,
      prompt: params.prompt,
    });
  }

  async visionUiToArtifact(params: {
    imageSource: string;
    outputType: "code" | "prompt" | "spec" | "description";
    prompt: string;
  }): Promise<string> {
    return this.callToolWithPublicCacheIdentity<string>(
      getMcpToolName("vision", "ui_to_artifact"),
      {
        image_source: params.imageSource,
        output_type: params.outputType,
        prompt: params.prompt,
      },
    );
  }

  async visionExtractText(params: {
    imageSource: string;
    prompt: string;
    programmingLanguage?: string;
  }): Promise<string> {
    return this.callToolWithPublicCacheIdentity<string>(
      getMcpToolName("vision", "extract_text_from_screenshot"),
      {
        image_source: params.imageSource,
        prompt: params.prompt,
        ...(params.programmingLanguage && { programming_language: params.programmingLanguage }),
      },
    );
  }

  async visionDiagnoseError(params: {
    imageSource: string;
    prompt: string;
    context?: string;
  }): Promise<string> {
    return this.callToolWithPublicCacheIdentity<string>(
      getMcpToolName("vision", "diagnose_error_screenshot"),
      {
        image_source: params.imageSource,
        prompt: params.prompt,
        ...(params.context && { context: params.context }),
      },
    );
  }

  async visionDiagram(params: {
    imageSource: string;
    prompt: string;
    diagramType?: string;
  }): Promise<string> {
    return this.callToolWithPublicCacheIdentity<string>(
      getMcpToolName("vision", "understand_technical_diagram"),
      {
        image_source: params.imageSource,
        prompt: params.prompt,
        ...(params.diagramType && { diagram_type: params.diagramType }),
      },
    );
  }

  async visionChart(params: {
    imageSource: string;
    prompt: string;
    focus?: string;
  }): Promise<string> {
    return this.callToolWithPublicCacheIdentity<string>(
      getMcpToolName("vision", "analyze_data_visualization"),
      {
        image_source: params.imageSource,
        prompt: params.prompt,
        ...(params.focus && { analysis_focus: params.focus }),
      },
    );
  }

  async visionDiff(params: {
    expectedImageSource: string;
    actualImageSource: string;
    prompt: string;
  }): Promise<string> {
    return this.callToolWithPublicCacheIdentity<string>(getMcpToolName("vision", "ui_diff_check"), {
      expected_image_source: params.expectedImageSource,
      actual_image_source: params.actualImageSource,
      prompt: params.prompt,
    });
  }

  async visionVideo(params: { videoSource: string; prompt: string }): Promise<string> {
    return this.callToolWithPublicCacheIdentity<string>(getMcpToolName("vision", "analyze_video"), {
      video_source: params.videoSource,
      prompt: params.prompt,
    });
  }

  /**
   * Close the MCP client and cleanup resources
   */
  async close(timeoutMs: number = 2000): Promise<void> {
    if (this.client) {
      // 5.1: capture the timeout timer so it is cleared after the race
      // completes. NO unref(): an unref'd fallback timer lets the event
      // loop drain in a quiet process while close() is still awaited —
      // the await never resolves and the runner dies with "Promise
      // resolution is still pending but the event loop has already
      // resolved" (GitHub Actions 2-core runners, 2026-09-10; reproduced
      // in a bare script: await close(100) with a hanging client never
      // returns). The timer is bounded by timeoutMs and cleared in the
      // finally block the moment either race arm settles, so the worst
      // case loop-hold equals the timeout.
      let timer: NodeJS.Timeout | undefined;
      const timeoutPromise = new Promise<void>((resolve) => {
        timer = setTimeout(() => resolve(), timeoutMs);
      });
      try {
        await Promise.race([
          (this.client.close?.() ?? Promise.resolve()).catch(() => undefined),
          timeoutPromise,
        ]);
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
      this.client = null;
      this.isInitialized = false;
      this.initPromise = null;
      this.registeredToolCacheConfig = null;
    }
  }
}

// Legacy exports for backward compatibility
export class ZReadMcpClient extends ZaiMcpClient {
  constructor(options: ZaiMcpClientOptions = {}) {
    super(options);
  }

  async searchDoc(repo: string, query: string, language?: "zh" | "en") {
    return this.zreadSearch(repo, query, language);
  }

  async getRepoStructure(repo: string, dirPath?: string) {
    return this.zreadTree(repo, dirPath);
  }

  async readFile(repo: string, path: string) {
    return this.zreadFile(repo, path);
  }
}
