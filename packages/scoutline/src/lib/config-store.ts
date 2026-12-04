import * as os from "node:os";
import * as path from "node:path";
import * as fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import {
  PROVIDER_CAPABILITIES,
  PROVIDER_IDS,
  type ProviderDescriptor,
  type ProviderId,
} from "../providers/types.js";
import { ConfigurationError, ValidationError } from "./errors.js";
import { parseJudgeSettings, judgeDescriptor, type JudgeSettings } from "./judge-config.js";
import { assertTestSafeWrite, isTestIsolationViolation } from "./test-isolation.js";
import {
  withAsyncFileLock,
  LockTimeoutError,
  DEFAULT_LOCK_TIMEOUT_MS,
  DEFAULT_LOCK_STALE_MS,
} from "./async-file-lock.js";

export const CONFIG_VERSION = 1 as const;

export interface ProviderVerification {
  readonly status: "verified" | "unverified";
  readonly checkedAt: number;
  readonly reason?: string;
}

export interface ProviderConfig {
  readonly apiKey?: string;
  readonly onboarded?: boolean;
  readonly verification?: ProviderVerification;
}

export interface ScoutlineConfig {
  readonly version: typeof CONFIG_VERSION;
  readonly judge?: JudgeSettings;
  readonly fallbackEnabled?: boolean;
  /**
   * Multi-provider search fan-out switch (search-fanout plan, DESIGN
   * D7). Absent/false → single-provider search (default, byte-identical
   * pre-fan-out behavior); true → tier-3 activation per DESIGN D1.
   */
  readonly fanout?: boolean;
  /**
   * Always-on research journaling kill-switch (history-journal merge,
   * ADR-0008). Absent/undefined/true → journaling enabled (the
   * `fanout` idiom inverted: the feature is on by default); explicit
   * false → no journal entries are written. Loaded LENIENTLY: a
   * non-boolean value is ignored (field dropped, default-on applies)
   * and never fails config load.
   */
  readonly journal?: boolean;
  /**
   * Merged-search ranking algorithm (fusion seed-24): how multi-provider
   * fan-out results are ranked. Absent → "rrf" (the default). Loaded
   * LENIENTLY: a non-enum value is ignored (field dropped, default
   * applies) and never fails config load — the `journal` leniency
   * precedent. Strict validation lives at the `config set` surface and
   * in {@link resolveFusionMode} (env door).
   */
  readonly fusion?: FusionMode;
  readonly providers: Partial<Record<ProviderId, ProviderConfig>>;
  readonly hintShown?: boolean;
  /**
   * Per-capability routed provider preference (routing-table plan).
   * Keys are capability ids (validated against PROVIDER_CAPABILITIES);
   * values are ordered ProviderId lists. Validation is LENIENT at load
   * time: unknown ids/capabilities and malformed entries warn and drop
   * (never a load failure). An empty list is stored as absent. Absent
   * on configs written by older binaries (they rebuild from known
   * fields) — the documented drop trade-off.
   */
  readonly routing?: Readonly<Record<string, readonly ProviderId[]>>;
  /**
   * Per-agent-tool registration choices from the init wizard's agent
   * step (agent registration D4/D6): tool id → registered. Absent on
   * configs written by older binaries and on configs from users who
   * never saw the agent step. Strictly validated at load time — a
   * non-object value or a non-boolean entry is corrupt config (the
   * `fanout` boolean precedent). Tool-id KEYS are deliberately not
   * validated: an id minted by a newer binary must not corrupt an older
   * binary's config.
   */
  readonly agentRules?: Readonly<Record<string, boolean>>;
}

export interface ConfigStoreOptions {
  readonly filePath?: string;
  readonly onWarning?: (warning: AnyConfigWarning) => void;
}

export interface AtomicReplaceOptions {
  readonly platform?: NodeJS.Platform;
  readonly randomId?: () => string;
  readonly rename?: typeof fs.rename;
  /**
   * Skip the forced 0700 chmod of the containing directory. Set for
   * writes into directories we do NOT own (agent-tool homes): the
   * force-mode is scoutline's own-config hardening and must not strip
   * group/shared access from ~/.codex, ~/.claude/rules, etc.
   */
  readonly preserveDirectoryMode?: boolean;
}

export interface WriteConfigOptions extends ConfigStoreOptions {
  readonly atomic?: AtomicReplaceOptions;
  readonly allowEmpty?: boolean;
}

export interface ConfigWarning {
  readonly code: "UNKNOWN_PROVIDER";
  readonly providerId: string;
  readonly message: string;
}

/**
 * Routing-specific config warning: an unknown capability key or a
 * malformed routing list in config.json. Warn-and-drop like
 * UNKNOWN_PROVIDER — never a load failure.
 */
export interface RoutingConfigWarning {
  readonly code: "UNKNOWN_CAPABILITY";
  readonly capability: string;
  readonly message: string;
}

/**
 * Malformed top-level field warning: a non-boolean `journal` value in
 * config.json. Warn-and-drop like UNKNOWN_PROVIDER — never a load
 * failure (journaling falls back to the enabled default).
 */
export interface MalformedJournalWarning {
  readonly code: "MALFORMED_JOURNAL";
  readonly message: string;
}

/**
 * Malformed top-level field warning: a non-enum `fusion` value in
 * config.json. Warn-and-drop like MALFORMED_JOURNAL — never a load
 * failure (the "rrf" default applies).
 */
export interface MalformedFusionWarning {
  readonly code: "MALFORMED_FUSION";
  readonly message: string;
}

/**
 * The merged-search ranking algorithms (fusion seed-24). Case-sensitive:
 * anything not exactly "rrf" or "occurrence" is invalid wherever strict
 * validation applies (`config set`, {@link resolveFusionMode} env door).
 */
export type FusionMode = "rrf" | "occurrence";

const FUSION_MODES: readonly FusionMode[] = ["rrf", "occurrence"];

/**
 * Resolve the effective fusion mode (fusion seed-24 owner rulings).
 * Precedence: SCOUTLINE_FUSION env > config `fusion` > default "rrf".
 * The env door is STRICT: a non-empty value that is not exactly "rrf"
 * or "occurrence" throws ValidationError — typos fail loudly, never
 * silently fall back. (The file-config value arrives here already
 * leniently parsed to enum|undefined, so it needs no re-check.)
 * Pure — both inputs injected; no ambient reads; safe to unit-test.
 */
export function resolveFusionMode(
  env: { readonly SCOUTLINE_FUSION?: string | undefined },
  config: ScoutlineConfig | undefined,
): FusionMode {
  const fromEnv = env.SCOUTLINE_FUSION;
  if (fromEnv !== undefined && fromEnv.length > 0) {
    if (!(FUSION_MODES as readonly string[]).includes(fromEnv)) {
      throw new ValidationError(
        `Invalid SCOUTLINE_FUSION value "${fromEnv}".`,
        `Use one of: ${FUSION_MODES.join(", ")}.`,
      );
    }
    return fromEnv as FusionMode;
  }
  return config?.fusion ?? "rrf";
}

export type AnyConfigWarning =
  | ConfigWarning
  | RoutingConfigWarning
  | MalformedJournalWarning
  | MalformedFusionWarning;

export type ConfigInspection =
  | { readonly status: "absent"; readonly filePath: string }
  | {
      readonly status: "valid";
      readonly filePath: string;
      readonly config: ScoutlineConfig;
      readonly warnings: readonly AnyConfigWarning[];
    }
  | {
      readonly status: "corrupt";
      readonly filePath: string;
      readonly error: ConfigurationError;
    };

export interface ConfigRootEnvironment {
  readonly SCOUTLINE_CONFIG_DIR?: string;
}

export interface ConfigRootPlatform {
  readonly homedir: string;
}

