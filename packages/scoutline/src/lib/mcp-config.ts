/**
 * Shared MCP configuration for Z.AI services
 */

import path from "node:path";
import { loadConfig, getApiKey, getMcpEndpoints, type ZaiConfig } from "./config.js";
import { TIMEOUT_MS_MAX } from "./timeout.js";
import type { ToolCacheConfig } from "./tool-cache.js";

export const MCP_MANUAL_NAME = "scoutline.zai";
export const MCP_SERVERS = {
  vision: "vision",
  search: "search",
  reader: "reader",
  zread: "zread",
} as const;

export type McpServerName = keyof typeof MCP_SERVERS;

function ensureTrailingSlash(value: string): string {
  return value.endsWith("/") ? value : `${value}/`;
}

function parseArgs(value: string | undefined, fallback: string[]): string[] {
  if (!value) return fallback;
  const trimmed = value.trim();
  if (!trimmed) return fallback;
  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed) && parsed.every((item) => typeof item === "string")) {
        return parsed;
      }
    } catch {
      // Fall through to space-split
    }
  }
  return trimmed.split(/\s+/);
}

function toEnvString(value: string | number | undefined): string | undefined {
  if (value === undefined) return undefined;
  return String(value);
}

/**
 * Largest whole-second MCP timeout whose seconds→millisecond conversion is
 * still a valid Node timer delay (#419).
 *
 * MCP server configs express `timeout` and `sse_read_timeout` in seconds,
 * while both consumers — the legacy `@utcp/mcp` transport and Direct Code
 * Mode — multiply them back by 1000 before arming the SDK/UTCP timer.
 * `Math.ceil(ms / 1000)` alone can round a millisecond value that fits
 * Node's 32-bit timer range (for example 2,147,483,001) up to a number of
 * seconds that overflows once multiplied back, so `setTimeout` fires
 * almost immediately and the request aborts with a native
 * `TimeoutOverflowWarning`. Capping the rounded seconds at
 * `floor(TIMEOUT_MS_MAX / 1000)` keeps the effective request and
 * read/SSE timers inside the shared ceiling after every conversion
 * without changing ordinary or default rounding.
 */
export const MCP_TIMEOUT_SECONDS_MAX = Math.floor(TIMEOUT_MS_MAX / 1000);

/**
 * Convert a millisecond MCP timeout to the whole seconds the shared
 * template carries, clamped so a consumer's seconds→millisecond
 * conversion can never exceed {@link TIMEOUT_MS_MAX}.
 *
 * `timeoutMs` is `loadConfig().timeout`, already validated and clamped
 * to `[1, TIMEOUT_MS_MAX]` by `clampTimeoutMs` (#214). Values at or below
 * `MCP_TIMEOUT_SECONDS_MAX * 1000` keep the historical
 * `max(1, ceil(ms / 1000))` rounding.
 */
export function toMcpTimeoutSeconds(timeoutMs: number): number {
  return Math.min(Math.max(1, Math.ceil(timeoutMs / 1000)), MCP_TIMEOUT_SECONDS_MAX);
}

export interface McpTemplateOptions {
  enableVision?: boolean;
  /**
   * T2b — Credential view: the resolved environment built in `main`
   * (injected env + file-configured keys). When omitted, ambient
   * `process.env` is used, preserving the source-level contract for
   * existing callers. The credential, mode, base URL, timeout, and
   * every Vision-MCP operator knob are read from this view so a
   * wizard-written key reaches the real registration template without
   * touching `process.env`.
   */
  env?: NodeJS.ProcessEnv;
}

export interface VisionServerProfile {
  command: string;
  args: string[];
  cwd: string;
}

export interface VisionMcpConfig {
  enabled: boolean;
  server: VisionServerProfile;
  /**
   * Parent working directory used to disambiguate a relative `server.cwd`
   * for cache identity without altering the raw `cwd` passed to stdio
   * spawn (preserves symlink and `..` launch semantics).
   */
  cacheCwdBase?: string;
}

/**
 * Resolve the effective vision MCP enablement and stdio launch profile
 * from the supplied invocation environment (or `process.env` when omitted).
 * Shared by both MCP registration and tool-discovery cache keying so
 * lookup/publication always match the server profile actually launched.
 */
export function resolveVisionMcpConfig(options: McpTemplateOptions = {}): VisionMcpConfig {
  const env = options.env ?? process.env;
  const envVision = !["0", "false"].includes((env.Z_AI_VISION_MCP || "").toLowerCase());
  const enabled = options.enableVision ?? envVision;
  const cwd = env.Z_AI_VISION_MCP_CWD || process.cwd();
  return {
    enabled,
    server: {
      command: env.Z_AI_VISION_MCP_COMMAND || "npx",
      args: parseArgs(env.Z_AI_VISION_MCP_ARGS, ["-y", "@z_ai/mcp-server@latest"]),
      cwd,
    },
    ...(path.isAbsolute(cwd) ? {} : { cacheCwdBase: process.cwd() }),
  };
}

/**
 * Build the {@link ToolCacheConfig} matching a resolved config, endpoints,
 * and vision launch profile.
 */
export function buildToolCacheConfig(
  config: Pick<ZaiConfig, "mode" | "baseUrl">,
  endpoints: Record<string, string>,
  vision: VisionMcpConfig,
): ToolCacheConfig {
  return {
    mode: config.mode,
    baseUrl: config.baseUrl,
    endpoints,
    enableVision: vision.enabled,
    ...(vision.enabled
      ? {
          vision: {
            command: vision.server.command,
            args: vision.server.args,
            cwd: vision.server.cwd,
            ...(vision.cacheCwdBase !== undefined ? { baseCwd: vision.cacheCwdBase } : {}),
          },
        }
      : {}),
  };
}