export function resolveConfigRootPure(
  env: ConfigRootEnvironment,
  platform: ConfigRootPlatform,
): string {
  return env.SCOUTLINE_CONFIG_DIR || path.join(platform.homedir, ".scoutline");
}

/**
 * Test-isolation guard (issue #119): `node --test` sets NODE_TEST_CONTEXT
 * in every spawned test child, so a bare default-root resolve there means
 * the caller FORGOT dependency injection and is about to touch the real
 * `~/.scoutline` — fail loud instead. Lives only on this ambient-env seam;
 * `resolveConfigRootPure` stays total/pure. `SCOUTLINE_NO_TEST_GUARD=1`
 * is the documented escape hatch for suites deliberately exercising the
 * default path. Note the shell convention: ANY non-empty value bypasses
 * (JS truthiness) — `=0` does NOT re-arm the guard; unset it (or set it
 * empty) to re-arm.
 */
export function resolveConfigRoot(): string {
  if (
    process.env.NODE_TEST_CONTEXT &&
    !process.env.SCOUTLINE_CONFIG_DIR &&
    !process.env.SCOUTLINE_NO_TEST_GUARD
  ) {
    throw new ConfigurationError(
      "Refusing resolve default root under test context: set SCOUTLINE_CONFIG_DIR isolated directory (or SCOUTLINE_NO_TEST_GUARD=1 bypass).",
      "Inject SCOUTLINE_CONFIG_DIR in test (hermeticMainDeps or temp dir); direct node --test runs ~/.scoutline.",
    );
  }
  return resolveConfigRootPure(
    { SCOUTLINE_CONFIG_DIR: process.env.SCOUTLINE_CONFIG_DIR },
    { homedir: os.homedir() },
  );
}

export function configFilePath(root = resolveConfigRoot()): string {
  return path.join(root, "config.json");
}

function emptyConfig(): ScoutlineConfig {
  return { version: CONFIG_VERSION, providers: {} };
}

interface ParsedConfig {
  readonly config: ScoutlineConfig;
  readonly warnings: readonly AnyConfigWarning[];
}

function corruptConfig(): ConfigurationError {
  return new ConfigurationError(
    "config.json is corrupt",
    "Run `scoutline init` to reconfigure, or fix/remove the file.",
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * `agentRules` strictness (agent registration D6): absent or an object
 * whose every VALUE is a boolean. Keys are not validated — a tool id
 * minted by a newer binary must not corrupt this binary's config.
 */
function isValidAgentRules(value: unknown): boolean {
  if (value === undefined) return true;
  if (!isRecord(value)) return false;
  return Object.values(value).every((entry) => typeof entry === "boolean");
}

function parseVerification(value: unknown): ProviderVerification | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) throw corruptConfig();
  const { status, checkedAt, reason } = value;
  if (
    (status !== "verified" && status !== "unverified") ||
    typeof checkedAt !== "number" ||
    !Number.isFinite(checkedAt) ||
    checkedAt < 0 ||
    (reason !== undefined && typeof reason !== "string")
  ) {
    throw corruptConfig();
  }
  return {
    status,
    checkedAt,
    ...(reason?.trim() ? { reason: reason.trim() } : {}),
  };
}

function parseProviderConfig(value: unknown): ProviderConfig {
  if (!isRecord(value)) throw corruptConfig();
  const { apiKey, onboarded } = value;
  if (
    (apiKey !== undefined && typeof apiKey !== "string") ||
    (onboarded !== undefined && typeof onboarded !== "boolean")
  ) {
    throw corruptConfig();
  }
  const verification = parseVerification(value.verification);
  return {
    ...(apiKey?.trim() ? { apiKey } : {}),
    ...(onboarded !== undefined ? { onboarded } : {}),
    ...(verification ? { verification } : {}),
  };
}

function parseConfig(contents: string): ParsedConfig {
  let parsed: unknown;
  try {
    parsed = JSON.parse(contents);
  } catch {
    throw corruptConfig();
  }
  if (!isRecord(parsed)) throw corruptConfig();
  const version = parsed.version;
  if (version !== CONFIG_VERSION) {
    throw new ConfigurationError(
      `Unsupported config version ${String(version)}`,
      "Upgrade Scoutline to read this config file.",
    );
  }
  if (
    (parsed.fallbackEnabled !== undefined && typeof parsed.fallbackEnabled !== "boolean") ||
    (parsed.fanout !== undefined && typeof parsed.fanout !== "boolean") ||
    (parsed.hintShown !== undefined && typeof parsed.hintShown !== "boolean") ||
    (parsed.providers !== undefined && !isRecord(parsed.providers)) ||
    !isValidAgentRules(parsed.agentRules)
  ) {
    throw corruptConfig();
  }
  const providers: Partial<Record<ProviderId, ProviderConfig>> = {};
  const warnings: AnyConfigWarning[] = [];

  // Review r3: `journal` loads LENIENTLY (the documented "non-boolean
  // never fails config load" contract): a malformed value is dropped
  // with a MALFORMED_JOURNAL warning — journaling falls back to the
  // enabled default, the same posture as the lenient `providers`
  // entries. A whole-file corruption throw here would lock a user out
  // of every command over a one-field typo.
  let journal: boolean | undefined;
  if (typeof parsed.journal === "boolean") {
    journal = parsed.journal;
  } else if (parsed.journal !== undefined) {
    warnings.push({
      code: "MALFORMED_JOURNAL",
      message: `Ignoring non-boolean "journal" in config.json; journaling stays enabled.`,
    });
  }
  // `fusion` loads LENIENTLY like `journal`: a non-enum value drops with
  // a warning (the "rrf" default applies) instead of corrupt-config —
  // a one-field typo must not lock a user out of every command.
  let fusion: FusionMode | undefined;
  if (
    parsed.fusion === undefined ||
    (FUSION_MODES as readonly string[]).includes(parsed.fusion as string)
  ) {
    fusion = parsed.fusion as FusionMode | undefined;
  } else {
    warnings.push({
      code: "MALFORMED_FUSION",
      message: `Ignoring invalid "fusion" value in config.json (accepted: rrf, occurrence); the default "rrf" applies.`,
    });
  }
  for (const [providerId, value] of Object.entries(parsed.providers ?? {})) {
    if (!(PROVIDER_IDS as readonly string[]).includes(providerId)) {
      warnings.push({
        code: "UNKNOWN_PROVIDER",
        providerId,
        message: `Ignoring unknown provider "${providerId}" in config.json.`,
      });
      continue;
    }
    providers[providerId as ProviderId] = parseProviderConfig(value);
  }

  const routing = parseRoutingConfig(parsed.routing, warnings);
  let judge: JudgeSettings | undefined;
  if (parsed.judge !== undefined) {
    try {
      judge = parseJudgeSettings(parsed.judge);
    } catch {
      throw corruptConfig();
    }
  }

  return {
    config: {
      version: CONFIG_VERSION,
      ...(judge !== undefined ? { judge } : {}),
      ...(parsed.fallbackEnabled !== undefined
        ? { fallbackEnabled: parsed.fallbackEnabled as boolean }
        : {}),
      ...(parsed.fanout !== undefined ? { fanout: parsed.fanout as boolean } : {}),
      ...(journal !== undefined ? { journal } : {}),
      ...(fusion !== undefined ? { fusion } : {}),
      providers,
      ...(parsed.hintShown !== undefined ? { hintShown: parsed.hintShown as boolean } : {}),
      ...(parsed.agentRules !== undefined
        ? { agentRules: parsed.agentRules as Record<string, boolean> }
        : {}),
      ...(routing !== undefined ? { routing } : {}),
    },
    warnings,
  };
}