/**
 * Build the MCP call template together with its matching
 * {@link ToolCacheConfig} from a single resolved snapshot of env and cwd.
 */
export function buildMcpRegistration(options: McpTemplateOptions = {}) {
  // T2b: every config/credential read consults the resolved env view
  // (file keys + injected env) so a wizard-written key reaches the
  // template's Authorization headers and Vision MCP env without ever
  // mutating process.env. Defaults to process.env for source-level
  // back-compat with existing no-argument callers.
  const env = options.env ?? process.env;
  const config = loadConfig(env);
  const apiKey = getApiKey(env);
  const endpoints = getMcpEndpoints();
  const vision = resolveVisionMcpConfig(options);

  const timeoutSeconds = toMcpTimeoutSeconds(config.timeout);
  const sseReadTimeoutSeconds = toMcpTimeoutSeconds(config.timeout);

  const mode = config.mode;
  const baseUrl = ensureTrailingSlash(config.baseUrl);

  const visionEnv: Record<string, string> = {
    Z_AI_API_KEY: apiKey,
    Z_AI_BASE_URL: baseUrl,
    Z_AI_MODE: mode,
    PLATFORM_MODE: mode,
  };

  const envEntries: Array<[string, string | undefined]> = [
    ["Z_AI_VISION_MODEL", toEnvString(config.visionModel)],
    ["Z_AI_VISION_MODEL_TEMPERATURE", toEnvString(config.temperature)],
    ["Z_AI_VISION_MODEL_TOP_P", toEnvString(config.topP)],
    ["Z_AI_VISION_MODEL_MAX_TOKENS", toEnvString(config.maxTokens)],
    ["Z_AI_TIMEOUT", toEnvString(config.timeout)],
    ["Z_AI_RETRY_COUNT", toEnvString(env.Z_AI_RETRY_COUNT)],
  ];

  for (const [key, value] of envEntries) {
    if (value !== undefined) {
      visionEnv[key] = value;
    }
  }

  const mcpServers: Record<string, unknown> = {
    search: {
      transport: "http",
      url: endpoints.WEB_SEARCH,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: "application/json, text/event-stream",
        "Content-Type": "application/json",
      },
      timeout: timeoutSeconds,
      sse_read_timeout: sseReadTimeoutSeconds,
      terminate_on_close: true,
    },
    reader: {
      transport: "http",
      url: endpoints.WEB_READER,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: "application/json, text/event-stream",
        "Content-Type": "application/json",
      },
      timeout: timeoutSeconds,
      sse_read_timeout: sseReadTimeoutSeconds,
      terminate_on_close: true,
    },
    zread: {
      transport: "http",
      url: endpoints.ZREAD,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: "application/json, text/event-stream",
        "Content-Type": "application/json",
      },
      timeout: timeoutSeconds,
      sse_read_timeout: sseReadTimeoutSeconds,
      terminate_on_close: true,
    },
  };

  if (vision.enabled) {
    mcpServers.vision = {
      transport: "stdio",
      command: vision.server.command,
      args: vision.server.args,
      cwd: vision.server.cwd,
      env: visionEnv,
      timeout: timeoutSeconds,
    };
  }

  return {
    template: {
      name: MCP_MANUAL_NAME,
      call_template_type: "mcp",
      config: { mcpServers },
      register_resources_as_tools: false,
    },
    toolCacheConfig: buildToolCacheConfig(config, endpoints, vision),
  };
}

export function buildMcpCallTemplate(options: McpTemplateOptions = {}) {
  return buildMcpRegistration(options).template;
}

export function getMcpToolName(server: McpServerName, tool: string): string {
  return `${MCP_MANUAL_NAME}.${MCP_SERVERS[server]}.${tool}`;
}

// ---------------------------------------------------------------------------
// Discovery-name translation (P2-03, DESIGN.md §7)
// ---------------------------------------------------------------------------

/**
 * UTCP-sanitized form of {@link MCP_MANUAL_NAME}. UTCP rewrites the dots
 * in the manual-segment name to underscores during registration, so every
 * discovered tool name begins with this prefix. The public dotted form is
 * what callers see; the internal sanitized form is what UTCP accepts at
 * invocation time. The translation between the two lives in the Z.AI
 * Implementation; central `getMcpToolName` is unchanged.
 */
export const MCP_INTERNAL_NAME_PREFIX = "scoutline_zai";

/**
 * Project an internal (UTCP-sanitized) tool name to its stable public
 * dotted form. Only the manual-segment prefix is rewritten; tool leaf
 * names and server segments pass through verbatim. Unknown shapes
 * (custom tools registered without the manual prefix) are returned
 * unchanged so callers still see them.
 */
export function projectInternalToolName(internalName: string): string {
  if (internalName === MCP_INTERNAL_NAME_PREFIX) {
    return MCP_MANUAL_NAME;
  }
  const dottedPrefix = `${MCP_INTERNAL_NAME_PREFIX}.`;
  if (internalName.startsWith(dottedPrefix)) {
    return `${MCP_MANUAL_NAME}.${internalName.slice(dottedPrefix.length)}`;
  }
  return internalName;
}