/**
 * Lenient validation of the optional `routing` key (routing-table plan
 * DESIGN D4). Every failure mode warns and drops — a broken routing
 * table never prevents config load. Unknown provider ids inside a list
 * drop individually; unknown capability keys and malformed lists drop
 * whole entries; duplicates deduplicate preserving first occurrence;
 * an all-dropped or empty list leaves the key absent.
 */
function parseRoutingConfig(
  value: unknown,
  warnings: AnyConfigWarning[],
): Record<string, ProviderId[]> | undefined {
  const capabilitySet = new Set<string>(PROVIDER_CAPABILITIES);
  if (value === undefined) return undefined;
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    warnings.push({
      code: "UNKNOWN_CAPABILITY",
      capability: "routing",
      message:
        'Ignoring malformed "routing" in config.json (expected an object of capability -> provider lists).',
    });
    return undefined;
  }
  let routing: Record<string, ProviderId[]> | undefined;
  for (const [capability, list] of Object.entries(value as Record<string, unknown>)) {
    if (!capabilitySet.has(capability)) {
      warnings.push({
        code: "UNKNOWN_CAPABILITY",
        capability,
        message: `Ignoring unknown capability "${capability}" in config.json routing.`,
      });
      continue;
    }
    if (!Array.isArray(list) || list.some((entry) => typeof entry !== "string")) {
      warnings.push({
        code: "UNKNOWN_CAPABILITY",
        capability,
        message: `Ignoring malformed routing list for "${capability}" in config.json (expected an array of provider ids).`,
      });
      continue;
    }
    const ids: ProviderId[] = [];
    const seen = new Set<string>();
    for (const raw of list as string[]) {
      const id = raw.trim().toLowerCase();
      if (id.length === 0) continue;
      if (!(PROVIDER_IDS as readonly string[]).includes(id)) {
        warnings.push({
          code: "UNKNOWN_PROVIDER",
          providerId: id,
          message: `Ignoring unknown provider "${id}" in config.json routing for "${capability}".`,
        });
        continue;
      }
      if (!seen.has(id)) {
        seen.add(id);
        ids.push(id as ProviderId);
      }
    }
    if (ids.length > 0) {
      (routing ??= {})[capability] = ids;
    }
  }
  return routing;
}

export async function readConfig(options: ConfigStoreOptions = {}): Promise<ScoutlineConfig> {
  const file = options.filePath ?? configFilePath();
  let contents: string;
  try {
    contents = await fs.readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyConfig();
    throw new ConfigurationError(
      "Unable to read config.json",
      "Run `scoutline init` to reconfigure, or fix/remove the file.",
    );
  }
  const parsed = parseConfig(contents);
  const onWarning =
    options.onWarning ??
    ((warning: AnyConfigWarning) => process.stderr.write(`Warning: ${warning.message}\n`));
  for (const warning of parsed.warnings) onWarning(warning);
  return parsed.config;
}

export async function inspectConfig(options: ConfigStoreOptions = {}): Promise<ConfigInspection> {
  const filePath = options.filePath ?? configFilePath();
  let contents: string;
  try {
    contents = await fs.readFile(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { status: "absent", filePath };
    }
    return {
      status: "corrupt",
      filePath,
      error: new ConfigurationError(
        "Unable to read config.json",
        "Run `scoutline init` to reconfigure, or fix/remove the file.",
      ),
    };
  }
  try {
    const parsed = parseConfig(contents);
    return { status: "valid", filePath, config: parsed.config, warnings: parsed.warnings };
  } catch (error) {
    return {
      status: "corrupt",
      filePath,
      error: error as ConfigurationError,
    };
  }
}

export async function atomicReplaceFile(
  filePath: string,
  contents: string | Uint8Array,
  options: AtomicReplaceOptions = {},
): Promise<void> {
  assertTestSafeWrite(filePath, "atomicReplaceFile");
  const platform = options.platform ?? process.platform;
  const root = path.dirname(filePath);
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  if (platform !== "win32" && !options.preserveDirectoryMode) {
    await fs.chmod(root, 0o700);
  }

  const randomId = options.randomId ?? randomUUID;
  let tempPath: string | undefined;
  let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
  for (let attempt = 0; attempt < 16; attempt += 1) {
    tempPath = path.join(root, `.${path.basename(filePath)}.${process.pid}.${randomId()}.tmp`);
    try {
      handle = await fs.open(tempPath, "wx", 0o600);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  if (!handle || !tempPath) {
    throw new Error("Unable to allocate a unique atomic-write temp file");
  }

  let renamed = false;
  try {
    await handle.writeFile(contents);
    await handle.sync();
    await handle.close();
    handle = undefined;

    // Node's rename maps to an atomic replacing rename on supported Windows
    // filesystems. If that guarantee is unavailable, fail closed: never unlink
    // the live config as a non-atomic fallback.
    await (options.rename ?? fs.rename)(tempPath, filePath);
    renamed = true;

    if (platform !== "win32") {
      const directory = await fs.open(root, "r");
      try {
        await directory.sync();
      } finally {
        await directory.close();
      }
    }
  } finally {
    await handle?.close().catch(() => {});
    if (!renamed) await fs.unlink(tempPath).catch(() => {});
  }
}

export async function writeConfig(
  config: ScoutlineConfig,
  options: WriteConfigOptions = {},
): Promise<void> {
  return serializeConfigWrite(options, () => writeConfigUnlocked(config, options));
}

// Caller must hold the config-write lock.
async function writeConfigUnlocked(
  config: ScoutlineConfig,
  options: WriteConfigOptions,
): Promise<void> {
  const parsed = parseConfig(JSON.stringify(config));
  const onWarning =
    options.onWarning ??
    ((warning: AnyConfigWarning) => process.stderr.write(`Warning: ${warning.message}\n`));
  for (const warning of parsed.warnings) onWarning(warning);
  const payload = `${JSON.stringify(parsed.config, null, 2)}\n`;
  const filePath = options.filePath ?? configFilePath();

  // Refuse-to-empty guard (issue #168, #168 review): refuse to overwrite a
  // populated live config file with zero providers unless allowEmpty: true is
  // explicitly passed. The .bak file is recoverable history, never live state —
  // writes while the live file is already empty or absent are always allowed.
  if (Object.keys(parsed.config.providers).length === 0 && !options.allowEmpty) {
    /**
     * Checks if targetPath exists and contains at least one provider.
     * Fails open: ENOENT (absent), EACCES, EISDIR, or any JSON/parse failure
     * is classified as not populated (allowing the write).
     * Dead-code note: reads do not pass through write chokepoints and cannot
     * throw TestIsolationViolationError, so no isolation catch is needed.
     */
    const isPopulated = async (targetPath: string): Promise<boolean> => {
      try {
        const contents = await fs.readFile(targetPath, "utf8");
        const existing = parseConfig(contents);
        return Object.keys(existing.config.providers).length > 0;
      } catch {
        return false;
      }
    };

    // ponytail: checks live file only; upgrade to backup-chain inspection if live vs history reconciliation is ever needed.
    if (await isPopulated(filePath)) {
      throw new ConfigurationError(
        "Refusing to overwrite populated config with zero providers",
        `Pass allowEmpty: true to overwrite, or restore from the .bak file (${filePath}.bak).`,
      );
    }
  }

  // Single-generation .bak (issue #119): the previous config survives on
  // disk before the atomic replace, so a botched write or a bad set/unset
  // is one rename away from recovery. Best-effort by contract — ENOENT on
  // the first write (nothing to back up) or any failure must never fail
  // the write itself. The rotation rides the same atomic replace as the
  // main write (options.atomic), so it is rename-atomic and 0600 by
  // construction: a crash mid-rotation can never leave a truncated .bak.
  try {
    const contents = await fs.readFile(filePath);
    await atomicReplaceFile(`${filePath}.bak`, contents, options.atomic);
  } catch (error) {
    if (isTestIsolationViolation(error)) throw error;
    // best-effort backup; the write proceeds regardless
  }
  try {
    await atomicReplaceFile(filePath, payload, options.atomic);
  } catch (error) {
    if (isTestIsolationViolation(error)) throw error;
    throw new ConfigurationError(
      "Unable to write config.json",
      "Check the config directory permissions and try again.",
    );
  }
}

// ---------------------------------------------------------------------------
// Typed key registry (routing-table plan, Ticket 3) — the `config`
// command family's seam. Adding a settings key = adding one row below;
// get/set/unset, validation, and atomic persistence come for free.
// ---------------------------------------------------------------------------

/**
 * Eligibility context {@link fanoutCostNotice} uses to compute the
 * billable arm set: the injected env (file-configured API keys are
 * layered on top by {@link resolveEnvFromConfig} — the same merge the
 * search handler's env view uses) and the live provider registry. The
 * dispatcher threads both from its `HandlerDependencies`; doubles may
 * omit the context entirely (the notice then falls back to the blanket
 * sentence rather than naming an eligibility set it cannot verify).
 */
export interface FanoutNoticeContext {
  readonly env: NodeJS.ProcessEnv;
  readonly descriptors: readonly ProviderDescriptor[];
}

/**
 * One settable/gettable settings surface. `parseValue` is STRICT: it
 * throws ValidationError on anything it cannot store verbatim-in-meaning
 * (contrast the lenient load-time warn-and-drop of parseConfig — an
 * explicit single-value command must not silently store a different
 * value than the user typed).
 */
export interface ConfigKeyDescriptor {
  /** Literal path, or a parameterized prefix for `match` handling. */
  readonly path: string;
  readonly gettable: boolean;
  readonly settable: boolean;
  /** true → `config get` redacts the value; `config set` refuses it. */
  readonly credential: boolean;
  readonly describe: string;
  /**
   * Sentence the `config set` success path emits (stderr notice) when
   * this key stores boolean `true` — the cost warning a switch-on must
   * carry (search-fanout DESIGN D7: `config set fanout true` must state
   * the billable cost). Receives the UPDATED config plus the
   * eligibility context (env + provider registry) so the warning can
   * describe the arms that will actually run: when `routing.search`
   * narrows tier-3 fan-out, the notice names only the routed providers
   * that are ELIGIBLE (configured ∩ search-capable — the same arm set
   * `resolveFanoutPlan` computes), never raw routing entries that would
   * not bill (review fix, PR #36). Absent on keys whose enablement
   * carries no such warning.
   */
  readonly setTrueNotice?: (config: ScoutlineConfig, context?: FanoutNoticeContext) => string;
  /**
   * Value-agnostic set notice (fusion seed-24 DESIGN D1): emitted on
   * EVERY successful `config set` of the key, as a stderr notice naming
   * the consequence plainly. Distinct from {@link setTrueNotice}, which
   * is boolean-enable-specific (the fan-out cost warning). Absent on
   * keys whose set carries no consequence worth announcing.
   */
  readonly setNotice?: (config: ScoutlineConfig) => string;
}

const KEY_FALLBACK_ENABLED: ConfigKeyDescriptor = {
  path: "fallbackEnabled",
  gettable: true,
  settable: true,
  credential: false,
  describe: "boolean — always-on provider fallback switch",
};

/**
 * History-journal merge (T7, ADR-0008): the journaling kill-switch is
 * a settable config key exactly like `fanout` — a documented global
 * escape hatch must be scriptable, not wizard-only.
 */
const KEY_JOURNAL: ConfigKeyDescriptor = {
  path: "journal",
  gettable: true,
  settable: true,
  credential: false,
  describe: "boolean — always-on research journaling switch (default true)",
};

/** The mandated fan-out cost warning (search-fanout DESIGN D7, verbatim). */
export const FANOUT_COST_SENTENCE =
  "every search will bill ALL configured search providers — N arms = N billable calls";

/**
 * Enable-time cost warning for `config set fanout true` (D7). With
 * `routing.search` set, the notice names only the routed providers
 * that are ELIGIBLE — configured (env OR file key, through the same
 * `resolveEnvFromConfig` merge the search handler uses) ∩
 * search-capable, first-encounter dedupe — the identical arm set
 * tier 3 of `resolveFanoutPlan` (commands/search.ts) computes. Naming
 * a raw routing entry that lacks credentials or the capability would
 * falsely claim it bills on every search; zero eligible arms means
 * fan-out resolves to nothing and NO provider bills, so the notice
 * says that instead (review fix, PR #36). Without a routing table —
 * or without the eligibility context (minimal doubles) — the mandated
 * blanket D7 sentence ships verbatim.
 */
export function fanoutCostNotice(config: ScoutlineConfig, context?: FanoutNoticeContext): string {
  const routed = config.routing?.["search"];
  if (routed === undefined || routed.length === 0) {
    return FANOUT_COST_SENTENCE;
  }
  if (context === undefined) {
    // No eligibility context (minimal command doubles): the notice
    // cannot verify which routed entries would actually bill. Fall
    // back to the mandated blanket sentence rather than naming raw
    // routing entries — an unverified claim either way, but the D7
    // default posture is the one the spec mandates verbatim.
    return FANOUT_COST_SENTENCE;
  }
  const resolvedEnv = resolveEnvFromConfig(context.env, config, context.descriptors);
  const eligible = new Set(
    context.descriptors
      .filter(
        (descriptor) =>
          descriptor.isConfigured(resolvedEnv, "search") && descriptor.capabilities().has("search"),
      )
      .map((descriptor) => descriptor.id),
  );
  // Preserve the routed order, dedupe by first encounter — the same
  // shaping tier 3 applies to the routing list (user-supplied
  // preference, first-write wins).
  const arms: string[] = [];
  const seen = new Set<string>();
  for (const id of routed) {
    if (seen.has(id)) continue;
    seen.add(id);
    if (!eligible.has(id)) continue;
    arms.push(id);
  }
  if (arms.length === 0) {
    return "routing.search names no eligible search providers (none are both configured and search-capable) — fan-out resolves zero arms, so no provider is billed on search";
  }
  return `every search will bill the configured search providers in routing.search (${arms.join(", ")}) — N arms = N billable calls`;
}

const KEY_FANOUT: ConfigKeyDescriptor = {
  path: "fanout",
  gettable: true,
  settable: true,
  credential: false,
  describe: "boolean — multi-provider search fan-out switch (default false)",
  setTrueNotice: fanoutCostNotice,
};

const KEY_FUSION: ConfigKeyDescriptor = {
  path: "fusion",
  gettable: true,
  settable: true,
  credential: false,
  describe: "rrf | occurrence — merged-search ranking algorithm (default rrf)",
  // DESIGN D1: the set notice names the ordering consequence in one
  // plain sentence (stderr; stdout stays data-only).
  setNotice: (updated) =>
    updated.fusion === "occurrence"
      ? "Merged search results (fan-out and --merge) now rank by occurrence count — the legacy ordering, byte-identical to pre-fusion output."
      : "Merged search results (fan-out and --merge) now rank by rrf fusion score — rank-aware ordering over every arm and sub-query (the default).",
};

const KEY_ROUTING_TABLE: ConfigKeyDescriptor = {
  path: "routing",
  gettable: true,
  settable: false,
  credential: false,
  describe: "per-capability routed provider preference table",
};

const KEY_ROUTING_CAPABILITY: ConfigKeyDescriptor = {
  path: "routing.<capability>",
  gettable: true,
  settable: true,
  credential: false,
  describe: "ordered provider list for one capability (comma-separated)",
};

const JUDGE_ROUTES = ["openrouter", "typesafe"] as const;

function judgeKey(path: string, describe: string, options: Partial<ConfigKeyDescriptor> = {}): ConfigKeyDescriptor {
  return { path, gettable: true, settable: false, credential: false, describe, ...options };
}

function judgeRouteKey(): ConfigKeyDescriptor {
  return judgeKey("judge.route", "the selected judge route (openrouter|typesafe)", {
    settable: true,
    setNotice: (config) => {
      const route = config.judge?.route ?? "openrouter";
      const destination = JUDGE_DESTINATION[route] ?? route;
      const consent = config.judge?.[route as "openrouter" | "typesafe"]?.transmitConsent === true;
      const state = consent
        ? "Saved transmission consent is enabled; selected credentials and runtime checks are still required."
        : "Saved transmission consent is disabled; judging stays disabled.";
      return `Judge route set to ${route}: judgment requests will be sent to ${destination} and billed to that account. ${state} Saved, not live-verified.`;
    },
  });
}

function judgeProfileKey(route: string): ConfigKeyDescriptor {
  return judgeKey(`judge.${route}`, `judge ${route} profile (view only; credentials redacted)`, { credential: true });
}

const JUDGE_DESTINATION: Record<string, string> = {
  openrouter: "OpenRouter",
  typesafe: "TypeSafe",
};

function judgeProfileFieldKey(route: string, field: "model" | "transmitConsent" | "apiKey"): ConfigKeyDescriptor {
  const path = `judge.${route}.${field}`;
  if (field === "apiKey") return judgeKey(path, `judge ${route} credential (not a config surface)`, { gettable: false, credential: true });
  if (field === "model") {
    return judgeKey(path, `judge ${route} model`, {
      settable: true,
      setNotice: (config) => {
        const model = config.judge?.[route as "openrouter" | "typesafe"]?.model;
        return `Judge model for ${route} set to ${model ?? "the route default"}. Saved, not live-verified.`;
      },
    });
  }
  return judgeKey(path, `judge ${route} transmission consent`, {
    settable: true,
    setNotice: (config) => {
      const enabled = config.judge?.[route as "openrouter" | "typesafe"]?.transmitConsent === true;
      const destination = JUDGE_DESTINATION[route] ?? route;
      if (!enabled) {
        return `Judge transmission consent disabled for ${route}; judging stays disabled. Saved, not live-verified.`;
      }
      return `Judge transmission consent enabled for ${route}: judgment requests will send investigation content to ${destination} and be billed to that account. Saved, not live-verified.`;
    },
  });
}

function providerKey(id: string): ConfigKeyDescriptor {
  return {
    path: `providers.${id}`,
    gettable: true,
    settable: false,
    credential: true,
    describe: `provider configuration for ${id} (view only; credentials redacted)`,
  };
}

/**
 * Sub-field path (`providers.zai.apiKey`): resolves so `set`/`unset`
 * refuse it as credential-bearing, but `get` reports it as unknown —
 * field paths are not a viewable surface, and returning the whole
 * provider object would misrepresent the request. The descriptor path
 * echoes the full typed path so refusal messages name what the user
 * actually entered, not the truncated base.
 */
function providerFieldKey(fullPath: string, id: string): ConfigKeyDescriptor {
  return {
    path: fullPath,
    gettable: false,
    settable: false,
    credential: true,
    describe: `credential-bearing field under ${id} (not a config surface)`,
  };
}

/**
 * Resolve a dotted settings path to its key descriptor, or null when
 * the path names no registered key (including internal fields like
 * `version`/`hintShown`, which are deliberately not config-command
 * surfaces).
 */
export function resolveConfigKey(path: string): ConfigKeyDescriptor | null {
  const trimmed = path.trim();
  if (trimmed === "fallbackEnabled") return KEY_FALLBACK_ENABLED;
  if (trimmed === "fanout") return KEY_FANOUT;
  if (trimmed === "fusion") return KEY_FUSION;
  if (trimmed === "journal") return KEY_JOURNAL;
  if (trimmed === "routing") return KEY_ROUTING_TABLE;
  if (trimmed.startsWith("routing.")) {
    // Capability-validated: `routing.serch` must not resolve — get/set/
    // unset agree that it is an unknown key, never a silent "(not set)".
    const capability = trimmed.slice("routing.".length);
    return (PROVIDER_CAPABILITIES as readonly string[]).includes(capability)
      ? KEY_ROUTING_CAPABILITY
      : null;
  }
  if (trimmed === "judge") return judgeKey("judge", "judge settings (view only; credentials redacted)", { credential: true });
  if (trimmed === "judge.route") return judgeRouteKey();
  if (trimmed.startsWith("judge.")) {
    const parts = trimmed.split(".");
    const route = parts[1];
    if (route === undefined || !(JUDGE_ROUTES as readonly string[]).includes(route)) return null;
    if (parts.length === 2) return judgeProfileKey(route);
    if (parts.length === 3 && (parts[2] === "model" || parts[2] === "transmitConsent" || parts[2] === "apiKey")) {
      return judgeProfileFieldKey(route, parts[2]);
    }
    return null;
  }
  if (trimmed.startsWith("providers.")) {
    // Provider ids are validated against the registry: `providers.tylvy`
    // is an unknown key, not a misleading credential path. Sub-field
    // paths resolve to the field descriptor (credential refusal for
    // set/unset; get reports unknown rather than dumping the provider).
    const idMatch = /^providers\.([a-z0-9-]+)((?:\.[A-Za-z0-9-]+)+)?$/.exec(trimmed);
    if (idMatch?.[1] && (PROVIDER_IDS as readonly string[]).includes(idMatch[1])) {
      return idMatch[2] ? providerFieldKey(trimmed, idMatch[1]) : providerKey(idMatch[1]);
    }
  }
  return null;
}

/**
 * Shared unknown-path error for the three config subcommands: a
 * `routing.<x>` path names the accepted capabilities (the specific
 * wording set/unset have always produced); any other unknown path
 * points at the family help.
 */
function unknownCapabilityError(capability: string): ValidationError {
  return new ValidationError(
    `Unknown capability "${capability}".`,
    `Use one of: ${PROVIDER_CAPABILITIES.join(", ")}.`,
  );
}

export function unknownConfigKeyError(path: string): ValidationError {
  const trimmed = path.trim();
  if (trimmed.startsWith("routing.")) {
    return unknownCapabilityError(trimmed.slice("routing.".length));
  }
  return new ValidationError(
    `Unknown config key "${trimmed}".`,
    'Run "scoutline config --help" for the settable keys.',
  );
}

/**
 * Serialize a config read-modify-write against overlapping processes.
 * The file replacement itself is atomic, but two concurrent
 * set/unset commands could otherwise read the same snapshot and the
 * later write would silently drop the earlier command's change. Same
 * advisory-lock pattern as cache writes (`async-file-lock.ts`); lock
 * failures propagate — failing loud beats silently losing a change.
 */
async function serializeConfigWrite<T>(
  options: ConfigKeyOptions,
  run: () => Promise<T>,
): Promise<T> {
  const dir = path.dirname(options.filePath ?? configFilePath());
  // Errors raised by `run` (ValidationError and friends) pass through
  // untouched. Lock acquisition/timeout failures are raised by
  // withAsyncFileLock itself; those are rewrapped into the same
  // ConfigurationError contract `writeConfig` uses for write failures
  // (exit 3 envelope, actionable help) instead of leaking a raw Error.
  // `run` throws only class instances, so the WeakSet fully
  // discriminates the two sources.
  const raisedByRun = new WeakSet<object>();
  try {
    // The lock creates its directory if needed; create our config root
    // privately first so a permissive umask cannot expose the lock.
    assertTestSafeWrite(dir, "config-write");
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    return await withAsyncFileLock(
      dir,
      "config-write",
      async () => {
        try {
          return await run();
        } catch (error) {
          if (typeof error === "object" && error !== null) raisedByRun.add(error);
          throw error;
        }
      },
      {
        timeoutMs: DEFAULT_LOCK_TIMEOUT_MS,
        staleMs: DEFAULT_LOCK_STALE_MS,
        timeoutLabel: "Config write",
      },
    );
  } catch (error) {
    if (isTestIsolationViolation(error)) throw error;
    if (typeof error === "object" && error !== null && raisedByRun.has(error)) {
      throw error;
    }
    throw lockFailureToConfigurationError(error);
  }
}

/**
 * Map a lock-level failure (never a `run()` error — the WeakSet in
 * {@link serializeConfigWrite} has already excluded those) onto the
 * writeConfig `ConfigurationError` contract, with advice that matches
 * the cause. `withAsyncFileLock` raises exactly two failure shapes:
 * an acquire-deadline timeout (genuine contention — retrying later
 * can succeed) and raw non-EEXIST `fs.open` errors such as ENOTDIR or
 * EACCES (environment problems — retrying cannot fix them). The
 * timeout is recognized by the typed `LockTimeoutError` (primary — its
 * message no longer carries the legacy tail, see #48), with the legacy
 * plain-Error message tail kept as a fallback.
 */
export function lockFailureToConfigurationError(error: unknown): ConfigurationError {
  if (
    error instanceof LockTimeoutError ||
    (error instanceof Error && error.message.endsWith("create-lock timed out"))
  ) {
    return new ConfigurationError(
      "Unable to write config.json",
      "Another scoutline process holds the config-write lock; try again once it finishes.",
    );
  }
  return new ConfigurationError(
    "Unable to write config.json",
    "The config-write lock could not be created; check the config directory permissions and try again.",
  );
}

/** Strict parse of a `routing.<capability>` value: comma-separated ids. */
function parseRoutingValue(path: string, value: string): { capability: string; ids: ProviderId[] } {
  const capability = path.trim().slice("routing.".length);
  if (!new Set<string>(PROVIDER_CAPABILITIES).has(capability)) {
    throw unknownCapabilityError(capability);
  }
  const ids: ProviderId[] = [];
  const seen = new Set<string>();
  for (const raw of value.split(",")) {
    const id = raw.trim().toLowerCase();
    if (id.length === 0) continue;
    if (!(PROVIDER_IDS as readonly string[]).includes(id)) {
      throw new ValidationError(
        `Unknown provider "${id}". Accepted provider IDs: ${PROVIDER_IDS.join(", ")}.`,
        `Accepted provider IDs: ${PROVIDER_IDS.join(", ")}.`,
      );
    }
    if (!seen.has(id)) {
      seen.add(id);
      ids.push(id as ProviderId);
    }
  }
  if (ids.length === 0) {
    throw new ValidationError(
      "Routing list must contain at least one provider id.",
      "Example: scoutline config set routing.search tavily,brave",
    );
  }
  return { capability, ids };
}

/** Options for the typed set/unset helpers (same surface as writeConfig). */
export interface ConfigKeyOptions extends WriteConfigOptions {}

/**
 * Set one registered key, strictly. Read-modify-write through the
 * existing atomic save path, with a round-trip guarantee: the stored
 * config re-parses (leniently, warning-free) to the same value.
 * Credential-bearing paths refuse with a pointer to `init` / env —
 * API keys never belong in command arguments (AGENTS.md).
 */
export async function setConfigValue(
  path: string,
  value: string,
  options: ConfigKeyOptions = {},
): Promise<ScoutlineConfig> {
  const key = resolveConfigKey(path);
  if (key === null) {
    throw unknownConfigKeyError(path);
  }
  if (!key.settable) {
    if (key.credential) {
      throw new ValidationError(
        `"${key.path}" is credential-bearing; API keys are never set via command arguments.`,
        "Use `scoutline init` or the provider's environment variable instead.",
      );
    }
    throw new ValidationError(
      `"${key.path}" is not settable.`,
      'Run "scoutline config --help" for the settable keys.',
    );
  }
  return serializeConfigWrite(options, async () => {
    const current = await readConfig(options);
    let next: ScoutlineConfig;
    if (key === KEY_FALLBACK_ENABLED || key === KEY_FANOUT || key === KEY_JOURNAL) {
      const lowered = value.trim().toLowerCase();
      if (lowered !== "true" && lowered !== "false") {
        throw new ValidationError(`Invalid boolean "${value}".`, "Use one of: true, false.");
      }
      next =
        key === KEY_FALLBACK_ENABLED
          ? { ...current, fallbackEnabled: lowered === "true" }
          : key === KEY_FANOUT
            ? { ...current, fanout: lowered === "true" }
            : { ...current, journal: lowered === "true" };
    } else if (key === KEY_FUSION) {
      // Strict enum (fusion seed-24 owner ruling): a typo FAILS — an
      // explicit command must never silently store a different ranking
      // algorithm. Case-sensitive: "RRF" is not "rrf".
      const trimmed = value.trim();
      if (!(FUSION_MODES as readonly string[]).includes(trimmed)) {
        throw new ValidationError(
          `Invalid fusion algorithm "${value}".`,
          `Use one of: ${FUSION_MODES.join(", ")}.`,
        );
      }
      next = { ...current, fusion: trimmed as FusionMode };
    } else if (key.path === "judge.route") {
      const trimmed = value.trim();
      if (!(JUDGE_ROUTES as readonly string[]).includes(trimmed)) {
        throw new ValidationError("Invalid judge route.", `Use one of: ${JUDGE_ROUTES.join(", ")}.`);
      }
      next = { ...current, judge: { ...current.judge, route: trimmed as "openrouter" | "typesafe" } };
    } else if (key.path.startsWith("judge.") && key.path.endsWith(".model")) {
      const route = key.path.split(".")[1] as "openrouter" | "typesafe";
      const trimmed = value.trim();
      try {
        judgeDescriptor(route, trimmed);
      } catch {
        throw new ValidationError(`Invalid judge model for ${route}.`, "Use a supported route-compatible model id.");
      }
      next = {
        ...current,
        judge: { ...current.judge, [route]: { ...current.judge?.[route], model: trimmed } },
      };
    } else if (key.path.startsWith("judge.") && key.path.endsWith(".transmitConsent")) {
      const route = key.path.split(".")[1] as "openrouter" | "typesafe";
      const lowered = value.trim().toLowerCase();
      if (lowered !== "true" && lowered !== "false") {
        throw new ValidationError("Invalid boolean value.", "Use one of: true, false.");
      }
      next = {
        ...current,
        judge: { ...current.judge, [route]: { ...current.judge?.[route], transmitConsent: lowered === "true" } },
      };
    } else {
      const { capability, ids } = parseRoutingValue(path, value);
      const routing = { ...current.routing, [capability]: ids };
      next = { ...current, routing };
    }
    const reparsed = parseConfig(JSON.stringify(next));
    if (reparsed.warnings.length > 0) {
      // Strictly validated values must round-trip warning-free; if they
      // ever do not, refuse rather than store something unexpected.
      throw new ValidationError(
        "Refusing to store a value that does not round-trip cleanly.",
        "This is an internal invariant failure; please report it.",
      );
    }
    await writeConfigUnlocked(reparsed.config, options);
    return reparsed.config;
  });
}

/**
 * Unset one registered key: a routing capability removes that entry
 * (and the table itself when the last entry goes); `routing` removes
 * the whole table; `fallbackEnabled` removes the switch. Unsetting a
 * nonexistent entry fails — silence would look like success.
 */
export async function unsetConfigValue(
  path: string,
  options: ConfigKeyOptions = {},
): Promise<ScoutlineConfig> {
  const key = resolveConfigKey(path);
  if (key === null) {
    throw unknownConfigKeyError(path);
  }
  return serializeConfigWrite(options, async () => {
    const current = await readConfig(options);
    let next: ScoutlineConfig;
    const trimmed = path.trim();
    if (trimmed === "routing") {
      if (current.routing === undefined) {
        throw new ValidationError('"routing" is not set.', "Nothing to unset.");
      }
      const { routing: _drop, ...rest } = current;
      void _drop;
      next = rest;
    } else if (trimmed.startsWith("routing.")) {
      const capability = trimmed.slice("routing.".length);
      if (!new Set<string>(PROVIDER_CAPABILITIES).has(capability)) {
        throw unknownCapabilityError(capability);
      }
      if (current.routing?.[capability] === undefined) {
        throw new ValidationError(`"routing.${capability}" is not set.`, "Nothing to unset.");
      }
      const routing = { ...current.routing };
      delete routing[capability];
      const { routing: _old, ...rest } = current;
      void _old;
      next = Object.keys(routing).length > 0 ? { ...rest, routing } : rest;
    } else if (trimmed === "fallbackEnabled") {
      if (current.fallbackEnabled === undefined) {
        throw new ValidationError('"fallbackEnabled" is not set.', "Nothing to unset.");
      }
      const { fallbackEnabled: _fb, ...rest } = current;
      void _fb;
      next = rest;
    } else if (trimmed === "fanout") {
      if (current.fanout === undefined) {
        throw new ValidationError('"fanout" is not set.', "Nothing to unset.");
      }
      const { fanout: _fo, ...rest } = current;
      void _fo;
      next = rest;
    } else if (trimmed === "fusion") {
      if (current.fusion === undefined) {
        throw new ValidationError('"fusion" is not set.', "Nothing to unset.");
      }
      const { fusion: _fu, ...rest } = current;
      void _fu;
      next = rest;
    } else if (trimmed === "journal") {
      if (current.journal === undefined) {
        throw new ValidationError('"journal" is not set.', "Nothing to unset.");
      }
      const { journal: _jo, ...rest } = current;
      void _jo;
      next = rest;
    } else if (trimmed === "judge.route") {
      if (current.judge?.route === undefined) {
        throw new ValidationError('"judge.route" is not set.', "Nothing to unset.");
      }
      const { route: _route, ...judgeRest } = current.judge;
      void _route;
      if (Object.keys(judgeRest).length === 0) {
        const { judge: _judge, ...rest } = current;
        void _judge;
        next = rest;
      } else next = { ...current, judge: judgeRest };
    } else if (trimmed.startsWith("judge.") && trimmed.endsWith(".model")) {
      const route = trimmed.split(".")[1] as "openrouter" | "typesafe";
      if (current.judge?.[route]?.model === undefined) {
        throw new ValidationError(`"${trimmed}" is not set.`, "Nothing to unset.");
      }
      const { model: _model, ...profileRest } = current.judge[route]!;
      void _model;
      next = { ...current, judge: { ...current.judge, [route]: profileRest } };
    } else if (trimmed.startsWith("judge.") && trimmed.endsWith(".transmitConsent")) {
      const route = trimmed.split(".")[1] as "openrouter" | "typesafe";
      if (current.judge?.[route]?.transmitConsent === undefined) {
        throw new ValidationError(`"${trimmed}" is not set.`, "Nothing to unset.");
      }
      const { transmitConsent: _consent, ...profileRest } = current.judge[route]!;
      void _consent;
      next = { ...current, judge: { ...current.judge, [route]: profileRest } };
    } else {
      throw new ValidationError(
        `"${key.path}" is not unsettable via config.`,
        'Run "scoutline config --help" for the settable keys.',
      );
    }
    await writeConfigUnlocked(next, options);
    return next;
  });
}

// ---------------------------------------------------------------------------
// Credential-view resolution (T2a — Plan A)
// ---------------------------------------------------------------------------

/**
 * Minimal structural view of a Provider Descriptor that
 * {@link resolveEnvFromConfig} consumes. Keeping this a structural subset
 * (not the full `ProviderDescriptor`) lets the helper stay pure and
 * testable without importing transport-level types.
 */
export interface CredentialDescriptor {
  readonly id: string;
  isConfigured(env: NodeJS.ProcessEnv): boolean;
  /**
   * Environment-variable names this Provider reads to decide it is
   * configured. The FIRST entry is the canonical (primary) variable that
   * file-configured keys are written into; subsequent entries are
   * aliases that are checked but never populated from the file.
   */
  readonly credentialEnvVars?: readonly string[];
}

/**
 * Build the resolved environment view that shared commands see: the
 * injected `env` with file-configured API keys layered in for any
 * Provider that is NOT already configured via `env`.
 *
 * Precedence rules (Plan A — T2a):
 *   - **Env overrides file.** A non-blank key already present in `env`
 *     (including aliases like `ZAI_API_KEY`) wins; the file key for that
 *     Provider is not written. This preserves the documented alias
 *     precedence (`Z_AI_API_KEY` > `ZAI_API_KEY` > file key).
 *   - **`process.env` is never mutated.** The returned object is a fresh
 *     shallow copy; the caller owns its lifetime.
 *   - File keys are written into the Provider's CANONICAL variable
 *     (the first `credentialEnvVars` entry, e.g. `Z_AI_API_KEY` for zai)
 *     so the existing `resolveXApiKey` resolvers discover them without a
 *     new code path.
 *
 * A Provider with no matching descriptor, a blank file key, or no
 * `credentialEnvVars` is silently skipped.
 */
export function resolveEnvFromConfig(
  env: NodeJS.ProcessEnv,
  config: ScoutlineConfig,
  descriptors: readonly CredentialDescriptor[],
): NodeJS.ProcessEnv {
  const resolved: NodeJS.ProcessEnv = { ...env };
  const byId = new Map(descriptors.map((d) => [d.id, d] as const));

  for (const [providerId, providerConfig] of Object.entries(config.providers)) {
    const fileKey = providerConfig.apiKey;
    if (typeof fileKey !== "string" || fileKey.trim().length === 0) continue;

    const descriptor = byId.get(providerId);
    if (!descriptor) continue;

    // Env wins: if a credential VALUE already arrives through the
    // injected env (primary OR alias), the file key must not clobber
    // it. The check is on the credential VARIABLES, deliberately not
    // the capability-less isConfigured posture: keyless postures
    // (Jina's keyless Reader) make that form true WITHOUT any search
    // key present, which silently suppressed file-configured search
    // credentials from the resolved env — excluding the provider from
    // fan-out arms and cost notices (review fix, PR #36).
    const envSuppliesCredential = (descriptor.credentialEnvVars ?? []).some((name) => {
      const value = env[name];
      return typeof value === "string" && value.trim().length > 0;
    });
    if (envSuppliesCredential) continue;

    const canonical = descriptor.credentialEnvVars?.[0];
    if (typeof canonical !== "string" || canonical.length === 0) continue;

    // Only populate when the canonical slot is absent or blank in the
    // resolved view. This guards against an earlier iteration writing a
    // different Provider's alias into the same variable name (none exist
    // today, but the guard keeps the function total).
    const existing = resolved[canonical];
    if (typeof existing === "string" && existing.trim().length > 0) continue;

    resolved[canonical] = fileKey;
  }

  return resolved;
}

// ---------------------------------------------------------------------------
// Targeted read-modify-write mutations (T3b — verification promotion +
// hintShown persistence). These layer on top of {@link inspectConfig} +
// {@link writeConfig} so the wizard and doctor share the same atomic,
// 0600-permissioned write primitive as the fresh-onboarding path. Each
// helper re-reads the live config before mutating so a concurrent
// onboarding write does not get clobbered; the atomic rename in
// {@link atomicReplaceFile} keeps the final state crash-safe.
// ---------------------------------------------------------------------------

/**
 * Injectable verification-promotion store. Doctor calls `promote` after
 * a successful Provider probe to flip the matching record from
 * `unverified` to `verified`. Production wires
 * {@link createDefaultVerificationPromoter} (real read-modify-write
 * against `~/.scoutline/config.json`); tests inject in-memory doubles
 * so the promotion assertions never touch real config-root I/O.
 *
 * Contract:
 *   - Only a Provider whose probe SUCCEEDED is promoted. Skipped,
 *     failed, no-tools, and network-deferred records are NOT promoted
 *     (Doctor's report still reflects the probe's authoritative status).
 *   - A record that is already `verified` (or absent, or has no
 *     verification record) is a no-op.
 *   - Write failure is surfaced through the returned promise so the
 *     caller can isolate it (Doctor logs and continues; the report
 *     stays unaffected).
 */
export interface VerificationPromotionStore {
  promote(providerId: ProviderId, checkedAt: number, probedKey?: string): Promise<void>;
}

/**
 * Production {@link VerificationPromotionStore}. Reads the live config,
 * flips the matching Provider record's `verification.status` from
 * `unverified` to `verified`, and rewrites the file atomically. A
 * record that is absent, has no verification field, or is already
 * `verified` is a no-op (no write, no error). The read-modify-write is
 * serialized with other config publications; the credential must still
 * match the key used by the successful probe.
 */
export function createDefaultVerificationPromoter(
  options: WriteConfigOptions = {},
): VerificationPromotionStore {
  return {
    async promote(providerId, checkedAt, probedKey) {
      if (!probedKey) return;
      return serializeConfigWrite(options, async () => {
        const inspection = await inspectConfig(options);
        if (inspection.status !== "valid") return;
        const existing = inspection.config.providers[providerId];
        if (!existing || existing.apiKey !== probedKey || !existing.verification) return;
        if (existing.verification.status === "verified") return;
        const updated: ScoutlineConfig = {
          ...inspection.config,
          providers: {
            ...inspection.config.providers,
            [providerId]: {
              ...existing,
              verification: { status: "verified", checkedAt },
            },
          },
        };
        await writeConfigUnlocked(updated, options);
      });
    },
  };
}

/**
 * Injectable hint-shown store. Trigger detection calls `setHintShown`
 * once after emitting the env-only hint so the hint never repeats.
 * Production wires {@link createDefaultHintShownStore}; tests inject
 * in-memory doubles so the hint persistence assertions stay hermetic.
 *
 * Contract:
 *   - Absent / corrupt config is a no-op (no hint can be persisted when
 *     the config substrate is unavailable; the hint simply does not
 *     repeat within this process and is re-emitted on the next run
 *     after the user repairs via `init`).
 *   - `hintShown === true` already is a no-op.
 *   - `false → true` is the only write.
 */
export interface HintShownStore {
  setHintShown(): Promise<void>;
}

/**
 * Production {@link HintShownStore}. Reads the live config, sets
 * `hintShown: true` if it is currently unset/false, and rewrites the
 * file atomically. Same read-modify-write caveats as the verification
 * promoter.
 *
 * When the config is ABSENT, the store creates a minimal config file
 * (`{version:1, providers:{}, hintShown:true}`) so the hint does NOT
 * repeat on every subsequent run — the ticket's "one-time marker"
 * contract requires persistence, and absent-config is the common case
 * for a user who just installed scoutline and is running on env vars.
 * A CORRUPT config is a no-op (init is the recovery path; the hint
 * store must not silently rewrite a corrupt file).
 */
export function createDefaultHintShownStore(options: WriteConfigOptions = {}): HintShownStore {
  return {
    async setHintShown() {
      return serializeConfigWrite(options, async () => {
        const inspection = await inspectConfig(options);
        if (inspection.status === "corrupt") return;
        if (inspection.status === "valid") {
          if (inspection.config.hintShown === true) return;
          const updated: ScoutlineConfig = {
            ...inspection.config,
            hintShown: true,
          };
          await writeConfigUnlocked(updated, options);
          return;
        }
        // Absent — create a minimal config carrying just the marker so the
        // hint does not repeat. This is the common env-only-install case.
        await writeConfigUnlocked({ version: CONFIG_VERSION, providers: {}, hintShown: true }, options);
      });
    },
  };
}

/**
 * Serialized read-modify-write for `agentRules` (#475): inspects and merges
 * `tools` (`true`) inside {@link serializeConfigWrite} so concurrent
 * `init --register` or `config set` writers never clobber each other's
 * updates. Returns the previous `agentRules` value for each named tool so
 * callers can roll back only those keys if file deployment subsequently fails.
 * Throws `inspection.error` if `config.json` is corrupt.
 */
export async function mergeConfigAgentRules(
  tools: readonly string[],
  options: WriteConfigOptions = {},
): Promise<Record<string, boolean | undefined>> {
  return serializeConfigWrite(options, async () => {
    const inspection = await inspectConfig(options);
    if (inspection.status === "corrupt") {
      throw inspection.error;
    }
    const prior = inspection.status === "valid" ? inspection.config.agentRules : undefined;
    const previous: Record<string, boolean | undefined> = {};
    const nextChoices: Record<string, boolean> = {};
    for (const id of tools) {
      previous[id] = prior?.[id];
      nextChoices[id] = true;
    }
    const agentRules = {
      ...prior,
      ...nextChoices,
    };
    const updated: ScoutlineConfig = {
      version: CONFIG_VERSION,
      fallbackEnabled: true,
      ...(inspection.status === "valid" ? inspection.config : { providers: {} }),
      agentRules,
    };
    await writeConfigUnlocked(updated, options);
    return previous;
  });
}

/**
 * Serialized rollback for `agentRules` keys modified by
 * {@link mergeConfigAgentRules} when subsequent agent deployment fails.
 * Restores only the named tools' prior entries while preserving all other
 * config keys and concurrent updates.
 */
export async function restoreConfigAgentRules(
  tools: readonly string[],
  previous: Readonly<Record<string, boolean | undefined>>,
  options: WriteConfigOptions = {},
): Promise<void> {
  return serializeConfigWrite(options, async () => {
    const inspection = await inspectConfig(options);
    if (inspection.status !== "valid") return;
    const agentRules: Record<string, boolean> = { ...inspection.config.agentRules };
    for (const id of tools) {
      const priorValue = previous[id];
      if (priorValue === undefined) {
        delete agentRules[id];
      } else {
        agentRules[id] = priorValue;
      }
    }
    const { agentRules: _drop, ...rest } = inspection.config;
    void _drop;
    const updated: ScoutlineConfig =
      Object.keys(agentRules).length > 0 ? { ...rest, agentRules } : rest;
    await writeConfigUnlocked(updated, options);
  });
}

/**
 * Serialized clear of the top-level `agentRules` key for `init --unregister`
 * so concurrent `config set` / `mergeConfigAgentRules` updates are never lost.
 */
export async function clearConfigAgentRules(options: WriteConfigOptions = {}): Promise<void> {
  const target = options.filePath ?? configFilePath();
  const exists = await fs
    .stat(target)
    .then(() => true)
    .catch(() => false);
  if (!exists) return;
  return serializeConfigWrite(options, async () => {
    const inspection = await inspectConfig(options);
    if (inspection.status !== "valid" || inspection.config.agentRules === undefined) return;
    const { agentRules: _cleared, ...rest } = inspection.config;
    void _cleared;
    await writeConfigUnlocked(rest, options);
  });
}
