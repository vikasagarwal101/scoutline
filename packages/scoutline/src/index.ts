import { FIRST_RUN_SETUP, needsFirstRunSetup, requireSearchSetup } from "./lib/first-run-setup.js";
import { TIMEOUT_MS_MAX } from "./lib/timeout.js";
/**
 * scoutline - CLI for Z.AI capabilities
 */

import * as vision from "./commands/vision.js";
import type { VisionExecutionDependencies } from "./commands/vision.js";
import {
  search,
  SEARCH_HELP,
  resolveFanoutPlan,
  executeFanoutPlan,
  SEARCH_LADDER,
  rebuildBudgetedPresentations,
} from "./commands/search.js";
import type { FormattedResult } from "./commands/search.js";
import {
  read,
  READ_HELP,
  READ_LADDER,
  READ_EXTRACT_LADDER,
  budgetedContentPresentations,
} from "./commands/read.js";
import {
  crawl,
  CRAWL_HELP,
  CRAWL_LADDER,
  rebuildBudgetedCrawlPresentations,
} from "./commands/crawl.js";
import { map, MAP_HELP } from "./commands/map.js";
import {
  research,
  RESEARCH_HELP,
  RESEARCH_LADDER,
  rebuildBudgetedResearchPresentations,
} from "./commands/research.js";
import type {
  ResearchContextInput,
  ResearchContextMode,
  ResearchResumeContext,
} from "./commands/research.js";
import {
  repoSearch,
  repoTree,
  repoRead,
  repoBrief,
  REPO_HELP,
  BRIEF_LADDER,
  parseBriefFocus,
  parseBriefDepth,
  parseBriefMaxChars,
} from "./commands/repo.js";
import { REPO_SEARCH_LADDER, REPO_READ_LADDER } from "./commands/repository-explorer.js";
import type { RepoBriefFocus } from "./capabilities/repository.js";
import { listTools, showTool, callTool, TOOLS_HELP, CALL_HELP } from "./commands/tools.js";
import { doctor, buildDiagnosticsReport, DOCTOR_HELP } from "./commands/doctor.js";
import { quota, buildQuotaDashboard, QUOTA_HELP } from "./commands/quota.js";
import {
  cacheStatsCommand,
  cacheClearCommand,
  cachePruneCommand,
  formatDoctorCacheSummary,
  CACHE_HELP,
  type CacheStatsReport,
  type CacheClearReport,
  type CachePruneReport,
} from "./commands/cache.js";
import {
  CONFIG_HELP,
  configGetCommand,
  configSetCommand,
  configUnsetCommand,
} from "./commands/config.js";
import {
  usageCommand,
  USAGE_HELP,
  DEFAULT_USAGE_WINDOW_DAYS,
  MAX_USAGE_WINDOW_DAYS,
} from "./commands/usage.js";
import {
  historyCommand,
  historyClearCommand,
  historyRecallCommand,
  historyExportCommand,
  HISTORY_HELP,
  HISTORY_NOTE_HELP,
  HISTORY_RECALL_HELP,
  HISTORY_CLEAR_HELP,
  HISTORY_EXPORT_HELP,
} from "./commands/history.js";
import { handleFetch, FETCH_HELP } from "./commands/fetch.js";
import { handleArchive, parseArchiveTokens, ARCHIVE_HELP } from "./commands/archive.js";
import { handleWatch } from "./commands/watch.js";
import { handleScience } from "./commands/science.js";
import {
  investigate,
  INVESTIGATE_HELP,
  type SynthesisPrompt,
  type SynthesizeBrief,
} from "./commands/investigate.js";
import {
  handleInvestigateRequirements,
  readRequirementsFileBounded,
  MAX_REQUIREMENTS_BYTES as MAX_REQUIREMENTS_BYTES_HANDLER,
  INVESTIGATE_REQUIREMENTS_HELP,
  type RequirementsRuntimeFactory,
  type InvestigateRequirementsDeps,
} from "./commands/investigate-requirements.js";
import { handleInvestigateCaller, readCallerRequest, CallerInputInterruptedError, INVESTIGATE_CALLER_HELP } from "./commands/investigate-caller.js";
import { finalizeWorkflowData, handleInvestigateWorkflow, INVESTIGATE_WORKFLOW_HELP } from "./commands/investigate-workflow.js";
import { ZaiApiClient } from "./lib/api-client.js";
import {
  buildProviderCacheKey,
  cacheStats,
  clearAllCaches,
  parsePruneDuration,
  pruneCaches,
} from "./lib/cache.js";
import type { PruneSelectors, PruneCachesResult } from "./lib/cache.js";
import { parseBatchManifest } from "./lib/batch-manifest.js";
import type { AllowedBatchCommand } from "./lib/batch-manifest.js";
import { assignBatchProviders } from "./lib/batch-assign.js";
import { BATCH_MAX_CONCURRENCY, runBatch, type BatchOperationHandler } from "./lib/batch-runner.js";
import { isExtractMode, type ExtractMode } from "./lib/extract.js";
import {
  runCodeFile,
  evalCode,
  parseCodeTimeout,
  printInterfaces,
  printPromptTemplate,
  CODE_HELP,
} from "./commands/code.js";
import { isOutputMode, OUTPUT_MODES, type OutputMode } from "./lib/output.js";
import { formatErrorOutput, formatSuccessOutput } from "./lib/output.js";
import {
  atomicPlaceNoClobber,
  CLI_VERSION,
  newRequestId,
  readLog,
  resolveArtifactsDir,
  writeArtifactWithLogEntry,
  type ArtifactFormat,
  type FanoutProviderRouting,
  type ProviderRouting,
  type SaveLogEntry,
  type SingleProviderRouting,
} from "./lib/artifacts.js";
import {
  buildJournalEntry,
  buildNoteEntry,
  buildSearchSkeleton,
  buildReadSkeleton,
  buildResearchSkeleton,
  appendJournalEntry,
  appendJournalNote,
  appendJournalEntryMaybeRepeat,
  type JournalableCapability,
  type JournalSkeleton,
} from "./lib/journal.js";
import { buildJournalCacheKeyMap, buildJournalRepeatMarker } from "./lib/journal.js";
import { applyBudget, type LadderRule } from "./lib/output-budget.js";
import { persistCompaction } from "./lib/output-budget-persistence.js";
import {
  ApiError,
  ConfigurationError,
  FileError,
  ValidationError,
  UnsupportedCapabilityError,
  UnsupportedOptionError,
  CommandOptionUnsupportedError,
  getErrorExitCode,
} from "./lib/errors.js";
import { normalizeEqualsFormFlags } from "./lib/equals-form.js";
import { isCalendarOverflow } from "./lib/calendar-overflow.js";
import * as os from "node:os";
import * as path from "node:path";
import * as fs from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import {
  invokeCommand,
  type SaveHook,
  type CommandInvocationAdapter,
  type CommandResult,
} from "./command-invocation.js";
import {
  createFileResponseCache,
  defaultResponseCache,
  isIsolatedEnv,
  responseCacheDir,
  type ResponseCache,
} from "./lib/cache.js";
import { MAX_SUBQUERIES, parseContextText, readContextSource } from "./lib/context-file.js";
import type { ContextSourceKind } from "./lib/context-file.js";
import { configuredSecrets, redactSecrets } from "./lib/redact.js";
import {
  collectJudgeSecrets,
  parseJudgeSettings,
  type JudgeSettings,
} from "./lib/judge-config.js";
import {
  configFilePath,
  atomicReplaceFile,
  readConfig,
  resolveConfigRoot,
  resolveConfigRootPure,
  resolveEnvFromConfig,
  setConfigValue,
  unsetConfigValue,
  resolveFusionMode,
  type FusionMode,
  type ScoutlineConfig,
} from "./lib/config-store.js";
import {
  inspectConfig,
  createDefaultVerificationPromoter,
  createDefaultHintShownStore,
  type VerificationPromotionStore,
  type HintShownStore,
  type ProviderVerification,
} from "./lib/config-store.js";
import {
  createDefaultQuotaStore,
  refreshQuotaSnapshots,
  type QuotaStore,
  type QuotaState,
} from "./lib/quota-store.js";
import type { ProviderVerificationSummary } from "./capabilities/diagnostics.js";
import {
  createCompositeConsumptionSink,
  createQuotaStoreConsumptionSink,
  type ConsumptionSink,
} from "./lib/consumption.js";
import {
  createUsageLedgerSink,
  readUsageLedger,
  resolveUsageLedgerPath,
} from "./lib/usage-ledger.js";
import {
  classifyCredentialState,
  formatEnvOnlyHint,
  isCommandHelpInvocation,
  isDryRunBatchInvocation,
  OBSERVATIONAL_COMMANDS,
} from "./lib/trigger-detection.js";
import {
  resolveProviderId,
  resolveEffectiveProvider,
  parseProviderId,
} from "./providers/selection.js";
import { BUILT_IN_PROVIDER_DESCRIPTORS } from "./providers/registry.js";
import { createZaiDescriptor } from "./providers/zai/adapter.js";
import { createBraveDescriptor } from "./providers/brave/adapter.js";
import { PROVIDER_IDS } from "./providers/types.js";
import { SHARED_PROVIDER_FLAG_IDS, SHARED_PROVIDER_IDS } from "./providers/catalog.js";
import type {
  ProviderAdapter,
  ProviderContext,
  ProviderDescriptor,
  ProviderId,
} from "./providers/types.js";
import { executeWithFallback, type FallbackOutcome } from "./lib/provider-fallback.js";
import type { SearchCapability } from "./capabilities/search.js";
import type { ExecutionDependencies } from "./lib/execution.js";
import { visionOperationToCapability, type VisionOperation } from "./capabilities/vision.js";
import {
  handleInitWithHelp,
  createInquirerPrompts,
  createDefaultConfigStore,
  runNonInteractiveAgentRegistration,
  SUPPORTED_AGENT_TARGETS,
  type InitDependencies,
  type InitPrompts,
} from "./commands/init.js";
import { checkAgentRegistration, unregisterAgentTools } from "./lib/agent-registration/deploy.js";
import { AGENT_TOOLS } from "./lib/agent-registration/registry.js";
import pkg from "../package.json" with { type: "json" };
const { version: VERSION } = pkg;

const MAIN_HELP = `
scoutline v${VERSION} - Multimodal source investigation CLI

Usage: scoutline <command> [args] [options]

Commands:
  vision   Image and video analysis (Z.AI; MiniMax for interpret-image)
  search   Real-time web search (shared: all ${SHARED_PROVIDER_IDS.length} Providers; --topic
           honored by every Provider)
  read     Fetch and parse web pages (Provider Capability; Z.AI, Tavily,
           Exa, Firecrawl, Parallel, Jina, You.com, Linkup, and Spider.cloud supply it)  crawl    Crawl a website from a starting URL (Provider Capability;
           Tavily, Firecrawl, and Spider.cloud support it)
  map      Discover the URL structure of a website (Provider Capability;
           Tavily, Firecrawl, and Spider.cloud support it)
  research Deep research with citations (Provider Capability; Tavily,
           Exa, Parallel, Perplexity, Jina, and You.com support it)
  repo     GitHub repository exploration (Provider Capability; Z.AI supports it,
           MiniMax and Tavily return UNSUPPORTED_CAPABILITY)
  quota    Provider-aware plan usage (calls remaining, reset time; default
           reports every configured Provider)
  batch    Run a manifest of capability operations across Providers
           (distribution is the default; a per-op or global pin opts out of
           distribution; fallback defaults on; --no-fallback,
           SCOUTLINE_NO_FALLBACK=1, or config.fallbackEnabled=false disables it;
           see batch --help)
  tools    List available MCP tools (Z.AI)
  tool     Show a tool schema (Z.AI)
  call     Call a tool directly (Z.AI)
  doctor   Provider-aware environment + connectivity checks
  cache    Inspect or clear the local cache (stats / clear)
  usage    Report local call-usage history (usage.json ledger,
           credential-free)
  history  Saved --save artifacts + research journal (list / show /
           stats / note / recall / export; clear MUTATES,
           credential-free)
  fetch    Direct, binary-safe HTTP client (evidentiary GET + API,
           credential-free)
  archive  Internet Archive Wayback Machine (CDX index + snapshot
           replay, credential-free)
  watch    Keyless page monitoring (add / list / remove targets, run
           monitoring ticks, read the change feed — a persistent
           snapshot ring + change log, credential-free)
  science Search and retrieve scholarly works (search / get; bare
           DOI, PMID, arXiv ids; keyless scholarly suppliers:
           openalex, arxiv, crossref, pubmed, europepmc)
  code     Execute TypeScript tool chains (Code Mode, Z.AI)
  investigate Local investigation pipeline: plan sub-queries, fan out
           search, read top sources, extract passages into an
           EvidencePack (search+reader supplier union; the pack is data,
           text modes fall back to JSON)
  init     Interactive onboarding wizard (writes ~/.scoutline/config.json)
  config   Manage ~/.scoutline/config.json keys (get / set / unset,
           credential-free)

Provider selection (precedence: --provider, then SCOUTLINE_PROVIDER, then zai):
  --provider <${SHARED_PROVIDER_FLAG_IDS}>   Select the active Provider for shared capabilities (science suppliers pin only within "scoutline science ...")  SCOUTLINE_PROVIDER=<id>    Fallback when --provider is not passed

Shared capabilities accept --provider. The 'repo', 'read', 'crawl', 'map',
and 'research' commands participate in Provider selection: Z.AI
advertises and supplies repository-exploration and reader; Tavily
advertises and supplies reader plus crawl, map, and research; Exa
advertises and supplies search, reader, and research; Parallel AI
advertises search, research, and reader; Perplexity advertises search
and research; Jina AI advertises search, reader, and research (keyless
supported); You.com advertises search, reader, and research; Linkup advertises search, reader, and research; Spider.cloud
advertises search, reader, crawl, and map; Bocha AI advertises and
supplies search; SearchApi advertises and supplies search; Kagi
advertises and supplies search; MiniMax advertises and supplies none of
those Provider-only Capabilities.
Provider fallback is always-on by default (0.11.0+): selecting a
non-supplier emits a stderr notice and silently reroutes to the next
eligible configured Provider in registry order. Use --no-fallback (or
SCOUTLINE_NO_FALLBACK=1) to restore the previous strict
UNSUPPORTED_CAPABILITY behavior. Z.AI-only commands (tools, tool,
call, code) carry the flag but ignore it. Quota and doctor report
per-Provider; --provider picks the effective Provider for metadata.

Merged-search ranking: fan-out and --merge results rank by reciprocal
rank fusion (SCOUTLINE_FUSION=<rrf|occurrence>; default rrf; also the
config \`fusion\` key, env wins). \`occurrence\` restores the legacy
ordering byte-for-byte. See \`scoutline search --help\`.

Flag strictness: unknown command flags are silently ignored by default
(a typo like --fusio runs as if the flag were absent). Set
SCOUTLINE_STRICT_FLAGS=1 to reject unknown flags on every command with
a VALIDATION_ERROR naming the offender.

Global Options:
  --output-format <data|json|pretty|compact|markdown|refs|tty>  Output mode (default: data)
  -O <mode>                                                     Alias for --output-format
  --save [<path>]      Save the result as a clean report (content + requestId) after a successful shared-capability run (search/read/crawl/map/research/repo/vision). Master copy in the artifact store; <path> also receives an export copy. A valueless --save (trailing, or followed by another option, e.g. --save --save-format markdown) writes the master only. Refuses an existing export target without --save-force.
  --save-format <json|markdown>  Report format (default: json)
  --save-force         Overwrite an existing export target (rejects false and attached =0/=no/=off)
  --isolated           Run in process-isolated state: unique artifacts namespace and per-process caches; stateful commands refuse

Help:
  scoutline --help
  scoutline vision --help
  scoutline search --help
  scoutline read --help
  scoutline crawl --help
  scoutline map --help
  scoutline research --help
  scoutline repo --help
  scoutline batch --help
  scoutline tools --help
  scoutline call --help
  scoutline code --help
  scoutline cache --help
  scoutline usage --help
  scoutline history --help
  scoutline fetch --help
  scoutline archive --help
  scoutline watch --help
  scoutline science --help
  scoutline investigate --help
  scoutline init --help
`.trim();

function parseArgs(args: string[]): {
  flags: Record<string, string | boolean>;
  positional: string[];
} {
  const flags: Record<string, string | boolean> = {};
  const positional: string[] = [];

  let i = 0;
  while (i < args.length) {
    const arg = args[i];
    if (arg === undefined) break;

    if (arg.startsWith("--")) {
      const key = arg.slice(2);

      // TWO-SPELLING CONTRACT (#242): this branch maps `--no-X` to BOTH
      // `flags.X = false` AND `flags["no-X"] = true`. A feature that
      // must reject a flag therefore has to reject BOTH spellings — a
      // handler checking only `flags.X` silently accepts `--no-X`, and
      // one checking only `flags["no-X"]` misses the plain form. Use
      // `rejectFlagPair(flags, name, makeError)` (below) for every
      // flag-forbidden surface; the fusion rejection is the reference
      // retrofit. (A structural fix — making `--no-X` set a single
      // `flags.noX` key — would break every existing `--no-*`
      // consumer.)
      if (key.startsWith("no-")) {
        flags[key.slice(3)] = false;
        flags[key] = true;
        i++;
        continue;
      }

      const nextArg = args[i + 1];
      if (nextArg && !nextArg.startsWith("-")) {
        flags[key] = nextArg;
        i += 2;
      } else {
        flags[key] = true;
        i++;
      }
    } else if (arg.startsWith("-") && arg.length === 2) {
      const key = arg.slice(1);
      const nextArg = args[i + 1];
      if (nextArg && !nextArg.startsWith("-")) {
        flags[key] = nextArg;
        i += 2;
      } else {
        flags[key] = true;
        i++;
      }
    } else {
      positional.push(arg);
      i++;
    }
  }

  return { flags, positional };
}

/**
 * Guard for flag-forbidden features (#242): parseArgs maps `--no-X` to
 * BOTH `flags.X = false` AND `flags["no-X"] = true`, so a feature that
 * must reject a flag has to reject both spellings — checking one
 * silently accepts the other (the footgun the fusion lane hit when its
 * `--fusion` rejection had to know to test both). Throws the CALLER's
 * error (built lazily, so the no-reject path allocates nothing) when
 * either spelling of `--<name>` / `--no-<name>` is present.
 */
export function rejectFlagPair(
  flags: Record<string, string | boolean>,
  name: string,
  makeError: () => Error,
): void {
  if (flags[name] !== undefined || flags[`no-${name}`] !== undefined) {
    throw makeError();
  }
}

// #263: re-exported for the parser-level tests.
export { normalizeEqualsFormFlags };

/**
 * Collect every occurrence of a long `--<name>` flag in argv order,
 * mirroring parseArgs' value-consumption rule (the next argument is the
 * value iff it exists, is non-empty, and does not start with "-").
 * Valueless occurrences are returned as `true`. parseArgs keeps only the
 * LAST occurrence of a repeated flag; callers whose flag is repeatable
 * (e.g. the brief's `--focus`) scan argv with this helper instead.
 */
function collectLongFlagValues(args: string[], name: string): (string | true)[] {
  const values: (string | true)[] = [];
  const flag = `--${name}`;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] !== flag) continue;
    const nextArg = args[i + 1];
    if (nextArg && !nextArg.startsWith("-")) {
      values.push(nextArg);
      i += 1;
    } else {
      values.push(true);
    }
  }
  return values;
}

// Validate original occurrences: parseArgs retains only the last one.
function parseCommandTimeout(args: string[], maxSeconds: number): number | undefined {
  const values = collectLongFlagValues(args, "timeout");
  for (const raw of values) {
    if (typeof raw !== "string" || !/^\d+$/.test(raw) ||
        !Number.isSafeInteger(Number(raw)) || Number(raw) < 1 || Number(raw) > maxSeconds) {
      throw new ValidationError(
        "Invalid --timeout value.",
        `Pass a positive whole number of seconds, at most ${maxSeconds}.`,
      );
    }
  }
  return values.length ? Number(values[values.length - 1]) : undefined;
}

function parseInitRegisterTargets(args: readonly string[]): string[] | undefined {
  const hasRegister = args.some((arg) => arg === "--register" || arg.startsWith("--register="));
  if (!hasRegister) return undefined;

  if (args.includes("--unregister")) {
    throw new ValidationError(
      "--register and --unregister cannot be used together",
      "Pass --register <agents> to register specific agents, or --unregister to remove agent registration.",
    );
  }

  const supportedHint = `Supported agents: ${SUPPORTED_AGENT_TARGETS.join(", ")}.`;
  const rawValues: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === "--register") {
      const next = args[i + 1];
      if (next === undefined || next === "" || next.startsWith("-")) {
        throw new ValidationError(
          "--register requires one or more agent names",
          `Pass a comma-separated list of supported agents. ${supportedHint}`,
        );
      }
      rawValues.push(next);
      i += 1;
    } else if (arg.startsWith("--register=")) {
      const val = arg.slice("--register=".length);
      if (val === "" || val.startsWith("-")) {
        throw new ValidationError(
          "--register requires one or more agent names",
          `Pass a comma-separated list of supported agents. ${supportedHint}`,
        );
      }
      rawValues.push(val);
    } else {
      throw new ValidationError(
        `Unexpected argument "${arg}" with --register`,
        "Pass multiple agents as a comma-separated list (e.g. --register claude,codex) or repeat --register.",
      );
    }
  }

  const targets: string[] = [];
  const seen = new Set<string>();
  for (const raw of rawValues) {
    for (const part of raw.split(",")) {
      const id = part.trim();
      if (id === "") {
        throw new ValidationError(
          "Invalid empty agent name in --register",
          `Pass a comma-separated list of supported agents. ${supportedHint}`,
        );
      }
      const row = AGENT_TOOLS.find((t) => t.id === id);
      if (!row) {
        throw new ValidationError(`Unknown agent "${id}"`, supportedHint);
      }
      if (!SUPPORTED_AGENT_TARGETS.includes(id)) {
        throw new ValidationError(
          `Agent "${id}" is detect-only and cannot be registered automatically`,
          supportedHint,
        );
      }
      if (!seen.has(id)) {
        seen.add(id);
        targets.push(id);
      }
    }
  }
  return targets;
}

// ---------------------------------------------------------------------------
// Strict flag mode (#241). Outside `batch` (and `vision batch` /
// `history clear`, which carry their own gates) unknown CLI flags are
// silently ignored — `search "q" --fusio rrf` runs as if the flag were
// absent and parseArgs swallows the value into flag state. Global
// strictness would break users passing redundant flags, so rejection is
// OPT-IN: SCOUTLINE_STRICT_FLAGS set to any non-empty value (the
// SCOUTLINE_NO_FALLBACK idiom) makes the dispatcher reject every flag
// token the command's allowlist does not name, with the batch-style
// error naming the offender.
//
// Semantics of the scan (deliberate rulings):
//   - Exact spellings: `--no-journal` is accepted only as the literal
//     `no-journal` row; it does NOT license a bare `--journal`. The
//     parseArgs `--no-X` double-map never participates — the scan reads
//     raw argv tokens, not parsed flag state.
//   - Short flags are checked too (`-h` everywhere; fetch's `-A/-X/-H`).
//     A multi-dash-letter token like `-ab` (which parseArgs would treat
//     as positional) rejects under strict mode — strict means strict.
//   - Global flags (`--provider`, `--output-format`, `--save*`, ...) are
//     stripped by extractGlobalOptions BEFORE this gate, so they are not
//     listed; a few commands (cache/usage) keep `provider` rows anyway
//     for direct in-process callers whose argv was never extracted.
//   - Flags a command's handler REJECTS with a specific error (e.g.
//     search's `--fusion`, map's `--max-chars`) are absent from the set
//     on purpose: under strict mode the generic rejection fires first;
//     under the lenient default the handler's specific error still does.
//   - `archive` is checked against the subcommand it selects (#410). The
//     parser finds that subcommand behind leading options, and a flag only
//     another subcommand reads is unknown to it.
//   - When you add a flag to a command, add its spelling here — a miss
//     only bites strict-mode users, but it bites them loudly.
// ---------------------------------------------------------------------------

/**
 * The flags each `archive` subcommand reads (#410). The strict gate checks
 * an archive flag against the subcommand the parser selects, which it finds
 * behind leading options too: `archive get <url> --limit 5` and
 * `archive cdx <url> --at 2020` reject instead of running with the flag
 * dropped. `--raw` is a global option that never reaches the gate; `get`
 * lists it because the help documents it there. A Map because the
 * subcommand is user input: an object lookup would find `constructor`.
 */
const ARCHIVE_STRICT_FLAGS = new Map<string, ReadonlySet<string>>([
  ["cdx", new Set(["help", "h", "from", "to", "status", "limit", "timeout"])],
  ["get", new Set(["help", "h", "at", "raw", "timeout"])],
  ["diff", new Set(["help", "h", "since", "timeout"])],
]);

/**
 * Per-command accepted flag spellings for SCOUTLINE_STRICT_FLAGS mode
 * (#241). Keys are post-dash spellings (`no-journal`, not
 * `--no-journal`); sets are the UNION across a command's subcommands.
 * Exported for the strict-mode tests and the DISPATCHED_COMMANDS
 * coverage pin.
 */
export const STRICT_FLAG_ALLOWLIST: Readonly<Record<string, ReadonlySet<string>>> = {
  vision: new Set([
    "help",
    "h",
    "context",
    "focus",
    "language",
    "output",
    "type",
    // `vision batch` wrapper (the VISION_BATCH_FLAGS surface)
    "out",
    "prompt",
    "concurrency",
    "dry-run",
  ]),
  search: new Set([
    "help",
    "h",
    "count",
    "domain",
    "fields",
    "recency",
    "topic",
    "type",
    "location",
    "content-size",
    "merge",
    "max-summary",
    "no-cache",
    "max-chars",
    "context",
    "context-stdin",
    "no-journal",
  ]),
  read: new Set([
    "help",
    "h",
    "extract",
    "format",
    "full-envelope",
    "keep-img-data-url",
    "no-cache",
    "no-gfm",
    "no-images",
    "timeout",
    "with-images-summary",
    "with-links",
    "max-chars",
    "no-journal",
  ]),
  crawl: new Set([
    "help",
    "h",
    "breadth",
    "content-size",
    "depth",
    "exclude-paths",
    "format",
    "instructions",
    "limit",
    "no-cache",
    "select-paths",
    "timeout",
    "max-chars",
  ]),
  map: new Set([
    "help",
    "h",
    "breadth",
    "depth",
    "exclude-paths",
    "instructions",
    "limit",
    "no-cache",
    "select-paths",
  ]),
  research: new Set([
    "help",
    "h",
    "citation-format",
    "context",
    "context-mode",
    "context-stdin",
    "domain",
    "model",
    "no-cache",
    "output-length",
    "timeout",
    "max-chars",
    "no-journal",
  ]),
  repo: new Set([
    "help",
    "h",
    "depth",
    "focus",
    "lang",
    "language",
    "max-chars",
    "no-cache",
    "no-focus",
    "path",
  ]),
  batch: new Set(["help", "h", "concurrency", "fail-fast", "dry-run"]),
  tools: new Set(["help", "h", "filter", "full", "ts", "typescript", "vision", "no-vision"]),
  tool: new Set(["help", "h", "vision", "no-vision"]),
  call: new Set(["help", "h", "dry-run", "file", "json", "stdin", "vision", "no-vision"]),
  doctor: new Set(["help", "h", "available", "health", "no-tools"]),
  quota: new Set(["help", "h", "all-providers"]),
  code: new Set(["help", "h", "logs", "timeout"]),
  cache: new Set(["help", "h", "capability", "older-than", "provider"]),
  usage: new Set(["help", "h", "days", "provider"]),
  history: new Set([
    "help",
    "h",
    "all",
    "as-of",
    "capability",
    "command",
    "kind",
    "limit",
    "repeats",
    "since",
    "tags",
    // `history note` consumes --url/--title pairs through its own
    // raw-argv scan (repeatable rows, not parseArgs flag state) — the
    // final-review false-reject probe.
    "url",
    "title",
  ]),
  init: new Set(["help", "h", "unregister", "register"]),
  config: new Set(["help", "h"]),
  fetch: new Set([
    "help",
    "h",
    "md5",
    "sha256",
    "raw",
    "out",
    "ua",
    "user-agent",
    "A",
    "method",
    "X",
    "data",
    "header",
    "H",
    "pdf",
    "pdf-repair",
    "timeout",
  ]),
  // The union of the three subcommands' sets, for an invocation that
  // selects none: the handler then prints help or names the subcommand.
  archive: new Set([...ARCHIVE_STRICT_FLAGS.values()].flatMap((flags) => [...flags])),
  watch: new Set(["help", "h", "all", "format", "keep", "name", "purge", "timeout"]),
  science: new Set([
    "help",
    "h",
    "author",
    "year",
    "venue",
    "type",
    "provider",
    "no-cache",
    "max-chars",
    "no-journal",
  ]),
  // investigate-pipeline T6: the documented control surface only
  // (PRD AC-1). The rejected trio (depth/arms/budget-tokens) and
  // --context-stdin are deliberately ABSENT — under strict flags they
  // reject here, and the lenient default rejects them inside
  // handleInvestigate (the rejection IS the feature).
  investigate: new Set([
    "help",
    "h",
    "provider",
    "context",
    "sources",
    "max-chars",
    "no-cache",
    "no-journal",
    "synthesize",
    // investigate-verify lane (DESIGN D5): claim-corroboration mode
    // flag. Pair-rejected with --context below (verify owns planning).
    "verify",
    // requirements mode (unified-investigation public-command-
    // integration): file/stdin/inline requirements document. Mutually
    // exclusive; plain-mode-only controls reject inside the handler.
    "requirements",
    "requirements-json",
    "caller-request",
    "caller-request-json",
    // v3 consumer public integration (EXPERIMENTAL): one bounded JSON
    // file/stdin workflow document; mutually exclusive with every other
    // investigate mode, enforced inside handleInvestigate before any
    // runtime construction.
    "workflow",
  ]),
};

/**
 * The strict-flag gate (#241): scan a command's argv (the tokens AFTER
 * the command name — global options were already extracted) and return
 * the first flag token the command's allowlist does not name, or
 * `undefined` when every token is accepted. Pure; throws never; the
 * caller owns the error envelope. Commands without an allowlist row
 * (unknown commands — the dispatcher's own `Unknown command` path) scan
 * nothing.
 */
export function findUnknownStrictFlag(
  command: string,
  args: readonly string[],
): string | undefined {
  // An archive flag belongs to one subcommand (#410); the parser finds the
  // subcommand the way dispatch does. With none selected, or an unknown
  // one, the union row applies.
  const route = command === "archive" ? parseArchiveTokens(args).subcommand : undefined;
  // `command` is user input, so the row must be an own property: a plain
  // read finds `constructor` and `toString` on the prototype chain (#431).
  const allowed =
    (route === undefined ? undefined : ARCHIVE_STRICT_FLAGS.get(route)) ??
    (Object.hasOwn(STRICT_FLAG_ALLOWLIST, command) ? STRICT_FLAG_ALLOWLIST[command] : undefined);
  if (allowed === undefined) return undefined;
  for (const arg of args) {
    if (typeof arg !== "string" || !arg.startsWith("-") || arg.length < 2) continue;
    const key = arg.startsWith("--") ? arg.slice(2) : arg.slice(1);
    if (key.length === 0) continue; // a bare `--` token: never a flag name
    if (!allowed.has(key)) return arg;
  }
  return undefined;
}

/**
 * One early resolution pass over the known env doors (#244), so a bad
 * value fails identically on EVERY command — previously
 * SCOUTLINE_FUSION=bogus failed `quota` (the credentialed path
 * resolves the door unconditionally) but silently succeeded on
 * early-return commands (`config get` never read it).
 *
 *   - SCOUTLINE_FUSION — strict enum via {@link resolveFusionMode}
 *     (config passed as undefined: this pass validates the ENV door
 *     only; the file value arrives at the later resolution already
 *     leniently parsed). Empty string is unset.
 *   - SCOUTLINE_PROVIDER — a single shared Provider id via
 *     {@link parseProviderId}, the exact validation the shared-capability
 *     paths already run — except on `science`, whose env-door grammar
 *     is the science supplier ids + "all" and is validated inside
 *     handleScience against the D5 arm order. The `--provider` FLAG is
 *     out of scope: it is extracted globally and still surfaces its
 *     per-command errors where it is consumed.
 *   - SCOUTLINE_NO_FALLBACK — boolean kill-switch: any non-empty value
 *     disables fallback, so there is nothing to validate (listed here
 *     because the door set is the contract, not just the checks).
 *
 * Pure; throws ValidationError on a bad door. `main` runs this
 * pre-dispatch for every command (help/version bare short-circuits have
 * already returned) and owns the error envelope.
 */
export function validateEnvDoors(
  env: NodeJS.ProcessEnv,
  command: string,
  explicitProvider?: string,
): void {
  resolveFusionMode(env, undefined);
  // PR #253 round 1: a present --provider flag (any value — id, comma
  // list, or "all") wins the precedence chain, so SCOUTLINE_PROVIDER is
  // a dead value on a pinned run and must not fail it. The flag's own
  // value is validated downstream, where the consuming command reads it.
  if (
    command !== "science" &&
    explicitProvider === undefined &&
    env.SCOUTLINE_PROVIDER !== undefined
  ) {
    parseProviderId(env.SCOUTLINE_PROVIDER);
  }
}

// ---------------------------------------------------------------------------
// Save-artifacts flag surface (batch ticket T3). `--save [<path>]`,
// `--save-format <json|markdown>`, and `--save-force` are global options:
// extracted for every command, removed from the rest stream, and consumed
// only by the save-capable families (search / read / crawl / map /
// research / repo / vision). Non-capable commands accept and silently drop
// them — the same posture as `--no-fallback`. T3 wires extraction plus the
// pre-dispatch guards; the actual artifact writes are ticket T4's.
// ---------------------------------------------------------------------------

/** Artifact serialization formats (spec ruling: json | markdown, default json). */
const SAVE_FORMATS = ["json", "markdown"] as const;
type SaveFormat = (typeof SAVE_FORMATS)[number];

function isSaveFormat(value: string): value is SaveFormat {
  return (SAVE_FORMATS as readonly string[]).includes(value);
}

/**
 * A parsed `--save` request. `exportPath === undefined` is the
 * valueless-trailing-`--save` form: a master-only save with no export copy
 * (DESIGN D1). The flags only configure a save when `--save` itself is
 * present; `--save-format` / `--save-force` alone are validated and dropped.
 */
export interface SaveRequest {
  exportPath?: string;
  format: SaveFormat;
  force: boolean;
}

/**
 * Commands whose successful results can be saved as artifacts (spec
 * coverage ruling). Every other command ignores the `--save*` flags.
 */
const SAVE_CAPABLE_COMMANDS: ReadonlySet<string> = new Set([
  "search",
  "science",
  "read",
  "crawl",
  "map",
  "research",
  "repo",
  "vision",
  "investigate",
]);

/**
 * ADR-0007 D5 — every command the dispatcher routes (below): the
 * exhaustive 22-command surface. Exported so the rejection-matrix test
 * derives its enumeration from the dispatcher's own partition instead
 * of a hand-maintained list that drifts when a command is added — a
 * future command without a ladder or a rejection row fails the
 * enumeration pin by omission. (tests/help-surface.test.js pins the
 * reverse direction: every entry carries a MAIN_HELP Commands row.)
 */
export const DISPATCHED_COMMANDS: ReadonlySet<string> = new Set([
  "vision",
  "search",
  "read",
  "crawl",
  "map",
  "research",
  "repo",
  "batch",
  "tools",
  "tool",
  "call",
  "doctor",
  "quota",
  "code",
  "cache",
  "usage",
  "history",
  "init",
  "config",
  "fetch",
  "archive",
  "watch",
  "science",
  "investigate",
]);

/**
 * ADR-0007 D5 — commands WITHOUT an Output Budget ladder. They reject
 * `--max-chars` at parse time with UNSUPPORTED_OPTION: nothing outside
 * the ladder surfaces (search/read/crawl/research + repo
 * search/read/brief; repo tree rejects on its own) may accept-and-drop
 * the flag. Exported for the structural enumeration pin.
 */
export const REJECT_MAX_CHARS_COMMANDS: ReadonlySet<string> = new Set([
  "vision",
  "map",
  "batch",
  "tools",
  "tool",
  "call",
  "doctor",
  "quota",
  "code",
  "cache",
  "usage",
  "history",
  "init",
  "config",
  "fetch",
  "archive",
  "watch",
]);

/**
 * History-journal merge T2a — the `--no-journal` per-call escape ships
 * on exactly the journalable capabilities (search/read/research; ADR
 * -0008's `--no-fallback` idiom). Every OTHER command rejects it at
 * parse time with UNSUPPORTED_OPTION — the `--max-chars`
 * command-local pattern, NOT `--save`'s global accept-and-drop: a
 * privacy off-switch accepted-and-dropped somewhere would be a silent
 * no-op. `read`/`research` ACCEPT the flag in T2a; their journaling
 * itself arrives in T3 — the SURFACE ships with the switch.
 */
export const ACCEPT_NO_JOURNAL_COMMANDS: ReadonlySet<string> = new Set([
  "search",
  "read",
  "research",
  // Science verticals (T7): the science noun journals (skeleton entries,
  // PRD AC-5c), so its --no-journal per-call escape must exist too.
  "science",
  // investigate-pipeline T6 (PRD AC-10): the run journals its
  // UNDERLYING search/read ops exactly as running them standalone
  // would (umbrella capability "search" — see the journalWiring map),
  // so its --no-journal per-call escape exists on the same seam.
  "investigate",
]);

/**
 * Review N10 (fix-round F-6) — the dispatch surface, extracted from
 * this file's own source at import time. The credentialed switch labels
 * the credential-free if-chain arms: every case label has a
 * `commandRecognized = true` follower (the catch arm at the bottom is
 * excluded by name), and the seven if-chain arms are
 * `if (command === "<cmd>") {` sites inside main() (the repo
 * subcommand arms are `else if` chains in handleRepo and are NOT
 * dispatcher-level). If this ever disagrees with DISPATCHED_COMMANDS,
 * the rejection-matrix test fails: a command added to dispatch without
 * the set (or vice versa) cannot go unnoticed.
 */
const SOURCE_TEXT = readFileSync(new URL(import.meta.url), "utf8");
// Line-start regex: never matches this extractor's own literals (they sit
// mid-line), and the compiled one-line signature still matches.
const MAIN_MATCH = SOURCE_TEXT.match(/^export async function main\(/m);
const DISPATCH_SURFACE_SOURCE = MAIN_MATCH === null ? "" : SOURCE_TEXT.slice(MAIN_MATCH.index);
export const SWITCH_CASES = new Set(
  [...DISPATCH_SURFACE_SOURCE.matchAll(/case "([a-z-]+)":\s*\n\s*commandRecognized = true;/g)].map(
    (m) => m[1],
  ),
);
export const IF_ARMS = new Set(
  [...DISPATCH_SURFACE_SOURCE.matchAll(/^\s*if \(command === "([a-z-]+)"\) \{$/gm)].map(
    (m) => m[1],
  ),
);

function extractGlobalOptions(
  args: string[],
  separatedFormatOptions: ReadonlySet<number>,
  attachedSaveForceOptions: ReadonlySet<number>,
): {
  outputFormat?: string;
  forcePretty?: boolean;
  forceRaw?: boolean;
  provider?: string;
  noFallback?: boolean;
  isolated?: boolean;
  save?: SaveRequest;
  rest: string[];
} {
  const rest: string[] = [];
  let outputFormat: string | undefined;
  let forcePretty = false;
  let forceRaw = false;
  let provider: string | undefined;
  let noFallback = false;
  let isolated = false;
  let savePath: string | undefined;
  let saveSeen = false;
  let saveFormat: SaveFormat = "json";
  let saveForce = false;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === undefined) continue;
    if (arg === "--output-format" || arg === "-O") {
      const value = args[i + 1];
      if (value === undefined || (separatedFormatOptions.has(i) && value.startsWith("-"))) {
        throw new ValidationError(
          `${arg} requires a value.`,
          `Use one of: ${OUTPUT_MODES.join(", ")}`,
        );
      }
      outputFormat = value;
      i += 1;
      continue;
    }
    if (arg === "--pretty-output") {
      forcePretty = true;
      continue;
    }
    if (arg === "--raw") {
      forceRaw = true;
      continue;
    }
    if (arg === "--provider") {
      // Global option: accepted before OR after the command token. It is
      // removed from the rest stream so command-local positional parsing
      // never observes it. Only shared Search resolves/validates it; the
      // Z.AI-only command families carry it but never consult it.
      // A valueless `--provider` — trailing, or followed by another
      // option token — is a VALIDATION_ERROR, not a silent no-op
      // (review fixup, round 2). Consuming a dash-prefixed follower as
      // the value made `cache prune --provider --older-than 60s` run a
      // prune scoped to provider "--older-than" while the selector-free
      // tool scan still deleted expired tool entries. Provider ids never
      // start with "-", so a dash-prefixed follower is a missing value;
      // this mirrors `parseArgs`' refusal to bind dash-prefixed values.
      const value = args[i + 1];
      if (value === undefined || value.startsWith("-")) {
        throw new ValidationError(
          "--provider requires a value.",
          "Pass a Provider id after --provider, e.g. --provider zai.",
        );
      }
      provider = value;
      i += 1;
      continue;
    }
    if (arg === "--no-fallback") {
      // Provider-fallback kill-switch. Accepted before OR after the
      // command token and removed from the rest stream so command-local
      // parsing never observes it. Resolution against
      // `SCOUTLINE_NO_FALLBACK` lives in `main` so a test that drives
      // `extractGlobalOptions` directly can assert the flag shape in
      // isolation.
      noFallback = true;
      continue;
    }
    if (arg === "--save") {
      // save-artifacts T3. Optional-value global flag with parseArgs'
      // binding rule: the next token is the export path iff it exists,
      // is non-empty, and does not start with "-". Anything else (trailing
      // end-of-argv, an empty string, another option token) leaves `--save`
      // valueless = the MASTER-ONLY save, and the token stays in the rest
      // stream for its own parser (review fixup: `--save --save-format
      // markdown` is the README-documented master-only markdown form and
      // must run the provider, not exit VALIDATION_ERROR; the same rule
      // makes `--save --limit 5` a master-only save with the limit still
      // applied — the binding rule never binds a dash-prefixed token as a
      // path, because paths never start with "-").
      const value = args[i + 1];
      saveSeen = true;
      if (value === undefined) continue;
      if (value.startsWith("-")) continue; // another option: stays in the rest stream
      // A non-dash follower is consumed either way; an empty string cannot
      // be an export path (and an empty argv token must not leak into the
      // command's positionals and change the request), so it consumes as
      // the valueless master-only form (review fixup).
      if (value.length > 0) savePath = value;
      i += 1;
      continue;
    }
    if (arg === "--save-format") {
      // save-artifacts T3. Required-value flag; validated at the global
      // surface (before the command is even known) so a malformed value
      // fails identically on capable and drop-the-flags commands.
      const value = args[i + 1];
      if (value === undefined || value.length === 0 || value.startsWith("-")) {
        throw new ValidationError(
          "--save-format requires a value.",
          `Use one of: ${SAVE_FORMATS.join(", ")}`,
        );
      }
      if (!isSaveFormat(value)) {
        throw new ValidationError(
          `Invalid save format: ${value}`,
          `Use one of: ${SAVE_FORMATS.join(", ")}`,
        );
      }
      saveFormat = value;
      i += 1;
      continue;
    }
    if (arg === "--save-force") {
      // A literal false is not consent to overwrite. Equals normalization
      // makes both --save-force=false and --save-force false reach here.
      const value = args[i + 1] ?? "";
      if (/^false$/i.test(value) || (attachedSaveForceOptions.has(i) && /^(?:0|no|off)$/i.test(value))) {
        throw new ValidationError(
          "--save-force does not accept false or an attached 0, no, or off value.",
          "Omit --save-force to preserve an existing export, or use the bare switch to overwrite it.",
        );
      }
      // save-artifacts T3. Boolean switch: bypasses the pre-dispatch
      // exists guard for the export target (the write itself is T4's).
      saveForce = true;
      continue;
    }
    if (arg === "--isolated") {
      isolated = true;
      continue;
    }
    rest.push(arg);
  }

  return {
    outputFormat,
    forcePretty,
    forceRaw,
    provider,
    noFallback,
    isolated,
    save: saveSeen ? { exportPath: savePath, format: saveFormat, force: saveForce } : undefined,
    rest,
  };
}

/**
 * T3 pre-dispatch export guard (DESIGN D6 step 2): cheap, read-only
 * filesystem checks that run in `main` before any provider/network work so
 * the common save failures cost nothing.
 *
 *   - Export target exists and `--save-force` is absent -> FileError
 *     ("artifact exists", the D8-greppable wording; the help names
 *     --save-force).
 *   - Export parent missing, not a directory, or not writable -> FileError
 *     (T3 does not mkdir -p; the parent must already accept writes).
 *
 * A master-only save (`--save` with no path) skips the guard entirely:
 * there is no export target to conflict with, and no filesystem access.
 * The pre-check race (target created between this check and T4's write)
 * is closed at write time by T4's exists-recheck, not here.
 */
async function assertExportTargetAcceptable(request: SaveRequest): Promise<void> {
  const exportPath = request.exportPath;
  if (exportPath === undefined) return;
  let targetExists = false;
  try {
    // lstat, not stat: a dangling symlink at the target is an existing
    // entry and must be refused without --save-force (review fixup) —
    // stat would miss it (ENOENT through the dangling link).
    await fs.lstat(exportPath);
    targetExists = true;
  } catch {
    targetExists = false;
  }
  if (targetExists && !request.force) {
    throw new FileError(
      `artifact exists: ${exportPath}`,
      "Pass --save-force to overwrite the existing export target.",
    );
  }
  const parent = path.dirname(exportPath);
  let parentStat: Awaited<ReturnType<typeof fs.stat>> | undefined;
  try {
    parentStat = await fs.stat(parent);
  } catch {
    parentStat = undefined;
  }
  if (parentStat === undefined || !parentStat.isDirectory()) {
    throw new FileError(
      `export parent directory does not exist: ${parent}`,
      "Create the parent directory first or choose an export path inside an existing directory.",
    );
  }
  try {
    await fs.access(parent, fs.constants.W_OK);
  } catch {
    throw new FileError(
      `export parent directory is not writable: ${parent}`,
      "Choose an export path in a writable directory or fix the directory's permissions.",
    );
  }
}

/**
 * The single shared output-mode resolver for every path in `main`:
 * normal pre-dispatch resolution AND the extraction-failure boundary
 * (via `bestEffortOutputMode`). Precedence: explicit `--output-format`
 * > `--pretty-output` > `--raw` > env override > TTY detection >
 * deterministic `data` fallback.
 *
 * `options.lenient` swaps the strict invalid-explicit `ValidationError`
 * for a fall-through so the resolver is total on the error boundary,
 * where a throw would escape the very catch that formats it. A
 * well-formed argv always surfaces the invalid mode through the strict
 * path (review fixup, round 3).
 */
function resolveOutputMode(
  explicit: string | undefined,
  forcePretty: boolean,
  forceRaw: boolean,
  adapter: CommandInvocationAdapter,
  options: { lenient?: boolean } = {},
): OutputMode {
  if (explicit !== undefined) {
    if (isOutputMode(explicit)) {
      return explicit;
    }
    if (!options.lenient) {
      throw new ValidationError(
        `Invalid output format: ${explicit}`,
        `Use one of: ${OUTPUT_MODES.join(", ")}`,
      );
    }
    // Lenient: treat the invalid explicit mode as absent and fall
    // through the shared chain below.
  }
  if (forcePretty) return "tty";
  if (forceRaw) return "data";
  const envMode = adapter.environmentOutputMode;
  if (typeof envMode === "string" && isOutputMode(envMode)) {
    return envMode;
  }
  if (adapter.stdoutIsTTY) return "tty";
  return "data";
}

/**
 * Resolve the output mode for errors that escape `extractGlobalOptions`
 * itself (a valueless or option-shadowed `--provider`). The partially
 * parsed result never escapes the throw, so the requested mode is
 * re-derived from the raw argv. This helper owns ONLY the argv
 * re-extraction — its historical scan consumes the follower of
 * `--output-format`/`-O` even if it resembles an option — and
 * delegates every precedence and fallback decision to the one shared
 * `resolveOutputMode` through its non-throwing `lenient` path, so
 * normal and extraction-error resolution cannot diverge (review
 * fixup, round 3). Round 2 context: the extraction catch previously
 * hardcoded `data`, so `--output-format pretty ... --provider`
 * reported the extraction failure in compact JSON despite the
 * requested mode.
 */
function bestEffortOutputMode(
  args: readonly string[],
  adapter: CommandInvocationAdapter,
): OutputMode {
  let outputFormat: string | undefined;
  let forcePretty = false;
  let forceRaw = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === undefined) continue;
    if (arg === "--output-format" || arg === "-O") {
      const value = args[i + 1];
      if (value !== undefined) {
        outputFormat = value;
        i += 1;
      }
      continue;
    }
    if (arg === "--pretty-output") {
      forcePretty = true;
      continue;
    }
    if (arg === "--raw") {
      forceRaw = true;
      continue;
    }
  }
  return resolveOutputMode(outputFormat, forcePretty, forceRaw, adapter, {
    lenient: true,
  });
}

/**
 * Dependencies threaded from `main` into every command handler.
 *
 * `now` flows onward to `invokeCommand` (DESIGN §2) as its optional fourth
 * argument so success envelopes carry deterministic timestamps under test.
 * `env` is the injectable environment seam: it is plumbed to the handler
 * boundary here so Phase 2 can route it into `CommandContext` /
 * `ProviderContext` without reshaping the dispatch layer again. Commands
 * still read `process.env` directly today; that migration is Phase 2 and
 * intentionally out of scope for this plumbing fix.
 *
 * `provider` is the parsed global `--provider` flag. Shared Search, the
 * P6-07 Repository commands, and the Reader Migration 04 `read` command
 * resolve/validate it; `cache prune` reads it as a PRUNE SELECTOR
 * (`--provider` is stripped from the rest stream before `handleCache`
 * sees it, so the dispatcher falls back to this field); the remaining
 * Z.AI-only command families (tools, tool, call, code) carry it but
 * never consult it. `providerDescriptors`
 * is the injectable registry (tests pass doubles; production uses the
 * static built-in list).
 *
 * `fallbackEnabled` is the resolved provider-fallback kill-switch
 * (Provider Fallback Tech Plan §"Kill-switch plumbing"). It is the
 * boolean AND of "flag absent" and "`SCOUTLINE_NO_FALLBACK` absent" —
 * either disables the cross-Provider candidate loop. The dispatch
 * layer plumbs the value through but no handler in this ticket
 * consumes it; the per-handler wiring lands in later tickets.
 *
 * Search execution dependencies (`searchCache`, `searchSleep`,
 * `searchRandom`) default to the on-disk cache and real sleep/random in
 * production; tests inject in-memory doubles.
 *
 * `repositoryCache`, `repositorySleep`, and `repositoryRandom` are the
 * analogous seams for the P6-07 Repository commands. They default to
 * the same production values as Search (single on-disk cache, real
 * sleep, Math.random) but stay as separate optional MainDependencies
 * so repository tests can inject isolated in-memory doubles without
 * touching Search state. They are not a rename of the Search seams.
 *
 * `readerCache`, `readerSleep`, and `readerRandom` are the analogous
 * seams for the Reader Migration 04 `read` command. Same defaults as
 * Search and Repository; separate optional MainDependencies so reader
 * tests can inject isolated in-memory doubles. Not a rename of either
 * prior seam.
 *
 * `pruneCaches` is the cache-prune dispatcher seam (Cache Prune
 * Ticket 5). Production wires the on-disk `pruneCaches` from
 * `src/lib/cache.js`; tests inject a double so the dispatcher can be
 * exercised in-process without real I/O. Defaults to the production
 * function when omitted.
 */
export interface HandlerDependencies {
  readonly invocation: CommandInvocationAdapter;
  /**
   * T7: synthesis transport for `investigate --synthesize`. Production
   * wires it from `MainDependencies.synthesize`; undefined → the
   * handler seam builds the Z.AI chat-completions default.
   */
  readonly synthesize?: SynthesizeBrief;
  /**
   * Requirements mode (unified-investigation): injectable runtime
   * factory for `investigate --requirements/--requirements-json`.
   * Tests inject fake transports + fake judge/extractor collaborators;
   * production leaves it undefined and the requirements handler composes
   * the real acquisition bridge + selected native Jev judge.
   */
  readonly requirementsRuntime?: RequirementsRuntimeFactory;
  /**
   * Requirements-lane selection parity (cold-review finding 6): a
   * fail-open quota-snapshot reader (the same quotaStore.read() main
   * performs in production) exposed ONLY to the requirements branch so
   * it resolves through the established resolver with production
   * inputs. No other command reads it.
   */
  readonly readRequirementsQuotaSnapshot?: () => unknown;
  /**
   * Overrides the requirements lane's OS-interrupt registrar (tests
   * drive the owned signal directly); default is process SIGINT.
   */
  readonly requirementsUserInterrupt?: (onInterrupt: () => void) => () => void;
  /**
   * Requirements-lane refresh disposition (cold-review finding 4):
   * a REQUEST-LOCAL one-shot cell main() creates per invocation and
   * consults after dispatch. handleInvestigate's requirements branch
   * marks it on any requirements-lane error, suppressing
   * THIS invocation's quota due-refresh (the only incidental network
   * the dispatcher adds). Module-free by construction: an overlapping
   * main() entry owns a different cell.
   */
  readonly requirementsRefreshSuppressed?: { value: boolean };
  /**
   * The OWNED judge-settings snapshot taken from the loaded config
   * (route, per-route model/consent/key). It is a frozen clone: the
   * runtime never borrows the loaded config's mutable object, and a
   * later mutation of the source cannot change the selected route,
   * model or key. Present only on the loaded-config path — the early
   * credential-free command paths carry no judge settings at all.
   */
  readonly judgeSettings?: JudgeSettings;
  readonly env: NodeJS.ProcessEnv;
  readonly secrets: string[];
  readonly now?: () => number;
  readonly provider?: string;
  readonly providerDescriptors: readonly ProviderDescriptor[];
  readonly fallbackEnabled: boolean;
  /**
   * Validated per-capability routing preference (routing-table plan).
   * Absent → handlers pass `routing: undefined` and selection is
   * byte-identical to pre-routing behavior.
   */
  readonly routing?: Readonly<Record<string, readonly ProviderId[]>>;
  /**
   * Whether multi-provider search fan-out is enabled (search-fanout
   * plan, Ticket 3). Production derives this from the loaded config
   * (`config.fanout === true`; the typed registry row + `config set`
   * surface arrive in Ticket 4); tests inject it directly so
   * activation-tier assertions stay hermetic. Absent/false → the
   * search handler's fan-out path never engages (byte-identical
   * pre-fan-out behavior).
   */
  readonly configFanout?: boolean;
  /**
   * Effective merged-search ranking algorithm (fusion seed-24).
   * Production derives this once per invocation via `resolveFusionMode`
   * (SCOUTLINE_FUSION env > config `fusion` > default "rrf"); tests
   * inject it directly so precedence/consumption assertions stay
   * hermetic. Absent → the "rrf" default applies (byte-identical
   * pre-fusion ranking).
   */
  readonly fusionMode?: FusionMode;
  /**
   * save-artifacts T4: present only when this run will actually save
   * (save-capable command + --save + not a help invocation). Handlers
   * turn it into an invokeCommand save hook via createSaveArtifactHook;
   * every other run is byte-identical to pre-T4.
   */
  readonly save?: SaveHookInput;
  /**
   * History-journal merge T2a: present when this run will journal
   * (journalable command, not a help run, journaling not switched off
   * via config `"journal": false` or `--no-journal`). The journalable
   * handlers turn it into an invokeCommand journal hook beside the
   * save hook via createJournalHook; read/research (T3) consume the
   * SAME field — the seam is capability-driven, not command-hardcoded.
   * Shares the ServingCapture cell with {@link save} when both wired,
   * which is how the saveRef cross-link works.
   */
  readonly journal?: JournalHookInput;
  /**
   * History-journal merge T2a must-fix 1: batch-driven ops journal per
   * their OWN capability (PRD AC3 — no exclusion branch). The top-level
   * wiring above sets `journal` directly for single commands; for the
   * batch noun (not in ACCEPT_NO_JOURNAL_COMMANDS) main sets this
   * switch instead and the batch runner builds a per-op journal input
   * keyed on the op's command (config switch only — no per-op flag in
   * v1; `--no-journal` on the batch COMMAND itself stays rejected).
   */
  readonly journalBatchEnabled?: boolean;
  readonly searchCache: ResponseCache;
  readonly searchSleep: (ms: number) => Promise<void>;
  readonly searchRandom: () => number;
  readonly repositoryCache: ResponseCache;
  readonly repositorySleep: (ms: number) => Promise<void>;
  readonly repositoryRandom: () => number;
  readonly readerCache: ResponseCache;
  readonly readerSleep: (ms: number) => Promise<void>;
  readonly readerRandom: () => number;
  readonly crawlCache: ResponseCache;
  readonly crawlSleep: (ms: number) => Promise<void>;
  readonly crawlRandom: () => number;
  readonly mapCache: ResponseCache;
  readonly mapSleep: (ms: number) => Promise<void>;
  readonly mapRandom: () => number;
  readonly researchCache: ResponseCache;
  readonly researchSleep: (ms: number) => Promise<void>;
  readonly researchRandom: () => number;
  readonly scienceCache: ResponseCache;
  readonly scienceSleep: (ms: number) => Promise<void>;
  readonly scienceRandom: () => number;
  /**
   * Optional SIGINT registrar for the research command (Review Fix 3).
   * Production wires `process.on('SIGINT', ...)`. When provided, the
   * research handler uses this to register / tear down the listener on
   * every per-attempt entry / exit; when absent, the production
   * registrar is used.
   */
  readonly researchRegisterInterrupt?: (
    stateFilePath: string,
    resumeCommand: string,
  ) => (print: () => void) => () => void;
  /**
   * Optional verification promoter for Doctor (T3b). Production wires
   * the configured `verificationPromoter` from `MainDependencies`;
   * tests inject a double. When absent, Doctor runs without
   * promotion.
   */
  readonly verificationPromoter?: VerificationPromotionStore;
  /**
   * Optional consumption sink (PB-T2 — Plan B). Production wires the
   * configured `consume` from `MainDependencies` (a quota-store-backed
   * sink); tests inject an in-memory double so event-sequence
   * assertions stay hermetic. When absent, no consumption events are
   * emitted and shared execution is byte-for-byte identical to
   * pre-PB-T2.
   */
  readonly consume?: ConsumptionSink;
  /**
   * Optional quota snapshot (PB-T4 — Plan B). Production is read once
   * by `main` via `quotaStore.read()` after the PB-T1 pre-command
   * refresh and threaded through every handler; tests inject a crafted
   * snapshot so selection assertions stay hermetic — no real
   * `state.json` I/O. The seven shared handlers pass this to
   * `resolveEffectiveProvider` for quota-aware first-pick selection.
   * When absent, the resolver degrades to the first eligible provider
   * in registry order (the pre-PB-T4 behaviour). Doctor, quota,
   * cache, init, and raw Z.AI commands never read it.
   */
  readonly quotaState?: QuotaState;
  /**
   * Optional quota store for live-probe write-through (PB-T5 — Plan B).
   * Production wires the singleton constructed in `main`; tests inject
   * an in-memory double so write-through assertions stay hermetic.
   * Doctor never consults it (Doctor reads the snapshot, never
   * live-probes quota). The `quota` command consults it only when the
   * snapshot path is enabled AND a configured Provider's snapshot is
   * stale/missing (a successful live-probe fallback is persisted
   * before the dashboard returns). When absent, the `quota` command
   * emits a `quotaSource` label but does not persist the live refresh.
   */
  readonly quotaStore?: QuotaStore;
  /**
   * Optional verification records for Doctor's per-Provider
   * `verification` summary (PB-T5 — Plan B). Production maps
   * `config.providers[id].verification` (Plan A) to
   * `ProviderVerificationSummary` (capability contract); tests inject
   * a crafted record so Doctor assertions stay hermetic. When absent,
   * the `verification` field is omitted (pre-PB-T5 callers).
   */
  readonly verificationRecords?: Partial<Record<ProviderId, ProviderVerificationSummary>>;
  /**
   * Optional injectable `pruneCaches` for the `cache prune` subcommand
   * (Cache Prune Ticket 5). Production wires the on-disk
   * `pruneCaches` from `src/lib/cache.js` (see `MainDependencies`);
   * tests inject a double so the dispatcher's selector-parsing /
   * error-propagation contract can be exercised without touching disk.
   * When absent, the dispatcher uses the production function.
   */
  readonly pruneCaches?: (selectors: PruneSelectors) => Promise<PruneCachesResult>;
  /**
   * Review r3 (P1): injectable artifacts-log read for the history
   * handlers. Production wires the real `readLog`; tests inject a
   * counting spy. handleHistoryExport memoizes ONE read per invocation
   * through this seam — the save-entry index and the renderer consume
   * the same result, so export never rescans the log per row.
   */
  readonly readArtifactsLog?: typeof readLog;
}

async function handleVision(
  args: string[],
  outputMode: OutputMode,
  deps: HandlerDependencies,
): Promise<number> {
  const { flags, positional } = parseArgs(args);

  if (flags.help || flags.h || positional.length === 0) {
    deps.invocation.writeStdout(vision.VISION_HELP);
    return 0;
  }

  const command = positional[0] ?? "";
  const source = positional[1] ?? "";
  const prompt = positional[2];

  // batch-runner Ticket 7 (DESIGN D10): `vision batch` is a WRAPPER over
  // the shared manifest runner. The branch sits BEFORE
  // `visionOperationForCommand` (which raises VALIDATION_ERROR for
  // "batch") and before ANY provider resolution or `descriptor.create()`
  // — per-op provider assignment happens inside the runner (D1, D4),
  // never at this seam.
  if (command === "batch") {
    return vision.handleVisionBatch(positional.slice(1), flags, outputMode, deps, BATCH_HANDLERS);
  }

  // Map the subcommand to its Vision operation. Unknown subcommands are
  // a parse-time VALIDATION_ERROR and are rejected before any Provider
  // resolution, support check, or media access.
  const operation = visionOperationForCommand(command);

  // Per-operation capability id (e.g. `vision.interpret-image`,
  // `vision.chart`). The executor's preflight uses this to filter
  // descriptors, and notice wording carries it verbatim. Vision
  // sub-operations share the same `adapter.vision` slot — the
  // per-operation capability is in the descriptor metadata. Computed
  // before selection so PB-T4 can rank providers against the exact
  // sub-operation being dispatched.
  const capabilityId = visionOperationToCapability(operation);

  // Resolve the effective Provider for Vision (DESIGN.md §6). Invalid
  // explicit/env input fails here with VALIDATION_ERROR before any Vision
  // support check or media access. Selection never consults credentials
  // beyond the descriptor `isConfigured` metadata check (FR-003); the
  // configured check below is the executor's responsibility (Provider
  // Fallback Tech Plan §"Per-handler refactor pattern"). PB-T4: when
  // no pin is present, the effective provider is the highest-scored
  // configured+capable provider for this vision operation against the
  // injected quota snapshot; pin input still bypasses ranking.
  const providerId: ProviderId = resolveEffectiveProvider({
    explicitProvider: deps.provider,
    env: deps.env,
    capabilityId,
    descriptors: deps.providerDescriptors,
    quotaSnapshot: deps.quotaState,
    routing: deps.routing,
  });

  // Vision bypasses the response cache (FR-022). The shared execution
  // primitives (sleep/random) are the same ones Search consumes; they
  // drive retry backoff deterministically under test.
  const visionDepsShape = {
    sleep: deps.searchSleep,
    random: deps.searchRandom,
  };

  // save-artifacts T4: one save hook for this run (inert unless main wired
  // a save). args = the provider-influencing allow-list only. The batch
  // subcommand returns before this point (per-op providers live in the
  // runner), so batch stays accept-and-drop in v1.
  const save = createSaveArtifactHook(deps, {
    command: "vision",
    outputMode,
    args: {
      ...(deps.provider !== undefined ? { provider: deps.provider } : {}),
      ...(deps.fallbackEnabled ? {} : { "no-fallback": true }),
    },
    provider: {
      mode: "single",
      ...(deps.provider !== undefined ? { requested: deps.provider } : {}),
      effective: providerId,
    },
  });
  // Provider-fallback Ticket 02: route every vision operation through
  // the shared executor. The existing vision URL→temp-file fallback
  // stays inside the Z.AI adapter's invoke, layered beneath provider
  // fallback.
  return invokeCommand(
    deps.invocation,
    async (context) => {
      const outcome = await executeWithFallback(
        {
          capabilityId,
          commandLabel: "vision",
          effectiveProvider: providerId,
          descriptors: deps.providerDescriptors,
          env: deps.env,
          fallbackEnabled: deps.fallbackEnabled,
          writeStderr: (s) => deps.invocation.writeStderr(s),
        },
        async (descriptor) => {
          const adapter = descriptor.create({ env: deps.env });
          // The executor's preflight guarantees the descriptor advertises
          // the capability and supplies a non-null adapter slot, so the
          // cast is safe. Operation-level support is checked immediately
          // against `visionCapability.supports(operation)` — descriptor
          // metadata and adapter capability are independent sources of
          // truth, and the live dispatch must fail closed on disagreement
          // (Review Fix 4). A mismatch throws `UnsupportedCapabilityError`
          // before any media work / transport use, and the Executor treats
          // it as a `continue` so the next candidate (if any) gets a
          // chance.
          const visionCapability = adapter.vision as Parameters<
            typeof vision.analyze
          >[2]["capability"];
          if (!visionCapability || !visionCapability.supports(operation)) {
            throw new UnsupportedCapabilityError(descriptor.id, capabilityId);
          }
          const visionDeps: VisionExecutionDependencies = {
            capability: visionCapability,
            ...visionDepsShape,
            // PB-T2: thread the actual attempted descriptor ID + sink
            // through so vision emits one consumption event per
            // billable invoke attempt at the execution seam. The
            // descriptor ID is the *attempted* provider (not the
            // registry-derived effective provider) so fallback attempts
            // record the actual descriptor that invoked transport.
            // glm-ocr lane (ADR-0014 D7): extract-text on zai counts
            // usage-ledger attempts at the ADAPTER (the OCR cache is
            // adapter-internal; an 1113+fallback run is two attempts
            // inside one executor invoke; a cache hit is zero). The
            // adapter's seam receives the sink through the zai
            // descriptor's layoutParsingConsume dep (threaded at
            // registry construction below); the executor emission is
            // suppressed here so attempts are counted exactly once.
            ...((deps.consume !== undefined &&
              !((descriptor as { zaiOcrLedgerSeam?: boolean }).zaiOcrLedgerSeam === true &&
                operation === "extract-text"))
              ? { consume: deps.consume }
              : {}),
            ...(deps.consume !== undefined ? { provider: descriptor.id } : {}),
            ...(deps.now !== undefined ? { now: deps.now } : {}),
          };
          switch (command) {
            case "analyze":
              return vision.analyze(source, prompt, visionDeps, context);
            case "ui-to-code": {
              const outputType = (flags.output as string) || "code";
              return vision.uiToCode(
                source,
                prompt,
                outputType as "code" | "prompt" | "spec" | "description",
                visionDeps,
                context,
              );
            }
            case "extract-text":
              return vision.extractText(
                source,
                prompt,
                flags.language as string,
                visionDeps,
                context,
              );
            case "diagnose-error":
              return vision.diagnoseError(
                source,
                prompt,
                flags.context as string,
                visionDeps,
                context,
              );
            case "diagram":
              return vision.diagram(source, prompt, flags.type as string, visionDeps, context);
            case "chart":
              return vision.chart(source, prompt, flags.focus as string, visionDeps, context);
            case "diff": {
              const actual = positional[2] ?? "";
              const diffPrompt = positional[3];
              return vision.diff(source, actual, diffPrompt, visionDeps, context);
            }
            case "video":
              return vision.video(source, prompt, visionDeps, context);
            default:
              throw new ValidationError(
                `Unknown vision command: ${command}`,
                'Run "scoutline vision --help" for available commands',
              );
          }
        },
      );
      return outcome.result;
    },
    outputMode,
    deps.now,
    deps.secrets,
    save,
  );
}

/**
 * Map a Vision subcommand to its discriminated operation id. Used by
 * `handleVision` to gate the operation against descriptor metadata before
 * Adapter construction. Unknown subcommands throw `ValidationError`.
 */
function visionOperationForCommand(command: string): VisionOperation {
  switch (command) {
    case "analyze":
      return "interpret-image";
    case "ui-to-code":
      return "ui-artifact";
    case "extract-text":
      return "extract-text";
    case "diagnose-error":
      return "diagnose-error";
    case "diagram":
      return "diagram";
    case "chart":
      return "chart";
    case "diff":
      return "diff";
    case "video":
      return "video";
    default:
      throw new ValidationError(
        `Unknown vision command: ${command}`,
        'Run "scoutline vision --help" for available commands',
      );
  }
}

/**
 * Parse and validate the `--count` flag value (Fixup C — B11, Fixup D). Per
 * DESIGN.md §7, count must be a safe integer >= 0. Invalid values (NaN,
 * negative, non-integer, Infinity, values above Number.MAX_SAFE_INTEGER)
 * throw `ValidationError` BEFORE any Provider resolution or invocation.
 *
 * Fixup D hardens two gaps:
 *   - `--count` without a value parses to `true`; that is a user error,
 *     not an absent flag, and now throws VALIDATION_ERROR instead of being
 *     silently treated as absent.
 *   - Uses `Number.isSafeInteger` instead of `Number.isFinite` +
 *     `Number.isInteger` so values above 2^53-1 are rejected rather than
 *     silently rounded.
 *
 * Exported for testing so the validation can be exercised without going
 * through the CLI parser (which does not deliver negative numbers as flag
 * values today).
 */
export function parseAndValidateCount(raw: unknown): number | undefined {
  if (raw === undefined || raw === "") return undefined;
  if (raw === true) {
    throw new ValidationError(
      "Count requires a numeric value.",
      "Use a non-negative integer (e.g. --count 5).",
    );
  }
  const str = typeof raw === "string" ? raw : String(raw);
  if (!/^\d+$/.test(str)) {
    throw new ValidationError(
      `Invalid --count value "${str}": must be a non-negative integer`,
      "Use a non-negative integer (e.g. --count 5).",
    );
  }
  const parsed = Number(str);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new ValidationError(
      `Invalid --count value "${str}": must be a non-negative safe integer`,
      "Use a non-negative integer (e.g. --count 5).",
    );
  }
  return parsed;
}

const SEARCH_TOPICS = ["general", "news", "finance"] as const;

/**
 * Validate the `--topic` flag value BEFORE Provider resolution, mirroring
 * the `--count` parse-level gate (Fixup D — B11). An invalid value
 * surfaces VALIDATION_ERROR regardless of which Provider would have been
 * selected, because parse-level validation fires before the support /
 * configuration gates. Exported for testing.
 */
export function parseAndValidateTopic(raw: unknown): "general" | "news" | "finance" | undefined {
  if (raw === undefined || raw === "") return undefined;
  if (raw === true) {
    throw new ValidationError(
      "Topic requires a value.",
      `Use one of: ${SEARCH_TOPICS.join(", ")}.`,
    );
  }
  const str = typeof raw === "string" ? raw : String(raw);
  if (!(SEARCH_TOPICS as readonly string[]).includes(str)) {
    throw new ValidationError(
      `Invalid --topic value "${str}": must be one of ${SEARCH_TOPICS.join(", ")}`,
      `Use one of: ${SEARCH_TOPICS.join(", ")}.`,
    );
  }
  return str as "general" | "news" | "finance";
}

const SEARCH_TYPES = ["video"] as const;

/**
 * Validate the `--type` flag value BEFORE Provider resolution, mirroring
 * `parseAndValidateTopic`. `type` is a content axis (not an editorial
 * topic axis) and is mutually exclusive with `--topic` (checked in
 * `handleSearch`). Exported for testing.
 */
export function parseAndValidateType(raw: unknown): "video" | undefined {
  if (raw === undefined || raw === "") return undefined;
  if (raw === true) {
    throw new ValidationError("Type requires a value.", `Use one of: ${SEARCH_TYPES.join(", ")}.`);
  }
  const str = typeof raw === "string" ? raw : String(raw);
  if (!(SEARCH_TYPES as readonly string[]).includes(str)) {
    throw new ValidationError(
      `Invalid --type value "${str}": must be one of ${SEARCH_TYPES.join(", ")}`,
      `Use one of: ${SEARCH_TYPES.join(", ")}.`,
    );
  }
  return str as "video";
}

async function handleSearch(
  args: string[],
  outputMode: OutputMode,
  deps: HandlerDependencies,
): Promise<number> {
  const { flags, positional } = parseArgs(args);

  // Local-context plan, Ticket 4 (DESIGN D1 placement pin): the
  // `--context` value-shape check runs BEFORE the help-gate below —
  // parseArgs records `true` for a valueless flag and leaves positional
  // empty, so without this check `search --context` would short-circuit
  // to HELP + exit 0 with the malformed flag silently swallowed.
  // Mirrors the `validateModel` shape (`commands/research.ts`) and the
  // identical pre-gate check in `handleResearch`. The post-gate enum
  // validators below do NOT move.
  if (flags.context === true) {
    throw new ValidationError(
      "--context requires a value.",
      "Pass a file path: --context <path>, or pipe the context with --context-stdin.",
    );
  }

  // Local-context plan, Ticket 5 (DESIGN D1): `--context-stdin` accepts
  // no value — parseArgs greedily consumes the next non-dash token as a
  // flag's value, so `search --context-stdin "<q>"` yields a string flag
  // value and an empty positional. A string value is a VALIDATION_ERROR
  // (never a silent drop through a `=== true` identity test), placed
  // BEFORE the help-gate for the same reason as `--context` above.
  if (typeof flags["context-stdin"] === "string") {
    throw new ValidationError(
      "--context-stdin does not take a value.",
      'Pipe the context on standard input: cat notes.md | scoutline search "<query>" --context-stdin.',
    );
  }

  // Fusion seed-24 AC-1 pin: search takes NO --fusion flag — the
  // algorithm is a standing setting, not a per-query option — so a
  // query flag could never exist. rejectFlagPair (#242) guards BOTH
  // spellings (parseArgs maps `--no-fusion` to flags.fusion=false AND
  // flags["no-fusion"]=true); rejection runs BEFORE the help-gate for
  // the same reason as `--context` above (parseArgs swallows the value
  // into flag state, and help would exit 0).
  rejectFlagPair(
    flags,
    "fusion",
    () =>
      new ValidationError(
        "search has no --fusion flag; the ranking algorithm is a standing setting, not a per-query option.",
        "Use `scoutline config set fusion <rrf|occurrence>` or the SCOUTLINE_FUSION environment variable.",
      ),
  );

  if (flags.help || flags.h || positional.length === 0) {
    deps.invocation.writeStdout(SEARCH_HELP);
    return 0;
  }

  // Fixup D — B11: validate --count BEFORE Provider resolution and the
  // configured/credential check. A syntax error in a CLI argument must
  // not depend on whether credentials are present: `search q --count nope`
  // with NO credentials must surface VALIDATION_ERROR (exit 1), not
  // CONFIGURATION_ERROR (exit 3). Order: parse global options -> validate
  // count -> validate topic -> validate type -> reject type+topic combo
  // -> resolve provider -> check configured -> dispatch.
  const count = parseAndValidateCount(flags.count);
  const topic = parseAndValidateTopic(flags.topic);
  const type = parseAndValidateType(flags.type);
  // Output Budget T3: strict positive-integer parse (parseBriefMaxChars
  // class, NOT the lax parseInt idiom the other flags below still use —
  // T4/T6 unify those). Parse-level, before Provider resolution, so a
  // bad value is VALIDATION_ERROR regardless of credentials.
  const maxChars = parseMaxCharsFlag(flags);
  // `type` is a content axis; `topic` is an editorial axis. They are
  // mutually exclusive. Enforced at parse time (before Provider
  // resolution) so the error is VALIDATION_ERROR regardless of provider.
  if (type !== undefined && topic !== undefined) {
    throw new ValidationError(
      "--type and --topic are mutually exclusive (--type has no editorial topic axis).",
      "Pass either --type or --topic, not both.",
    );
  }

  // Local-context plan, Ticket 5 (DESIGN D1): the two context-source
  // spellings are mutually exclusive — a file path and a pipe cannot
  // both be the source. Parse-level gate beside the Ticket 4 mutex
  // below. `contextKind` resolves the active source for the D7 block
  // (Ticket 5 extends it beyond the file source to `--context-stdin`).
  const contextKind: ContextSourceKind | undefined =
    typeof flags.context === "string"
      ? { file: flags.context }
      : flags["context-stdin"] === true
        ? { stdin: true }
        : undefined;
  if (typeof flags.context === "string" && flags["context-stdin"] === true) {
    throw new ValidationError(
      "--context and --context-stdin are mutually exclusive.",
      "Pass one context source: --context <path> or --context-stdin, not both.",
    );
  }

  // Local-context plan, Ticket 4 (DESIGN D7): an explicit `--merge`
  // together with a context source is an ambiguous combination — the
  // user's manual `|` sub-queries and the derived stream would fight
  // over the same query string. Parse-level gate, same shape as the
  // type/topic mutex above (before Provider resolution); Ticket 5
  // extends it to the `--context-stdin` spelling (same feature, other
  // source).
  if (contextKind !== undefined && flags.merge === true) {
    throw new ValidationError(
      "--merge and --context are mutually exclusive.",
      "--context derives and joins sub-queries itself; pass one of the two, not both.",
    );
  }

  // Resolve the effective Provider ONLY inside shared Search (DESIGN.md §6).
  // Other command families carry the parsed flag but never resolve or
  // validate it. An invalid explicit/env value throws VALIDATION_ERROR
  // here, before any Adapter construction or invocation. Selection never
  // consults credentials beyond the descriptor `isConfigured` metadata
  // check (FR-003); the configured check is the executor's
  // responsibility (Provider Fallback Tech Plan §"Per-handler refactor
  // pattern"). PB-T4: when no pin is present, the effective provider is
  // the highest-scored configured+capable provider for `search` against
  // the injected quota snapshot; pin input still bypasses ranking.
  //
  // Ticket 3/5 — Fan-out activation (search-fanout plan, DESIGN D1):
  // resolve the activation plan BEFORE the single-pin resolver. A
  // Tier-1 multi-pin raw (`--provider a,b` / `--provider all`) is a
  // fan-out activation, and `parseProviderId` inside
  // `resolveEffectiveProvider` rejects the comma form as unknown — the
  // strict single-path resolution therefore runs only when the plan is
  // NOT fan-out (preserving its typed VALIDATION_ERROR contract for
  // unknown single pins, which the resolver deliberately falls through).
  // When fan-out is active there is no single effective provider: the
  // plan itself carries the ordered arm list, and `providerId` is never
  // consulted on the fan-out path.
  const configFanout = deps.configFanout === true;
  const fanoutPlan = resolveFanoutPlan({
    explicitProviderRaw: deps.provider,
    env: deps.env,
    configFanout,
    routing: deps.routing,
    descriptors: deps.providerDescriptors,
  });
  const providerId: ProviderId | undefined =
    fanoutPlan.mode === "fanout"
      ? undefined
      : resolveEffectiveProvider({
          explicitProvider: deps.provider,
          env: deps.env,
          capabilityId: "search",
          descriptors: deps.providerDescriptors,
          quotaSnapshot: deps.quotaState,
          routing: deps.routing,
        });

  // save-artifacts T4: one save hook for this run (inert unless main wired
  // a save). The provider routing mirrors the in-code vocabulary (DESIGN
  // D5): fan-out records the arm list with no single effective; single
  // records requested + effective (the hook overrides effective with the
  // executor's actual server when runtime fallback switched providers).
  // Output Budget T3: the same meta (args allow-list + ProviderRouting)
  // doubles as the compaction artifact's persistCompaction meta — hoisted
  // to a `budgetMeta` binding so both consumers state it once.
  const searchSaveArgs = {
    ...(deps.provider !== undefined ? { provider: deps.provider } : {}),
    ...(count !== undefined ? { count } : {}),
    ...(type !== undefined ? { type } : {}),
    ...(topic !== undefined ? { topic } : {}),
    ...(flags.merge === true ? { merge: true } : {}),
    ...(flags["no-cache"] === true ? { "no-cache": true } : {}),
    ...(deps.fallbackEnabled ? {} : { "no-fallback": true }),
  };
  const searchProviderRouting: ProviderRouting =
    fanoutPlan.mode === "fanout"
      ? {
          mode: "fanout",
          ...(deps.provider !== undefined ? { requested: deps.provider } : {}),
          arms: fanoutPlan.arms,
        }
      : {
          mode: "single",
          ...(deps.provider !== undefined ? { requested: deps.provider } : {}),
          // Single mode always resolved a provider above (the ternary).
          effective: providerId as ProviderId,
        };
  const save = createSaveArtifactHook(deps, {
    command: "search",
    outputMode,
    args: searchSaveArgs,
    provider: searchProviderRouting,
  });
  // History-journal merge T2a: the always-on journal hook beside the
  // save hook — wired whenever main handed a journal input (journalable
  // command, journaling on). The result rows for the skeleton come from
  // the dispatch result inside the behavior; when BOTH hooks are wired
  // they share the same capture cell (saveRef cross-link). Fan-out runs
  // journal too (review must-fix 3): the hook records the plan's
  // {mode:"fanout", arms} routing — no silent skip of an always-on
  // surface. The rows/fanout routing both arrive via thunks read AFTER
  // dispatch resolves.
  let journalRows: readonly { url?: string; title?: string }[] | undefined;
  // Fan-out arm-race fix: stamp one serving cell per PLANNED arm on the
  // shared capture BEFORE any arm runs, so the descriptor wrappers can
  // record each arm's live/cache truth independently (a delayed
  // cache-hit arm can no longer overwrite a live arm's servedFrom).
  if (fanoutPlan.mode === "fanout" && deps.journal !== undefined) {
    installFanoutArmCells(deps.journal.capture, fanoutPlan.arms);
  }
  const journal =
    deps.journal === undefined
      ? undefined
      : createJournalHook(deps, {
          journal: deps.journal,
          query: positional.join(" "),
          resultRows: () => journalRows,
          fanoutRouting:
            fanoutPlan.mode === "fanout"
              ? {
                  mode: "fanout" as const,
                  ...(deps.provider !== undefined ? { requested: deps.provider } : {}),
                  arms: fanoutPlan.arms,
                }
              : undefined,
        });
  const query = positional.join(" ");

  const fieldsRaw = flags.fields as string | undefined;
  const fields = fieldsRaw
    ? fieldsRaw
        .split(",")
        .map((f) => f.trim())
        .filter(Boolean)
    : undefined;

  const searchOptions = {
    count,
    domain: flags.domain as string,
    recency: flags.recency as "oneDay" | "oneWeek" | "oneMonth" | "oneYear" | "noLimit",
    contentSize: flags["content-size"] as "medium" | "high",
    location: flags.location as "cn" | "us",
    topic,
    type,
    maxSummary: flags["max-summary"] ? parseInt(flags["max-summary"] as string, 10) : undefined,
    fields: fields && fields.length > 0 ? fields : undefined,
    noCache: flags["no-cache"] === true,
    merge: flags.merge === true,
  };

  // Provider-fallback Ticket 02: route the call through the shared
  // fallback executor. The executor owns capability+configured+adapter
  // preflight (FR-023/024), candidate plan ordering, error
  // classification, exhaustion semantics, and notices. The handler
  // keeps command-specific work (request building, flag parsing, which
  // executeX). `--merge` runs the whole parallel sub-query batch inside
  // a single attempt so a fallback switch replaces the entire batch,
  // never individual sub-queries (Tech Plan §"Handler non-uniformity").
  //
  // Ticket 3 — Fan-out dispatch: the plan is resolved above (before the
  // single-pin resolver). When `mode === "fanout"`, the call routes
  // through `executeFanoutPlan` (parallel pinned arms, D2/D5/D6)
  // instead of the single-pin fallback executor. The single path stays
  // verbatim for byte-identical output (the single-pin golden test in
  // `tests/search-fanout.test.js` pins this).
  return invokeCommand(
    deps.invocation,
    async (context) => {
      // The suppress notice (explicit-pin precedence over the fan-out
      // switch) is emitted before dispatch on BOTH paths so the wording
      // is identical wherever the resolver flagged it. Fan-out mode
      // never sets `suppress` today (pins resolve to single), but the
      // hook is mode-agnostic by construction.
      if (fanoutPlan.suppress) {
        context.notice(fanoutPlan.suppress);
      }

      // Local-context plan, Ticket 4 (DESIGN D7): read the context
      // source ONCE here in the handler, derive the sub-query stream
      // (D2.4), and build the dispatch query BEFORE either dispatch
      // path — the executors split sub-queries from the raw query
      // string themselves (`splitMergeSubQueries`), so only this
      // handler-side join reaches both the single-pin path and the
      // fan-out grid. The user's query is kept FIRST; every stream
      // member is trim-then-escaped with pipe-only escaping so the
      // join/split round-trip is lossless. Ticket 5 routes the
      // `--context-stdin` spelling through the same block: stdin is
      // read once via the injected io seam (`context.readStdin()`,
      // drained by the Node adapter on first read), so the join and
      // the D6 wrapper below are source-agnostic.
      let dispatchQuery = query;
      let contextInfo:
        | {
            source: "file" | "stdin";
            path?: string;
            sha256: string;
            derived: {
              headings: number;
              questions: number;
              terms: number;
              subQueries: number;
            };
          }
        | undefined;
      if (contextKind !== undefined) {
        const content = await readContextSource(contextKind, {
          readFile: (filePath) => fs.readFile(filePath),
          readStdin: (maxBytes) => context.readStdin(maxBytes),
        });
        requireSearchSetup(deps.env, deps.providerDescriptors, deps.provider);
        const parsed = parseContextText(content.text);
        const derived = parsed.subQueries;
        // Drop notice (D2.4/D7): the parser caps the stream at
        // MAX_SUBQUERIES; the pre-cap count is recomputed here with the
        // same qualification rules (headings within the 60-char bound,
        // backslash-trimmed non-empty) purely for the notice — the
        // capped stream itself is authoritative for the join.
        const uncappedSet = new Set(
          [...parsed.headings.filter((h) => h.length <= 60), ...parsed.questions]
            .map((value) => value.replace(/\\+$/, ""))
            .filter((value) => value.length > 0),
        );
        const uncapped = uncappedSet.size;
        if (uncapped > MAX_SUBQUERIES) {
          context.notice(
            `context: derived ${uncapped} sub-queries; dropped ${uncapped - derived.length} (cap ${MAX_SUBQUERIES})`,
          );
        }
        if (derived.length === 0) {
          // Zero-derivation fallback (D7): the original query runs
          // alone, merge NOT engaged — a literal `|` in the user's
          // query must not split. The context wrapper below still
          // applies.
          context.notice("context: derived 0 sub-queries; using original query");
        } else {
          // Join site (D7): the user query gets the D2.4
          // trailing-backslash trim here (derived members are already
          // trimmed by the parser), then EVERY member is escaped
          // pipe-only — no backslash doubling, `splitMergeSubQueries`
          // never unescapes `\\`.
          dispatchQuery = [query.replace(/\\+$/, ""), ...derived]
            .map((s) => s.replace(/\|/g, "\\|"))
            .join("|");
          searchOptions.merge = true;
          // Fan-out cost disclosure (D7): when the resolved plan is
          // fan-out AND the joined stream holds more than one
          // sub-query, the (arm × sub-query) grid is a cost
          // multiplication the user must see. N counts the whole
          // joined stream, user query included.
          if (fanoutPlan.mode === "fanout") {
            const n = derived.length + 1;
            const m = fanoutPlan.arms.length;
            context.notice(`context: ${n} sub-queries × ${m} arms = ${n * m} billable searches`);
          }
        }
        // D6 privacy boundary: counts, hashes, and the path only —
        // never content. `subQueries` is the post-cap stream length.
        contextInfo = {
          source: content.source,
          ...(content.path !== undefined ? { path: content.path } : {}),
          sha256: content.sha256,
          derived: {
            headings: parsed.headings.length,
            questions: parsed.questions.length,
            terms: parsed.terms.length,
            subQueries: derived.length,
          },
        };
      }
      if (contextKind === undefined) {
        requireSearchSetup(deps.env, deps.providerDescriptors, deps.provider);
      }

      // Flags-gated wrapper (D7): under `--context` (only then) the
      // dispatch result's DATA payload is wrapped as
      // `{context: {...}, results: [...]}`; text-mode presentations
      // stay unwrapped (they are built inside dispatch from the bare
      // results). Without the flag the result passes through
      // byte-identically.
      const applyContextWrapper = (result: CommandResult): CommandResult =>
        contextInfo === undefined || result.kind !== "data"
          ? result
          : { ...result, data: { context: contextInfo, results: result.data } };

      // Output Budget T3 (ADR-0007): whole-envelope budgeting at the
      // handler seam — AFTER dispatch (single AND fan-out have merged
      // by here), AFTER --count (both its per-request cap and the
      // post-merge slice ran inside dispatch), AFTER --max-summary
      // (per-field lever composed underneath), and AFTER the --context
      // wrapper so the envelope measured is exactly what -O data
      // prints. The ladder only targets the `results` rows; the
      // `--context` block (counts, hashes — D6 privacy shape) is
      // never-cut by construction, like url/title/rank. Presentations
      // are rebuilt from the projection so text modes reflect the
      // budget; the stamped `compaction` payload field survives every
      // output mode including -O data. Without the flag this is the
      // identity function — the zero-diff invariant.
      const applyOutputBudget = async (result: CommandResult): Promise<CommandResult> => {
        if (maxChars === undefined || result.kind !== "data") return result;
        // `--context` wraps the payload as {context, results}; budget
        // the wrapper wholesale (context participates in measurement,
        // never in a rule) and persist the wrapper verbatim. The bare
        // array path wraps in {results} for measurement and persists
        // the bare array (the unbudgeted print shape — cardinal pin).
        const isContextWrapped =
          result.data !== null &&
          typeof result.data === "object" &&
          !Array.isArray(result.data) &&
          Array.isArray((result.data as { results?: unknown[] }).results);
        if (!isContextWrapped && !Array.isArray(result.data)) return result;
        const measured = isContextWrapped ? result.data : { results: result.data };
        const persisted = isContextWrapped
          ? measured
          : Array.isArray(result.data)
            ? result.data
            : measured;
        const outcome = applyBudget(measured, maxChars, SEARCH_LADDER);
        if (outcome.compaction === undefined) {
          return result;
        }
        // Caller redacts BEFORE persisting (the save seam's contract,
        // mirrored): the artifact's `result` is the post-redaction,
        // pre-compaction payload — EXACTLY what an unbudgeted run prints.
        const redactedEnvelope = redactSecrets(persisted, deps.secrets);
        const compaction = await persistCompaction(
          redactedEnvelope,
          outcome.compaction,
          {
            command: "search",
            args: searchSaveArgs,
            provider: searchProviderRouting,
            outputFormat: outputMode,
          },
          {
            env: deps.env,
            now: deps.now ?? Date.now,
            onNotice: context.notice,
          },
        );
        context.notice(
          `output budget: ${maxChars} chars — full untrimmed envelope saved (${compaction.ref})`,
        );
        const projection = outcome.projection as { results: unknown[] };
        // R5 (review): rebuild text presentations from the budgeted
        // rows in EVERY case — including `--fields`, where the
        // projection rows are field-filtered. Skipping the rebuild let
        // the UNBUDGETED full-row presentations stand, so `--max-chars`
        // did not bound what text-mode users saw. The renderer omits
        // fields the allowlist took (never "undefined — undefined") and
        // renumbers ranks in display order.
        return {
          ...result,
          data: { ...measured, results: projection.results, compaction },
          presentations: rebuildBudgetedPresentations(projection.results),
        };
      };

      if (fanoutPlan.mode === "fanout") {
        const fanoutResult = await executeFanoutPlan(
          fanoutPlan,
          {
            descriptors: deps.providerDescriptors,
            env: deps.env,
            query: dispatchQuery,
            searchOptions,
            // Seed-24 T3: the resolved ranking mode (env > config >
            // "rrf") — the executor's merge names it explicitly.
            fusionMode: deps.fusionMode ?? "rrf",
            dependencies: {
              cache: deps.searchCache,
              sleep: deps.searchSleep,
              random: deps.searchRandom,
              retryPolicy: undefined,
              // PB-T2 parity (review fix, PR #36): thread the configured
              // consumption sink + clock so each arm's executeSearch
              // bills the arm's provider through local quota accounting.
              ...(deps.consume !== undefined ? { consume: deps.consume } : {}),
              ...(deps.now !== undefined ? { now: deps.now } : {}),
            },
            secrets: deps.secrets,
          },
          context,
        );
        // T2a must-fix 3: the fan-out rows feed the journal skeleton the
        // same way the single path's outcome does below. Rows come from
        // the PRE-projection merge — `--fields` filtering must not blank
        // the journal's url/title identities.
        if (fanoutResult.kind === "data" && Array.isArray(fanoutResult.rawRows)) {
          journalRows = fanoutResult.rawRows;
        }
        return applyOutputBudget(applyContextWrapper(fanoutResult));
      }
      const outcome = await executeWithFallback(
        {
          capabilityId: "search",
          commandLabel: "search",
          // Non-null on this branch: `providerId` is resolved above
          // exactly when the plan is NOT fan-out, and this single-path
          // executor runs only in that case.
          effectiveProvider: providerId!,
          descriptors: deps.providerDescriptors,
          env: deps.env,
          fallbackEnabled: deps.fallbackEnabled,
          writeStderr: (s) => deps.invocation.writeStderr(s),
        },
        async (descriptor) => {
          const adapter = descriptor.create({ env: deps.env });
          const capability: SearchCapability = adapter.search as SearchCapability;
          return search(
            dispatchQuery,
            searchOptions,
            {
              capability,
              cache: deps.searchCache,
              sleep: deps.searchSleep,
              random: deps.searchRandom,
              // Seed-24 T3: the resolved ranking mode (env > config >
              // "rrf") reaches the single-provider --merge seam too, so
              // one merge implementation serves both paths.
              fusionMode: deps.fusionMode ?? "rrf",
              // PB-T2 parity with the fan-out path above (usage-ledger
              // DESIGN D7): thread the configured consumption sink +
              // clock so every billable sub-query on the single-pin path
              // records through it.
              ...(deps.consume !== undefined ? { consume: deps.consume } : {}),
              ...(deps.now !== undefined ? { now: deps.now } : {}),
            },
            context,
          );
        },
      );
      // T2a: capture the final (post-merge, post-count) result rows for
      // the journal skeleton BEFORE the budget projects them — the hook
      // reads this cell after the behavior resolves. Rows come from the
      // PRE-projection result: `--fields` filtering must not blank the
      // journal skeleton's url/title identities.
      if (
        deps.journal !== undefined &&
        outcome.result.kind === "data" &&
        Array.isArray(outcome.result.rawRows)
      ) {
        journalRows = outcome.result.rawRows;
      }
      return applyOutputBudget(applyContextWrapper(outcome.result));
    },
    outputMode,
    deps.now,
    deps.secrets,
    save,
    journal,
  );
}

async function handleRead(
  args: string[],
  outputMode: OutputMode,
  deps: HandlerDependencies,
  forceRaw = false,
): Promise<number> {
  const { flags, positional } = parseArgs(args);
  if (flags.help || flags.h) {
    deps.invocation.writeStdout(READ_HELP);
    return 0;
  }
  const timeout = parseCommandTimeout(args, Number.MAX_SAFE_INTEGER);

  if (positional.length === 0) {
    deps.invocation.writeStdout(READ_HELP);
    return 0;
  }

  const url = positional[0];

  // Parse-level validation BEFORE Provider resolution. URL scheme and
  // --extract mode are validated at parse time so an invalid value
  // surfaces VALIDATION_ERROR regardless of which Provider would have
  // been selected, because parse-level validation fires before the
  // support/configuration gates. The handler re-runs an identical
  // check as defensive backstop. The pre-dispatch
  // configuredSecrets(env) redaction read in `main` is the only
  // permitted credential-related read before this point.
  if (typeof url !== "string" || (!url.startsWith("http://") && !url.startsWith("https://"))) {
    throw new ValidationError("URL must start with http:// or https://");
  }
  const extractFlag = flags.extract as string | undefined;
  if (extractFlag !== undefined && !isExtractMode(extractFlag)) {
    throw new ValidationError(
      `Invalid --extract mode: ${extractFlag}. Use one of: code, links, tables, headings`,
    );
  }
  const extract = extractFlag !== undefined ? (extractFlag as ExtractMode) : undefined;

  // Byte-exact PDF modes are fetch-only (ADR-0006 §8): Reader content
  // is provider-normalized and cannot be byte-faithful. Reject at
  // parse level (before Provider resolution) with a pointer instead
  // of accepting and dropping the flags. Note: `--raw` keeps its
  // legacy global output-mode meaning and is not read's flag.
  // forceRaw carries the global --raw token: read has no content-raw
  // mode, so answering with a provider-normalized read (the legacy
  // output-mode interpretation) would silently do the wrong thing —
  // reject loudly with the fetch pointer instead.
  if (flags.pdf !== undefined || flags["pdf-repair"] !== undefined || forceRaw) {
    throw new ValidationError(
      "--raw/--pdf/--pdf-repair are fetch-only (read content is provider-normalized); use `scoutline fetch <url> --raw` for the verbatim body or `scoutline fetch <url> --pdf text` / `--pdf raw` with `--pdf-repair` for damaged PDFs (see `scoutline fetch --help`)",
    );
  }

  // Fix-round (review): parse --max-chars BEFORE Provider resolution
  // so a malformed value is VALIDATION_ERROR regardless of provider
  // state (an unknown --provider must not mask it) — same order as
  // search.
  const maxChars = parseMaxCharsFlag(flags);

  // Resolve the effective Provider (DESIGN.md §6, FR-001–FR-005):
  // explicit --provider > SCOUTLINE_PROVIDER > quota-ranked pick.
  // Selection never consults credentials beyond the descriptor
  // `isConfigured` metadata check (FR-003) and never branches on
  // Provider ID; an unknown explicit/env value throws
  // VALIDATION_ERROR here. (PB-T4.)
  const providerId: ProviderId = resolveEffectiveProvider({
    explicitProvider: deps.provider,
    env: deps.env,
    capabilityId: "reader",
    descriptors: deps.providerDescriptors,
    quotaSnapshot: deps.quotaState,
    routing: deps.routing,
  });

  // save-artifacts T4: one save hook for this run (inert unless main wired
  // a save). args = the provider-influencing allow-list only.
  const readSaveArgs = {
    ...(deps.provider !== undefined ? { provider: deps.provider } : {}),
    ...(deps.fallbackEnabled ? {} : { "no-fallback": true }),
    ...(flags["no-cache"] === true ? { "no-cache": true } : {}),
  };
  const save = createSaveArtifactHook(deps, {
    command: "read",
    outputMode,
    args: readSaveArgs,
    provider: {
      mode: "single",
      ...(deps.provider !== undefined ? { requested: deps.provider } : {}),
      effective: providerId,
    },
  });
  // History-journal merge T3: read journaling on the same always-on
  // seam (T2a pattern). The read skeleton is the fetch identity —
  // url/finalUrl/title off the result envelope — captured into a thunk
  // read after dispatch resolves. `read` has no fan-out mode, so no
  // fanoutRouting here.
  let journalReadIdentity:
    | { readonly url?: string; readonly finalUrl?: string; readonly title?: string | null }
    | undefined;
  const journal =
    deps.journal === undefined
      ? undefined
      : createJournalHook(deps, {
          journal: deps.journal,
          query: url,
          readIdentity: () => journalReadIdentity,
        });
  const readOptions = {
    format: flags.format as "markdown" | "text",
    noImages: flags["no-images"] === true ? true : undefined,
    noCache: flags["no-cache"] === true,
    withLinks: flags["with-links"] === true,
    timeout,
    noGfm: flags["no-gfm"] === true,
    keepImgDataUrl: flags["keep-img-data-url"] === true,
    withImagesSummary: flags["with-images-summary"] === true,
    // ADR-0007 T4: --max-chars is consumed by the handler seam below
    // (whole-envelope budget, READ_LADDER / READ_EXTRACT_LADDER) — the
    // legacy per-field content truncation is retired. The command still
    // receives maxChars: undefined; the seam owns every projection.
    fullEnvelope: flags["full-envelope"] === true,
    extract,
  };

  // Shared Reader execution dependencies. The cache/sleep/random
  // default to the same production values as Search and Repository
  // but are kept as separate optional MainDependencies so reader
  // tests can inject isolated in-memory doubles.
  const executionDeps: ExecutionDependencies = {
    cache: deps.readerCache,
    sleep: deps.readerSleep,
    random: deps.readerRandom,
    // PB-T2 (usage-ledger DESIGN D7): thread the configured consumption
    // sink + clock so every billable reader-fetch attempt records.
    ...(deps.consume !== undefined ? { consume: deps.consume } : {}),
    ...(deps.now !== undefined ? { now: deps.now } : {}),
  };

  // Provider-fallback Ticket 02: route the call through the shared
  // fallback executor. Capability + configured + adapter-handle
  // agreement preflight now lives in the executor (FR-023/024
  // preserved). Under --no-fallback the same preflight runs on the
  // effective Provider only.
  return invokeCommand(
    deps.invocation,
    async (context) => {
      const outcome = await executeWithFallback(
        {
          capabilityId: "reader",
          commandLabel: "read",
          effectiveProvider: providerId,
          descriptors: deps.providerDescriptors,
          env: deps.env,
          fallbackEnabled: deps.fallbackEnabled,
          writeStderr: (s) => deps.invocation.writeStderr(s),
        },
        async (descriptor) => {
          const adapter = descriptor.create({ env: deps.env });
          return read(
            url,
            readOptions,
            {
              capability: adapter.reader as Parameters<typeof read>[2]["capability"],
              execution: executionDeps,
            },
            context,
          );
        },
      );
      // T3: feed the journal hook's read-identity thunk from the
      // dispatch result BEFORE the budget projects it — the skeleton
      // records the fetch identity, not the trimmed projection.
      const r = outcome.result;
      if (r.kind === "data") {
        const env = r.data as Record<string, unknown>;
        journalReadIdentity = {
          url: typeof env.url === "string" ? env.url : undefined,
          finalUrl: typeof env.finalUrl === "string" ? env.finalUrl : undefined,
          title: typeof env.title === "string" ? env.title : null,
        };
      }
      // Output Budget T4 (ADR-0007): whole-envelope budgeting at the
      // handler seam — AFTER the reader projection above (which is the
      // identity without the flag). Content reads walk READ_LADDER
      // (later paragraphs trim first, bottom sections drop late);
      // extract reads walk READ_EXTRACT_LADDER (trim field VALUES,
      // never drop field names/URLs — the flag is no longer ignored).
      const budgeted = await applyCommandOutputBudget(outcome.result, maxChars, {
        ladder: readOptions.extract !== undefined ? READ_EXTRACT_LADDER : READ_LADDER,
        command: "read",
        context,
        deps,
        args: readSaveArgs,
        provider: {
          mode: "single",
          ...(deps.provider !== undefined ? { requested: deps.provider } : {}),
          effective: providerId,
        },
        outputMode,
        rebuild: (projection, result) => {
          // Text presentations emit `content` directly for content
          // reads; rebuild them from the budgeted content string.
          const r = result;
          if (r.kind !== "data") return r as CommandResult;
          if (readOptions.extract !== undefined) {
            return { ...r, data: projection } as CommandResult;
          }
          const content = (projection as { content?: string }).content ?? "";
          return {
            ...r,
            data: projection,
            presentations: budgetedContentPresentations(content),
          } as CommandResult;
        },
      });
      return budgeted;
    },
    outputMode,
    deps.now,
    deps.secrets,
    save,
    journal,
  );
}

function parseMapCrawlInteger(
  raw: string | boolean | undefined,
  option: "--breadth" | "--depth" | "--limit",
): number | undefined {
  if (raw === undefined || raw === false) return undefined;
  const value = typeof raw === "string" && /^\+?\d+$/.test(raw.trim())
    ? Number(raw)
    : NaN;
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new ValidationError(`${option} must be a positive safe integer.`);
  }
  return value;
}

/**
 * Validate every `--timeout` occurrence at the shared `crawl` CLI boundary
 * (#526) before provider resolution or dispatch. Rejects missing values and
 * malformed or signed tokens (e.g. `150xyz`, `30s`, `1e3`, `12.5.6`, `+10`,
 * matching `parseCommandTimeout` / `parseCodeTimeout`) while preserving
 * omitted/`--no-timeout` behavior (including `--timeout <n> --no-timeout`),
 * valid integers (so per-provider range and unsupported-option checks still
 * run), and integer truncation for syntactically valid decimal fractions
 * (e.g. `12.5` -> `12`).
 */
function parseCrawlTimeout(args: string[]): number | undefined {
  let last: number | undefined;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--no-timeout") {
      // Mirror parseArgs' two-spelling contract (#242): `--no-timeout` resets
      // any earlier `--timeout <n>` to `undefined`.
      last = undefined;
      continue;
    }
    if (args[i] !== "--timeout") continue;
    const raw = args[i + 1];
    if (!raw || raw.startsWith("-")) {
      throw new ValidationError(
        "Missing --timeout value.",
        "Pass whole seconds or decimal seconds truncated to whole seconds (e.g. 12.5 -> 12).",
      );
    }
    if (!/^\d+(?:\.\d+)?$/.test(raw)) {
      throw new ValidationError(
        `Invalid --timeout value "${raw}".`,
        "Pass whole seconds or decimal seconds truncated to whole seconds (e.g. 12.5 -> 12).",
      );
    }
    const parsed = parseInt(raw, 10);
    if (!Number.isSafeInteger(parsed)) {
      throw new ValidationError(
        `Invalid --timeout value "${raw}".`,
        "Pass a safe integer number of seconds.",
      );
    }
    last = parsed;
    i += 1;
  }
  return last;
}

async function handleCrawl(
  args: string[],
  outputMode: OutputMode,
  deps: HandlerDependencies,
): Promise<number> {
  const { flags, positional } = parseArgs(args);

  if (flags.help || flags.h || positional.length === 0) {
    deps.invocation.writeStdout(CRAWL_HELP);
    return 0;
  }

  const url = positional[0];

  // Parse-level validation BEFORE Provider resolution. URL scheme is
  // validated at parse time so an invalid value surfaces
  // VALIDATION_ERROR regardless of which Provider would have been
  // selected.
  if (typeof url !== "string" || (!url.startsWith("http://") && !url.startsWith("https://"))) {
    throw new ValidationError("URL must start with http:// or https://");
  }

  // Fix-round (review): parse --max-chars BEFORE Provider resolution
  // (same parse-first order as search/read) so a malformed value is
  // VALIDATION_ERROR regardless of provider state.
  const maxChars = parseMaxCharsFlag(flags);
  const depth = parseMapCrawlInteger(flags.depth, "--depth");
  const breadth = parseMapCrawlInteger(flags.breadth, "--breadth");
  const limit = parseMapCrawlInteger(flags.limit, "--limit");
  const timeout = parseCrawlTimeout(args);

  // Resolve the effective Provider (DESIGN.md §6, FR-001–FR-005):
  // explicit --provider > SCOUTLINE_PROVIDER > quota-ranked pick.
  // (PB-T4.)
  const providerId: ProviderId = resolveEffectiveProvider({
    explicitProvider: deps.provider,
    env: deps.env,
    capabilityId: "crawl",
    descriptors: deps.providerDescriptors,
    quotaSnapshot: deps.quotaState,
    routing: deps.routing,
  });

  // Shared Crawl execution dependencies. The cache/sleep/random default
  // to the same production values as Search/Repository/Reader but are
  // kept as separate optional MainDependencies so crawl tests can inject
  // isolated in-memory doubles.
  // save-artifacts T4: one save hook for this run (inert unless main wired
  // a save). args = the provider-influencing allow-list only.
  const crawlSaveArgs = {
    ...(deps.provider !== undefined ? { provider: deps.provider } : {}),
    ...(deps.fallbackEnabled ? {} : { "no-fallback": true }),
    ...(typeof flags.limit === "string" ? { limit: flags.limit } : {}),
  };
  const save = createSaveArtifactHook(deps, {
    command: "crawl",
    outputMode,
    args: crawlSaveArgs,
    provider: {
      mode: "single",
      ...(deps.provider !== undefined ? { requested: deps.provider } : {}),
      effective: providerId,
    },
  });
  const executionDeps: ExecutionDependencies = {
    cache: deps.crawlCache,
    sleep: deps.crawlSleep,
    random: deps.crawlRandom,
    // PB-T2 (usage-ledger DESIGN D7): thread the configured consumption
    // sink + clock so every billable crawl-fetch attempt records.
    ...(deps.consume !== undefined ? { consume: deps.consume } : {}),
    ...(deps.now !== undefined ? { now: deps.now } : {}),
  };

  // Provider-fallback Ticket 03: route the call through the shared
  // fallback executor. Capability + configured + adapter-handle
  // preflight lives in the executor (FR-023/024 preserved). The
  // async cost-bearing accepted-risk path (Tech Plan §"Accepted
  // risk"): a runtime failure on crawl may fall back to another
  // Provider even if the failed Provider had already accepted
  // the job. `--no-fallback` eliminates this risk.
  return invokeCommand(
    deps.invocation,
    async (context) => {
      const outcome = await executeWithFallback(
        {
          capabilityId: "crawl",
          commandLabel: "crawl",
          effectiveProvider: providerId,
          descriptors: deps.providerDescriptors,
          env: deps.env,
          fallbackEnabled: deps.fallbackEnabled,
          writeStderr: (s) => deps.invocation.writeStderr(s),
        },
        async (descriptor) => {
          const adapter = descriptor.create({ env: deps.env });
          return crawl(
            url,
            {
              depth,
              breadth,
              limit,
              selectPaths: flags["select-paths"] as string | undefined,
              excludePaths: flags["exclude-paths"] as string | undefined,
              instructions: flags.instructions as string | undefined,
              format: flags.format as "markdown" | "text" | undefined,
              contentSize: flags["content-size"] as "medium" | "high" | undefined,
              timeout,
              noCache: flags["no-cache"] === true,
            },
            {
              capability: adapter.crawl as Parameters<typeof crawl>[2]["capability"],
              execution: executionDeps,
            },
            context,
          );
        },
      );
      // Output Budget T4: whole-envelope budget at the handler seam —
      // page urls, baseUrl, totalPages never cut; page content trims
      // (backward-scan bleed); trailing pages drop late. Presentations
      // rebuilt from the projection so text modes reflect the budget.
      const budgeted = await applyCommandOutputBudget(outcome.result, maxChars, {
        ladder: CRAWL_LADDER,
        command: "crawl",
        context,
        deps,
        args: crawlSaveArgs,
        provider: {
          mode: "single",
          ...(deps.provider !== undefined ? { requested: deps.provider } : {}),
          effective: providerId,
        },
        outputMode,
        rebuild: (projection, result) => {
          const r = result;
          if (r.kind !== "data") return r as CommandResult;
          // R3: stamp crawl truth flags post-walk — pages the ladder
          // trimmed carry `truncated: true` + `originalContentLength`
          // from the pre-budget envelope, so short pages stay bleedable
          // (in-rule stamps cost more than their halvings saved).
          const rawPages = (r.data as { pages?: { content?: string }[] }).pages ?? [];
          // R5: stamp truth flags by comparing against the RAW page — a
          // projected page whose content differs from its pre-budget
          // original was trimmed by the ladder; a page that merely
          // GENUINELY begins with "…" rides through byte-identical and
          // must NOT be marked (the startsWith("…") shape mis-flagged
          // it when any other page triggered compaction).
          const pages = (
            (projection as { pages?: { url: string; content: string }[] }).pages ?? []
          ).map((p, i) => {
            const original = rawPages[i]?.content ?? p.content;
            if (p.content === original) return p;
            return {
              ...p,
              truncated: true,
              originalContentLength: original.length,
            };
          });
          // R3 follow-up: the stamped pages ARE the data payload —
          // data-mode consumers see the truth metadata, not just text
          // modes.
          const data = { ...(projection as Record<string, unknown>), pages };
          return {
            ...r,
            data,
            presentations: rebuildBudgetedCrawlPresentations(pages),
          } as CommandResult;
        },
      });
      return budgeted;
    },
    outputMode,
    deps.now,
    deps.secrets,
    save,
  );
}

async function handleMap(
  args: string[],
  outputMode: OutputMode,
  deps: HandlerDependencies,
): Promise<number> {
  const { flags, positional } = parseArgs(args);

  if (flags.help || flags.h || positional.length === 0) {
    deps.invocation.writeStdout(MAP_HELP);
    return 0;
  }

  const url = positional[0];

  // Parse-level validation BEFORE Provider resolution. URL scheme is
  // validated at parse time so an invalid value surfaces
  // VALIDATION_ERROR regardless of which Provider would have been
  // selected.
  if (typeof url !== "string" || (!url.startsWith("http://") && !url.startsWith("https://"))) {
    throw new ValidationError("URL must start with http:// or https://");
  }
  const depth = parseMapCrawlInteger(flags.depth, "--depth");
  const breadth = parseMapCrawlInteger(flags.breadth, "--breadth");
  const limit = parseMapCrawlInteger(flags.limit, "--limit");

  // Resolve the effective Provider (DESIGN.md §6, FR-001–FR-005):
  // explicit --provider > SCOUTLINE_PROVIDER > quota-ranked pick.
  // (PB-T4.)
  const providerId: ProviderId = resolveEffectiveProvider({
    explicitProvider: deps.provider,
    env: deps.env,
    capabilityId: "map",
    descriptors: deps.providerDescriptors,
    quotaSnapshot: deps.quotaState,
    routing: deps.routing,
  });

  // Shared Map execution dependencies. The cache/sleep/random default
  // to the same production values as Search/Repository/Reader/Crawl but
  // are kept as separate optional MainDependencies so map tests can
  // inject isolated in-memory doubles.
  // save-artifacts T4: one save hook for this run (inert unless main wired
  // a save). args = the provider-influencing allow-list only.
  const save = createSaveArtifactHook(deps, {
    command: "map",
    outputMode,
    args: {
      ...(deps.provider !== undefined ? { provider: deps.provider } : {}),
      ...(deps.fallbackEnabled ? {} : { "no-fallback": true }),
      ...(typeof flags.limit === "string" ? { limit: flags.limit } : {}),
    },
    provider: {
      mode: "single",
      ...(deps.provider !== undefined ? { requested: deps.provider } : {}),
      effective: providerId,
    },
  });
  const executionDeps: ExecutionDependencies = {
    cache: deps.mapCache,
    sleep: deps.mapSleep,
    random: deps.mapRandom,
    // PB-T2 (usage-ledger DESIGN D7): thread the configured consumption
    // sink + clock so every billable map-fetch attempt records.
    ...(deps.consume !== undefined ? { consume: deps.consume } : {}),
    ...(deps.now !== undefined ? { now: deps.now } : {}),
  };

  // Provider-fallback Ticket 03: route the call through the shared
  // fallback executor. Map retries once per Provider today, so the
  // documented worst-case charged request count under retry+fallback
  // is `2 × N candidates` — see the troubleshooting entry added in
  // Ticket 04. `--no-fallback` is the strict-mode opt-out.
  return invokeCommand(
    deps.invocation,
    async (context) => {
      const outcome = await executeWithFallback(
        {
          capabilityId: "map",
          commandLabel: "map",
          effectiveProvider: providerId,
          descriptors: deps.providerDescriptors,
          env: deps.env,
          fallbackEnabled: deps.fallbackEnabled,
          writeStderr: (s) => deps.invocation.writeStderr(s),
        },
        async (descriptor) => {
          const adapter = descriptor.create({ env: deps.env });
          return map(
            url,
            {
              depth,
              breadth,
              limit,
              selectPaths: flags["select-paths"] as string | undefined,
              excludePaths: flags["exclude-paths"] as string | undefined,
              instructions: flags.instructions as string | undefined,
              noCache: flags["no-cache"] === true,
            },
            {
              capability: adapter.map as Parameters<typeof map>[2]["capability"],
              execution: executionDeps,
            },
            context,
          );
        },
      );
      return outcome.result;
    },
    outputMode,
    deps.now,
    deps.secrets,
    save,
  );
}

async function handleResearch(
  args: string[],
  outputMode: OutputMode,
  deps: HandlerDependencies,
): Promise<number> {
  const { flags, positional } = parseArgs(args);

  // Local-context plan, Ticket 2 (DESIGN D1 placement pin): the
  // `--context` value-shape check runs BEFORE the help-gate below —
  // parseArgs records `true` for a valueless flag and leaves positional
  // empty, so without this check `research --context` would
  // short-circuit to HELP + exit 0 with the malformed flag silently
  // swallowed. Mirrors the `validateModel` shape (commands/research.ts).
  // The post-gate enum validators below do NOT move.
  if (flags.context === true) {
    throw new ValidationError(
      "--context requires a value.",
      "Pass a file path: --context <path>, or pipe the context with --context-stdin.",
    );
  }

  // Local-context plan, Ticket 5 (DESIGN D1): `--context-stdin` accepts
  // no value — parseArgs greedily consumes the next non-dash token as a
  // flag's value, so `research --context-stdin "<q>"` yields a string
  // flag value and an empty positional. A string value is a
  // VALIDATION_ERROR (never a silent drop through a `=== true` identity
  // test), placed BEFORE the help-gate for the same reason as
  // `--context` above.
  if (typeof flags["context-stdin"] === "string") {
    throw new ValidationError(
      "--context-stdin does not take a value.",
      'Pipe the context on standard input: cat notes.md | scoutline research "<query>" --context-stdin.',
    );
  }

  if (flags.help || flags.h) {
    deps.invocation.writeStdout(RESEARCH_HELP);
    return 0;
  }
  const timeout = parseCommandTimeout(args, Math.floor(TIMEOUT_MS_MAX / 1000));
  if (positional.length === 0) {
    deps.invocation.writeStdout(RESEARCH_HELP);
    return 0;
  }

  const query = positional.join(" ");

  // Parse-level enum validation BEFORE Provider resolution so an invalid
  // value surfaces VALIDATION_ERROR regardless of which Provider would
  // have been selected (mirrors --count and --topic in handleSearch).
  const model = validateResearchEnum(flags.model, ["mini", "pro", "auto"], "--model") as
    | "mini"
    | "pro"
    | "auto"
    | undefined;
  const outputLength = validateResearchEnum(
    flags["output-length"],
    ["short", "standard", "long"],
    "--output-length",
  ) as "short" | "standard" | "long" | undefined;
  const citationFormat = validateResearchEnum(
    flags["citation-format"],
    ["numbered", "mla", "apa", "chicago"],
    "--citation-format",
  ) as "numbered" | "mla" | "apa" | "chicago" | undefined;
  // Local-context plan, Ticket 5 (DESIGN D1): the two context-source
  // spellings are mutually exclusive — a file path and a pipe cannot
  // both be the source. Parse-level gate before Provider resolution,
  // same region as the enum validators.
  if (typeof flags.context === "string" && flags["context-stdin"] === true) {
    throw new ValidationError(
      "--context and --context-stdin are mutually exclusive.",
      "Pass one context source: --context <path> or --context-stdin, not both.",
    );
  }
  // Local-context plan, Ticket 2 (DESIGN D1): research-only mode enum,
  // defaulting to `organize` at the read site below. Same parse-level
  // gate shape as the research enums above.
  const contextMode = validateResearchEnum(
    flags["context-mode"],
    ["organize", "bias", "both"],
    "--context-mode",
  ) as ResearchContextMode | undefined;

  // Output Budget T4 (ADR-0007): strict positive-integer parse, hoisted
  // to parse level BEFORE Provider resolution (mirroring search) so a
  // bad value is VALIDATION_ERROR regardless of credentials — the
  // whole-envelope budget runs at the handler seam below
  // (RESEARCH_LADDER) — report body trims first, the citations block
  // (`sources`) survives longest.
  const maxChars = parseMaxCharsFlag(flags);

  // Resolve the effective Provider (DESIGN.md §6, FR-001–FR-005):
  // explicit --provider > SCOUTLINE_PROVIDER > quota-ranked pick.
  // (PB-T4.)
  const providerId: ProviderId = resolveEffectiveProvider({
    explicitProvider: deps.provider,
    env: deps.env,
    capabilityId: "research",
    descriptors: deps.providerDescriptors,
    quotaSnapshot: deps.quotaState,
    routing: deps.routing,
  });

  // Shared Research execution dependencies.
  // save-artifacts T4: one save hook for this run (inert unless main wired
  // a save). args = the provider-influencing allow-list only.
  const researchSaveArgs = {
    ...(deps.provider !== undefined ? { provider: deps.provider } : {}),
    ...(deps.fallbackEnabled ? {} : { "no-fallback": true }),
    ...(model !== undefined ? { model } : {}),
    ...(outputLength !== undefined ? { "output-length": outputLength } : {}),
    ...(citationFormat !== undefined ? { "citation-format": citationFormat } : {}),
    ...(typeof flags.domain === "string" ? { domain: flags.domain } : {}),
    ...(flags["no-cache"] === true ? { "no-cache": true } : {}),
  };
  const save = createSaveArtifactHook(deps, {
    command: "research",
    outputMode,
    args: researchSaveArgs,
    provider: {
      mode: "single",
      ...(deps.provider !== undefined ? { requested: deps.provider } : {}),
      effective: providerId,
    },
  });
  // History-journal merge T3: research journaling on the same always-on
  // seam. The research skeleton is the citations block — the sources
  // url+title list off the result envelope — captured into a thunk read
  // after dispatch resolves. `research` has no fan-out mode.
  let journalCitations: readonly { readonly url?: string; readonly title?: string }[] | undefined;
  const journal =
    deps.journal === undefined
      ? undefined
      : createJournalHook(deps, {
          journal: deps.journal,
          query,
          citations: () => journalCitations,
        });
  const executionDeps: ExecutionDependencies = {
    cache: deps.researchCache,
    sleep: deps.researchSleep,
    random: deps.researchRandom,
    // PB-T2 (usage-ledger DESIGN D7): thread the configured consumption
    // sink + clock so every billable research-fetch attempt records
    // (research is maxRetries 0 by policy — exactly one event per run).
    ...(deps.consume !== undefined ? { consume: deps.consume } : {}),
    ...(deps.now !== undefined ? { now: deps.now } : {}),
  };

  // Provider-fallback Ticket 03: route the call through the shared
  // fallback executor. The research command is the riskiest piece
  // of the async set: the SIGINT handler, the polling-timeout
  // controller, and the on-disk state-file identity/timeout must
  // RE-BIND to the Provider that actually wins the candidate loop
  // (Tech Plan §"Handler non-uniformity" — research bullet). The
  // `research` command accepts a `registerInterrupt` injection on
  // its handler dependencies; the executor's per-attempt callback
  // builds the descriptor's `capability.run` and re-registers the
  // SIGINT handler under THAT provider's identity before invoke,
  // tearing it down on throw so the next candidate installs its
  // own. The one-time credit warning is emitted ONCE, before the
  // first attempt, so it is not duplicated across candidate
  // switches.
  return invokeCommand(
    deps.invocation,
    async (context) => {
      // Local-context plan, Ticket 3 (DESIGN D5): resume-bearing view
      // of the context flags, threaded through ResearchOptions into
      // `buildResearchResumeCommand`. `mode` records ONLY an
      // explicitly-set --context-mode (undefined stays omitted — the
      // function's set-values-only convention), so an organize-default
      // resume command carries `--context <path>` alone.
      const resumeContext: ResearchResumeContext | undefined =
        typeof flags.context === "string"
          ? { source: "file", path: flags.context, mode: contextMode }
          : flags["context-stdin"] === true
            ? { source: "stdin", mode: contextMode }
            : undefined;
      const options = {
        model,
        outputLength,
        citationFormat,
        domain: flags.domain as string | undefined,
        timeout,
        noCache: flags["no-cache"] === true,
        context: resumeContext,
      };

      // Local-context plan, Ticket 2 (DESIGN D3/D5): read + parse the
      // context source exactly ONCE, here in the handler and BEFORE
      // `executeWithFallback`. The Node invocation adapter drains
      // process.stdin on the first `readStdin()`, so a per-attempt read
      // inside `research()` would hand a fallback retry an empty
      // string, silently mutate the request, and hash to a different
      // async-job state file (D5's second-paid-job trap). `research()`
      // consumes the threaded result only (D4 remap + envelope field) —
      // it never re-reads the source.
      const contextKind: ContextSourceKind | undefined =
        typeof flags.context === "string"
          ? { file: flags.context }
          : flags["context-stdin"] === true
            ? { stdin: true }
            : undefined;
      let researchContext: ResearchContextInput | undefined;
      if (contextKind !== undefined) {
        const content = await readContextSource(contextKind, {
          readFile: (filePath) => fs.readFile(filePath),
          readStdin: (maxBytes) => context.readStdin(maxBytes),
        });
        researchContext = {
          mode: contextMode ?? "organize",
          content,
          parsed: parseContextText(content.text),
        };
      }

      // Closure-guarded one-time credit warning (Review Fix 7). The
      // flag is captured INSIDE the attempt closure, so the line is
      // written exactly once — the first time the executor actually
      // visits a candidate. When the executor's preflight rejects
      // every plan entry before invoking `attempt` (capability-
      // mismatch, no candidates configured), the closure is never
      // entered and the warning stays silent. Strict mode
      // (`--no-fallback`) already runs the same preflight on the
      // single remaining candidate so an ineligible effective also
      // stays silent.
      let warned = false;
      const creditWarning = `Research in progress — this is a credit-intensive operation that may take several minutes.\n`;
      const emitCreditWarning = (): void => {
        if (warned) return;
        warned = true;
        deps.invocation.writeStderr(creditWarning);
      };

      const outcome = await executeWithFallback(
        {
          capabilityId: "research",
          commandLabel: "research",
          effectiveProvider: providerId,
          descriptors: deps.providerDescriptors,
          env: deps.env,
          fallbackEnabled: deps.fallbackEnabled,
          writeStderr: (s) => deps.invocation.writeStderr(s),
        },
        async (descriptor) => {
          emitCreditWarning();
          const adapter = descriptor.create({
            env: deps.env,
            writeStderr: (value) => deps.invocation.writeStderr(value),
          });
          return research(
            query,
            options,
            {
              capability: adapter.research as Parameters<typeof research>[2]["capability"],
              execution: executionDeps,
              registerInterrupt: deps.researchRegisterInterrupt,
              context: researchContext,
            },
            context,
          );
        },
      );
      // Output Budget T4 (ADR-0007): whole-envelope budget at the
      // handler seam — report body trims first (last section up), the
      // citations block (`sources`, url+title per citation) survives
      // longest (never-cut by omission). Presentations rebuilt from
      // the projection so text modes reflect the budget.
      // T3: feed the journal hook's citations thunk from the dispatch
      // result BEFORE the budget projects it — the skeleton records
      // the citations, not the trimmed report.
      const rr = outcome.result;
      if (rr.kind === "data") {
        const env = rr.data as Record<string, unknown>;
        if (Array.isArray(env.sources)) {
          journalCitations = env.sources.map((src) => {
            const c = src as Record<string, unknown>;
            return {
              url: typeof c.url === "string" ? c.url : "",
              title: typeof c.title === "string" ? c.title : "",
            };
          });
        }
      }
      const budgeted = await applyCommandOutputBudget(outcome.result, maxChars, {
        ladder: RESEARCH_LADDER,
        command: "research",
        context,
        deps,
        args: researchSaveArgs,
        provider: {
          mode: "single",
          ...(deps.provider !== undefined ? { requested: deps.provider } : {}),
          effective: providerId,
        },
        outputMode,
        rebuild: (projection, result) => {
          const r = result;
          if (r.kind !== "data") return r as CommandResult;
          const e = projection as {
            sections?: { heading: string; body: string }[];
            sources?: { title?: string; url?: string }[];
          };
          return {
            ...r,
            data: projection,
            presentations: rebuildBudgetedResearchPresentations(e.sections ?? [], e.sources ?? []),
          } as CommandResult;
        },
      });
      return budgeted;
    },
    outputMode,
    deps.now,
    deps.secrets,
    save,
    journal,
  );
}

/**
 * Validate a research enum flag (--model, --output-length,
 * --citation-format) at parse level. Returns the typed value or throws
 * ValidationError for an invalid/missing-value input. Mirrors the
 * --count / --topic parse-level gates.
 */
function validateResearchEnum(
  raw: unknown,
  valid: readonly string[],
  flagName: string,
): string | undefined {
  if (raw === undefined || raw === "") return undefined;
  if (raw === true) {
    throw new ValidationError(`${flagName} requires a value.`, `Use one of: ${valid.join(", ")}.`);
  }
  const str = String(raw);
  if (!valid.includes(str)) {
    throw new ValidationError(
      `Invalid ${flagName} value "${str}": must be one of ${valid.join(", ")}`,
      `Use one of: ${valid.join(", ")}.`,
    );
  }
  return str;
}

async function handleRepo(
  args: string[],
  outputMode: OutputMode,
  deps: HandlerDependencies,
): Promise<number> {
  const { flags, positional } = parseArgs(args);

  if (flags.help || flags.h || positional.length === 0) {
    deps.invocation.writeStdout(REPO_HELP);
    return 0;
  }

  const command = positional[0];
  const repo = positional[1];

  // Parse-level validation. Subcommand grammar and required positionals
  // are validated BEFORE Provider resolution, capability support check,
  // configuration check, Adapter construction, or any
  // operation/cacheIdentity/credential/cache/transport work. The
  // pre-dispatch `configuredSecrets(env)` redaction read in `main` is
  // the only permitted credential-related read before this point; it is
  // not selected-Provider resolution and is covered separately by the
  // ordering tests.
  let searchQuery: string | undefined;
  let readPath: string | undefined;
  let briefFocus: readonly RepoBriefFocus[] | undefined;
  let briefDepth: number | undefined;
  if (command === "search") {
    searchQuery = positional.slice(2).join(" ");
    if (!repo || !searchQuery) {
      throw new ValidationError(
        "Missing repo or query",
        "Usage: scoutline repo search <owner/repo> <query>",
      );
    }
  } else if (command === "tree") {
    if (!repo) {
      throw new ValidationError("Missing repo", "Usage: scoutline repo tree <owner/repo>");
    }
    // ADR-0007 AC-6 (T4): tree has NO Output Budget ladder — reject the
    // flag instead of accept-and-drop (it was parsed for every
    // subcommand but never consumed by tree).
    if (flags["max-chars"] !== undefined) {
      // M7 (owner-ruled fix): CommandOptionUnsupportedError — parse-time
      // rejection, no Provider consulted, so the Provider-scoped
      // UnsupportedOptionError wording was a false sentence. Tree keeps
      // the same code/exit; `help` points at the budgeted surfaces.
      throw new CommandOptionUnsupportedError("repo tree", "--max-chars", {
        help: "Budgeted surfaces: repo search, repo read, repo brief. Try `scoutline repo --help`.",
      });
    }
  } else if (command === "read") {
    readPath = positional[2];
    if (!repo || !readPath) {
      throw new ValidationError(
        "Missing repo or path",
        "Usage: scoutline repo read <owner/repo> <path>",
      );
    }
  } else if (command === "brief") {
    // Brief composes tree + search + read into one envelope; only the
    // `<owner/repo>` positional is required (DESIGN D5). The optional
    // `--focus`/`--path`/`--depth`/`--max-chars`/`--no-cache` flags are
    // threaded into the options object below. Parse-level validation for
    // every brief flag VALUE runs HERE, before Provider resolution and
    // the capability preflight, so malformed input surfaces
    // VALIDATION_ERROR uniformly (never UNSUPPORTED_CAPABILITY first):
    // the sealed focus set via `parseBriefFocus`, and strict
    // positive-integer `--depth`/`--max-chars` via the same exported
    // parsers `commands/repo.ts` re-runs for direct handler callers.
    // The raw flag strings are parsed here — NOT `parseInt`-coerced —
    // so `--depth 1.5` and `--max-chars 500x` are errors, not silently
    // truncated to 1 and 500.
    if (!repo) {
      throw new ValidationError("Missing repo", "Usage: scoutline repo brief <owner/repo>");
    }
    // `--no-focus` is meaningless for brief (focus is opt-in via
    // `--focus <list>`) and must fail even when combined with a valid
    // `--focus` — never silently ignored.
    if (flags["no-focus"] === true) {
      throw new ValidationError(
        "--no-focus is not a valid repo brief flag. Use --focus <list> to subset the focus set.",
      );
    }
    // `--focus` is repeatable: parseArgs keeps only the LAST occurrence,
    // so scan argv directly and combine every occurrence in first-seen
    // order — parseBriefFocus dedupes across the combined list. Any
    // valueless occurrence is an error, same as a lone valueless flag.
    const focusOccurrences = collectLongFlagValues(args, "focus");
    if (focusOccurrences.length > 0) {
      if (focusOccurrences.some((v) => v === true)) {
        throw new ValidationError("--focus requires a value.");
      }
      briefFocus = parseBriefFocus(focusOccurrences.join(","));
    }
    const depthRaw = flags.depth;
    if (depthRaw !== undefined) {
      if (depthRaw === true) {
        throw new ValidationError("--depth requires a value.");
      }
      briefDepth = parseBriefDepth(depthRaw);
    }
  } else {
    throw new ValidationError(
      `Unknown repo command: ${command}`,
      'Run "scoutline repo --help" for available commands',
    );
  }

  // Fix-round (review): parse --max-chars BEFORE Provider resolution
  // (same parse-first order as search/read/crawl) so a malformed
  // value is VALIDATION_ERROR regardless of provider state. This
  // single hoisted parse covers search/read/brief; `repo tree`
  // rejected the flag in its own branch above.
  const maxChars = parseMaxCharsFlag(flags);

  // Resolve the effective Provider (DESIGN.md §6, FR-001–FR-005):
  // explicit --provider > SCOUTLINE_PROVIDER > quota-ranked pick.
  // Selection never consults credentials beyond the descriptor
  // `isConfigured` metadata check (FR-003) and never branches on
  // Provider ID; an unknown explicit/env value throws
  // VALIDATION_ERROR here. (PB-T4.)
  const providerId: ProviderId = resolveEffectiveProvider({
    explicitProvider: deps.provider,
    env: deps.env,
    capabilityId: "repository-exploration",
    descriptors: deps.providerDescriptors,
    quotaSnapshot: deps.quotaState,
    routing: deps.routing,
  });

  // Shared Repository execution dependencies. The cache/sleep/random
  // default to the same production values as Search but are kept as
  // separate optional MainDependencies so repository tests can inject
  // isolated in-memory doubles.
  const executionDeps: ExecutionDependencies = {
    cache: deps.repositoryCache,
    sleep: deps.repositorySleep,
    random: deps.repositoryRandom,
    // PB-T2 (usage-ledger DESIGN D7): thread the configured consumption
    // sink + clock so every billable repository operation attempt
    // records (one deps object per handler is correct across fallback
    // candidates — each candidate's cache identity supplies its own
    // provider at emission time).
    ...(deps.consume !== undefined ? { consume: deps.consume } : {}),
    ...(deps.now !== undefined ? { now: deps.now } : {}),
  };

  const language = (flags.language ?? flags.lang) as "en" | "zh" | undefined;
  // ADR-0007 T4: strict positive-integer parse for search/read (the
  // lax parseInt silently coerced `500x` → 500). `repo tree` rejects
  // the flag above; `repo brief` parsed its own strict value earlier
  // (pre-provider, same fix-round order).
  const noCache = flags["no-cache"] === true;
  const treePath = flags.path as string | undefined;
  // #446: a plain decimal spelling only. `parseInt` dropped a trailing
  // suffix (`2x` → 2), so the handler's numeric validator never saw it and
  // the traversal ran at the prefix's depth. Any other spelling is NaN,
  // which that validator already rejects. A value that passes keeps the
  // base's radix-10 integral prefix (`1.5` → 1, the legacy floor): `Number()`
  // would round a long fraction up to the next integer
  // (`0.999999999999999999` → 1) before any validator could see it.
  const depthRaw = flags.depth;
  const depth =
    typeof depthRaw === "string" && /^\+?\d+\.?\d*$/.test(depthRaw.trim())
      ? parseInt(depthRaw, 10)
      : depthRaw
        ? NaN
        : undefined;
  // save-artifacts T4: one save hook for this run (inert unless main wired
  // a save). args = the provider-influencing allow-list only.
  // #551: record the depth THIS verb dispatched. search/read accept the
  // flag but never send it; brief dispatches its own strict parse.
  const dispatchedDepth = command === "tree" ? depth : command === "brief" ? briefDepth : undefined;
  const repoSaveArgs = {
    ...(deps.provider !== undefined ? { provider: deps.provider } : {}),
    ...(deps.fallbackEnabled ? {} : { "no-fallback": true }),
    ...(noCache ? { "no-cache": true } : {}),
    ...(dispatchedDepth !== undefined ? { depth: dispatchedDepth } : {}),
  };
  const save = createSaveArtifactHook(deps, {
    command: "repo",
    outputMode,
    args: repoSaveArgs,
    provider: {
      mode: "single",
      ...(deps.provider !== undefined ? { requested: deps.provider } : {}),
      effective: providerId,
    },
  });

  // Provider-fallback Ticket 02: route every subcommand through the
  // shared executor. All three projections (search/tree/read) share
  // the `repository-exploration` Capability, so a single executor
  // invocation wraps the chosen subcommand.
  return invokeCommand(
    deps.invocation,
    async (context) => {
      const outcome = await executeWithFallback(
        {
          capabilityId: "repository-exploration",
          commandLabel: "repo",
          effectiveProvider: providerId,
          descriptors: deps.providerDescriptors,
          env: deps.env,
          fallbackEnabled: deps.fallbackEnabled,
          writeStderr: (s) => deps.invocation.writeStderr(s),
        },
        async (descriptor) => {
          const adapter = descriptor.create({ env: deps.env });
          const capability = adapter.repository as Parameters<typeof repoSearch>[3]["capability"];
          switch (command) {
            case "search":
              return repoSearch(
                repo,
                searchQuery as string,
                // ADR-0007 T4: maxChars no longer enters the Explorer —
                // the whole-envelope budget runs at the handler seam
                // below (REPO_SEARCH_LADDER).
                { language, noCache },
                { capability, execution: executionDeps },
                context,
              );
            case "tree":
              return repoTree(
                repo,
                { path: treePath, depth, noCache },
                { capability, execution: executionDeps },
                context,
              );
            case "read":
              return repoRead(
                repo,
                readPath as string,
                // ADR-0007 T4: same — the seam owns the projection
                // (REPO_READ_LADDER).
                { noCache },
                { capability, execution: executionDeps },
                context,
              );
            case "brief":
              return repoBrief(
                repo,
                {
                  ...(briefFocus !== undefined ? { focus: briefFocus } : {}),
                  path: treePath,
                  depth: briefDepth,
                  noCache,
                },
                { capability, execution: executionDeps, secrets: deps.secrets },
                context,
              );
            default:
              // Unreachable: the parse-level validation above already
              // rejected unknown subcommands. Keep a defensive throw so
              // the dispatch table stays total.
              throw new ValidationError(
                `Unknown repo command: ${command}`,
                'Run "scoutline repo --help" for available commands',
              );
          }
        },
      );
      // Output Budget T4/T5 (ADR-0007): whole-envelope budget at the
      // handler seam for repo search/read/brief. `repo tree` rejected
      // the flag at parse above. Brief consumed its parsed value ONCE
      // here (T5): `repoBrief` forwards nothing to its probes (raw
      // search/read results compose the envelope) and BRIEF_LADDER
      // shrinks the assembled envelope.
      const budgeted = await applyCommandOutputBudget(outcome.result, maxChars, {
        ladder:
          command === "read"
            ? REPO_READ_LADDER
            : command === "brief"
              ? BRIEF_LADDER
              : REPO_SEARCH_LADDER,
        command: "repo",
        context,
        deps,
        args: repoSaveArgs,
        provider: {
          mode: "single",
          ...(deps.provider !== undefined ? { requested: deps.provider } : {}),
          effective: providerId,
        },
        outputMode,
        rebuild: (projection, result) => {
          const r = result;
          if (r.kind !== "data") return r as CommandResult;
          return { ...r, data: projection } as CommandResult;
        },
      });
      return budgeted;
    },
    outputMode,
    deps.now,
    deps.secrets,
    save,
  );
}

// ---------------------------------------------------------------------------
// Batch manifest runner (batch-runner DESIGN D1, D8)
// ---------------------------------------------------------------------------

const BATCH_HELP = `
Batch - Run a manifest of capability operations across Providers

Usage: scoutline batch <manifest.json|-> [options]

Executes every manifest operation through the SAME handlers a direct
call uses, forced to data mode, through a bounded worker pool. Provider
distribution is the DEFAULT (DESIGN D4): unpinned operations are
assigned round-robin across configured, capable Providers per
capability group, in registry order. Pin an operation with its manifest
"provider" field, or the whole batch with the global --provider flag,
to opt out of distribution.
routing.<capability> preferences are ignored inside batch
(all eligible providers participate; pin to opt out), and search
fan-out is suppressed: every operation is assigned exactly one Provider
and never fans out.

Provider fallback is on by default and a pin does not disable it: each
operation runs the same fallback chain a direct call uses, with its
assignment as the first candidate. An assigned Provider that is not
configured may be skipped; an error eligible for fallback may also move
the operation to the next eligible configured Provider in registry order.
Validation and unexpected errors do not trigger fallback. Pass the
--no-fallback flag, set SCOUTLINE_NO_FALLBACK=1, or set
config.fallbackEnabled to false to use only the assigned Provider;
no fallback notices are written.

Each record's resolvedProvider is the initial assignment (pin or
distribution). It does not change when another Provider serves the
operation: the Provider that served it is named by the "completed via
<provider> (fallback)" notice in the record's stderr. Results[] keeps
manifest order; per-op notices and errors are captured per operation,
never re-emitted live. Process stdout carries exactly ONE write: the
summary envelope.

Manifest (schema v1, strict parse - unknown fields reject):
  {
    "schemaVersion": 1,
    "operations": [
      { "name": "op-1", "command": "search", "input": { "query": "..." } }
    ]
  }

  commands: search, read, research, repo, vision, crawl, map
  op fields: name (unique), command, input, provider? (pin), output?
  - reads the manifest JSON from stdin (the ops themselves never can)

Options:
  --concurrency <n>  Parallel operations (integer 1-8; default 4)
  --fail-fast        Stop scheduling after the first failed operation
  --dry-run          Validate the manifest and preview the full
                     assignment without contacting any provider
  --help             Show this help

Dry run boundary (--dry-run): every operation still gets its resolved
provider (pin or distribution) and its pre-dispatch gates — configured
AND capability-advertised, reason: ready | provider not configured |
capability not advertised — but nothing executes: no transport, no
cache reads or writes, no per-op output files. Per-handler flag
semantics (post-compiler) are not validated in a dry run.
Real-run outputs require a safely owned Linux ext4 or VFAT directory and
procfs. Possible ASCII case collisions require a verified filesystem policy.
Dry runs skip these trust and case-policy checks but retain existing duplicate
checks.

Examples:
  scoutline batch manifest.json
  scoutline batch manifest.json --concurrency 2 --fail-fast
  scoutline --no-fallback batch manifest.json
  cat manifest.json | scoutline batch -
`.trim();

/** Flags `scoutline batch` itself accepts (strict surface; D1). */
const BATCH_FLAGS: ReadonlySet<string> = new Set([
  "help",
  "h",
  "concurrency",
  "fail-fast",
  "dry-run",
]);

/**
 * The real 7-entry handler map (D5): each allowed batch command runs
 * the same handler the main dispatch switch calls, with the runner's
 * per-op spread overriding `provider` (the assignment pin) and
 * `invocation` (the capture adapter).
 */
const BATCH_HANDLERS: Readonly<Record<AllowedBatchCommand, BatchOperationHandler>> = {
  search: handleSearch,
  read: handleRead,
  research: handleResearch,
  repo: handleRepo,
  vision: handleVision,
  crawl: handleCrawl,
  map: handleMap,
};

/**
 * `scoutline batch` handler (batch-runner plan Ticket 4, DESIGN D1).
 *
 * Order of operations: strict flag surface -> help short-circuit ->
 * `--concurrency` gate (D8: integer 1..8, validation never clamping;
 * the runner re-validates the number before the pool) -> manifest read
 * (file, or `-` via the GLOBAL invocation's readStdin, exactly once,
 * before the pool starts - the per-op adapters throw on readStdin so
 * the manifest can never be consulted from an op) -> strict D2 parse
 * -> D4 assignment -> shared runner.
 *
 * Every whole-batch failure (unknown flag, bad concurrency, unreadable
 * manifest, parse/assignment rejection) throws ValidationError BEFORE
 * any stdout write, so the main dispatch catch owns the process-level
 * error envelope (AC1: stderr JSON contract, no summary envelope).
 */
async function handleBatch(
  args: string[],
  outputMode: OutputMode,
  deps: HandlerDependencies,
): Promise<number> {
  const { flags, positional } = parseArgs(args);

  // Unknown flags reject BEFORE the help short-circuit: parseArgs
  // assigns the next non-dash argument as a flag's value, so
  // `batch --frobnicate manifest.json` would otherwise swallow the
  // manifest into the unknown flag, leave `positional` empty, and
  // render help instead of naming the offender.
  for (const key of Object.keys(flags)) {
    if (!BATCH_FLAGS.has(key)) {
      throw new ValidationError(
        `unknown batch flag "--${key}"`,
        'Run "scoutline batch --help" for the accepted flags.',
      );
    }
  }

  // Boolean-only flags never take a value: `--dry-run false` would
  // otherwise silently disable the safety boundary and RUN providers,
  // because the flag value never equals `true`. Same for --fail-fast.
  for (const key of ["fail-fast", "dry-run"]) {
    const value = flags[key];
    if (value !== undefined && value !== true) {
      throw new ValidationError(
        `--${key} is a boolean flag and takes no value`,
        `Pass the bare --${key} to enable it, or omit it.`,
      );
    }
  }

  if (flags.help || flags.h || positional.length === 0) {
    deps.invocation.writeStdout(BATCH_HELP);
    return 0;
  }

  if (positional.length > 1) {
    throw new ValidationError(
      "batch takes exactly one manifest argument (a file path or '-')",
      "Pass the manifest path, or '-' to read it from stdin.",
    );
  }

  // D8 gate at the command seam: the flag arrives as a string (or
  // `true` when valueless); convert and let the runner's own
  // normalizeConcurrency own the integer/range VALIDATION_ERROR, which
  // fires before the pool and before any stdout write.
  let concurrency: number | undefined;
  if (flags.concurrency !== undefined) {
    if (typeof flags.concurrency !== "string") {
      throw new ValidationError(
        `batch concurrency must be an integer between 1 and ${BATCH_MAX_CONCURRENCY}`,
        "Omit --concurrency for the default of 4, or pass an integer in 1..8.",
      );
    }
    concurrency = Number(flags.concurrency);
  }

  // Manifest source (D1): a file path, or `-` for stdin through the
  // GLOBAL invocation adapter (the tools.ts `context.readStdin()`
  // precedent) — read exactly once, before the pool starts. The read
  // happens outside invokeCommand (the runner owns its process
  // effects), directly on the adapter the switch handed in.
  const manifestArg = positional[0] ?? "";
  let manifestText: string;
  if (manifestArg === "-") {
    try {
      manifestText = await deps.invocation.readStdin();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new ValidationError(`failed to read batch manifest from stdin: ${message}`);
    }
  } else {
    try {
      manifestText = await fs.readFile(manifestArg, "utf8");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new ValidationError(`failed to read batch manifest file "${manifestArg}": ${message}`);
    }
  }

  let rawManifest: unknown;
  try {
    rawManifest = JSON.parse(manifestText);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new ValidationError(`batch manifest is not valid JSON: ${message}`);
  }

  const manifest = parseBatchManifest(rawManifest, {
    descriptors: deps.providerDescriptors,
    dirExists: (dir) => existsSync(dir),
    probeOutputCollisions: flags["dry-run"] !== true,
    // #157b: under --isolated, stateful ops reject per-op at parse time.
    // The injected env carries the isolation stamp from main() (the same
    // env view the artifact/cache resolvers read). PR #183 F1: the shared
    // predicate keeps the accepted value set identical to the resolvers'.
    isolated: isIsolatedEnv(deps.env),
  });

  // D4 precedence: per-op pin > global --provider > distribution. The
  // global pin was already extracted from argv by the switch layer.
  const assignments = assignBatchProviders(manifest, {
    descriptors: deps.providerDescriptors,
    env: deps.env,
    globalProvider: deps.provider as ProviderId | undefined,
  });

  const { exitCode } = await runBatch(
    manifest,
    assignments,
    {
      handlerDeps: deps,
      handlers: BATCH_HANDLERS,
      invocation: deps.invocation,
      outputMode,
      now: deps.now,
    },
    {
      ...(concurrency !== undefined ? { concurrency } : {}),
      failFast: flags["fail-fast"] === true,
      dryRun: flags["dry-run"] === true,
    },
  );
  return exitCode;
}

function resolveVisionFlag(flags: Record<string, string | boolean>): boolean | undefined {
  if (flags.vision === false) return false;
  if (flags.vision !== undefined) return true;
  return undefined;
}

async function handleTools(
  args: string[],
  outputMode: OutputMode,
  deps: HandlerDependencies,
): Promise<number> {
  const { flags } = parseArgs(args);

  if (flags.help || flags.h) {
    deps.invocation.writeStdout(TOOLS_HELP);
    return 0;
  }

  return invokeCommand(
    deps.invocation,
    (context) =>
      listTools(
        {
          filter: flags.filter as string,
          full: flags.full === true,
          typescript: flags.typescript === true || flags.ts === true,
          enableVision: resolveVisionFlag(flags),
          env: deps.env,
        },
        context,
      ),
    outputMode,
    deps.now,
    deps.secrets,
  );
}

async function handleTool(
  args: string[],
  outputMode: OutputMode,
  deps: HandlerDependencies,
): Promise<number> {
  const { flags, positional } = parseArgs(args);

  if (flags.help || flags.h || positional.length === 0) {
    deps.invocation.writeStdout(TOOLS_HELP);
    return 0;
  }

  return invokeCommand(
    deps.invocation,
    (context) =>
      showTool(
        positional[0] ?? "",
        { enableVision: resolveVisionFlag(flags), env: deps.env },
        context,
      ),
    outputMode,
    deps.now,
    deps.secrets,
  );
}

async function handleCall(
  args: string[],
  outputMode: OutputMode,
  deps: HandlerDependencies,
  hasBareDryRun: boolean,
): Promise<number> {
  const { flags, positional } = parseArgs(args);

  if (flags.help || flags.h || positional.length === 0) {
    deps.invocation.writeStdout(CALL_HELP);
    return 0;
  }

  return invokeCommand(
    deps.invocation,
    (context) =>
      callTool(
        positional[0] ?? "",
        {
          json: flags.json as string,
          file: flags.file as string,
          stdin: flags.stdin === true,
          dryRun: hasBareDryRun || flags["dry-run"] === true,
          enableVision: resolveVisionFlag(flags),
          env: deps.env,
        },
        context,
      ),
    outputMode,
    deps.now,
    deps.secrets,
  );
}

async function handleDoctor(
  args: string[],
  outputMode: OutputMode,
  deps: HandlerDependencies,
): Promise<number> {
  const { flags } = parseArgs(args);

  if (flags.help || flags.h) {
    deps.invocation.writeStdout(DOCTOR_HELP);
    return 0;
  }

  const noTools = flags["no-tools"] === true;
  const healthProbe = flags["health"] === true;
  // #94 — `--available` filters the report's providers array to
  // availability-"ok" rows. The filter itself lives in
  // buildDiagnosticsReport (availableOnly); only the flag parse
  // happens here.
  const availableOnly = flags["available"] === true;
  // Resolve the effective Provider ID for report metadata, mirroring
  // Search/Vision/quota. Descriptors are intentionally NOT passed here so
  // the report always lists every built-in Provider even when the
  // effective Provider is unconfigured.
  const effectiveProvider = resolveProviderId(deps.provider, deps.env);

  // Cache Module Unification Ticket 03 — Doctor's one-line cache summary.
  // The dispatcher formats the summary here (L1 fix) from `cacheStats()`
  // output; the report builder only embeds the pre-formatted string.
  // `cacheStats()` never throws (it catches all I/O internally); on a
  // missing directory it returns zeros, which still format correctly.
  if (needsFirstRunSetup(deps.env, deps.providerDescriptors, deps.provider)) {
    deps.invocation.writeStderr(`${FIRST_RUN_SETUP}\n`);
  }

  const cacheSummary = formatDoctorCacheSummary(await cacheStats());

  return invokeCommand(
    deps.invocation,
    () =>
      doctor({
        buildReport: () =>
          buildDiagnosticsReport({
            noTools,
            healthProbe,
            availableOnly,
            effectiveProvider,
            descriptors: deps.providerDescriptors,
            env: deps.env,
            sleep: deps.searchSleep,
            random: deps.searchRandom,
            routing: deps.routing,
            cacheSummary,
            // T3b: thread the injected promoter + clock through to the
            // report builder so a successful probe can flip the matching
            // record from `unverified` to `verified`. When the promoter
            // is absent (hermetic test path), Doctor runs without
            // promotion. The write-failure sink surfaces promotion
            // errors as a stderr notice without affecting the exit code.
            verificationPromoter: deps.verificationPromoter,
            now: deps.now ?? Date.now,
            onPromotionError: (providerId, error) => {
              const rawMessage = error instanceof Error ? error.message : String(error);
              const message = redactSecrets(rawMessage, deps.secrets);
              deps.invocation.writeStderr(
                `scoutline: verification promotion failed for "${providerId}": ${String(message)}\n`,
              );
            },
            // PB-T5: thread the snapshot + verification records through
            // to the report builder so each Provider entry carries a
            // `quota` summary (source/freshness) and a `verification`
            // summary. Both are pure state reads; Doctor never
            // live-probes quota. The snapshot appears even under
            // --no-tools (a snapshot read is local state, not
            // transport).
            ...(deps.quotaState !== undefined ? { quotaSnapshot: deps.quotaState } : {}),
            ...(deps.verificationRecords !== undefined
              ? { verificationRecords: deps.verificationRecords }
              : {}),
          }),
      }),
    outputMode,
    deps.now,
    deps.secrets,
  );
}

/**
 * `scoutline cache <stats|clear>` — local cache utility. Like Doctor,
 * it bypasses Provider resolution entirely (no descriptor lookup, no
 * Adapter, no transport). The command surfaces the inventory and clear
 * helpers owned by `src/lib/cache.ts` (Ticket 01) through the
 * presentation-only handlers in `src/commands/cache.ts`.
 */
/**
 * The OWNED judge-settings snapshot of a loaded config: a frozen clone
 * of the parsed judge section. The runtime receives this value, never
 * the loaded config's mutable object, so mutating the source afterwards
 * cannot change the selected route, model or key mid-run.
 */
function snapshotJudgeSettings(value: unknown): JudgeSettings | undefined {
  if (value === undefined) return undefined;
  const parsed = parseJudgeSettings(value);
  const clone: JudgeSettings = { ...parsed };
  for (const route of ["openrouter", "typesafe"] as const) {
    const profile = parsed[route];
    if (profile !== undefined) clone[route] = Object.freeze({ ...profile });
  }
  return Object.freeze(clone);
}

/**
 * Append the stored judge credentials to the ONE shared secret list.
 * Both routes' stored keys join it — including an inactive or
 * overridden one — so no stored credential can reach an outward
 * boundary in clear.
 */
function appendJudgeSecrets(target: string[], config: { judge?: unknown }): void {
  if (config.judge === undefined) return;
  for (const secret of collectJudgeSecrets({}, parseJudgeSettings(config.judge))) {
    if (secret && !target.includes(secret)) target.push(secret);
  }
}

async function handleConfig(
  args: string[],
  outputMode: OutputMode,
  deps: HandlerDependencies,
): Promise<number> {
  const { flags, positional } = parseArgs(args);

  if (flags.help || flags.h || positional.length === 0) {
    deps.invocation.writeStdout(CONFIG_HELP);
    return 0;
  }

  // ONE shared mutable secret list for this command: the config view,
  // the error envelope and the saved output all redact against the
  // SAME array. The stored judge credentials join it as soon as the
  // injected read/update returns a config.
  const sharedSecrets: string[] = [...deps.secrets];

  // Config-store warnings (lenient load-time validation) surface on
  // stderr through the invocation adapter so test harnesses observe
  // them. The messages are our own static strings, not provider-authored.
  const onWarning = (warning: { message: string }): void => {
    deps.invocation.writeStderr(`Warning: ${warning.message}\n`);
  };

  // Config I/O resolves against the INJECTED env (which production
  // derives from process.env, and hermetic tests override with
  // SCOUTLINE_CONFIG_DIR) — never directly against process.env, so the
  // handler never reads or writes outside the invocation's environment.
  const configOptions = {
    filePath: configFilePath(resolveConfigRootPure(deps.env, { homedir: os.homedir() })),
    onWarning,
  };

  const subcommand = positional[0];
  switch (subcommand) {
    case "get":
      if (positional.length > 2) {
        throw new ValidationError(
          `config get takes at most one key (got ${positional.length - 1} arguments).`,
          "Usage: scoutline config get [key]",
        );
      }
      return invokeCommand(
        deps.invocation,
        () =>
          configGetCommand(positional[1], {
            read: async () => {
              const config = await readConfig(configOptions);
              appendJudgeSecrets(sharedSecrets, config);
              return config;
            },
            secrets: () => sharedSecrets,
          }),
        outputMode,
        deps.now,
        sharedSecrets,
      );
    case "set": {
      const setPath = positional[1];
      const setValue = positional[2];
      if (setPath === undefined || setValue === undefined) {
        throw new ValidationError(
          "config set requires a key and a value",
          "Usage: scoutline config set <key> <value>",
        );
      }
      if (positional.length > 3) {
        throw new ValidationError(
          `config set takes exactly a key and a value (got ${positional.length - 1} arguments).`,
          "Usage: scoutline config set <key> <value>",
        );
      }
      return invokeCommand(
        deps.invocation,
        (context) =>
          configSetCommand(setPath, setValue, {
            set: async (path, value) => {
              const updated = await setConfigValue(path, value, configOptions);
              appendJudgeSecrets(sharedSecrets, updated);
              return updated;
            },
            // Registry-mandated enable-time warnings (e.g. the fan-out
            // cost sentence, search-fanout DESIGN D7) ride stderr. The
            // eligibility context lets the fan-out notice name only the
            // routed arms that would actually bill (review fix, PR #36):
            // the same env + registry the search handler resolves its
            // fan-out plan with; the notice layers file-configured keys
            // on top internally via resolveEnvFromConfig.
            notify: context.notice,
            noticeContext: { env: deps.env, descriptors: deps.providerDescriptors },
          }),
        outputMode,
        deps.now,
        sharedSecrets,
      );
    }
    case "unset": {
      const unsetPath = positional[1];
      if (unsetPath === undefined) {
        throw new ValidationError(
          "config unset requires a key",
          "Usage: scoutline config unset <key>",
        );
      }
      if (positional.length > 2) {
        throw new ValidationError(
          `config unset takes exactly one key (got ${positional.length - 1} arguments).`,
          "Usage: scoutline config unset <key>",
        );
      }
      return invokeCommand(
        deps.invocation,
        () =>
          configUnsetCommand(unsetPath, {
            unset: async (path) => {
              const updated = await unsetConfigValue(path, configOptions);
              appendJudgeSecrets(sharedSecrets, updated);
              return updated;
            },
          }),
        outputMode,
        deps.now,
        sharedSecrets,
      );
    }
    default:
      throw new ValidationError(
        `Unknown config command: ${subcommand}`,
        'Run "scoutline config --help" for available commands',
      );
  }
}

/**
 * `scoutline cache <stats|clear|prune>` — local cache utility. Like
 * Doctor, it bypasses Provider resolution entirely (no descriptor
 * lookup, no Adapter, no transport). The command surfaces the inventory
 * and clear helpers owned by `src/lib/cache.ts` (Ticket 01) through the
 * presentation-only handlers in `src/commands/cache.ts`. The `prune`
 * case was added in Cache Prune Ticket 5 and parses `--older-than` /
 * `--provider` / `--capability` flags into the `PruneSelectors` shape
 * the lib expects (DESIGN D2/D3); unknown provider/capability values
 * are intentionally NOT pre-validated against the registry — they
 * filename-match nothing in the response cache while the selector-free
 * tool scan still runs (DESIGN D2/D4). `--provider` may appear before
 * or after the command token: `extractGlobalOptions` strips it either
 * way and this handler recovers it from `deps.provider`. A valueless
 * `--older-than`/`--provider`/`--capability` is a VALIDATION_ERROR. A
 * lock-acquire timeout in the production `pruneCaches` THROWS (DESIGN
 * D5) so the dispatcher's error boundary emits a sanitized stderr
 * envelope with exit 1.
 */
export async function handleCache(
  args: string[],
  outputMode: OutputMode,
  deps: HandlerDependencies,
): Promise<number> {
  const { flags, positional } = parseArgs(args);

  if (flags.help || flags.h || positional.length === 0) {
    deps.invocation.writeStdout(CACHE_HELP);
    return 0;
  }

  const subcommand = positional[0];
  switch (subcommand) {
    case "stats":
      return invokeCommand(
        deps.invocation,
        () =>
          cacheStatsCommand({
            getStats: () => cacheStats() as Promise<CacheStatsReport>,
          }),
        outputMode,
        deps.now,
        deps.secrets,
      );
    case "clear":
      return invokeCommand(
        deps.invocation,
        () =>
          cacheClearCommand({
            clear: () => clearAllCaches() as Promise<CacheClearReport>,
          }),
        outputMode,
        deps.now,
        deps.secrets,
      );
    case "prune": {
      // Parse `--older-than` into milliseconds. A null result is the
      // contract for any unparseable spec (DESIGN D3); surface it as a
      // VALIDATION_ERROR (exit 1) BEFORE entering the command seam so a
      // bad flag never touches the on-disk cache. The flag may be
      // absent (undefined) — in which case the lib falls back to the
      // effective TTL (DESIGN D3) — but if present, it must parse.
      let olderThanMs: number | undefined;
      const rawOlderThan = flags["older-than"];
      if (rawOlderThan !== undefined && rawOlderThan !== true) {
        const parsed = parsePruneDuration(rawOlderThan as string);
        if (parsed === null) {
          throw new ValidationError(
            `Invalid --older-than value "${rawOlderThan}"`,
            "Use one of: Nh, Nm, Ns, or N (seconds). Examples: --older-than 24h, --older-than 30m.",
          );
        }
        olderThanMs = parsed;
      } else if (rawOlderThan === true) {
        // `--older-than` without a value: same parse-level failure mode
        // as `--count` (Fixup D — see `parseAndValidateCount`).
        throw new ValidationError(
          "--older-than requires a value.",
          "Use one of: Nh, Nm, Ns, or N (seconds). Examples: --older-than 24h, --older-than 30m.",
        );
      }
      // parseArgs yields `true` for a value flag with no argument, so
      // the boolean case is real here (bare `--provider`/`--capability`
      // guard below); the cast must keep it, unlike the old
      // `as string | undefined`.
      const provider = flags.provider as string | boolean | undefined;
      const capability = flags.capability as string | boolean | undefined;
      // A value flag parsed as `true` means the user passed a bare
      // `--provider`/`--capability` with no value. Mirror the bare
      // `--older-than` guard above instead of letting the boolean match
      // nothing and silently prune/exchange nothing (review fixup).
      if (provider === true) {
        throw new ValidationError(
          "--provider requires a value.",
          "Pass a Provider id after --provider, e.g. --provider zai.",
        );
      }
      if (capability === true) {
        throw new ValidationError(
          "--capability requires a value.",
          "Pass a capability id after --capability, e.g. --capability search.",
        );
      }
      // `extractGlobalOptions` removes `--provider` (in either position)
      // from the args before `handleCache` sees them and threads the
      // value through `deps.provider`; direct/in-process callers still
      // pass the flag in `args`. Consult both so the selector works via
      // `main` AND via `handleCache(args, ...)` (review P1).
      const providerSelector = typeof provider === "string" ? provider : deps.provider;
      const capabilitySelector = typeof capability === "string" ? capability : undefined;
      // Build the selector shape the lib expects. Undefined flags are
      // omitted so the lib's optional-field contract is preserved. The
      // command seam receives this verbatim; production
      // `cachePruneCommand` and the in-process test double observe the
      // exact same object.
      const selectors: PruneSelectors = {
        ...(olderThanMs !== undefined ? { olderThanMs } : {}),
        ...(providerSelector !== undefined ? { provider: providerSelector } : {}),
        ...(capabilitySelector !== undefined ? { capability: capabilitySelector } : {}),
      };
      // The injected seam is the existing dependency seam (Ticket 5);
      // production wires the on-disk `pruneCaches` from `src/lib/cache.js`
      // via `MainDependencies.pruneCaches` and a `buildHandlerDeps`
      // override. When the seam is absent the dispatcher falls back to
      // the production function so call sites outside `main` continue
      // to work.
      const runPrune = deps.pruneCaches ?? pruneCaches;
      return invokeCommand(
        deps.invocation,
        () =>
          cachePruneCommand({ prune: (s) => runPrune(s) as Promise<CachePruneReport> }, selectors),
        outputMode,
        deps.now,
        deps.secrets,
      );
    }
    default:
      throw new ValidationError(
        `Unknown cache command: ${subcommand}`,
        'Run "scoutline cache --help" for available commands',
      );
  }
}

/**
 * `scoutline usage [--days N] [--provider <id>]` — report the local
 * usage ledger (usage-ledger plan, Ticket 5). Credential-free and
 * read-only: like `cache` it bypasses Provider resolution entirely, and
 * like `handleCache` it keeps the injection-free posture — the ledger
 * path resolves at handler time via
 * `resolveConfigRootPure(deps.env, ...)` (no new `MainDependencies`
 * field, no injected reader object). Production reads
 * `readUsageLedger(resolveUsageLedgerPath(...))` with DEFAULT deps
 * (real reader, no `onWarning`) so DESIGN D8's silent-on-corrupt
 * contract holds: a missing, corrupt, or wrong-version ledger yields an
 * empty window with exit 0 and no stderr noise.
 *
 * Flag contract (DESIGN D8): `--days` must be an integer ≥ 1 (unlike
 * `--count`, 0 is invalid) and defaults to 7; `--provider` must be a
 * known registry id (unknown ids are a VALIDATION_ERROR listing the
 * accepted ids; a known-but-unrecorded id is an empty result, exit 0).
 * `--provider` may appear before or after the command token —
 * `extractGlobalOptions` strips it either way, so the handler recovers
 * it from `deps.provider` (same recovery as `cache prune`).
 */
export async function handleUsage(
  args: string[],
  outputMode: OutputMode,
  deps: HandlerDependencies,
): Promise<number> {
  const { flags } = parseArgs(args);

  if (flags.help || flags.h) {
    deps.invocation.writeStdout(USAGE_HELP);
    return 0;
  }

  // `--days`: positive integer >= 1 (DESIGN D8). parseArgs yields `true`
  // for a valueless flag, so the bare case is guarded separately.
  let windowDays = DEFAULT_USAGE_WINDOW_DAYS;
  const rawDays = flags.days;
  if (rawDays !== undefined) {
    if (rawDays === true) {
      throw new ValidationError(
        "--days requires a value.",
        "Pass a positive integer, e.g. --days 7.",
      );
    }
    const str = typeof rawDays === "string" ? rawDays : String(rawDays);
    // Strict decimal gate (same class as parseAndValidateCount's /^\d+$/):
    // Number() alone would coerce "1e3", "0x0A", " 7", and "7.0" into
    // integers, accepting spellings the documented contract (USAGE_HELP,
    // DESIGN D8 — a decimal integer 1..MAX) does not include.
    if (!/^\d+$/.test(str)) {
      throw new ValidationError(
        `Invalid --days value "${rawDays}"`,
        `--days must be an integer between 1 and ${MAX_USAGE_WINDOW_DAYS}. Examples: --days 7, --days 30.`,
      );
    }
    const parsed = Number(str);
    // Upper bound (review P2): values far beyond the window the ledger
    // can ever hold (retention is 90 days) would otherwise pass and
    // crash the cutoff computation — JS Dates only span ~±100,000,000
    // days, so e.g. --days 1000000000 throws RangeError in usageDayKey.
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_USAGE_WINDOW_DAYS) {
      throw new ValidationError(
        `Invalid --days value "${rawDays}"`,
        `--days must be an integer between 1 and ${MAX_USAGE_WINDOW_DAYS}. Examples: --days 7, --days 30.`,
      );
    }
    windowDays = parsed;
  }

  // `--provider` selector: command-local flag wins over the
  // `deps.provider` fallback (extractGlobalOptions already stripped the
  // global spelling from the rest stream).
  const rawProvider = flags.provider;
  if (rawProvider === true) {
    throw new ValidationError(
      "--provider requires a value.",
      "Pass a Provider id after --provider, e.g. --provider zai.",
    );
  }
  const providerSelector = typeof rawProvider === "string" ? rawProvider : deps.provider;
  if (
    providerSelector !== undefined &&
    !(PROVIDER_IDS as readonly string[]).includes(providerSelector)
  ) {
    throw new ValidationError(
      `Unknown provider "${providerSelector}".`,
      `Accepted provider IDs: ${PROVIDER_IDS.join(", ")}.`,
    );
  }

  // Read the ledger with default deps — real reader, no `onWarning`
  // (silent-on-corrupt, DESIGN D8).
  const configRoot = resolveConfigRootPure(deps.env, { homedir: os.homedir() });
  const ledgerPath = resolveUsageLedgerPath(configRoot);
  const now = deps.now ?? Date.now;
  return invokeCommand(
    deps.invocation,
    () =>
      usageCommand({
        readLedger: () => readUsageLedger(ledgerPath),
        windowDays,
        ...(providerSelector !== undefined ? { provider: providerSelector } : {}),
        now,
      }),
    outputMode,
    deps.now,
    deps.secrets,
  );
}

/**
 * `history` dispatcher (save-artifacts T5): flag/subcommand validation
 * up front, then the pure `historyCommand` through the invocation seam
 * with the artifacts store as the only I/O. The store path resolves
 * against `SCOUTLINE_ARTIFACTS_DIR` / the config root; reads are
 * fail-open (`readLog` never throws) so a missing or corrupt store is
 * an empty inventory, exit 0. FILE_ERROR paths (unknown id, missing
 * master) ride the seam's existing error boundary.
 */
export async function handleHistory(
  args: string[],
  outputMode: OutputMode,
  deps: HandlerDependencies,
  historyLock?: { timeoutMs?: number; setTimeout?: typeof setTimeout },
): Promise<number> {
  const { flags, positional } = parseArgs(args);

  const subcommand = positional[0];
  // Subcommands with their own arg surfaces dispatch BEFORE the generic
  // --help check so `<subcommand> --help` renders the SUBCOMMAND's help
  // (T4's in-handler help check was shadowed by the generic check; T5
  // surfaces the gap — recall's flags live nowhere in HISTORY_HELP).
  if (subcommand === "note") {
    return handleHistoryNote(args, outputMode, deps);
  }
  if (subcommand === "recall") {
    return handleHistoryRecall(args, outputMode, deps);
  }
  if (subcommand === "clear") {
    return handleHistoryClear(args, outputMode, deps, historyLock);
  }
  if (subcommand === "export") {
    return handleHistoryExport(args, outputMode, deps);
  }

  if (flags.help || flags.h) {
    deps.invocation.writeStdout(HISTORY_HELP);
    return 0;
  }

  if (subcommand === undefined) {
    // Bare `scoutline history` is a discovery affordance, not an error.
    deps.invocation.writeStdout(HISTORY_HELP);
    return 0;
  }
  // list / show / stats share this surface (--since/--limit/--command
  // + the show positional). Subcommands with their own arg surfaces
  // (`note` T4, `recall` T5) dispatch ABOVE, before the generic
  // --help check, so each renders its own help.
  if (subcommand !== "list" && subcommand !== "show" && subcommand !== "stats") {
    throw new ValidationError(
      `Unknown history subcommand "${subcommand}".`,
      "Valid subcommands: list, show, stats, note, recall, export, clear.",
    );
  }

  // `--since N` / `--limit N`: strict decimal integers >= 1 (the same
  // gate class as usage `--days` — Number() alone would admit "1e3",
  // " 7", and "7.0" spellings the documented contract excludes).
  let sinceDays: number | undefined;
  const rawSince = flags.since;
  if (rawSince !== undefined) {
    if (rawSince === true) {
      throw new ValidationError(
        "--since requires a value.",
        "Pass a positive integer, e.g. --since 7.",
      );
    }
    const str = String(rawSince);
    if (!/^\d+$/.test(str) || Number(str) < 1) {
      throw new ValidationError(
        `Invalid --since value "${str}".`,
        "--since must be a positive integer, e.g. --since 7.",
      );
    }
    sinceDays = Number(str);
  }

  let limit: number | undefined;
  const rawLimit = flags.limit;
  if (rawLimit !== undefined) {
    if (rawLimit === true) {
      throw new ValidationError(
        "--limit requires a value.",
        "Pass a positive integer, e.g. --limit 20.",
      );
    }
    const str = String(rawLimit);
    if (!/^\d+$/.test(str) || Number(str) < 1) {
      throw new ValidationError(
        `Invalid --limit value "${str}".`,
        "--limit must be a positive integer, e.g. --limit 20.",
      );
    }
    limit = Number(str);
  }

  const rawCommand = flags.command;
  if (rawCommand === true) {
    throw new ValidationError(
      "--command requires a value.",
      "Pass a command name, e.g. --command search.",
    );
  }
  const commandFilter = typeof rawCommand === "string" ? rawCommand : undefined;

  // T6b (DESIGN D5): `--kind save|journal` narrows the list to one
  // entry kind (strict union — anything else is VALIDATION_ERROR, the
  // family's fail-loud gate class); `--repeats` is the boolean opt-in
  // that surfaces repeat-marker rows (markers skipped by default).
  const rawKind = flags.kind;
  if (rawKind === true) {
    throw new ValidationError("--kind requires a value.", "Pass an entry kind: save or journal.");
  }
  let kindFilter: "save" | "journal" | undefined;
  if (rawKind !== undefined) {
    if (rawKind !== "save" && rawKind !== "journal") {
      throw new ValidationError(
        `Invalid --kind value "${rawKind}".`,
        "--kind must be save or journal.",
      );
    }
    kindFilter = rawKind;
  }
  const repeats = flags.repeats === true;

  let requestId: string | undefined;
  if (subcommand === "show") {
    requestId = positional[1];
    if (requestId === undefined) {
      throw new ValidationError(
        "history show requires a requestId.",
        "Run history list to see saved request ids.",
      );
    }
  }

  const dir = resolveArtifactsDir(deps.env);
  const now = deps.now ?? Date.now;
  return invokeCommand(
    deps.invocation,
    (context) =>
      historyCommand({
        subcommand,
        readLog: () => readLog(dir),
        readMaster: async (entry) => {
          try {
            return await fs.readFile(path.join(dir, entry.masterPath), "utf8");
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
            throw error;
          }
        },
        masterSizeOf: async (entry) => {
          try {
            return (await fs.stat(path.join(dir, entry.masterPath))).size;
          } catch {
            return 0;
          }
        },
        notice: context.notice,
        now,
        ...(sinceDays !== undefined ? { sinceDays } : {}),
        ...(limit !== undefined ? { limit } : {}),
        ...(commandFilter !== undefined ? { command: commandFilter } : {}),
        ...(kindFilter !== undefined ? { kind: kindFilter } : {}),
        ...(repeats ? { repeats: true } : {}),
        ...(requestId !== undefined ? { requestId } : {}),
      }),
    outputMode,
    deps.now,
    deps.secrets,
  );
}

/**
 * T4 (`history note`, PRD AC6 / DESIGN D5): the explicit write. Builds
 * ONE full journal entry from hand-supplied fields through the SAME
 * write-seam discipline the always-on path uses — redaction over query
 * + skeleton rows, contentHash over the normalized skeleton, minted
 * requestId — then appends under the write lock (append-only, 0600,
 * log-only: no master file). The provider is a sentinel (`"note"`): a
 * note records work no Provider served, and the routing is not
 * hand-choosable. Config `"journal": false` does NOT suppress an
 * explicit note — the kill-switch governs the ALWAYS-ON posture only;
 * `note` is opt-in by construction.
 */
async function handleHistoryNote(
  args: string[],
  outputMode: OutputMode,
  deps: HandlerDependencies,
): Promise<number> {
  const { flags, positional } = parseArgs(args);

  if (flags.help || flags.h) {
    deps.invocation.writeStdout(HISTORY_NOTE_HELP);
    return 0;
  }

  // --capability <search|read|research> — required, enum-gated (the
  // journal surface's own capability union; note cannot invent one).
  const rawCapability = flags.capability;
  if (rawCapability === undefined || rawCapability === true) {
    throw new ValidationError(
      "history note requires --capability.",
      "Pass one of: search, read, research.",
    );
  }
  if (
    rawCapability !== "search" &&
    rawCapability !== "read" &&
    rawCapability !== "research" &&
    rawCapability !== "science"
  ) {
    throw new ValidationError(
      `Invalid --capability value "${rawCapability}".`,
      "Pass one of: search, read, research, science.",
    );
  }

  // Positional text: the hand-written query (search) or URL
  // (read/research) — exactly one, non-empty.
  const text = positional[1];
  if (text === undefined || text.length === 0) {
    throw new ValidationError(
      "history note requires the note text.",
      "Pass the observation or query as the positional argument.",
    );
  }
  if (positional.length > 2) {
    throw new ValidationError(
      "history note accepts exactly one positional note text; quote multi-word notes.",
      'Multi-word notes must be passed as a single quoted argument, e.g. history note "rust vs go comparison".',
    );
  }

  // --url / --title: repeatable pairs (search: the result list; read:
  // exactly one row; research: the citations). parseArgs keeps the LAST
  // value of a repeated flag, so collect pairs from the raw stream —
  // a note's skeleton is ordered rows, not a last-wins map.
  const rows: { url: string; title: string }[] = [];
  let pendingTitle: { url: string; title: string } | undefined;
  for (let i = 1; i < args.length; i++) {
    if (args[i] === "--url") {
      const url = args[i + 1];
      if (url === undefined || url.length === 0 || url.startsWith("-")) {
        throw new ValidationError("--url requires a value.", "Pass the row url after --url.");
      }
      // Only the most recent URL may receive a title. Until then it titles itself.
      pendingTitle = { url, title: url };
      rows.push(pendingTitle);
      i++;
    } else if (args[i] === "--title") {
      const value = args[i + 1];
      if (value === undefined || value.length === 0 || value.startsWith("-")) {
        throw new ValidationError(
          "--title requires a value.",
          "Pass the row title after --title.",
        );
      }
      if (!pendingTitle) {
        throw new ValidationError(
          "--title requires a preceding --url without a title.",
          "Pass at most one --title after each --url.",
        );
      }
      pendingTitle.title = value;
      pendingTitle = undefined;
      i++;
    }
  }
  // Read skeletons are EXACTLY one row (the T3 validator tooth). A
  // read note with 0 or 2+ --url rows would write an entry its own
  // store rejects — and one invalid entry blanks EVERY later history
  // read (whole-log fail-open). Reject at the command layer: the
  // MUST-FIX log-blanking write hole.
  if (rawCapability === "read" && rows.length !== 1) {
    throw new ValidationError(
      "history note --capability read requires exactly one --url row.",
      "A read skeleton is the single {url,title} fetch identity.",
    );
  }

  // --tags a,b,c — comma-separated, trimmed, empties dropped.
  let tags: string[] | undefined;
  const rawTags = flags.tags;
  if (rawTags !== undefined) {
    if (rawTags === true) {
      throw new ValidationError(
        "--tags requires a value.",
        "Pass a comma-separated list, e.g. --tags followup,reading.",
      );
    }
    tags = String(rawTags)
      .split(",")
      .map((tag) => tag.trim())
      .filter((tag) => tag.length > 0);
  }

  const dir = resolveArtifactsDir(deps.env);
  const now = deps.now ?? Date.now;
  const entry = buildNoteEntry({
    capability: rawCapability,
    query: text,
    rows,
    now,
    secrets: deps.secrets,
    ...(tags !== undefined && tags.length > 0 ? { tags } : {}),
  });

  return invokeCommand(
    deps.invocation,
    () =>
      appendJournalNote(dir, entry).then((entry) => ({
        kind: "data" as const,
        data: {
          schemaVersion: 1,
          requestId: entry.requestId,
          timestamp: entry.timestamp,
          capability: entry.capability,
          query: entry.query,
          tags: entry.tags ?? [],
          rowCount: entry.skeleton.results.length,
        },
        presentations: {
          compact: `journal note recorded: ${entry.requestId} (${entry.capability})`,
          markdown: `journal note recorded: ${entry.requestId} (${entry.capability})`,
          refs: entry.requestId,
          tty: `journal note recorded: ${entry.requestId} (${entry.capability})`,
        },
      })),
    outputMode,
    deps.now,
    deps.secrets,
  );
}

const MAX_HISTORY_CUTOFF_MS = 8_640_000_000_000_000;

/**
 * Parse an ISO-8601 date or epoch-ms cutoff for `history recall --as-of`
 * and `history export --since`, rejecting missing values, calendar
 * overflows, and finite numbers outside the ECMAScript Date range
 * (`±8_640_000_000_000_000` ms) with `VALIDATION_ERROR` before reading
 * history.
 */
function parseHistoryCutoff(
  raw: string | boolean,
  flag: string,
  help: string,
): number {
  if (raw === true) {
    throw new ValidationError(`${flag} requires a value.`, help);
  }
  const str = String(raw);
  const parsed = /^\d+$/.test(str) ? Number(str) : Date.parse(str);
  if (
    !Number.isFinite(parsed) ||
    isCalendarOverflow(str) ||
    parsed < -MAX_HISTORY_CUTOFF_MS ||
    parsed > MAX_HISTORY_CUTOFF_MS
  ) {
    throw new ValidationError(`Invalid ${flag} value "${str}".`, help);
  }
  return parsed;
}

/**
 * T5 (`history recall`, PRD AC4 / DESIGN D4): lexical recollection over
 * the recorded journal corpus. Pure scoring over `readLog` — the ONLY
 * I/O — so recall makes zero network calls, opens zero master files,
 * and never touches the response cache (owner: no re-fetch, ever).
 * Fail-open on a missing store (empty results, exit 0, one stderr
 * orientation line via the notice seam). The store is never written.
 */
async function handleHistoryRecall(
  args: string[],
  outputMode: OutputMode,
  deps: HandlerDependencies,
): Promise<number> {
  const { flags, positional } = parseArgs(args);

  if (flags.help || flags.h) {
    deps.invocation.writeStdout(HISTORY_RECALL_HELP);
    return 0;
  }

  // Recall text: the positional (after the subcommand token), required.
  const text = positional[1];
  if (text === undefined || text.length === 0) {
    throw new ValidationError(
      "history recall requires the recall text.",
      'Pass what to re-find as the positional argument, e.g. history recall "rust vs go".',
    );
  }
  // Review round (macroscope): extra positionals were silently dropped
  // (`recall rust go` searched only "rust") — the note guard's class.
  if (positional.length > 2) {
    throw new ValidationError(
      "history recall accepts exactly one positional recall text; quote multi-word queries.",
      'Multi-word recall text must be passed as a single quoted argument, e.g. history recall "rust vs go".',
    );
  }

  // --limit N: the family's strict decimal gate (same class as list's
  // --since/--limit — Number() alone would admit "1e3" spellings).
  let limit: number | undefined;
  const rawLimit = flags.limit;
  if (rawLimit !== undefined) {
    if (rawLimit === true) {
      throw new ValidationError(
        "--limit requires a value.",
        "Pass a positive integer, e.g. --limit 20.",
      );
    }
    const str = String(rawLimit);
    if (!/^\d+$/.test(str) || Number(str) < 1) {
      throw new ValidationError(
        `Invalid --limit value "${str}".`,
        "--limit must be a positive integer, e.g. --limit 20.",
      );
    }
    limit = Number(str);
  }

  // --capability <search|read|research>: the journal surface's own
  // capability union (recall cannot invent one); fail-open 0 on a
  // corpus with no match for it.
  let capability: "search" | "read" | "research" | "science" | undefined;
  const rawCapability = flags.capability;
  if (rawCapability !== undefined) {
    if (rawCapability === true) {
      throw new ValidationError(
        "--capability requires a value.",
        "Pass one of: search, read, research.",
      );
    }
    if (
      rawCapability !== "search" &&
      rawCapability !== "read" &&
      rawCapability !== "research" &&
      rawCapability !== "science"
    ) {
      throw new ValidationError(
        `Invalid --capability value "${rawCapability}".`,
        "Pass one of: search, read, research, science.",
      );
    }
    capability = rawCapability;
  }

  // --as-of <date>: ISO-8601 or epoch-ms; the INCLUSIVE upper bound on
  // entry timestamps (boundary-pinned: ≤, not <). Invalid dates are
  // VALIDATION_ERROR, never silently "now" — a day that does not exist
  // or a finite epoch outside the JavaScript Date range included.
  let asOf: number | undefined;
  const rawAsOf = flags["as-of"];
  if (rawAsOf !== undefined) {
    asOf = parseHistoryCutoff(
      rawAsOf,
      "--as-of",
      "Pass an ISO-8601 date or epoch-ms, e.g. --as-of 2026-09-01T00:00:00Z.",
    );
  }

  const dir = resolveArtifactsDir(deps.env);
  const now = deps.now ?? Date.now;
  return invokeCommand(
    deps.invocation,
    (context) =>
      historyRecallCommand({
        readLog: () => readLog(dir),
        notice: context.notice,
        text,
        ...(asOf !== undefined ? { asOf } : {}),
        ...(capability !== undefined ? { capability } : {}),
        ...(limit !== undefined ? { limit } : {}),
      }),
    outputMode,
    now,
    deps.secrets,
  );
}

/**
 * T6a (`history clear`, PRD AC7 / DESIGN D5): the valve — history's
 * first MUTATING subcommand. Bare clear rewrites the log to remove the
 * JOURNAL kind only (full entries + repeat markers; the fast-refilling
 * layer); `--all` extends the wipe to save entries AND their master
 * files. The rewrite runs inside the artifacts write lock via
 * `clearArtifactsLog`; a corrupt pre-state reads fail-open EMPTY so the
 * clear still succeeds. `--all` is the ONLY accepted flag — everything
 * else is VALIDATION_ERROR BEFORE any mutation. Journaling and the
 * response cache are untouched (cache clear is a different command).
 */
async function handleHistoryClear(
  args: string[],
  outputMode: OutputMode,
  deps: HandlerDependencies,
  lock?: { timeoutMs?: number; setTimeout?: typeof setTimeout },
): Promise<number> {
  const { flags, positional } = parseArgs(args);

  if (flags.help || flags.h) {
    deps.invocation.writeStdout(HISTORY_CLEAR_HELP);
    return 0;
  }

  // `--all` is the ONLY accepted flag; every other flag (and any
  // positional beyond the subcommand) is a family-convention
  // VALIDATION_ERROR BEFORE the store is touched. `--all` is boolean —
  // parseArgs binds the next non-dash token as its value, so `--all
  // stray` must not silently degrade to journal scope.
  if (flags.all !== undefined && flags.all !== true) {
    throw new ValidationError(
      "--all is a boolean flag and takes no value.",
      "Valid form: scoutline history clear [--all].",
    );
  }
  const all = flags.all === true;
  const known = new Set(["help", "h", "all"]);
  const unknown = Object.keys(flags).filter((key) => !known.has(key));
  if (unknown.length > 0 || positional.length > 1) {
    const detail = positional.length > 1 ? `"${positional[1]}"` : `--${unknown[0]}`;
    throw new ValidationError(
      `Unexpected argument ${detail} for history clear.`,
      "Valid form: scoutline history clear [--all].",
    );
  }

  const dir = resolveArtifactsDir(deps.env);
  const now = deps.now ?? Date.now;
  return invokeCommand(
    deps.invocation,
    (context) =>
      historyClearCommand({
        dir,
        all,
        now,
        notice: context.notice,
        ...(lock !== undefined
          ? {
              lock: {
                ...(lock.timeoutMs !== undefined ? { timeoutMs: lock.timeoutMs } : {}),
                ...(lock.setTimeout !== undefined ? { setTimeout: lock.setTimeout } : {}),
              },
            }
          : {}),
      }),
    outputMode,
    now,
    deps.secrets,
  );
}

/**
 * T6c (`history export`, PRD AC5 / DESIGN D5): the dossier renderer.
 * Pure markdown over the filtered FULL journal entries — readLog is
 * the only content I/O; saveRef'd masters get an EXISTENCE stat only
 * (content never read). Zero network, zero cache reads (owner: no
 * re-fetch, ever). Fail-open: a missing store is a header-only
 * dossier, exit 0. `--since` is the ONLY flag (strict known-flag set,
 * the clear convention) — no output writing; the dossier is stdout
 * data (no family precedent for read-only commands writing documents
 * to disk; the `--out` door stays shut — YAGNI).
 */
async function handleHistoryExport(
  args: string[],
  outputMode: OutputMode,
  deps: HandlerDependencies,
): Promise<number> {
  const { flags, positional } = parseArgs(args);

  if (flags.help || flags.h) {
    deps.invocation.writeStdout(HISTORY_EXPORT_HELP);
    return 0;
  }

  // `--since <date>`: ISO-8601 or epoch-ms, the INCLUSIVE lower bound
  // on entry timestamps (recall's --as-of parser class; invalid dates
  // are VALIDATION_ERROR, never silently "forever").
  let since: number | undefined;
  const rawSince = flags["since"];
  if (rawSince !== undefined) {
    since = parseHistoryCutoff(
      rawSince,
      "--since",
      "Pass an ISO-8601 date or epoch-ms, e.g. --since 2026-09-01.",
    );
  }

  // Strict flag set + no positionals — export takes no identity args
  // (the family-convention gate BEFORE the store is read).
  const known = new Set(["help", "h", "since"]);
  const unknown = Object.keys(flags).filter((key) => !known.has(key));
  if (unknown.length > 0 || positional.length > 1) {
    const detail = positional.length > 1 ? `"${positional[1]}"` : `--${unknown[0]}`;
    throw new ValidationError(
      `Unexpected argument ${detail} for history export.`,
      "Valid form: scoutline history export [--since <date>].",
    );
  }

  const dir = resolveArtifactsDir(deps.env);
  const now = deps.now ?? Date.now;
  const readArtifactsLog = deps.readArtifactsLog ?? readLog;
  // Review r3 (P1): ONE memoized log read per export — the save-entry
  // index below and the renderer consume the same ReadLogResult, so a
  // saveRef'd export performs 1 read total, not 1 per row (the old
  // per-call `readLog(dir)` inside masterExists made export O(N²) in
  // log reads). Content stays read-only over the network — the only
  // other I/O is LOCAL master reads (the log already points at them).
  const memoized = await readArtifactsLog(dir);
  const saveEntriesById = new Map<string, { readonly masterPath: string }>();
  for (const entry of memoized.log.entries) {
    const e = entry as unknown as Record<string, unknown>;
    if (e.kind === "save" && typeof e.requestId === "string" && typeof e.masterPath === "string") {
      // FIRST match wins, matching the pre-refactor `entries.find()`
      // contract (review batch 2: .set() per entry had flipped this to
      // last-wins). Duplicates are rare — newRequestId has a random
      // tail and writeArtifact refuses overwrites — but the selection
      // semantics are pinned.
      if (!saveEntriesById.has(e.requestId as string)) {
        saveEntriesById.set(e.requestId as string, { masterPath: e.masterPath as string });
      }
    }
  }
  return invokeCommand(
    deps.invocation,
    (context) =>
      historyExportCommand({
        readLog: () => Promise.resolve(memoized),
        // Review batch 3 (issue 3): read the saveRef'd master's body
        // from disk when present (the durable local copy the log
        // points at — never a network/cache re-fetch). Absent or
        // unreadable both degrade to the dossier's (missing) note.
        masterExists: async (saveRequestId) => {
          const save = saveEntriesById.get(saveRequestId);
          if (save === undefined) return false;
          try {
            return await fs.readFile(path.join(dir, save.masterPath), "utf8");
          } catch {
            return false;
          }
        },
        notice: context.notice,
        now,
        ...(since !== undefined ? { since } : {}),
      }),
    outputMode,
    now,
    deps.secrets,
  );
}


// ---------------------------------------------------------------------------
// investigate-pipeline T6 (ADR-0013): the CLI wiring for the local
// investigation pipeline. Mirrors handleSearch's ORDER — valueless-flag
// guards BEFORE the help-gate, count-class validation BEFORE provider
// resolution — and hands the parsed controls to commands/investigate.ts
// (T4/T5), which owns the plan → fan-out → merge → read → pack
// orchestration. The command is NOT routed through executeWithFallback:
// it owns its provider grid through resolveFanoutPlan tiers (D3).
// ---------------------------------------------------------------------------

/**
 * Strict positive-integer parse for `--sources` (the parseAndValidateCount
 * class — not the lax parseInt idiom). Parse-level, before the help-gate
 * is bypassed and before provider resolution, so a bad value is
 * VALIDATION_ERROR regardless of credentials or provider state.
 */
export function parseAndValidateSources(raw: unknown): number | undefined {
  if (raw === undefined || raw === "") return undefined;
  if (raw === true) {
    throw new ValidationError(
      "--sources requires a value.",
      "Use a positive integer (e.g. --sources 5).",
    );
  }
  const str = typeof raw === "string" ? raw : String(raw);
  if (!/^\d+$/.test(str)) {
    throw new ValidationError(
      `Invalid --sources value "${str}": must be a positive integer`,
      "Use a positive integer (e.g. --sources 5).",
    );
  }
  const parsed = Number(str);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new ValidationError(
      `Invalid --sources value "${str}": must be a positive safe integer`,
      "Use a positive integer (e.g. --sources 5).",
    );
  }
  return parsed;
}

function writeJudgeDisabledNotice(invocation: CommandInvocationAdapter): void {
  invocation.writeStderr("semantic judging disabled; enable with SCOUTLINE_JUDGE_TRANSMIT=1 or run `scoutline init`\n");
}

async function handleInvestigate(
  args: string[],
  outputMode: OutputMode,
  deps: HandlerDependencies,
): Promise<number> {
  const { flags, positional } = parseArgs(args);

  // Workflow mode (v3 consumer public integration, EXPERIMENTAL):
  // `--workflow <file|->` runs ONE reviewed v3 consumer workflow from a
  // bounded JSON document. Mutually exclusive with plain mode, the
  // requirements modes and the caller modes; every guard below fires
  // BEFORE any input read or runtime construction.
  if (flags.workflow !== undefined) {
    if (deps.requirementsRefreshSuppressed !== undefined) deps.requirementsRefreshSuppressed.value = true;
    if (args.filter((arg) => arg === "--workflow").length !== 1) {
      throw new ValidationError("Pass exactly one --workflow source.");
    }
    if (flags.requirements !== undefined || flags["requirements-json"] !== undefined) {
      throw new ValidationError(
        "--workflow and --requirements/--requirements-json are mutually exclusive.",
        "Pass exactly one investigation mode.",
      );
    }
    if (flags["caller-request"] !== undefined || flags["caller-request-json"] !== undefined) {
      throw new ValidationError(
        "--workflow and --caller-request/--caller-request-json are mutually exclusive.",
        "Pass exactly one investigation mode.",
      );
    }
    const workflowArg = args.indexOf("--workflow");
    const dashStdin = flags.workflow === true && args[workflowArg + 1] === "-" &&
      positional.length === 1 && positional[0] === "-";
    if (positional.length > 0 && !dashStdin) {
      throw new ValidationError(
        "investigate --workflow does not accept a positional question; the workflow document's request is authoritative.",
        "Move the inputs into the workflow document.",
      );
    }
    const PLAIN_MODE_ONLY = [
      "verify",
      "synthesize",
      "context",
      "sources",
      "max-chars",
      "depth",
      "arms",
      "budget-tokens",
      "context-stdin",
      "no-journal",
    ] as const;
    for (const flag of PLAIN_MODE_ONLY) {
      if (flags[flag] !== undefined) {
        throw new ValidationError(
          `--${flag} is a plain-mode (EvidencePack) control and cannot combine with --workflow.`,
          "Drop it, or run plain mode: investigate <question>.",
        );
      }
    }
    // The common parser supplies cache:false in addition to no-cache:true.
    const derivedNoCache = flags.cache === false && args.includes("--no-cache") && !args.includes("--cache");
    if (Object.keys(flags).some((key) =>
      key !== "workflow" && key !== "no-cache" && !(key === "cache" && derivedNoCache))) {
      throw new ValidationError("Unsupported workflow flag. See investigate --workflow --help.");
    }
    if (!dashStdin && (typeof flags.workflow !== "string" || flags.workflow === "")) {
      throw new ValidationError(
        "--workflow requires a file path or '-' for stdin.",
        "Pass --workflow <path> or --workflow -.",
      );
    }
    const source = dashStdin
      ? ({ kind: "stdin" } as const)
      : ({ kind: "file", path: flags.workflow as string } as const);

    // ONE captured credential basis (the requirements-lane pattern):
    // invocation provider secrets + the explicit direct-judge credential,
    // with runtime/producer secrets joined through the handler's sink the
    // moment they exist — the SAME live array reaches the projection, the
    // error boundary and the save hook, so redaction can never act twice
    // over a different basis.
    const workflowSecrets: string[] = [
      ...new Set([
        ...deps.secrets,
        ...(typeof deps.env?.TYPESAFE_API_KEY === "string" && deps.env.TYPESAFE_API_KEY !== ""
          ? [deps.env.TYPESAFE_API_KEY]
          : []),
      ]),
    ];
    const workflowRouting = {
      mode: "single" as const,
      ...(deps.provider !== undefined ? { requested: deps.provider } : {}),
      ...(deps.provider === undefined && deps.env?.SCOUTLINE_PROVIDER !== undefined
        ? { requested: deps.env.SCOUTLINE_PROVIDER as string }
        : {}),
      effective: deps.provider ?? "zai",
    };
    let localAudit = false;
    const workflowSave = createSaveArtifactHook(deps, {
      command: "investigate",
      outputMode,
      args: {
        ...(deps.provider !== undefined ? { provider: deps.provider } : {}),
        ...(flags["no-cache"] !== undefined ? { "no-cache": true } : {}),
        workflow: true,
      },
      get provider() { return localAudit ? { mode: "local" as const } : workflowRouting; },
    });
    let usedProviderAcquisition = false;
    const workflowDeps: InvestigateRequirementsDeps = {
      onJudgeDisabled: () => writeJudgeDisabledNotice(deps.invocation),
      onProviderAcquisition: () => { usedProviderAcquisition = true; },
      onResolvedProvider: (provider) => {
        workflowRouting.effective = provider;
      },
      onRuntimeSecrets: (secrets) => {
        for (const secret of secrets) {
          if (typeof secret === "string" && secret !== "" && !workflowSecrets.includes(secret)) {
            workflowSecrets.push(secret);
          }
        }
      },
      readFile: (path) => readRequirementsFileBounded(path, MAX_REQUIREMENTS_BYTES_HANDLER),
      readStdin: (signal) => deps.invocation.readStdin(MAX_REQUIREMENTS_BYTES_HANDLER, signal),
      ...(deps.requirementsUserInterrupt !== undefined
        ? { registerUserInterrupt: deps.requirementsUserInterrupt }
        : typeof process !== "undefined" && typeof process.on === "function" ? {
            registerUserInterrupt: (onInterrupt: () => void) => {
              process.on("SIGINT", onInterrupt);
              return () => process.removeListener("SIGINT", onInterrupt);
            },
          } : {}),
      now: deps.now ?? Date.now,
      ...(deps.requirementsRuntime !== undefined ? { requirementsRuntime: deps.requirementsRuntime } : {}),
    };
    const workflowHost = {
      env: deps.env,
      secrets: workflowSecrets,
      ...(deps.provider !== undefined ? { provider: deps.provider } : {}),
      noCache: flags["no-cache"] !== undefined,
      cache: deps.searchCache,
      sleep: deps.searchSleep,
      random: deps.searchRandom,
      routing: deps.routing,
      quotaState: deps.quotaState,
      readQuotaSnapshot: deps.readRequirementsQuotaSnapshot,
      providerDescriptors: deps.providerDescriptors,
      judgeSettings: deps.judgeSettings,
    };
    const workflowExitCode = await invokeCommand(
      deps.invocation,
      () =>
        handleInvestigateWorkflow({ source }, workflowDeps, workflowHost, {
          basis: workflowSecrets,
          onLocalAudit: () => { localAudit = true; },
        }),
      outputMode,
      undefined,
      workflowSecrets,
      workflowSave,
      undefined,
      finalizeWorkflowData,
    );
    // The ordinary quota cadence is separate from this workflow's usage
    // ledger. Local, cache-only, unsuccessful and judge-only runs stay quiet.
    if (workflowExitCode === 0 && usedProviderAcquisition && deps.requirementsRefreshSuppressed !== undefined) {
      deps.requirementsRefreshSuppressed.value = false;
    }
    return workflowExitCode;
  }

  // Requirements mode (unified-investigation public-command-integration,
  // EXPERIMENTAL): --requirements <path|-> / --requirements-json '<json>'
  // delegate to the requirements handler BEFORE any plain-mode guard so
  // plain-question semantics (ADR-0013) stay byte-identical. Mutually
  // exclusive flags; the requirements document's question is
  // authoritative — a positional question and plain-mode-only controls
  // reject as mode conflicts here.
  if (flags.requirements !== undefined || flags["requirements-json"] !== undefined) {
    // Owned interruption from the DISPATCHER's requirements branch start
    // (final closure): registration must precede input reading AND any
    // main() preflight the lane performs, so an interrupt during
    // preflight settles 130 instead of dying (or hanging) mid-preflight.

    // Requirements-lane preflight ownership (cold-review finding 3):
    // every throw from this branch — the synchronous mode/flag guards
    // below AND the handler's document/consent/supplier preflight —
    // marks the invocation cell so main's after-command quota
    // due-refresh (the only incidental network the dispatcher adds)
    // stays suppressed for the rejected run. Plain-mode behavior is
    // untouched: the cell is cleared at every main() entry and set
    // only inside this branch.
    try {
      if (flags.requirements !== undefined && flags["requirements-json"] !== undefined) {
        throw new ValidationError(
          "--requirements and --requirements-json are mutually exclusive.",
          "Pass exactly one requirements source.",
        );
      }
      // `--requirements -` : parseArgs treats a bare `-` as flag-like, so
      // the flag lands as `true` and the dash in positional — the batch
      // manifest precedent. Exactly that one positional is stdin; anything
      // else is a rejected positional question.
      const dashStdin =
        flags.requirements === true && positional.length === 1 && positional[0] === "-";
      if (positional.length > 0 && !dashStdin) {
        throw new ValidationError(
          "investigate --requirements does not accept a positional question; the requirements document's question is authoritative.",
          "Move the question into the requirements document, or run plain mode: investigate <question>.",
        );
      }
      // Correction finding 6: the FULL promised plain-mode control set
      // rejects with VALIDATION_ERROR before input/runtime work — the
      // five lane controls plus investigate's designed-rejected trio and
      // the search-only spelling. The two-spelling contract maps --no-X
      // to both flags, so both spellings reject; nothing is
      // accepted-and-dropped, and the strict-allowlist UNKNOWN_ERROR
      // path can never mask these (they are allowlisted for plain mode).
      const PLAIN_MODE_ONLY = [
        "verify",
        "synthesize",
        "context",
        "sources",
        "max-chars",
        "depth",
        "arms",
        "budget-tokens",
        "context-stdin",
        "no-journal",
      ] as const;
      for (const flag of PLAIN_MODE_ONLY) {
        if (flags[flag] !== undefined) {
          throw new ValidationError(
            `--${flag} is a plain-mode (EvidencePack) control and cannot combine with --requirements.`,
            "Drop it, or run plain mode: investigate <question>.",
          );
        }
      }
      const inline = flags["requirements-json"];
      const source =
        flags.requirements !== undefined
          ? dashStdin
            ? ({ kind: "stdin" } as const)
            : (() => {
                const target = flags.requirements;
                if (typeof target !== "string" || target === "") {
                  throw new ValidationError(
                    "--requirements requires a file path or '-' for stdin.",
                    "Pass --requirements <path> or --requirements -.",
                  );
                }
                return { kind: "file", path: target } as const;
              })()
          : (() => {
              if (typeof inline !== "string" || inline === "") {
                throw new ValidationError(
                  "--requirements-json requires a JSON string argument.",
                  "Pass --requirements-json '<json>'.",
                );
              }
              return { kind: "inline", value: inline } as const;
            })();

      // Requirements-save wiring (correction finding 7): the same
      // createSaveArtifactHook the plain lane uses — master/index/export
      // semantics, complete AND partial (partial exits 1 AFTER the save
      // hook runs inside invokeCommand, so --save delivers the artifact
      // for both outcomes). args record the lane's actual controls.
      const reqSaveArgs = {
        ...(deps.provider !== undefined ? { provider: deps.provider } : {}),
        ...(flags["no-cache"] !== undefined ? { "no-cache": true } : {}),
        requirements: true,
      };
      // Save provenance (cold-review finding 6): requested = the caller's
      // pin or env door; effective = the runtime's ACTUAL resolved
      // supplier (captured from the runtime context when the injected
      // factory exposes it, else the dispatcher-side resolver answer).
      // The save hook's effective overrides below repair it with the
      // served supplier at write time when a capture cell exists.
      // Save provenance (cold-review finding 6): requested = the
      // caller's pin or env door; effective starts at the dispatcher's
      // resolver answer and is REPLACED by the handler's actual resolved
      // supplier (the save hook reads this object at write time, which
      // happens after the behavior returned).
      const requirementsRouting = {
        mode: "single" as const,
        ...(deps.provider !== undefined ? { requested: deps.provider } : {}),
        ...(deps.provider === undefined && deps.env?.SCOUTLINE_PROVIDER !== undefined
          ? { requested: deps.env.SCOUTLINE_PROVIDER as string }
          : {}),
        effective: deps.provider ?? "zai",
      };
      const reqSave = createSaveArtifactHook(deps, {
        command: "investigate",
        outputMode,
        args: reqSaveArgs,
        provider: requirementsRouting as Parameters<typeof createSaveArtifactHook>[1]["provider"],
      });

      // Merged redaction basis for THIS lane, assembled locally (cold-
      // review findings 2/3, no shared-seam change): the invocation's
      // provider secrets PLUS the explicit direct-judge credential,
      // before any requirements error can be formatted. The handler's
      // runtime-secret sink pushes runtime/producer secrets into the
      // SAME array once the runtime exists, so the error, output and
      // save boundaries all consume one list.
      const requirementsSecrets: string[] = [
        ...new Set([
          ...deps.secrets,
          ...(typeof deps.env?.TYPESAFE_API_KEY === "string" && deps.env.TYPESAFE_API_KEY !== ""
            ? [deps.env.TYPESAFE_API_KEY]
            : []),
        ]),
      ];
      const reqDeps: InvestigateRequirementsDeps = {
        onJudgeDisabled: () => writeJudgeDisabledNotice(deps.invocation),
        onResolvedProvider: (provider) => {
          requirementsRouting.effective = provider;
        },
        onRuntimeSecrets: (secrets) => {
          for (const secret of secrets) {
            if (typeof secret === "string" && secret !== "" && !requirementsSecrets.includes(secret)) {
              requirementsSecrets.push(secret);
            }
          }
        },
        // Owned interruption (correction 7): bridge the host process's
        // SIGINT into the run for the requirements lane only — the
        // registrar removes itself at run exit, so no listener leaks
        // into subsequent commands in embedded callers. The dev/test
        // adapters omit the field and stay un-bridged.
        // Incremental bounded file read (correction finding 4): fd reader
        // with maxBytes+1 detection and guaranteed close — never an
        // unbounded whole-file buffer before the ceiling check.
        readFile: (path) => readRequirementsFileBounded(path, MAX_REQUIREMENTS_BYTES_HANDLER),
        // Carries the owned interruption so the compiled bin's real
        // stdin subscription is DISPOSED on interrupt — an open pipe
        // with no EOF then settles 130 instead of hanging until killed.
        readStdin: (signal) => deps.invocation.readStdin(MAX_REQUIREMENTS_BYTES_HANDLER, signal),
        // Caller-provided interrupt registrar wins (tests drive the
        // owned-signal lifecycle directly); default is the process
        // SIGINT bridge below.
        // Production registrar: the handler's owned signal (the deps
        // override remains for callers/tests driving it directly).
        ...(deps.requirementsUserInterrupt !== undefined
          ? { registerUserInterrupt: deps.requirementsUserInterrupt }
          : typeof process !== "undefined" && typeof process.on === "function" ? {
              registerUserInterrupt: (onInterrupt: () => void) => {
                process.on("SIGINT", onInterrupt);
                return () => process.removeListener("SIGINT", onInterrupt);
              },
            } : {}),
        now: deps.now ?? Date.now,
        ...(deps.requirementsRuntime !== undefined ? { requirementsRuntime: deps.requirementsRuntime } : {}),
      };
      // Requirements-mode selection inputs (correction finding 1): the
      // handler resolves the effective provider through main's OWN
      // precedence (explicit pin > env door > routing > quota-rank >
      // zai compat) — never a requirements-only Tavily default.
      const reqHost = {
        env: deps.env,
        // Findings 2/3: the invocation's provider secret list joins the
        // runtime/explicit-judge/producer secrets as the ONE merged
        // redaction basis at every boundary (projection, error, save).
        secrets: requirementsSecrets,
        ...(deps.provider !== undefined ? { provider: deps.provider } : {}),
        noCache: flags["no-cache"] !== undefined,
        cache: deps.searchCache,
        sleep: deps.searchSleep,
        random: deps.searchRandom,
        routing: deps.routing,
        quotaState: deps.quotaState,
        readQuotaSnapshot: deps.readRequirementsQuotaSnapshot,
        providerDescriptors: deps.providerDescriptors,
        // The SAME owned judge snapshot the requirements lane uses.
        judgeSettings: deps.judgeSettings,
      };
      const requirementsExitCode = await invokeCommand(
        deps.invocation,
        async () => {
          try {
            return await handleInvestigateRequirements({ source }, reqDeps, reqHost);
          } catch (error) {
            // invokeCommand formats this error itself (it never
            // rethrows); the request-local refresh disposition is set
            // HERE so the zero-HTTP contract holds for the whole
            // invocation, including the swallowed-error path.
            if (deps.requirementsRefreshSuppressed !== undefined) deps.requirementsRefreshSuppressed.value = true;
            throw error;
          }
        },
        outputMode,
        undefined,
        requirementsSecrets,
        reqSave,
        undefined,
        finalizeWorkflowData,
      );
      // The requirements lane owns its own save hook (above); journaling
      // stays off this experimental lane (the no-journal control is
      // rejected above with the rest).
      return requirementsExitCode;
    } catch (error) {
      if (deps.requirementsRefreshSuppressed !== undefined) deps.requirementsRefreshSuppressed.value = true;
      throw error;
    }
  }

  // Valueless --context guard BEFORE the help-gate (the handleSearch
  // D1 placement pin): parseArgs records `true` for a valueless flag,
  // so without this check `investigate --context` would short-circuit
  // to HELP + exit 0 with the malformed flag silently swallowed.
  if (flags.context === true) {
    throw new ValidationError(
      "--context requires a value.",
      "Pass a file path: --context <path>.",
    );
  }

  // PRD AC-1 pins the accepted controls exactly; --context-stdin is NOT
  // investigate's (search-only spelling — the question's pipes and
  // --context cover the sub-query sources). Rejected explicitly, never
  // accepted-and-dropped; before the help-gate like every other
  // valueless/malformed-flag guard here.
  if (flags["context-stdin"] !== undefined) {
    throw new ValidationError(
      "investigate has no --context-stdin flag.",
      "Pipe sub-queries with | in the question, or pass --context <path> (see `scoutline investigate --help`).",
    );
  }

  // investigate-verify lane (DESIGN D5, PRD AC-1): --verify owns
  // planning — the claims ARE the grid — so a --context file is a
  // mode conflict. Both spellings of --context carry; the valueless
  // --context guard above already fired for the true case.
  if (flags.verify !== undefined && flags.context !== undefined) {
    throw new ValidationError(
      "--verify and --context cannot be combined: --verify splits the statement into claims (verify owns planning).",
      "Drop --context, or run without --verify to plan from the notes file.",
    );
  }
  // Valueless --verify guard: parseArgs would swallow a following
  // token as the value. (The `--verify=` equals-form check is GONE:
  // #263 normalizes `--verify=foo` to `--verify foo` upstream, and this
  // existing boolean guard rejects it with the same error.)
  if (flags.verify !== undefined && flags.verify !== true) {
    throw new ValidationError(
      "--verify is a boolean flag and takes no value",
      "Pass the bare --verify to enable claim-corroboration mode, or omit it.",
    );
  }
  const verify = flags.verify === true;

  // PRD AC-1 / ADR-0013 rejected extensions: --depth, --arms, and
  // --budget-tokens DO NOT EXIST (the parser rejecting them IS the
  // feature — no accept-and-drop). rejectFlagPair guards BOTH
  // spellings (#242); before the help-gate for the same reason as
  // --context above.
  rejectFlagPair(
    flags,
    "depth",
    () =>
      new ValidationError(
        "investigate has no --depth flag; planning is deterministic (pipes > --context > template).",
        "Structure the question with | sub-queries or --context <path> instead.",
      ),
  );
  rejectFlagPair(
    flags,
    "arms",
    () =>
      new ValidationError(
        "investigate has no --arms flag; the arm set IS the provider pin.",
        "Use --provider <tavily,exa|all> to fan out, or a single --provider id for one arm.",
      ),
  );
  rejectFlagPair(
    flags,
    "budget-tokens",
    () =>
      new ValidationError(
        "investigate has no --budget-tokens flag; --max-chars is the budget.",
        "Use --max-chars <n> (characters, not tokens).",
      ),
  );

  // T7 (PRD AC-7): --synthesize is VALUELESS. parseArgs assigns the
  // next non-dash token as a flag value, so `--synthesize foo` (and the
  // #263-normalized `--synthesize=foo`) rejects here, before the
  // help-gate, like every other malformed-flag guard in this handler.
  if (flags.synthesize !== undefined && flags.synthesize !== true) {
    throw new ValidationError(
      "--synthesize is a boolean flag and takes no value",
      "Pass the bare --synthesize to enable it, or omit it.",
    );
  }
  const synthesize = flags.synthesize === true;

  if (flags.help || flags.h || positional.length === 0) {
    deps.invocation.writeStdout(INVESTIGATE_HELP + INVESTIGATE_REQUIREMENTS_HELP + INVESTIGATE_CALLER_HELP);
    return 0;
  }

  // Z.AI-only (PRD AC-7, the Code Mode precedent): the escape hatch
  // is Z.AI chat regardless of the provider pin. The handler is the
  // seam where the RAW pin is visible — the command cannot see it —
  // so the notice fires here, before any billable work.
  if (synthesize && deps.provider !== undefined && deps.provider.trim().length > 0) {
    const pinned = deps.provider.trim().toLowerCase();
    if (pinned !== "zai") {
      deps.invocation.writeStderr(
        `investigate: --synthesize is Z.AI-only; ignoring the --provider ${pinned} pin for the brief (the pack still uses it).`,
      );
    }
  }

  // The synthesis dep (T7): a Z.AI chat completion through the
  // in-repo /chat/completions surface. Built HERE, at the handler
  // seam, exactly like every other capability — the command holds no
  // transport. `visionComplete` is the only chat-completions method
  // on ZaiApiClient; the transport is fetch-per-call (no client to
  // close), and nothing is constructed when the flag is absent.
  const synthesizeDep: SynthesizeBrief | undefined = !synthesize
    ? undefined
    : deps.synthesize ??
      (async (prompt: SynthesisPrompt) => {
        const client = new ZaiApiClient(undefined, deps.env);
        const response = await client.visionComplete([
          {
            role: "system",
            content:
              "You are given an evidence pack assembled from web sources: a question, " +
              "its planned sub-queries, and verbatim passage quotes extracted from the " +
              "read sources. Write a short, direct brief answering the question using " +
              "ONLY the quoted evidence. Do not invent facts, do not add citations that " +
              "are not in the quotes, and say plainly when the evidence is insufficient.",
          },
          {
            role: "user",
            // Deterministic serialization: fixed key order, compact JSON.
            content: JSON.stringify({
              question: prompt.question,
              subQueries: [...prompt.subQueries],
              quotes: [...prompt.quotes],
            }),
          },
        ]);
        const content = response.choices?.[0]?.message?.content;
        if (typeof content !== "string") {
          throw new ApiError("synthesis returned no brief text", 502);
        }
        return content;
      });

  // Count-class validation BEFORE provider resolution (Fixup D order):
  // a bad --sources is VALIDATION_ERROR even with no credentials, and
  // --max-chars rides the strict parseMaxCharsFlag (parseBriefMaxChars
  // class). Both are re-validated inside the command's trust boundary.
  const sources = parseAndValidateSources(flags.sources);
  const maxChars = parseMaxCharsFlag(flags);

  const question = positional.join(" ");

  // Resolve the fan-out activation plan once HERE (pure — the same
  // inputs handleSearch passes) so the journal hook can stamp per-arm
  // serving cells BEFORE any arm runs; the command resolves its own
  // plan identically from the same inputs (the tiers are deterministic,
  // so the two resolutions agree by construction).
  const fanoutPlan = resolveFanoutPlan({
    explicitProviderRaw: deps.provider,
    env: deps.env,
    configFanout: deps.configFanout === true,
    ...(deps.routing !== undefined ? { routing: deps.routing } : {}),
    descriptors: deps.providerDescriptors,
  });

  // Save wiring (D7): the pack is a first-class saveable result. The
  // provider routing mirrors the in-code vocabulary — fan-out records
  // the arm list with no single effective; single records the resolved
  // arm (the resolver's single-mode arm, not a quota-ranked pick — the
  // command runs exactly that arm). Args carry the
  // provider-influencing allow-list only.
  const investigateSaveArgs = {
    ...(deps.provider !== undefined ? { provider: deps.provider } : {}),
    ...(deps.fallbackEnabled === false ? { "no-fallback": true } : {}),
    ...(sources !== undefined ? { sources } : {}),
    ...(flags["no-cache"] === true ? { "no-cache": true } : {}),
    ...(synthesize ? { synthesize: true } : {}),
    ...(verify ? { verify: true } : {}),
  };
  const investigateProviderRouting: ProviderRouting =
    fanoutPlan.mode === "fanout"
      ? {
          mode: "fanout",
          ...(deps.provider !== undefined ? { requested: deps.provider } : {}),
          arms: fanoutPlan.arms.map((arm) => String(arm)),
        }
      : {
          mode: "single",
          ...(deps.provider !== undefined ? { requested: deps.provider } : {}),
          effective: String(fanoutPlan.arms[0]),
        };
  const save = createSaveArtifactHook(deps, {
    command: "investigate",
    outputMode,
    args: investigateSaveArgs,
    provider: investigateProviderRouting,
  });

  // Journal wiring (PRD AC-10): investigate journals its UNDERLYING
  // search/read ops exactly as running them standalone would. The
  // umbrella capability is "search" — JournalableCapability is closed
  // over {search, read, research, science} and lib/journal.ts is a
  // read-only seam for this lane; a literal "investigate" entry fails
  // asJournalEntry validation and would poison the whole log
  // (fail-open drop + corruption notice). Entry shape: query = the
  // question, skeleton rows = the pack sources (url/title) — fed via
  // the resultRows thunk read after dispatch resolves. Fan-out runs
  // stamp per-arm cells on the shared capture first (the arm-race fix),
  // exactly like handleSearch.
  let journalRows: readonly { url?: string; title?: string }[] | undefined;
  if (fanoutPlan.mode === "fanout" && deps.journal !== undefined) {
    installFanoutArmCells(deps.journal.capture, fanoutPlan.arms);
  }
  const journal =
    deps.journal === undefined
      ? undefined
      : createJournalHook(deps, {
          journal: deps.journal,
          query: question,
          resultRows: () => journalRows,
          fanoutRouting:
            fanoutPlan.mode === "fanout"
              ? {
                  mode: "fanout" as const,
                  ...(deps.provider !== undefined ? { requested: deps.provider } : {}),
                  arms: fanoutPlan.arms,
                }
              : undefined,
        });

  return invokeCommand(
    deps.invocation,
    async (context) => {
      const result = await investigate(
        question,
        {
          ...(deps.provider !== undefined ? { provider: deps.provider } : {}),
          ...(typeof flags.context === "string" ? { contextFile: flags.context } : {}),
          ...(sources !== undefined ? { sources } : {}),
          ...(maxChars !== undefined ? { maxChars } : {}),
          noCache: flags["no-cache"] === true,
          noJournal: collectLongFlagValues(args, "no-journal").length > 0,
          ...(synthesize ? { synthesize: true } : {}),
          ...(verify ? { verify: true } : {}),
        },
        {
          descriptors: deps.providerDescriptors,
          env: deps.env,
          configFanout: deps.configFanout === true,
          beforeAcquisition: () => requireSearchSetup(deps.env, deps.providerDescriptors, deps.provider),
          fallbackEnabled: deps.fallbackEnabled,
          ...(deps.routing !== undefined ? { routing: deps.routing } : {}),
          // One shared cache for the search arms AND the reads — the
          // production defaultCache aliases every capability triple to
          // the same root, and the command's warm-cacheHit accounting
          // (search + reader partitions) assumes the one store.
          cache: deps.searchCache,
          sleep: deps.searchSleep,
          random: deps.searchRandom,
          ...(deps.consume !== undefined ? { consume: deps.consume } : {}),
          ...(deps.now !== undefined ? { now: deps.now } : {}),
          fusionMode: deps.fusionMode ?? "rrf",
          ...(deps.now !== undefined ? { nowWall: () => new Date(deps.now!()) } : {}),
          loadContextText: async (filePath: string) =>
            (
              await readContextSource({ file: filePath }, {
                readFile: (f) => fs.readFile(f),
                readStdin: () => {
                  throw new Error("stdin context is not investigate's flag");
                },
              })
            ).text,
          readerCapabilityFor: (descriptor) => descriptor.create({ env: deps.env }).reader,
          ...(deps.secrets !== undefined ? { secrets: deps.secrets } : {}),
          ...(synthesizeDep !== undefined ? { synthesize: synthesizeDep } : {}),
        },
        context,
      );
      // Feed the journal skeleton from the pack BEFORE the result
      // leaves the behavior — url/title identities of the read
      // sources, the same row shape search journals.
      if (result.kind === "data") {
        const pack = result.data as { sources?: { url?: string; title?: string }[] };
        if (Array.isArray(pack.sources)) {
          journalRows = pack.sources.map((source) => ({
            url: typeof source.url === "string" ? source.url : undefined,
            title: typeof source.title === "string" ? source.title : undefined,
          }));
        }
      }
      return result;
    },
    outputMode,
    deps.now,
    deps.secrets,
    save,
    journal,
  );
}

export { handleFetch, fetchCommand, executeFetch, FETCH_HELP } from "./commands/fetch.js";
export {
  handleArchive,
  archiveCdxCommand,
  archiveGetCommand,
  ARCHIVE_HELP,
} from "./commands/archive.js";

async function handleQuota(
  args: string[],
  outputMode: OutputMode,
  deps: HandlerDependencies,
): Promise<number> {
  const { flags } = parseArgs(args);

  if (flags.help || flags.h) {
    deps.invocation.writeStdout(QUOTA_HELP);
    return 0;
  }

  const forceAllProviders = flags["all-providers"] === true;
  // Default mode is all-providers: plain `scoutline quota` reports every
  // configured Provider. A Provider is "explicitly pinned" when the user
  // passed --provider <id> or set SCOUTLINE_PROVIDER; a pin selects
  // single-Provider mode so `--provider tavily quota` (or
  // SCOUTLINE_PROVIDER=tavily) shows just that Provider. An explicit
  // --all-providers always wins, even under a pin.
  const providerExplicitlyPinned =
    deps.provider !== undefined || deps.env.SCOUTLINE_PROVIDER !== undefined;
  const allProviders = forceAllProviders || !providerExplicitlyPinned;
  // Resolve the effective Provider ID for dashboard metadata. Config
  // validation is owned by the dashboard builder (ConfigurationError,
  // exit 3) so an unconfigured default is reported as configuration, not
  // a registry error. Descriptors are intentionally NOT passed here so
  // all-provider mode is not blocked by an unconfigured effective.
  const effectiveProvider = resolveProviderId(deps.provider, deps.env);

  return invokeCommand(
    deps.invocation,
    () =>
      quota({
        buildDashboard: () =>
          buildQuotaDashboard({
            allProviders,
            effectiveProvider,
            descriptors: deps.providerDescriptors,
            env: deps.env,
            sleep: deps.searchSleep,
            random: deps.searchRandom,
            // PB-T5: thread the snapshot + store + clock through so the
            // dashboard reads each Provider's snapshot first, labels
            // source/freshness, and persists a live-probe fallback via
            // the awaited write-through. When `quotaState` is absent
            // (test path that didn't opt in), the snapshot path is
            // disabled and every configured Provider is live-probed
            // (byte-for-byte pre-PB-T5 behavior — no `quotaSource`
            // field attached).
            ...(deps.quotaState !== undefined ? { quotaSnapshot: deps.quotaState } : {}),
            ...(deps.quotaStore !== undefined ? { quotaStore: deps.quotaStore } : {}),
            now: deps.now ?? Date.now,
          }),
        writeStderr: (value) => deps.invocation.writeStderr(value),
        secrets: deps.secrets,
      }),
    outputMode,
    deps.now,
    deps.secrets,
  );
}

async function handleCode(
  args: string[],
  outputMode: OutputMode,
  deps: HandlerDependencies,
): Promise<number> {
  const { flags, positional } = parseArgs(args);

  if (flags.help || flags.h || positional.length === 0) {
    deps.invocation.writeStdout(CODE_HELP);
    return 0;
  }

  const command = positional[0];
  // #345: validate the execution timeout BEFORE any MCP registration or
  // executor startup. The flag is consumed only by the two execution
  // subcommands; `interfaces` and `prompt` never start an executor.
  const timeout =
    command === "run" || command === "eval" ? parseCodeTimeout(flags.timeout) : undefined;
  const includeLogs = flags.logs === true;

  switch (command) {
    case "run": {
      const filePath = positional[1];
      if (!filePath) {
        throw new ValidationError("Missing code file", "Usage: scoutline code run <file>");
      }
      return invokeCommand(
        deps.invocation,
        (context) => runCodeFile(filePath, { timeout, includeLogs, env: deps.env }, context),
        outputMode,
        deps.now,
        deps.secrets,
      );
    }
    case "eval": {
      const code = positional.slice(1).join(" ");
      if (!code) {
        throw new ValidationError("Missing code string", "Usage: scoutline code eval <code>");
      }
      return invokeCommand(
        deps.invocation,
        (context) => evalCode(code, { timeout, includeLogs, env: deps.env }, context),
        outputMode,
        deps.now,
        deps.secrets,
      );
    }
    case "interfaces":
      return invokeCommand(
        deps.invocation,
        (context) => printInterfaces({ env: deps.env }, context),
        outputMode,
        deps.now,
        deps.secrets,
      );
    case "prompt":
      return invokeCommand(
        deps.invocation,
        async (context) => printPromptTemplate(context),
        outputMode,
        deps.now,
        deps.secrets,
      );
    default:
      throw new ValidationError(
        `Unknown code command: ${command}`,
        'Run "scoutline code --help" for available commands',
      );
  }
}

// ---------------------------------------------------------------------------
// Save-artifacts T4 - the hook at the invocation seam. T3's inert
// saveRequest is consumed here: main wraps the injected provider
// descriptors once (so the log can record the provider that ACTUALLY
// served the run - runtime fallback is invisible to the pre-run
// resolver), and each save-capable handler turns deps.save into a
// SaveHook via createSaveArtifactHook. Write order (DESIGN D6): master,
// log append, export copy - the export re-checks target existence so the
// T3 pre-dispatch race window closes at write time. Any hook throw rides
// invokeCommand's existing catch: notices flushed, one FILE_ERROR
// envelope, stdout suppressed.
// ---------------------------------------------------------------------------

/** The report file's own schema version (DESIGN D4 namespace, log-agnostic). */

/** Observation cell: the provider whose invoke() actually resolved. */
export interface ServingCapture {
  servedProvider?: ProviderId;
  /**
   * Issue #108: where the serving bytes came from. `"live"` = the
   * recorded invoke() resolved (set by the invoke wrapper); `"cache"` =
   * the serving attempt returned without ever invoking (set by the
   * cacheIdentity wrapper when the subsequent cache consult hits).
   * Unset = no save-capable attempt observed (non-capable commands,
   * pre-run failures) — the save hook then records `"live"`, matching
   * pre-#108 entries' implicit assumption.
   */
  servedFrom?: "live" | "cache";
  /**
   * History-journal merge T2a: the response-cache key of the serving
   * attempt's request (stamped beside servedFrom by the cacheIdentity
   * wrapper — it is the per-attempt hook that knows the identity). The
   * journal entry records cacheKey per PRD AC2; unset = no capable
   * attempt observed.
   */
  cacheKey?: string;
  /**
   * T2a saveRef cross-link cell: the save hook (which runs FIRST in
   * invokeCommand) stamps its requestId here; the journal hook reads
   * it — same-run `--save` + journaling links both entries (PRD AC10).
   */
  savedRequestId?: string;
  /**
   * Fan-out arm-race fix: one serving cell per PLANNED arm, keyed by
   * provider id. handleSearch attaches the cells (from the resolved
   * fan-out plan) BEFORE the arms run; the descriptor wrappers look the
   * cell up at create() time and stamp it alongside the shared cell. A
   * delayed cache-hit arm can therefore never overwrite a live arm's
   * servedFrom: each arm owns its cell. Absent on the single-provider
   * path (and on batch ops, which already use per-op capture cells).
   *
   * Review round (cubic, wave-2): a `--merge` arm runs MULTIPLE
   * sub-queries through the SAME cell (the grid is arm × sub-query),
   * so the cell is a per-ARM aggregate, not a per-attempt record —
   * `servedFrom === "cache"` may only stand when every sub-query on
   * the arm was cache-served. `failed` is the sticky latch: once any
   * sub-query's invoke threw, later speculative "cache" re-stamps are
   * suppressed so the journal hook never reads a partially-failed arm
   * as all-cache (a repeat marker for an INCOMPLETE combined result).
   */
  armServing?: ReadonlyMap<string, { servedFrom?: "live" | "cache"; failed?: boolean }>;
}

/** What main hands the save-capable handlers when a save will happen. */
interface SaveHookInput {
  readonly request: SaveRequest;
  readonly capture: ServingCapture;
}

/**
 * History-journal merge T2a — what main hands the journalable handlers
 * when this run will journal (journalable command + not a help run +
 * journaling not switched off). Mirrors SaveHookInput's shape: the
 * SAME capture cell the save path uses, so provider honesty and the
 * cache resolution inherit the #108 fix for free.
 */
interface JournalHookInput {
  readonly capability: JournalableCapability;
  readonly capture: ServingCapture;
}

/**
 * Wrap every capability slot's invoke() so the first resolving invoke
 * records its provider id. Transparent pass-through: validate and
 * cacheIdentity (and everything else on the handle) are untouched, so
 * executor preflight, cache identity, and retry behavior are
 * byte-identical to the unwrapped descriptors.
 */
/** Wrap one operation object so the serving provider records into the capture. */
function withCaptureInvoke(
  slot: Record<string, unknown>,
  id: ProviderId,
  capture: ServingCapture,
): Record<string, unknown> {
  const armCell = capture.armServing !== undefined ? capture.armServing.get(id) : undefined;
  const invoke = slot.invoke as (...args: unknown[]) => Promise<unknown>;
  const wrapped: Record<string, unknown> = {
    ...slot,
    invoke: async (...args: unknown[]) => {
      try {
        // #357: keep the operation object as the receiver — several
        // adapters' invoke() methods call `this.validate(request)`, and a
        // bare call throws TypeError (UNKNOWN_ERROR) before any request.
        const outcome = await invoke.apply(slot, args);
        capture.servedProvider = id;
        capture.servedFrom = "live";
        if (armCell !== undefined) armCell.servedFrom = "live";
        return outcome;
      } catch (error) {
        // Review round (cubic): a fan-out arm that FAILED after a cache
        // miss must not keep the cacheIdentity wrapper's speculative
        // "cache" stamp — the journal hook's everyArmIsCache would then
        // read {one cache-hit arm + one failed arm} as all-cache-served
        // and emit a tiny repeat marker for an INCOMPLETE combined
        // result. Only the arm cell is cleared: the shared cell keeps
        // its last-write-standing contract (a later failed candidate's
        // invoke throw writes nothing, so the server's stamp survives).
        // Review round (cubic, wave-2): the clear alone is not sticky —
        // a --merge grid runs several sub-queries through this same
        // arm cell, and a later sub-query's speculative cacheIdentity
        // re-stamp would resurrect "cache" after the clear. Latch
        // `failed`; the cacheIdentity wrapper below refuses to
        // re-stamp once it is set, so the suppression survives any
        // later re-stamp attempt regardless of sub-query interleaving.
        if (armCell !== undefined) {
          armCell.servedFrom = undefined;
          armCell.failed = true;
        }
        throw error;
      }
    },
  };
  // Review fixup: a CACHE-HIT attempt never reaches invoke() — the shared
  // executors return straight after the cache lookup (src/lib/execution.ts
  // steps 2-3), so a fallback candidate that serves from cache left the
  // capture unset and the log recorded the pre-run effective instead of
  // the provider whose cache actually served. cacheIdentity runs on EVERY
  // attempt immediately before the cache consult, and it is the last
  // per-attempt hook of the attempt that serves, so capturing here names
  // the serving provider in both the live and cache-hit paths.
  //
  // Issue #108 origin split: cacheIdentity runs before the CACHE consult
  // too, so it cannot yet know whether THIS attempt serves from cache.
  // Speculatively mark `servedFrom: "cache"`; if the cache misses, the
  // same attempt's invoke() runs immediately after and overwrites to
  // `"live"`. A fallback sequence (cache-miss candidate, then a live or
  // cache-hit server later in the plan) leaves the SERVER's last write
  // standing — every write after the serving attempt belongs to a later
  // failed candidate, so its invoke throw path cannot clobber the value.
  // A `--no-cache` run never gets a cache-served value: its invoke
  // always runs and stamps `"live"`.
  const cacheIdentity = slot.cacheIdentity;
  if (typeof cacheIdentity === "function") {
    wrapped.cacheIdentity = (...args: unknown[]) => {
      capture.servedProvider = id;
      capture.servedFrom = "cache";
      // Review round (cubic, wave-2): speculative ONLY while the arm has
      // neither gone live nor failed. A --merge grid runs several
      // sub-queries through this same arm cell: once any sub-query's
      // invoke threw, the failed latch above must keep the cell unset so
      // a later cache-hit sub-query cannot resurrect "cache" (marker for
      // an incomplete combined result); once any sub-query went LIVE the
      // cell keeps "live" (fresh content this run is never an all-cache
      // repeat). All-cache idempotence: re-stamping "cache" over "cache"
      // is suppressed too — the value is already correct.
      if (armCell !== undefined && armCell.failed !== true && armCell.servedFrom === undefined) {
        armCell.servedFrom = "cache";
      }
      // T2a: the identity IS the request the cache key is derived from
      // (executeSearch/executeCachedOperation feed it straight into
      // buildProviderCacheKey) — recompute the key here so the journal
      // records the exact cache partition the serving attempt used.
      const identity = (cacheIdentity as (...a: unknown[]) => unknown).apply(slot, args) as {
        provider?: string;
        capability?: string;
        credentialFingerprint?: string;
        request?: unknown;
        operation?: unknown;
      } | null;
      if (
        identity !== null &&
        typeof identity === "object" &&
        typeof identity.provider === "string" &&
        typeof identity.capability === "string" &&
        typeof identity.credentialFingerprint === "string"
      ) {
        // Reader/repository identities carry an `operation` field and the
        // shared executors namespace their keys `${capability}-${operation}`
        // (src/lib/execution.ts) — mirror that so the journal cacheKey
        // identifies the real response-cache partition. Search/quota
        // identities have no operation field and keep the bare capability.
        const opNamespace =
          typeof identity.operation === "string"
            ? `${identity.capability}-${identity.operation}`
            : identity.capability;
        capture.cacheKey = buildProviderCacheKey({
          provider: identity.provider as ProviderId,
          capability: opNamespace,
          credentialFingerprint: identity.credentialFingerprint,
          request: identity.request,
        });
      }
      return identity;
    };
  }
  return wrapped;
}

/**
 * Wrap every capability slot's operations so the first resolving invoke
 * records its provider id. Two adapter shapes exist (cold-review round 1
 * finding 1): direct-invoke slots (`search`, `vision`) and nested
 * operation slots — `reader`/`crawl`/`map` expose `{ fetch: Operation }`,
 * `research` exposes `{ run: Operation }`, `repository` exposes one
 * operation per name — so the wrap recurses exactly one level. Transparent
 * pass-through: validate, cacheIdentity, decodeCached (and everything else
 * on the slot) are untouched, so executor preflight, cache identity, and
 * retry behavior are byte-identical to the unwrapped descriptors.
 */
function captureAdapterInvoke(
  adapter: ProviderAdapter,
  id: ProviderId,
  capture: ServingCapture,
): ProviderAdapter {
  const wrapped: Record<string, unknown> = { ...adapter };
  for (const key of Object.keys(adapter)) {
    const slot: unknown = (adapter as unknown as Record<string, unknown>)[key];
    if (slot === null || typeof slot !== "object") continue;
    const record = slot as Record<string, unknown>;
    if (typeof record.invoke === "function") {
      wrapped[key] = withCaptureInvoke(record, id, capture);
      continue;
    }
    // Nested operation shapes: wrap each own property that is itself an
    // operation (has invoke). Slots with no operations pass through.
    const nested: Record<string, unknown> = { ...record };
    let nestedTouched = false;
    for (const nestedKey of Object.keys(record)) {
      const operation = record[nestedKey];
      if (
        operation !== null &&
        typeof operation === "object" &&
        typeof (operation as Record<string, unknown>).invoke === "function"
      ) {
        nested[nestedKey] = withCaptureInvoke(operation as Record<string, unknown>, id, capture);
        nestedTouched = true;
      }
    }
    if (nestedTouched) wrapped[key] = nested;
  }
  return wrapped as unknown as ProviderAdapter;
}

function captureServingDescriptors(
  descriptors: readonly ProviderDescriptor[],
  capture: ServingCapture,
): readonly ProviderDescriptor[] {
  return descriptors.map((descriptor) => ({
    ...descriptor,
    create: (context: ProviderContext): ProviderAdapter =>
      captureAdapterInvoke(descriptor.create(context), descriptor.id, capture),
  }));
}

/**
 * Fan-out wiring (PRD AC2 + arm-race fix): build a stable per-arm
 * serving map from the resolved fan-out plan and install it on the
 * shared capture cell. Each descriptor wrapper looks its arm cell up
 * at create() time so a delayed cache-hit arm cannot overwrite the live
 * arm's servedFrom. Returns the same descriptor list — the wrappers
 * resolve the arm cell on demand via `capture.armServing`.
 */
function installFanoutArmCells(capture: ServingCapture, fanoutArms: readonly ProviderId[]): void {
  const cells = new Map<string, { servedFrom?: "live" | "cache"; failed?: boolean }>();
  for (const armId of fanoutArms) cells.set(armId, {});
  capture.armServing = cells;
}

/**
 * T2a must-fix 1: the batch runner's per-op wrapper — same behavior as
 * {@link captureServingDescriptors}, exported because each batch op owns
 * its own ServingCapture cell (concurrent ops must not cross-stamp).
 */
export function captureServingDescriptorsForOp(
  descriptors: readonly ProviderDescriptor[],
  capture: ServingCapture,
): readonly ProviderDescriptor[] {
  return captureServingDescriptors(descriptors, capture);
}

/** Wiring built in main only when a save will actually happen. */
interface SaveWiring {
  readonly descriptors: readonly ProviderDescriptor[];
  readonly input: SaveHookInput;
}

function buildSaveWiring(
  request: SaveRequest | undefined,
  descriptors: readonly ProviderDescriptor[],
  /** T2a: a journaling run's capture cell — shared so saveRef links one run's two entries. */
  existingCapture?: ServingCapture,
): SaveWiring | undefined {
  if (request === undefined) return undefined;
  const capture: ServingCapture = existingCapture ?? {};
  return {
    descriptors: captureServingDescriptors(descriptors, capture),
    input: { request, capture },
  };
}

// Save-artifact hook construction lives in lib/save-artifacts.ts
// (ruling round): artifactHeaderComment, renderMarkdownArtifactBody,
// exportTargetExists, createSaveArtifactHook. The existing call sites
// below keep working through this re-export, byte-identical behavior.
import { createSaveArtifactHook } from "./lib/save-artifacts.js";
export { createSaveArtifactHook };

/**
 * Build one run's SaveHook. Returns undefined unless main wired a save
 * (deps.save) - the accept-and-drop posture of every non-saving command
 * is preserved by construction. The report is the clean envelope
 * {schemaVersion, requestId, result} with result =
 * redactSecrets(result.data, resolvedSecrets) - the exact value the
 * data-mode stdout path serializes (DESIGN D4). Log args carry only the
 * handler-supplied provider-influencing allow-list. Failures: known
 * artifact refusals pass through as FileError; unexpected I/O faults are
 * wrapped into FileError so every artifact-path failure keeps the D8
 * FILE_ERROR contract.
 */
/**
 * Output Budget (ADR-0007, T4): the shared handler-seam budget step for
 * read/crawl/research/repo. Mirrors handleSearch's applyOutputBudget —
 * applied AFTER the command returns its data envelope (post-merge,
 * post-everything), stamps `compaction {budget, ref}` inside the data
 * payload (visible in -O data/json/pretty alike), persists the FULL
 * untrimmed envelope (post-redaction, pre-compaction — exactly what an
 * unbudgeted run prints) through persistCompaction, and lets the
 * caller rebuild text presentations from the projection. Without a
 * budget (or when the envelope already fits) this is the identity
 * function — the zero-diff invariant.
 */
async function applyCommandOutputBudget(
  result: CommandResult,
  maxChars: number | undefined,
  options: {
    readonly ladder: readonly LadderRule[];
    readonly command: string;
    readonly context: { notice(message: string): void };
    readonly deps: HandlerDependencies;
    readonly args: Readonly<Record<string, unknown>>;
    readonly provider: ProviderRouting;
    readonly outputMode: OutputMode;
    /** Post-budget rebuild of the result's text presentations. */
    readonly rebuild: (projection: unknown, result: CommandResult) => CommandResult;
  },
): Promise<CommandResult> {
  if (maxChars === undefined || result.kind !== "data") return result;
  const outcome = applyBudget(result.data, maxChars, options.ladder);
  if (outcome.compaction === undefined) return result;
  const redactedEnvelope = redactSecrets(result.data, options.deps.secrets);
  const compaction = await persistCompaction(
    redactedEnvelope,
    outcome.compaction,
    {
      command: options.command,
      args: options.args,
      provider: options.provider,
      outputFormat: options.outputMode,
    },
    {
      env: options.deps.env,
      now: options.deps.now ?? Date.now,
      onNotice: options.context.notice,
    },
  );
  options.context.notice(
    `output budget: ${maxChars} chars — full untrimmed envelope saved (${compaction.ref})`,
  );
  const data = outcome.projection as Record<string, unknown>;
  // Fix-round (review): the ladder changed content — an envelope that
  // carries a `truncated` field must say so (docs contract), but rules
  // cannot stamp it in-rule (the stamp's own size defeats the engine's
  // shrink check on first pass). Stamped here, post-walk, once.
  const stamped =
    "truncated" in data && data.truncated !== true ? { ...data, truncated: true } : data;
  // The rebuild's second argument carries the PRE-BUDGET envelope as
  // `.data` (raw lengths, provider flags) — the stamped projection is
  // the FIRST argument. Crawl's seam uses the raw pages for truth metadata.
  return options.rebuild({ ...stamped, compaction }, { ...result, data: result.data });
}

/**
 * Fix-round F: valueless `--max-chars` (`true` after flag parsing) on
 * the T4 surfaces says "requires a value" — the brief surface's
 * established wording — instead of parseBriefMaxChars's
 * "must be a positive integer" (which reads wrong for a missing value).
 * The brief surface's own pre-check (inside handleRepo) is untouched.
 */
function parseMaxCharsFlag(flags: Record<string, unknown>): number | undefined {
  const raw = flags["max-chars"];
  if (raw === undefined) return undefined;
  if (raw === true) {
    throw new ValidationError("--max-chars requires a value.");
  }
  return parseBriefMaxChars(raw);
}

// ---------------------------------------------------------------------------
// History-journal merge T2a — the ALWAYS-ON journal hook at the same
// invocation seam (command-invocation.ts) as the save hook. The seam
// COMPOSES: main passes an extra `journal` hook and invokeCommand runs
// it after the save hook inside the same try, so a journal write
// failure rides the existing catch (notices flushed, one error
// envelope, stdout suppressed) — identical failure contract to saves.
// The hook is capability-driven ({@link JournalableCapability}), so
// T3's read/research wiring extends the SAME seam, never rewrites it.
// ---------------------------------------------------------------------------

/**
 * Build one run's journal hook. Returns undefined unless main wired a
 * journal input ({@link JournalHookInput}) — the always-on posture is
 * main's decision (config kill-switch + `--no-journal` resolved
 * there), keeping this builder trivially inert in every non-journaling
 * run. Miss/hit distinction: T2a writes the FULL entry when the
 * serving capture says the run went live (a cache miss — invoke()
 * resolved); T2b adds the repeat-marker branch for servedFrom "cache".
 */
/**
 * T3: per-capability skeleton dispatch. Search builds from the result
 * rows; read from the fetch identity ({url,finalUrl,title} of the read
 * envelope); research from the citations (sources list). Returns
 * undefined when the capability's thunk is absent — the hook skips
 * (never writes a malformed skeleton).
 */
function buildSkeletonForCapability(
  capability: JournalableCapability,
  meta: {
    readonly resultRows?: () => readonly { url?: string; title?: string }[] | undefined;
    readonly readIdentity?: () =>
      | { readonly url?: string; readonly finalUrl?: string; readonly title?: string | null }
      | undefined;
    readonly citations?: () =>
      | readonly { readonly url?: string; readonly title?: string }[]
      | undefined;
  },
): JournalSkeleton | undefined {
  if (capability === "search") return buildSearchSkeleton(meta.resultRows?.() ?? []);
  if (capability === "read") {
    const identity = meta.readIdentity?.();
    return identity === undefined ? undefined : buildReadSkeleton(identity);
  }
  const citations = meta.citations?.();
  return citations === undefined ? undefined : buildResearchSkeleton(citations);
}

function createJournalHook(
  deps: HandlerDependencies,
  meta: {
    readonly journal: JournalHookInput;
    readonly query: string;
    /** Result rows for the skeleton — a thunk; the rows exist only after dispatch (T3 supplies its own per-capability thunk). */
    readonly resultRows?: () => readonly { url?: string; title?: string }[] | undefined;
    /**
     * T3: read/research skeletons are not result-row lists — read needs
     * the fetch's {url,finalUrl,title} identity, research the citations.
     * Thunks; the capability dispatch below picks the right one.
     */
    readonly readIdentity?: () =>
      | { readonly url?: string; readonly finalUrl?: string; readonly title?: string | null }
      | undefined;
    readonly citations?: () =>
      | readonly { readonly url?: string; readonly title?: string }[]
      | undefined;
    /** Must-fix 3: the fan-out plan's routing, when this run is fan-out mode. */
    readonly fanoutRouting?: FanoutProviderRouting;
  },
): SaveHook {
  const { capability, capture } = meta.journal;
  return async ({ resolvedSecrets, now }) => {
    const artifactsDir = resolveArtifactsDir(deps.env);
    // Must-fix 3: fan-out runs journal with the plan's routing — the
    // capture cell tracks per-arm invokes but no single server, so the
    // entry records {mode:"fanout", arms} faithfully (the same shape
    // the save hook logs). A fan-out run with no resolved invoke wrote
    // nothing (failed before any arm served) — nothing to journal.
    const fanout = meta.fanoutRouting;
    if (fanout !== undefined) {
      // Fan-out arm-race (review batch 1): the shared capture cell can
      // be overwritten by a delayed cache-hit arm, dropping the live
      // arm's servedFrom. The descriptor wrappers now stamp per-arm
      // cells (captured in the same wrapper pass as the shared cell);
      // a fan-out is a "live" journal-write when ANY arm ran live (the
      // combined result was freshly generated) and only an ALL-arms-
      // cache-hit with a resolvable map key writes a marker.
      const armMap = capture.armServing;
      // Review round (cubic, wave-2): "cache" on an arm cell is the
      // per-arm AGGREGATE — every sub-query cache-served, none live,
      // none failed. A --merge arm whose sub-query failed keeps its
      // cell unset (the wrapper's failed latch), so a later cache-hit
      // sub-query on that arm can never swing everyArmIsCache back to
      // all-cache: an incomplete combined result journals FULL.
      const everyArmIsCache =
        armMap !== undefined &&
        armMap.size > 0 &&
        [...armMap.values()].every((c) => c.servedFrom === "cache");
      const anyArmObserved = armMap !== undefined && armMap.size > 0;
      if (!anyArmObserved) return;
      // NIT 1: no cacheKey → skip (a poison empty-string entry would
      // fail the validator and blank the whole log on next read).
      if (capture.cacheKey === undefined) return;
      // A cache-served fan-out that ALSO saw a live arm is a fresh
      // generation — journal a FULL entry (the marker rule below would
      // be wrong: a combined result is not a repeat of any prior).
      if (everyArmIsCache) {
        // T2b: warm-cache re-ask → tiny repeat marker when the map
        // resolves a prior full entry; journal-cold → full entry.
        const skeleton = buildSkeletonForCapability(capability, meta);
        if (skeleton === undefined) return;
        const entry = buildJournalEntry({
          capability,
          provider: fanout,
          query: meta.query,
          cacheKey: capture.cacheKey,
          skeleton,
          now,
          secrets: resolvedSecrets,
          ...(capture.savedRequestId !== undefined ? { saveRef: capture.savedRequestId } : {}),
        });
        await appendJournalEntryMaybeRepeat(artifactsDir, entry, (repeatOf) =>
          buildJournalRepeatMarker({
            capability,
            provider: fanout,
            repeatOf,
            // Warm-cache --save: the save hook already stamped the
            // master's requestId into the shared capture cell — keep
            // the same-run saveRef cross-link on the marker (PRD AC10).
            ...(capture.savedRequestId !== undefined ? { saveRef: capture.savedRequestId } : {}),
            now,
          }),
        );
        return;
      }
      const skeleton = buildSkeletonForCapability(capability, meta);
      if (skeleton === undefined) return;
      const entry = buildJournalEntry({
        capability,
        provider: fanout,
        query: meta.query,
        cacheKey: capture.cacheKey,
        skeleton,
        now,
        secrets: resolvedSecrets,
        ...(capture.savedRequestId !== undefined ? { saveRef: capture.savedRequestId } : {}),
      });
      await appendJournalEntry(artifactsDir, entry);
      return;
    }
    if (capture.servedProvider === undefined) return;
    // NIT 1: skip rather than poison — an undefined cacheKey cannot
    // satisfy the validator, and an empty string would blank history.
    if (capture.cacheKey === undefined) return;
    const provider: SingleProviderRouting = {
      mode: "single",
      effective: capture.servedProvider,
      // T2b: servedFrom carries the capture's truth — "live" for a
      // fresh generation, "cache" when the response cache served (the
      // #108 honesty; the marker/full branch below rides it).
      servedFrom: capture.servedFrom ?? "live",
    };
    // T2b (PRD AC2 Variant B): a cache-served run is a warm re-ask —
    // write the tiny repeat marker when the cacheKey map resolves a
    // prior FULL journal entry; journal-cold-but-cache-warm (cleared
    // journal or pre-journal cache) writes ONE full entry instead.
    if (capture.servedFrom === "cache") {
      const skeleton = buildSkeletonForCapability(capability, meta);
      if (skeleton === undefined) return;
      const entry = buildJournalEntry({
        capability,
        provider,
        query: meta.query,
        cacheKey: capture.cacheKey,
        skeleton,
        now,
        secrets: resolvedSecrets,
        ...(capture.savedRequestId !== undefined ? { saveRef: capture.savedRequestId } : {}),
      });
      await appendJournalEntryMaybeRepeat(artifactsDir, entry, (repeatOf) =>
        buildJournalRepeatMarker({
          capability,
          provider,
          repeatOf,
          // Same-run saveRef cross-link (PRD AC10), single path.
          ...(capture.savedRequestId !== undefined ? { saveRef: capture.savedRequestId } : {}),
          now,
        }),
      );
      return;
    }
    const skeleton = buildSkeletonForCapability(capability, meta);
    if (skeleton === undefined) return;
    const entry = buildJournalEntry({
      capability,
      provider,
      query: meta.query,
      cacheKey: capture.cacheKey,
      skeleton,
      now,
      secrets: resolvedSecrets,
      ...(capture.savedRequestId !== undefined ? { saveRef: capture.savedRequestId } : {}),
    });
    await appendJournalEntry(artifactsDir, entry);
  };
}

export interface MainDependencies {
  readonly invocation: CommandInvocationAdapter;
  /**
   * T7: injectable synthesis transport for `investigate --synthesize`.
   * Production leaves it undefined and the handler seam builds the
   * Z.AI chat-completions default; tests inject a fixture so the
   * escape hatch runs with no network.
   */
  readonly synthesize?: SynthesizeBrief;
  /**
   * Requirements mode (unified-investigation): injectable runtime
   * factory for `investigate --requirements/--requirements-json`.
   * Tests inject fake transports + fake judge/extractor collaborators;
   * production leaves it undefined and the requirements handler composes
   * the real acquisition bridge + selected native Jev judge.
   */
    readonly requirementsRuntime?: RequirementsRuntimeFactory;
  /** Overrides the requirements lane's fail-open quota-snapshot read
   *  (tests stall/pin it); default is main's own reader. */
  readonly readRequirementsQuotaSnapshot?: () => unknown;
  /** Overrides the lane's OS-interrupt registrar (tests drive the owned
   *  signal directly); default is process SIGINT. */
  readonly requirementsUserInterrupt?: (onInterrupt: () => void) => () => void;
  readonly env: NodeJS.ProcessEnv;
  readonly now?: () => number;
  /**
   * Optional injectable agent-registration stamp check (agent
   * registration D5/D6). Production wires `checkAgentRegistration` from
   * `src/lib/agent-registration/deploy.js` against `os.homedir()`, the
   * ambient config root (resolveConfigRoot reads process.env directly),
   * and the package version; tests inject doubles so dispatch runs stay
   * hermetic. Invoked exactly once per CLI run, before command dispatch;
   * a rejection is caught and degraded to a stderr notice so a broken
   * refresh never breaks the invoked command.
   */
  readonly agentRegistrationCheck?: () => Promise<{ refreshed: boolean }>;
  /**
   * Injectable Provider registry. Production defaults to the static
   * built-in descriptors; tests pass doubles to route Search through a
   * fake Adapter without touching real transports.
   */
  readonly providerDescriptors?: readonly ProviderDescriptor[];
  /**
   * Injectable config-file reader (T2a — Plan A). Production defaults to
   * `readConfig` from `lib/config-store.js`, which reads the versioned
   * `~/.scoutline/config.json`. Tests inject an in-memory double so
   * `main()` stays hermetic — no real config-root I/O — and can drive
   * file-only credential flows without touching disk.
   *
   * The reader returns the parsed {@link ScoutlineConfig}; `main` uses it
   * to build `resolvedEnv` (file keys layered under the injected env) and
   * to resolve `fallbackEnabled`. A returned config with no `providers`
   * and no `fallbackEnabled` is a no-op: the env path is byte-for-byte
   * unchanged from the pre-T2a behavior.
   */
  readonly loadScoutlineConfig?: () => Promise<ScoutlineConfig>;
  /**
   * Injectable config short-circuit (#73). When provided, main() uses
   * this config verbatim and never reads the operator's config file —
   * the deps-level twin of loadScoutlineConfig for tests that want to
   * pin exact config values without building a loader. An explicit
   * loadScoutlineConfig still wins over this.
   */
  readonly config?: ScoutlineConfig;
  /**
   * Injectable fan-out activation override (search-fanout plan,
   * Ticket 3). When provided, this wins over the file-configured
   * `fanout` value so activation-tier tests stay hermetic (no real
   * config.json needed). Production leaves it undefined and derives
   * the switch from the loaded config.
   */
  readonly configFanout?: boolean;
  /**
   * Injectable fusion-mode override (fusion seed-24). When provided,
   * this wins over the resolveFusionMode derivation (SCOUTLINE_FUSION
   * env > config `fusion` > default "rrf") so precedence/consumption
   * tests stay hermetic. Production leaves it undefined.
   */
  readonly fusionMode?: FusionMode;
  /**
   * Injectable routing preference override (#72). When provided, this
   * wins over the config file's routing table — the injectable-wins
   * twin of configFanout, closing the last ambient-config leak into
   * main()-driven tests.
   */
  readonly routing?: HandlerDependencies["routing"];
  /**
   * Injectable shared-Search execution dependencies. Production defaults
   * to the on-disk cache and real sleep/random; tests inject in-memory
   * doubles for deterministic, offline behaviour.
   */
  readonly searchCache?: ResponseCache;
  readonly searchSleep?: (ms: number) => Promise<void>;
  readonly searchRandom?: () => number;
  /**
   * Injectable shared-Repository execution dependencies (P6-07).
   * Production defaults to the same on-disk cache and real sleep/random
   * as Search; tests inject in-memory doubles so Repository dispatch
   * tests stay isolated from Search state. These are NOT a rename of
   * the Search seams.
   */
  readonly repositoryCache?: ResponseCache;
  readonly repositorySleep?: (ms: number) => Promise<void>;
  readonly repositoryRandom?: () => number;
  /**
   * Injectable shared-Reader execution dependencies (Reader Migration
   * Ticket 04). Production defaults to the same on-disk cache and real
   * sleep/random as Search/Repository; tests inject in-memory doubles
   * so Reader dispatch tests stay isolated from Search/Repository
   * state. NOT a rename of either prior seam.
   */
  readonly readerCache?: ResponseCache;
  readonly readerSleep?: (ms: number) => Promise<void>;
  readonly readerRandom?: () => number;
  /**
   * Injectable shared-Crawl execution dependencies (Tavily integration
   * Ticket 05). Production defaults to the same on-disk cache and real
   * sleep/random as Search/Repository/Reader; tests inject in-memory
   * doubles so Crawl dispatch tests stay isolated. NOT a rename of any
   * prior seam.
   */
  readonly crawlCache?: ResponseCache;
  readonly crawlSleep?: (ms: number) => Promise<void>;
  readonly crawlRandom?: () => number;
  /**
   * Injectable shared-Map execution dependencies (Tavily integration
   * Ticket 06). Production defaults to the same on-disk cache and real
   * sleep/random as Search/Repository/Reader/Crawl; tests inject
   * in-memory doubles so Map dispatch tests stay isolated. NOT a rename
   * of any prior seam.
   */
  readonly mapCache?: ResponseCache;
  readonly mapSleep?: (ms: number) => Promise<void>;
  readonly mapRandom?: () => number;
  /**
   * Injectable shared-Research execution dependencies (Tavily integration
   * Ticket 07). Production defaults to the same on-disk cache and real
   * sleep/random as Search/Repository/Reader/Crawl/Map; tests inject
   * in-memory doubles so Research dispatch tests stay isolated. NOT a
   * rename of any prior seam.
   */
  readonly researchCache?: ResponseCache;
  readonly researchSleep?: (ms: number) => Promise<void>;
  readonly researchRandom?: () => number;
  /**
   * Injectable shared-Science execution dependencies (issue #140).
   * Production defaults to the same on-disk cache and real sleep/random
   * as every prior triple; tests inject in-memory doubles so science
   * dispatch tests stay isolated. NOT a rename of any prior seam.
   */
  readonly scienceCache?: ResponseCache;
  readonly scienceSleep?: (ms: number) => Promise<void>;
  readonly scienceRandom?: () => number;
  /**
   * Optional injectable SIGINT registrar factory for the research
   * command. Production wraps `process.on('SIGINT', ...)` inside the
   * command module; tests inject a recorder so they can capture the
   * registered callback, trigger it manually, and assert the printed
   * resume command / state-file path / loser listener cleanup. The
   * factory receives the per-attempt state-file path + canonical
   * resume command (binding is computed inside the research handler
   * from the per-attempt Provider capability). Review Fix 3.
   */
  readonly researchRegisterInterrupt?: (
    stateFilePath: string,
    resumeCommand: string,
  ) => (print: () => void) => () => void;
  /**
   * Optional injectable prompt IO seam for the `init` wizard (T3a —
   * Plan A). Production wires `createInquirerPrompts` (which lazily
   * resolves `@inquirer/prompts`); tests inject a scripted double so
   * the wizard runs fully hermetically without a real TTY.
   */
  readonly initPrompts?: InitPrompts;
  /**
   * Optional injectable config-store seam for the `init` wizard (T3a).
   * Production wires `createDefaultConfigStore()` (real `inspectConfig`
   * + `writeConfig` against `~/.scoutline/config.json`); tests inject
   * a temp-dir-backed double so onboarding assertions never touch the
   * user's real config root.
   */
  readonly initConfigStore?: InitDependencies["configStore"];
  /**
   * Optional injectable agent-registration home/config roots (agent
   * registration D4/D6). Production defaults to `os.homedir()` +
   * `resolveConfigRoot()`; the init wizard's agent step and the
   * `init --unregister` disk-scan consume it. Tests inject temp roots so
   * neither surface ever probes the real HOME.
   */
  readonly agentRegistrationRoots?: { home: string; configRoot: string };
  /**
   * Optional injectable verification-promotion store (T3b). Production
   * wires `createDefaultVerificationPromoter()` (real read-modify-write
   * against `~/.scoutline/config.json`); tests inject an in-memory
   * double so Doctor's promotion assertions stay hermetic. When
   * omitted, the production promoter is constructed at dispatch time.
   *
   * Doctor calls `promote(providerId, checkedAt, probedKey)` after a successful
   * probe to flip the matching record from `unverified` to `verified`.
   * Best-effort: a write failure is isolated and never turns a
   * successful probe into a Doctor failure.
   */
  readonly verificationPromoter?: VerificationPromotionStore;
  /**
   * Optional injectable hint-shown store (T3b). Production wires
   * `createDefaultHintShownStore()`; tests inject an in-memory double
   * so the trigger-detection hint persistence assertions are hermetic.
   * When omitted, the production store is constructed at dispatch time.
   *
   * Trigger detection calls `setHintShown()` once after emitting the
   * env-only hint so the hint never repeats.
   */
  readonly hintShownStore?: HintShownStore;
  /**
   * Optional injectable quota snapshot store (PB-T1 — Plan B). Production
   * defaults to `createDefaultQuotaStore()` (real atomic read-merge-write
   * against `~/.scoutline/state.json`); tests inject an in-memory double
   * so refresh assertions stay hermetic. When omitted, the production
   * store is constructed at dispatch time.
   *
   * `main` refreshes the store BEFORE the `quota`/`doctor` handlers
   * (force) and AFTER every other credentialed command (cadence-gated
   * by the per-provider staleness threshold). All refreshes and store
   * writes are awaited before `main` returns so they survive the bin's
   * immediate `process.exit`.
   */
  readonly quotaStore?: QuotaStore;
  /**
   * Optional injectable verification records for Doctor's per-Provider
   * `verification` summary (PB-T5 — Plan B). Production maps
   * `config.providers[id].verification` (Plan A) to
   * `ProviderVerificationSummary` (capability contract — structural
   * twin kept separate so the capability contract stays free of
   * `lib/config-store.ts` imports); tests inject a crafted record so
   * Doctor assertions stay hermetic — no real `~/.scoutline/config.json`
   * read. When omitted, the production path derives the records from
   * the loaded `config`.
   */
  readonly verificationRecords?: Partial<Record<ProviderId, ProviderVerificationSummary>>;
  /**
   * Optional injectable consumption sink (PB-T2 — Plan B). Production
   * defaults to `createCompositeConsumptionSink(quotaStoreSink,
   * usageLedgerSink)` — the PB-T1 snapshot store (advancing
   * `locallyUpdatedAt` and
   * adjusting the matching category's count set); tests inject an
   * in-memory double so event-sequence assertions stay hermetic.
   *
   * The sink records ONE event per billable `invoke()` attempt at the
   * execution seam (`lib/execution.ts`), so cache hits emit nothing,
   * retries emit one event per attempt, and observational handlers
   * (`quota`/`doctor`) emit nothing. Variable/unknown-cost capabilities
   * (Research, Vision, Crawl) persist an explicit `unknown` amount
   * rather than a fake-precise number.
   *
   * Hermeticity gate: the PRODUCTION sink is constructed only in full
   * production mode (no injected `loadScoutlineConfig` AND no injected
   * `providerDescriptors`). Either injection signals a test that owns
   * its own descriptor/config construction; the production sink would
   * otherwise reach the user's real `~/.scoutline/state.json` during
   * such a test. Dedicated consumption tests inject this field directly
   * with `createInMemoryConsumptionSink()`.
   */
  readonly consume?: ConsumptionSink;
  /**
   * Optional injectable quota snapshot for selection (PB-T4 — Plan B).
   * Production reads it once via `quotaStore.read()` after the PB-T1
   * pre-command refresh (the seven shared handlers consume it through
   * `resolveEffectiveProvider`); tests inject a crafted snapshot so
   * selection assertions are hermetic — no real `state.json` read.
   *
   * Hermeticity gate mirrors `quotaStore`/`consume`: the PRODUCTION
   * read happens only in full production mode (no injected
   * `loadScoutlineConfig` AND no injected `providerDescriptors`).
   * Either injection signals a test that owns its own
   * descriptor/config construction; such a test injects `quotaState`
   * directly when it needs to assert a specific selection outcome, or
   * leaves it absent so the resolver degrades to first-eligible (the
   * pre-PB-T4 behaviour).
   */
  readonly quotaState?: QuotaState;
  /**
   * Optional injectable `pruneCaches` for the `cache prune` subcommand
   * (Cache Prune Ticket 5). Production defaults to the on-disk
   * `pruneCaches` from `src/lib/cache.js`; tests inject a double so the
   * dispatcher's selector-parsing / error-propagation contract can be
   * exercised without touching disk. When omitted, the dispatcher
   * falls back to the production function so the seam stays opt-in.
   */
  readonly pruneCaches?: (selectors: PruneSelectors) => Promise<PruneCachesResult>;
  /**
   * Review r3 (P1): injectable artifacts-log read for the history
   * handlers. Production wires the real `readLog`; tests inject a
   * counting spy. handleHistoryExport memoizes ONE read per invocation
   * through this seam — the save-entry index and the renderer consume
   * the same result, so export never rescans the log per row.
   */
  readonly readArtifactsLog?: typeof readLog;
}

const realSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Map Plan A's `ProviderVerification` records (config-store shape) to
 * the capability contract's `ProviderVerificationSummary` (PB-T5). The
 * shapes are structurally identical; the indirection exists only so
 * `capabilities/diagnostics.ts` does not import `lib/config-store.ts`
 * (the capability contract keeps a strict import boundary). Returns
 * `undefined` when no Provider has a verification record, so the
 * dispatcher can omit the dependency entirely (Doctor's report builder
 * leaves the `verification` field off in that case).
 *
 * When the caller injected its own `verificationRecords` (test path),
 * that injection wins — the test owns the verification view.
 */
function loadVerificationRecords(
  config: ScoutlineConfig,
  dependencies: MainDependencies,
): Partial<Record<ProviderId, ProviderVerificationSummary>> | undefined {
  if (dependencies.verificationRecords !== undefined) return dependencies.verificationRecords;
  const out: Partial<Record<ProviderId, ProviderVerificationSummary>> = {};
  let hasAny = false;
  for (const id of Object.keys(config.providers) as ProviderId[]) {
    const record: ProviderVerification | undefined = config.providers[id]?.verification;
    if (!record) continue;
    out[id] = {
      status: record.status,
      checkedAt: record.checkedAt,
      ...(record.reason !== undefined ? { reason: record.reason } : {}),
    };
    hasAny = true;
  }
  return hasAny ? out : undefined;
}

export async function main(
  args: readonly string[],
  dependencies: MainDependencies,
): Promise<number> {
  const { invocation, env: initialEnv, now } = dependencies;
  let env: NodeJS.ProcessEnv = initialEnv;
  let zaiLedgerSink: ConsumptionSink | undefined;

  // #73: one normalized config-loader seam — an explicit loader wins,
  // then an injected deps.config, else production ambient loading. All
  // hermeticity gates below read this local, never the raw field.
  const depsConfig = dependencies.config;
  const loadScoutlineConfig =
    dependencies.loadScoutlineConfig ??
    (depsConfig !== undefined ? async () => depsConfig : undefined);
  // glm-ocr lane (ADR-0014 D7): in full production mode (no injected
  // descriptor list), rebuild the zai entry with the shared consumption
  // sink threaded into its layoutParsingConsume seam so the extract-text
  // OCR arm counts ledger attempts at the adapter (cache hits = zero
  // rows; 1113+fallback = two rows). The sink binding exists BELOW this
  // point (main body order), so this is a lazy rebuild: the array holds
  // a descriptor whose create() closes over a sink REFERENCE resolved
  // at first vision dispatch. Tests injecting providerDescriptors keep
  // full control (their descriptor carries their own seams).
  const providerDescriptors = dependencies.providerDescriptors ?? BUILT_IN_PROVIDER_DESCRIPTORS;
  let productionZaiLedgerDescriptors = dependencies.providerDescriptors
    ? providerDescriptors
    : providerDescriptors.map((descriptor) =>
        descriptor.id === "zai"
          ? Object.assign(
              createZaiDescriptor({
                notice: (line) => process.stderr.write(`${line}\n`),
                layoutParsingConsume: {
                  record: (event) => {
                    if (zaiLedgerSink === undefined) return Promise.resolve();
                    return zaiLedgerSink.record(event);
                  },
                },
              }),
              // Marker: this descriptor's zai adapter owns extract-text
              // ledger rows through its seam (checked in handleVision
              // to suppress the executor emission exactly once).
              { zaiOcrLedgerSeam: true },
            )
          : descriptor,
      );
  // Resolve configured Provider credentials from the INJECTED env (B3) so
  // redaction follows the same environment the handlers see — a secret
  // that exists only in MainDependencies.env is still redacted from output.
  // T2a: this env-only view is used by credential-free commands that
  // short-circuit before config load; the full resolvedEnv (env + file keys)
  // is computed below for credentialed paths.
  // Protect input-first errors and offline output before the later runtime secret merge.
  const envSecrets = [...new Set([
    ...configuredSecrets(env),
    ...(typeof env.TYPESAFE_API_KEY === "string" && env.TYPESAFE_API_KEY !== "" ? [env.TYPESAFE_API_KEY] : []),
  ])];

  // Extraction can now throw (valueless trailing `--provider`); give it
  // the same error boundary as `resolveOutputMode` below — a sanitized
  // envelope in the output mode the argv requested (re-derived from the
  // raw argv via `bestEffortOutputMode` because the partially parsed
  // result never escapes the throw) and the error's exit code.
  // #263: central `--flag=value` ≡ `--flag value` normalization. Runs
  // before EVERY argv consumer below (extractGlobalOptions, the
  // strict-flag gate, help/version checks, command handlers' parseArgs)
  // so all token walks observe space-form tokens only. Pure and
  // total-length-preserving plus at most the split tokens; the only
  // behavior change is where a `--flag=value` used to be a garbage
  // boolean key.
  // Keep raw standalone format flags distinguishable from identical text
  // created by splitting another flag's equals value.
  let rawCallMarker = "--scoutline-internal-valued-dry-run";
  while (args.some((arg) => normalizeEqualsFormFlags([arg]).includes(rawCallMarker))) {
    rawCallMarker += "-";
  }
  let rawCallBareMarker = `${rawCallMarker}-bare`;
  while (args.some((arg) => normalizeEqualsFormFlags([arg]).includes(rawCallBareMarker))) {
    rawCallBareMarker += "-";
  }
  const normalizeWithOrigins = (preserveUnregister: boolean, preserveRawCall = false) => {
    const tokens: string[] = [];
    const separatedFormatOptions = new Set<number>();
    const attachedSaveForceOptions = new Set<number>();
    for (const [index, arg] of args.entries()) {
      if (arg === "--output-format" || arg === "-O") separatedFormatOptions.add(tokens.length);
      if (arg.startsWith("--save-force=")) attachedSaveForceOptions.add(tokens.length);
      tokens.push(...(preserveRawCall && arg === "--dry-run"
        ? [args[index + 1] !== undefined && !args[index + 1]!.startsWith("-") ? rawCallMarker : rawCallBareMarker]
        : preserveRawCall && arg.startsWith("--dry-run=")
        ? [rawCallMarker]
        : preserveUnregister &&
          ((arg.startsWith("--unregister=") && arg.length > "--unregister=".length) ||
            (arg.startsWith("--register=") && arg.length > "--register=".length))
        ? [arg]
        : normalizeEqualsFormFlags([arg])));
    }
    return { tokens, separatedFormatOptions, attachedSaveForceOptions };
  };
  const normalized = normalizeWithOrigins(false);
  const normalizedArgs = normalized.tokens;
  let extracted: ReturnType<typeof extractGlobalOptions>;
  let initAlignedRest: string[];
  try {
    // Keep an attached raw-call value opaque while extracting global flags.
    // Only adopt this stream for `call`; all other routes use the normal
    // equals-form semantics. A unique marker distinguishes a real argv
    // token from identical text produced by splitting another option.
    let rawCallExtracted: ReturnType<typeof extractGlobalOptions> | undefined;
    if (args.some((arg) => arg === "--dry-run" || arg.startsWith("--dry-run="))) {
      const aligned = normalizeWithOrigins(false, true);
      try {
        const candidate = extractGlobalOptions(aligned.tokens, aligned.separatedFormatOptions, aligned.attachedSaveForceOptions);
        if (candidate.rest[0] === "call") rawCallExtracted = candidate;
      } catch {
        // Preserve ordinary global extraction errors below.
      }
    }
    extracted = rawCallExtracted ?? extractGlobalOptions(normalizedArgs, normalized.separatedFormatOptions, normalized.attachedSaveForceOptions);
    // #358: Preserve raw `--unregister=<nonempty>` tokens unsplit when
    // deriving `init` command admission, help precedence, validation, and
    // reversal so:
    //   1. A detached value (e.g. `--output-format --unregister=init`) cannot
    //      masquerade as the `init` command.
    //   2. Attached help-like text (`--unregister=--help`, `--unregister=-h`)
    //      and dash-prefixed values (`--unregister=-1`) keep their
    //      attached-value boundary rather than acting as synthetic
    //      `--help`/`-1` flags.
    //   3. Top-level `--help`/`-h`/`--version`/`-v` short-circuits stay
    //      untouched, and any error thrown by the aligned extraction shares
    //      this formatted error boundary rather than escaping `main()`.
    const hasValuedEqualsUnregisterInArgs = args.some(
      (arg) =>
        (arg.startsWith("--unregister=") && arg.length > "--unregister=".length) ||
        (arg.startsWith("--register=") && arg.length > "--register=".length),
    );
    const firstRest = extracted.rest[0];
    const extractForInit = () => {
      const aligned = normalizeWithOrigins(true);
      return extractGlobalOptions(aligned.tokens, aligned.separatedFormatOptions, aligned.attachedSaveForceOptions).rest;
    };
    if (hasValuedEqualsUnregisterInArgs && firstRest === "init") {
      initAlignedRest = extractForInit();
    } else if (hasValuedEqualsUnregisterInArgs && extracted.rest.includes("init")) {
      try {
        initAlignedRest = extractForInit();
      } catch {
        initAlignedRest = extracted.rest;
      }
    } else {
      initAlignedRest = extracted.rest;
    }
  } catch (error) {
    invocation.writeStderr(
      formatErrorOutput(error, bestEffortOutputMode(normalizedArgs, invocation), envSecrets),
    );
    return getErrorExitCode(error);
  }
  const { outputFormat, forcePretty, forceRaw, provider, noFallback, isolated, rest } = extracted;
  if (isolated) {
    env = { ...env, SCOUTLINE_ISOLATED: "1" };
    // ADR-0006 §5: Brave's default harvest writes the shared quota
    // snapshot from its own store, outside the shared-state skip below
    // (the `consume` and refresh gates). Keyed on the flag, not on the env
    // stamp above: the env-only partial mode still harvests. Production
    // mode only, like the zai rebuild — an injected list keeps its seams.
    if (dependencies.providerDescriptors === undefined) {
      productionZaiLedgerDescriptors = productionZaiLedgerDescriptors.map((descriptor) =>
        descriptor.id === "brave"
          ? createBraveDescriptor({ onRateLimitHarvest: () => {} })
          : descriptor,
      );
    }
  }

  // Under `--isolated`, build response caches scoped to `<root>/cache/isolated/<pid>-<token>`
  // via createFileResponseCache. An injected `dependencies.*Cache` always wins.
  const defaultCache = isolated
    ? createFileResponseCache(() => responseCacheDir(env))
    : defaultResponseCache;

  const searchCache = dependencies.searchCache ?? defaultCache;
  const searchSleep = dependencies.searchSleep ?? realSleep;
  const searchRandom = dependencies.searchRandom ?? Math.random;
  // P6-07: Repository execution defaults to the same production values
  // as Search but stays as separate optional MainDependencies so
  // repository tests can inject isolated in-memory doubles.
  const repositoryCache = dependencies.repositoryCache ?? defaultCache;
  const repositorySleep = dependencies.repositorySleep ?? realSleep;
  const repositoryRandom = dependencies.repositoryRandom ?? Math.random;
  // Reader Migration Ticket 04: Reader execution defaults to the same
  // production values as Search/Repository but stays as separate
  // optional MainDependencies so reader tests can inject isolated
  // in-memory doubles.
  const readerCache = dependencies.readerCache ?? defaultCache;
  const readerSleep = dependencies.readerSleep ?? realSleep;
  const readerRandom = dependencies.readerRandom ?? Math.random;
  // Tavily integration Ticket 05: Crawl execution defaults to the same
  // production values as Search/Repository/Reader but stays as separate
  // optional MainDependencies so crawl tests can inject isolated
  // in-memory doubles.
  const crawlCache = dependencies.crawlCache ?? defaultCache;
  const crawlSleep = dependencies.crawlSleep ?? realSleep;
  const crawlRandom = dependencies.crawlRandom ?? Math.random;
  // Tavily integration Ticket 06: Map execution defaults to the same
  // production values as Search/Repository/Reader/Crawl but stays as
  // separate optional MainDependencies so map tests can inject isolated
  // in-memory doubles.
  const mapCache = dependencies.mapCache ?? defaultCache;
  const mapSleep = dependencies.mapSleep ?? realSleep;
  const mapRandom = dependencies.mapRandom ?? Math.random;
  // Tavily integration Ticket 07: Research execution defaults to the same
  // production values as Search/Repository/Reader/Crawl/Map but stays as
  // separate optional MainDependencies so research tests can inject
  // isolated in-memory doubles.
  const researchCache = dependencies.researchCache ?? defaultCache;
  const researchSleep = dependencies.researchSleep ?? realSleep;
  const researchRandom = dependencies.researchRandom ?? Math.random;
  // Issue #140: Science execution defaults to the same production
  // values as every prior triple but stays as separate optional
  // MainDependencies so science tests can inject isolated in-memory
  // doubles. (Integration merge with #183: the isolated `defaultCache`
  // factory applies to science like every other capability.)
  const scienceCache = dependencies.scienceCache ?? defaultCache;
  const scienceSleep = dependencies.scienceSleep ?? realSleep;
  const scienceRandom = dependencies.scienceRandom ?? Math.random;

  // Fixup C — B10: resolve the output mode BEFORE the dispatch try/catch.
  // An invalid explicit mode still surfaces as a typed ValidationError,
  // but the surface formatter uses the user's REQUESTED mode (or the
  // best deterministic fallback) so the envelope matches what the user
  // asked for. Pre-invocation validation errors (provider resolution,
  // missing credentials, count parsing, etc.) MUST honour the requested
  // output mode the same way handler errors do.
  let outputMode: OutputMode;
  try {
    outputMode = resolveOutputMode(
      outputFormat,
      forcePretty ?? false,
      forceRaw ?? false,
      invocation,
    );
  } catch (error) {
    // The explicit mode is invalid — fall back to a deterministic
    // compact form so we can still surface a structured error envelope.
    invocation.writeStderr(formatErrorOutput(error, "data", envSecrets));
    return getErrorExitCode(error);
  }

  const effectiveRest =
    rest[0] === "init" || initAlignedRest[0] === "init" ? initAlignedRest : rest;

  // Credential-free commands: --help / --version short-circuit before any
  // config-file load so a corrupt or unreadable config.json never blocks
  // them (T2a — command classification).
  if (effectiveRest.length === 0 || effectiveRest[0] === "--help" || effectiveRest[0] === "-h") {
    invocation.writeStdout(MAIN_HELP);
    return 0;
  }

  if (effectiveRest[0] === "--version" || effectiveRest[0] === "-v") {
    invocation.writeStdout(VERSION);
    return 0;
  }

  const command = effectiveRest[0] ?? "";
  const rawCommandArgs = effectiveRest.slice(1);
  const commandArgs = command === "call"
    ? rawCommandArgs.filter((arg) => arg !== rawCallBareMarker)
    : rawCommandArgs;

  // Reject any valued occurrence before registration/config work.
  if (command === "call" && rawCommandArgs.includes(rawCallMarker)) {
    if (isCommandHelpInvocation(commandArgs) && (args.includes("--help") || args.includes("-h"))) {
      invocation.writeStdout(CALL_HELP);
      return 0;
    }
    const error = new ValidationError(
      "--dry-run is a boolean flag and takes no value",
      "Pass the bare --dry-run to enable it, or omit it.",
    );
    invocation.writeStderr(formatErrorOutput(error, outputMode, envSecrets));
    return getErrorExitCode(error);
  }

  // Experimental lane flags must not turn documentation into input parsing,
  // record work or a paid investigation. Keep plain-mode flag precedence intact.
  if (command === "investigate" && isCommandHelpInvocation(commandArgs) &&
      commandArgs.some(arg => ["--requirements", "--requirements-json", "--caller-request", "--caller-request-json", "--workflow"].includes(arg))) {
    invocation.writeStdout(INVESTIGATE_HELP + INVESTIGATE_REQUIREMENTS_HELP + INVESTIGATE_CALLER_HELP + INVESTIGATE_WORKFLOW_HELP);
    return 0;
  }

  // Caller operation input is validated before credential/config work; offline reads never initialize a runtime.
  let callerRequest: unknown;
  let callerInterrupt: AbortController | undefined;
  let callerRelease: (() => void) | undefined;
  if (command === "investigate" && commandArgs.some(a => a === "--caller-request" || a === "--caller-request-json")) {
    callerInterrupt = new AbortController();
    const onInterrupt = (): void => callerInterrupt!.abort();
    const release = dependencies.requirementsUserInterrupt?.(onInterrupt) ?? (() => { process.on("SIGINT", onInterrupt); return () => process.removeListener("SIGINT", onInterrupt); })();
    let callerReleased = false;
    callerRelease = () => {
      if (callerReleased) return;
      callerReleased = true;
      release();
    };
    try {
      const parsed = parseArgs(commandArgs), f = parsed.flags;
      if (f.workflow !== undefined) {
        throw new ValidationError(
          "--workflow and --caller-request/--caller-request-json are mutually exclusive.",
          "Pass exactly one investigation mode.",
        );
      }
      if (f["caller-request"] !== undefined && f["caller-request-json"] !== undefined) throw new ValidationError("Caller request sources are mutually exclusive.");
      const stdin = f["caller-request"] === true && parsed.positional.length === 1 && parsed.positional[0] === "-";
      if (parsed.positional.length && !stdin) throw new ValidationError("Caller request does not accept a positional question.");
      for (const flag of ["cache", "output", "no-output"]) {
        if (commandArgs.includes(`--${flag}`)) throw new ValidationError(`--${flag} cannot combine with caller-assisted operations.`);
      }
      const allowed = new Set(["caller-request", "caller-request-json", "no-cache", "cache"]);
      for (const k of Object.keys(f)) if (!allowed.has(k)) throw new ValidationError(`--${k} cannot combine with caller-assisted operations.`);
      const inline = f["caller-request-json"], file = f["caller-request"];
      const source = inline !== undefined ? (() => { if (typeof inline !== "string" || !inline) throw new ValidationError("--caller-request-json requires JSON."); return {kind:"inline" as const,value:inline}; })()
        : stdin ? {kind:"stdin" as const} : (() => { if(typeof file!=="string"||!file)throw new ValidationError("--caller-request requires a file or '-'.");return {kind:"file" as const,path:file};})();
      callerRequest = await readCallerRequest(source, signal => invocation.readStdin(MAX_REQUIREMENTS_BYTES_HANDLER,signal),callerInterrupt.signal);
      if(callerInterrupt.signal.aborted)throw new CallerInputInterruptedError();
      if (!["start","continue"].includes((callerRequest as {operation:string}).operation)) {
        // Redaction-only local config read for EVERY offline record
        // operation — INCLUDING delete. Judge credentials can now be
        // stored, so the env-only shortcut can no longer establish the
        // secret basis; the read constructs no judge, validates no
        // activation and performs no HTTP. A structurally corrupt or
        // unreadable config refuses BEFORE the record is touched, so a
        // refused delete leaves the record intact.
        try {
          let viewConfig: ScoutlineConfig;
          if (loadScoutlineConfig) viewConfig = await loadScoutlineConfig();
          else {
            const inspection = await inspectConfig({filePath:path.join(resolveConfigRootPure(env,{homedir:os.homedir()}),"config.json")});
            if (inspection.status === "corrupt") throw new ValidationError("Caller view unavailable under the active redaction profile.");
            viewConfig = inspection.status === "absent" ? {version:1,providers:{}} : inspection.config;
          }
          const viewEnv = resolveEnvFromConfig(env,viewConfig,providerDescriptors);
          for (const secret of configuredSecrets(viewEnv)) if (!envSecrets.includes(secret)) envSecrets.push(secret);
          // Both stored route keys — including an inactive or
          // overridden one — join the redaction basis.
          for (const secret of collectJudgeSecrets(viewEnv,snapshotJudgeSettings(viewConfig.judge)??{})) if (!envSecrets.includes(secret)) envSecrets.push(secret);
        } catch {
          throw new ValidationError("Caller view unavailable under the active redaction profile.");
        }
        const root = env.SCOUTLINE_INVESTIGATIONS_DIR ?? path.join(resolveConfigRootPure(env,{homedir:os.homedir()}),"investigations");
        const exit = await invokeCommand(invocation,()=>handleInvestigateCaller(callerRequest,root,{readFile: p=>readRequirementsFileBounded(p,MAX_REQUIREMENTS_BYTES_HANDLER),readStdin:s=>invocation.readStdin(MAX_REQUIREMENTS_BYTES_HANDLER,s),now:Date.now},{env,secrets:envSecrets}),outputMode,undefined,envSecrets);
        callerRelease();return exit;
      }
    } catch(error) {callerRelease();invocation.writeStderr(formatErrorOutput(error,outputMode,envSecrets));return getErrorExitCode(error);}
  }

  try {
  // #244: validate the env doors ONCE, pre-dispatch, for ALL command
  // RUNS — a typo'd env value used to fail only on the paths that
  // happened to resolve it first (quota yes, config get no). Help
  // invocations stay exempt (documentation, not a run — the same
  // doctrine as the --max-chars/--no-journal gates and the existing
  // "<cmd> --help succeeds with an invalid SCOUTLINE_PROVIDER" pins:
  // rendering help must never require a valid environment). Runs before
  // the strict-flags gate and every command-specific gate, and before
  // any disk or network work (the agent-registration check below), so a
  // doomed run costs nothing. Bare `--help`/`--version` already
  // returned above.
  // Hoisted above the pre-dispatch gates, save guards, and credential-free
  // short-circuits: a command-help invocation (`<cmd> --help`) is
  // documentation, not a run, so pre-dispatch gates and save guards must
  // not refuse it. The credentialed section below reuses this binding.
  const isHelpInvocation = isCommandHelpInvocation(commandArgs);
  if (!isHelpInvocation) {
    try {
      validateEnvDoors(env, command, provider);
    } catch (error) {
      invocation.writeStderr(formatErrorOutput(error, outputMode, envSecrets));
      return getErrorExitCode(error);
    }
  }

  // #241: opt-in strict flag mode. Fires before every other pre-dispatch
  // gate (and before the agent-registration disk check) so a doomed run
  // costs nothing: with SCOUTLINE_STRICT_FLAGS set to any non-empty
  // value, a flag token the command's allowlist does not name rejects
  // with the batch-style error. The lenient default (unset/empty env)
  // stays byte-identical — unknown flags are accepted and dropped.
  if (typeof env.SCOUTLINE_STRICT_FLAGS === "string" && env.SCOUTLINE_STRICT_FLAGS.length > 0) {
    const strictCommandArgs = command === "init" ? normalizeEqualsFormFlags(commandArgs) : commandArgs;
    const unknownFlag = findUnknownStrictFlag(command, strictCommandArgs);
    if (unknownFlag !== undefined) {
      invocation.writeStderr(
        formatErrorOutput(
          new ValidationError(
            `unknown flag "${unknownFlag}" for command "${command}" (SCOUTLINE_STRICT_FLAGS is enabled)`,
            `Run "scoutline ${command} --help" for the accepted flags, or unset SCOUTLINE_STRICT_FLAGS to restore lenient flag handling.`,
          ),
          outputMode,
          envSecrets,
        ),
      );
      return 1;
    }
  }

  // #358: `init --unregister` is a bare switch. Reject valued `--unregister`
  // spellings (`--unregister=false`, `--unregister false`, `--unregister=-1`,
  // `--unregister=--help`, or any nonempty value, including when followed by
  // a bare `--unregister` that would mask it under last-value parsing)
  // BEFORE any lazy registration refresh, reversal, or wizard prompt. Check
  // preserved equals-form tokens too so dash-prefixed values cannot hide as
  // separate flags after #263 normalization. Genuine explicit help
  // precedence (`isHelpInvocation`) and the #263 empty-equals (`--unregister=`)
  // valueless normalization stay intact.
  if (command === "init" && !isHelpInvocation) {
    const hasValuedEqualsToken = commandArgs.some(
      (arg) => arg.startsWith("--unregister=") && arg.length > "--unregister=".length,
    );
    const unregisterValues = collectLongFlagValues(commandArgs, "unregister");
    if (hasValuedEqualsToken || unregisterValues.some((value) => value !== true)) {
      const error = new ValidationError(
        "--unregister is a boolean flag and takes no value",
        "Pass the bare --unregister switch to reverse agent registration, or omit it.",
      );
      invocation.writeStderr(formatErrorOutput(error, outputMode, envSecrets));
      return getErrorExitCode(error);
    }
  }

  let initRegisterTargets: string[] | undefined;
  let initRegisterRoots: { home: string; configRoot: string } | undefined;
  let initRegisterStore: ReturnType<typeof createDefaultConfigStore> | undefined;
  if (command === "init" && !isHelpInvocation) {
    try {
      initRegisterTargets = parseInitRegisterTargets(commandArgs);
    } catch (error) {
      invocation.writeStderr(formatErrorOutput(error, outputMode, envSecrets));
      return getErrorExitCode(error);
    }
    if (initRegisterTargets !== undefined) {
      initRegisterRoots =
        dependencies.agentRegistrationRoots ??
        (() => ({ home: os.homedir(), configRoot: resolveConfigRoot() }))();
      const registerConfigPath = configFilePath(initRegisterRoots.configRoot);
      initRegisterStore =
        dependencies.initConfigStore ??
        createDefaultConfigStore({ filePath: registerConfigPath });
      const inspection = await initRegisterStore.inspect();
      if (inspection.status === "corrupt") {
        invocation.writeStderr(
          `scoutline: config.json is corrupt (${inspection.error instanceof Error ? inspection.error.message : String(inspection.error)}) — refusing to overwrite during --register. ` +
            `Run \`scoutline init\` in a TTY to repair, or fix/remove ${inspection.filePath}.\n`,
        );
        return 1;
      }
    }
  }

  // Lazy agent-registration stamp check (agent registration D5/D6):
  // fires exactly once per CLI run, before command dispatch. Stamp-absent
  // runs are zero-cost no-ops; drift refreshes the registered tools. A
  // rejection is degraded to a stderr notice so a broken refresh never
  // breaks the invoked command.
  const agentRegistrationCheck =
    dependencies.agentRegistrationCheck ??
    (() =>
      checkAgentRegistration({
        home: os.homedir(),
        configRoot: resolveConfigRoot(),
        version: VERSION,
        writeStderr: (value) => invocation.writeStderr(value),
      }));
  try {
    await agentRegistrationCheck();
  } catch (error) {
    invocation.writeStderr(
      `scoutline: agent registration check failed — ${
        error instanceof Error ? error.message : String(error)
      } (command continues)\n`,
    );
  }

  // ADR-0007 D5 — rejection matrix, fired at parse time before any
  // dispatch: a command without an Output Budget ladder that carries
  // `--max-chars` rejects UNSUPPORTED_OPTION instead of accepting and
  // dropping it. Uses the #263-normalized argv (any `--max-chars`
  // token, valued or not — collectLongFlagValues only matches the
  // exact flag form); subcommand-level ladder surfaces (repo
  // search/read/brief) and repo tree's own rejection are decided
  // downstream in `repo` handling. Help invocations stay exempt:
  // `--help` is documentation, not a run.
  // Grammar note (#280, superseding review T6): since #263 the
  // equals form IS matched — `--max-chars=500` normalizes to the
  // space form before this gate and rejects identically
  // (UNSUPPORTED_OPTION). `--no-max-chars` remains unmatched, but
  // that is generic unknown-flag behavior (strict mode rejects it),
  // not a gate asymmetry.
  if (
    !isHelpInvocation &&
    REJECT_MAX_CHARS_COMMANDS.has(command) &&
    collectLongFlagValues(rest, "max-chars").length > 0
  ) {
    invocation.writeStderr(
      formatErrorOutput(
        new CommandOptionUnsupportedError(command, "--max-chars"),
        outputMode,
        envSecrets,
      ),
    );
    return 1;
  }

  // History-journal merge T2a — `--no-journal` is command-local (the
  // --max-chars pattern above): rejected at parse time on every command
  // outside the three journalable surfaces, so no accept-and-drop hole
  // exists for a privacy flag. Uses the #263-normalized argv like the
  // max-chars gate above (`--no-journal=1` rejects identically);
  // help invocations stay exempt (documentation, not a run).
  if (
    !isHelpInvocation &&
    !ACCEPT_NO_JOURNAL_COMMANDS.has(command) &&
    collectLongFlagValues(rest, "no-journal").length > 0
  ) {
    invocation.writeStderr(
      formatErrorOutput(
        new CommandOptionUnsupportedError(command, "--no-journal"),
        outputMode,
        envSecrets,
      ),
    );
    return 1;
  }
  const noJournal = !isHelpInvocation && collectLongFlagValues(rest, "no-journal").length > 0;

  // PB-T1/PB-T2 — Quota snapshot store + consumption sink.
  //
  // Constructed once here so `buildHandlerDeps` can close over
  // `consume` and thread it through every handler. The hermeticity
  // gate (`quotaRefreshEnabled`, mirroring trigger-detection): the
  // PRODUCTION sink is built ONLY in full production mode (no
  // injected `loadScoutlineConfig` AND no injected `providerDescriptors`).
  // Either injection signals a test that owns its own descriptor/config
  // construction; without this gate, the production sink would silently
  // reach the user's real `~/.scoutline/state.json` during a test run
  // that did not inject `quotaStore` either. Tests that need to assert
  // on consumption inject `MainDependencies.consume` directly.
  //
  // The sink is the *where* of consumption recording; shared execution
  // (`lib/execution.ts`) is the *when* (one event per billable invoke
  // attempt, after the cache-miss check, around each `invoke()` call).
  // Shared execution awaits `record()` per invoke attempt, so the write
  // is on the critical path before the result returns outward —
  // surviving the bin's immediate `process.exit(status)`.
  const quotaRefreshEnabled = !loadScoutlineConfig && !dependencies.providerDescriptors;
  // #132: deps.env plumbed into the default quota store — the state path
  // resolves from the SAME injected env the usage-ledger sink below reads
  // (resolveConfigRootPure over MainDependencies.env), not ambient
  // process.env. Closes the env asymmetry that made every main()-driven
  // test without a `quotaStore` injection read the ambient config root.
  const quotaStore = dependencies.quotaStore ?? createDefaultQuotaStore({ env });
  // Production records consumption through BOTH sinks (usage-ledger
  // DESIGN D3): the PB-T1 quota-store snapshot store (unchanged,
  // including scaffold-before-snapshot + harvest reconcile) and the usage ledger
  // (sibling `usage.json` under the same config root, resolved through
  // the pure `resolveUsageLedgerPath()`; warnings default to stderr
  // like the quota sink). The composite isolates each side — one
  // sink's failure becomes one redacted warning and never blocks or
  // fails the other.
  // glm-ocr lane: late-bound sink reference for the rebuilt zai
  // descriptor (assigned immediately after `consume` below).
  const consume: ConsumptionSink | undefined =
    dependencies.consume ??
    // ADR-0006 §5: --isolated runs skip local state persistence
    // entirely — no usage-ledger writes, no quota-snapshot writes — so
    // concurrent isolated processes never contend on shared
    // config-root files. Reads (doctor's quota view) are unaffected.
    (quotaRefreshEnabled && !isolated
      ? createCompositeConsumptionSink(
          createQuotaStoreConsumptionSink({ store: quotaStore, now: now ?? Date.now }),
          // The ledger path resolves from the SAME injected-env config
          // root `handleUsage` reads through (resolveConfigRootPure over
          // MainDependencies.env) — not from ambient process.env — so an
          // embedded caller or hermetic run that injects
          // SCOUTLINE_CONFIG_DIR sees its recorded usage in the root the
          // `usage` command reports from (review P2).
          createUsageLedgerSink({
            filePath: resolveUsageLedgerPath(
              resolveConfigRootPure(env, { homedir: os.homedir() }),
            ),
          }),
        )
      : undefined);
  zaiLedgerSink = consume;
  // PB-T4: quota snapshot for selection. Declared here so
  // `buildHandlerDeps` closes over the binding; assigned AFTER the
  // PB-T1 pre-command refresh so observational commands' fresh data is
  // reflected. The seven shared handlers consume this via
  // `resolveEffectiveProvider`; Doctor/quota/cache/init/raw-tools
  // ignore it. Hermeticity gate mirrors `consume`: the PRODUCTION read
  // runs only in full production mode; tests inject `quotaState`
  // directly when they assert a specific selection outcome, and
  // otherwise leave it undefined so the resolver degrades to
  // first-eligible (pre-PB-T4 behaviour).
  let quotaState: QuotaState | undefined = dependencies.quotaState;

  // Build HandlerDependencies for a given credential view. The
  // cache/sleep/random fields are always available (resolved above); only
  // env/secrets/fallbackEnabled depend on whether config has been loaded.
  // Requirements-lane selection parity (cold-review finding 6): a
  // fail-open reader over main's production quotaStore, exposed ONLY
  // to the requirements branch (the branch awaits it once, before the
  // lane resolves a provider; no refresh, no transport).
  const requirementsSnapshotReader = async (): Promise<unknown> => {
    // Exact main parity (cold-review finding 6): the requirements lane
    // resolves through the established resolver with the SAME inputs
    // main itself would hand it — its fail-open store read, production
    // or injected. The read NEVER refreshes and NEVER transports; when
    // it yields nothing the resolver's documented undefined-snapshot
    // compatibility branch applies (no invented snapshot).
    try {
      return await quotaStore.read();
    } catch {
      return undefined; // fail-open: the store's own compat behavior
    }
  };
  const buildHandlerDeps = (
    credEnv: NodeJS.ProcessEnv,
    credSecrets: string[],
    credFallback: boolean,
    credRouting: HandlerDependencies["routing"] = undefined,
    credFanout: boolean | undefined = undefined,
    credFusion: HandlerDependencies["fusionMode"] = undefined,
    credJudgeSettings: JudgeSettings | undefined = undefined,
  ): HandlerDependencies => ({
    invocation,
    synthesize: dependencies.synthesize,
    requirementsRuntime: dependencies.requirementsRuntime,
    // Requirements-lane selection parity (cold-review finding 6): the
    // fail-open snapshot read main's quotaStore would perform, exposed
    // ONLY to this lane so the shared resolver sees production inputs
    // without changing any other command's selection.
    // Caller injection wins (tests can stall or pin this seam); the
    // default is main's own fail-open reader.
    readRequirementsQuotaSnapshot: dependencies.readRequirementsQuotaSnapshot ?? requirementsSnapshotReader,
    requirementsUserInterrupt: dependencies.requirementsUserInterrupt,
    env: credEnv,
    secrets: credSecrets,
    now,
    provider,
    providerDescriptors: productionZaiLedgerDescriptors,
    fallbackEnabled: credFallback,
    routing: credRouting,
    configFanout: credFanout,
    fusionMode: credFusion,
    // The owned judge-settings snapshot — present ONLY on the
    // loaded-config path. The early credential-free command paths carry
    // none, so their behavior is byte-identical to before.
    judgeSettings: credJudgeSettings,
    searchCache,
    searchSleep,
    searchRandom,
    repositoryCache,
    repositorySleep,
    repositoryRandom,
    readerCache,
    readerSleep,
    readerRandom,
    crawlCache,
    crawlSleep,
    crawlRandom,
    mapCache,
    mapSleep,
    mapRandom,
    researchCache,
    researchSleep,
    researchRandom,
    scienceCache,
    scienceSleep,
    scienceRandom,
    researchRegisterInterrupt: dependencies.researchRegisterInterrupt,
    // Promoter wiring (T3b). When the caller explicitly injects a
    // promoter, use it unless --isolated is set. Otherwise, in
    // PRODUCTION (no injected config reader), construct the default
    // real-file promoter. When a test injects `loadScoutlineConfig`
    // (hermetic in-memory config), promotion is DISABLED so the
    // default promoter never reaches the user's real
    // ~/.scoutline/config.json during a test run.
    verificationPromoter:
      isolated ? undefined : dependencies.verificationPromoter ??
      (loadScoutlineConfig ? undefined : createDefaultVerificationPromoter()),
    // PB-T2: thread the production consumption sink through. `consume`
    // is constructed once in `main` (below) and shared by every
    // handler; tests inject their own through `MainDependencies.consume`.
    // When undefined (test path that didn't opt in), no events fire.
    consume,
    // PB-T4: thread the quota snapshot for selection. `quotaState` is
    // resolved once in `main` (below) after the PB-T1 pre-command
    // refresh and shared by every handler; tests inject their own
    // through `MainDependencies.quotaState`. When undefined (test path
    // or no-snapshot production run), `resolveEffectiveProvider`
    // degrades to first-eligible in registry order.
    quotaState,
    // PB-T5: thread the quota store for `quota`'s live-probe
    // write-through. Doctor ignores this field (it never live-probes
    // quota). Tests inject an in-memory double; production wires the
    // singleton constructed in `main`. ADR-0006 §5: an --isolated run
    // wires none, so a live probe still returns its row and only the
    // write is skipped (the same gate as `consume`); an injected store
    // still wins.
    quotaStore: dependencies.quotaStore ?? (quotaRefreshEnabled && !isolated ? quotaStore : undefined),
    // Cache Prune Ticket 5: thread the optional injected `pruneCaches`
    // through to `handleCache`. Production defaults to the on-disk
    // function from `src/lib/cache.js`; tests inject a double so the
    // dispatcher contract can be exercised without touching disk.
    pruneCaches: dependencies.pruneCaches,
    // Review r3 (P1): history handlers read the artifacts log through
    // this seam. Production wires the real readLog; tests inject a
    // counting spy (export's read-count pin).
    readArtifactsLog: dependencies.readArtifactsLog,
    // PB-T5: verification records are NOT threaded here. They are
    // derived from `config` AFTER it is loaded (the credentialed
    // path); `buildHandlerDeps` runs once BEFORE config load (the
    // cache short-circuit), so referencing `config` here would be a
    // use-before-initialization error. The post-config
    // `handlerDepsWithVerification` spread below threads the resolved
    // records in for Doctor.
  });

  // Cache is credential-free (no Provider resolution, no descriptor lookup,
  // no transport). Short-circuit before config load so a corrupt
  // config.json never blocks cache inspection or clearing. Env-only
  // secrets suffice: the stats/clear output carries no credentials.
  if (command === "cache") {
    try {
      return await handleCache(commandArgs, outputMode, buildHandlerDeps(env, envSecrets, true));
    } catch (error) {
      invocation.writeStderr(formatErrorOutput(error, outputMode, envSecrets));
      return getErrorExitCode(error);
    }
  }

  // `usage` is credential-free (reads only <config-root>/usage.json; no
  // Provider resolution, no Adapter, no transport — the same
  // short-circuit class as `cache`). Dispatching before config load
  // keeps a corrupt config.json from blocking the usage report and
  // keeps trigger detection unreached. Fail-open ledger reads mean a
  // missing/corrupt file still exits 0 with an empty window (DESIGN D8).
  if (command === "usage") {
    try {
      return await handleUsage(commandArgs, outputMode, buildHandlerDeps(env, envSecrets, true));
    } catch (error) {
      invocation.writeStderr(formatErrorOutput(error, outputMode, envSecrets));
      return getErrorExitCode(error);
    }
  }

  // `history` is credential-free (reads only the artifacts store; no
  // Provider resolution, no Adapter, no transport — the same
  // short-circuit class as `usage`/`cache`). Dispatching before config
  // load keeps a corrupt config.json from blocking the inventory.
  // Fail-open log reads mean a missing/corrupt store still exits 0 with
  // an empty inventory (save-artifacts T5, DESIGN D7).
  if (command === "history") {
    try {
      return await handleHistory(commandArgs, outputMode, buildHandlerDeps(env, envSecrets, true));
    } catch (error) {
      invocation.writeStderr(formatErrorOutput(error, outputMode, envSecrets));
      return getErrorExitCode(error);
    }
  }

  // `init` manages config itself (it inspects + writes via the T1
  // primitives, never reads the resolvedEnv the credentialed path
  // produces). Short-circuit before the credentialed config load so a
  // corrupt or unreadable config.json never blocks the wizard that is
  // documented to repair it. The wizard is presented-only; it does not
  // dispatch through the credentialed handler boundary. Release gate
  // (T3a ticket): the command's code lands now, but its public docs
  // (MAIN_HELP Commands list, README setup, skills/) wait for T3b.
  if (command === "init") {
    // Help precedence: `init --unregister --help` is documentation, not a
    // run — the isHelpInvocation binding (computed above, reused by the
    // save guards) must win over the reversal.
    if (commandArgs.includes("--unregister") && !isHelpInvocation) {
      // Agent registration D2/D4: non-interactive disk-scan reversal —
      // never falls into the wizard (the parse pin from the deploy
      // module's wiring tests). Failures degrade to a stderr notice and
      // a non-zero exit; ENOENT during the scan is the expected
      // pre-registration state, never fatal.
      const roots =
        dependencies.agentRegistrationRoots ??
        (() => ({ home: os.homedir(), configRoot: resolveConfigRoot() }))();
      // Config cleanup stays within the SAME root the reversal scans
      // (production: identical to ambient; injected roots: no ambient
      // touch — the store and path both honor roots.configRoot).
      const unregisterConfigPath = configFilePath(roots.configRoot);
      const store =
        dependencies.initConfigStore ??
        createDefaultConfigStore({ filePath: unregisterConfigPath });
      try {
        await unregisterAgentTools({
          home: roots.home,
          configRoot: roots.configRoot,
          configFilePath: unregisterConfigPath,
          ...(store.clearAgentRules
            ? { clearAgentRules: () => store.clearAgentRules!({ filePath: unregisterConfigPath }) }
            : {
                // Injected test doubles without clearAgentRules keep using
                // their own inspect/write callbacks.
                inspectConfig: () => store.inspect(),
                writeConfig: (config) => store.write(config),
              }),
        });
        invocation.writeStdout(`scoutline: agent registration removed\n`);
        return 0;
      } catch (error) {
        invocation.writeStderr(
          `scoutline: init --unregister failed — ${
            error instanceof Error ? error.message : String(error)
          }\n`,
        );
        return 1;
      }
    }
    if (initRegisterTargets !== undefined && !isHelpInvocation) {
      const roots = initRegisterRoots!;
      const store = initRegisterStore!;
      try {
        return await runNonInteractiveAgentRegistration({
          tools: initRegisterTargets,
          roots,
          configStore: store,
          writeStdout: (value) => invocation.writeStdout(value),
          writeStderr: (value) => invocation.writeStderr(value),
        });
      } catch (error) {
        invocation.writeStderr(formatErrorOutput(error, outputMode, envSecrets));
        return getErrorExitCode(error);
      }
    }
    const initDeps: InitDependencies = {
      descriptors: providerDescriptors,
      prompts: dependencies.initPrompts ?? createInquirerPrompts(),
      configStore: dependencies.initConfigStore ?? createDefaultConfigStore(),
      env,
      now: now ?? Date.now,
      stdinIsTTY: invocation.stdinIsTTY,
      writeStderr: (value) => invocation.writeStderr(value),
      writeStdout: (value) => invocation.writeStdout(value),
      // Production default mirrors the --unregister branch: without a
      // fallback the wizard agent step would be test-only dead code.
      agentRegistrationRoots: dependencies.agentRegistrationRoots ?? {
        home: os.homedir(),
        configRoot: resolveConfigRoot(),
      },
    };
    try {
      return await handleInitWithHelp(commandArgs, initDeps);
    } catch (error) {
      invocation.writeStderr(formatErrorOutput(error, outputMode, envSecrets));
      return getErrorExitCode(error);
    }
  }

  // `config` manages config.json itself through the typed key registry:
  // its own read/parse/write resolves against the INJECTED env, never
  // resolvedEnv, so the dispatcher's inspected file (ambient env) can
  // never diverge from the file the command acts on. Short-circuit
  // before the credentialed config load so a corrupt or unreadable
  // config.json never blocks the command family documented to inspect
  // and repair it (same rationale as `cache`/`init`).
  if (command === "config") {
    try {
      return await handleConfig(commandArgs, outputMode, buildHandlerDeps(env, envSecrets, true));
    } catch (error) {
      invocation.writeStderr(formatErrorOutput(error, outputMode, envSecrets));
      return getErrorExitCode(error);
    }
  }

  // `fetch` is credential-free (direct network call to target origin;
  // no Provider resolution, no Adapter, no LLM translation, no quota
  // tracking). Short-circuit before the credentialed config load so
  // missing or unconfigured ~/.scoutline/config.json never blocks direct
  // evidentiary downloads or API calls (ADR-0006).
  if (command === "fetch") {
    try {
      // `--raw` is a CONTENT flag on fetch (emit the body verbatim),
      // not the legacy global output-mode flag. With no explicit -O it
      // would otherwise resolve the output to `data` and bury the body
      // inside the JSON envelope; route to a text presentation mode so
      // the body prints directly. An explicit -O still wins.
      const fetchOutputMode =
        forceRaw && outputFormat === undefined ? ("compact" as OutputMode) : outputMode;
      return await handleFetch(
        commandArgs,
        fetchOutputMode,
        buildHandlerDeps(env, envSecrets, true),
        forceRaw,
      );
    } catch (error) {
      invocation.writeStderr(formatErrorOutput(error, outputMode, envSecrets));
      return getErrorExitCode(error);
    }
  }

  // `archive` is credential-free (queries Internet Archive public APIs;
  // keyless, no Provider resolution, no Adapter, no quota tracking).
  // Short-circuit before the credentialed config load so missing or
  // unconfigured ~/.scoutline/config.json never blocks CDX searches or
  // snapshot replay (ADR-0006).
  if (command === "archive") {
    try {
      // Same as fetch, but ONLY for `get`: `--raw` there is a content
      // flag (emit the snapshot body verbatim) that must not resolve to
      // the `data` envelope hiding it. `cdx --raw` keeps the legacy
      // global meaning (unwrapped data) — flipping its presentation to
      // the human table was never the flag's contract.
      // Determine the subcommand through the parser (not positional
      // assumption): options may precede `get`/`cdx`.
      const archiveSubcommand = parseArchiveTokens(commandArgs).subcommand;
      // #444: this is the ONLY routing that treats the replay as an exact
      // text surface — `--raw` choosing the mode itself. An explicit `-O`
      // keeps ordinary presentation (JSON envelope or terminated text).
      const rawTextReplay =
        forceRaw && outputFormat === undefined && archiveSubcommand === "get";
      const archiveOutputMode = rawTextReplay
        ? ("compact" as OutputMode)
        : outputMode;
      return await handleArchive(
        commandArgs,
        archiveOutputMode,
        buildHandlerDeps(env, envSecrets, true),
        forceRaw,
        rawTextReplay,
      );
    } catch (error) {
      invocation.writeStderr(formatErrorOutput(error, outputMode, envSecrets));
      return getErrorExitCode(error);
    }
  }

  // `watch` credential-free like archive/fetch (keyless page monitoring
  // — registry CRUD only in T4, no Provider resolution, no Adapter, no
  // quota tracking), so it too short-circuits before the credentialed
  // config load. The `isolated` flag is the global extraction result:
  // watch is stateful BY DESIGN (persistent ring + never-pruned change
  // log under SCOUTLINE_WATCH_DIR), so a subcommand run under
  // --isolated is refused at parse time inside the handler — a unique
  // artifacts namespace would silently orphan the monitored state.
  if (command === "watch") {
    try {
      return await handleWatch(
        commandArgs,
        outputMode,
        buildHandlerDeps(env, envSecrets, true),
        isolated,
      );
    } catch (error) {
      invocation.writeStderr(formatErrorOutput(error, outputMode, envSecrets));
      return getErrorExitCode(error);
    }
  }

  // `science` is credential-free like archive/watch: the five scholarly
  // suppliers are keyless, so missing or unconfigured
  // ~/.scoutline/config.json never blocks a literature search (the
  // archive precedent — dispatch BEFORE the credentialed config load).
  // T10: the science executor fans out across all enabled suppliers by
  // default (the D5 arm order) with DOI-dedup merge.
  if (command === "science") {
    try {
      // One fail-open config consult (review) shared by BOTH kill-switch
      // reads below (journal + provider fallback): science dispatches
      // credential-free BEFORE the shared config load (the archive
      // precedent), so an injected loader that throws or an unreadable
      // file degrades to the always-on defaults (journal on, fallback
      // on) and never blocks the keyless run — the credential-free
      // contract pins a throwing loader to exit 0, and the config
      // warnings the credentialed path prints are not worth a consult.
      let scienceConfig: ScoutlineConfig | undefined;
      try {
        if (loadScoutlineConfig) {
          scienceConfig = await loadScoutlineConfig();
        } else {
          const inspection = await inspectConfig();
          scienceConfig = inspection.status === "valid" ? inspection.config : undefined;
        }
      } catch {
        scienceConfig = undefined; // fail-open: absent/unreadable = defaults
      }
      // T7 journal wiring: journaling is decided the same way the
      // credentialed path below decides it — journalable command, not
      // a help run, not `--no-journal`, not config `"journal": false`
      // (an invalid/absent config degrades to journaling-on).
      let scienceJournaling = !isHelpInvocation && !noJournal;
      if (scienceJournaling) {
        scienceJournaling = scienceConfig?.journal !== false;
      }
      // The capture-wrapped descriptors record which supplier actually
      // served (servedFrom/cacheKey from the supplier's own
      // cacheIdentity); the journal input is consumed by handleScience
      // through the same deps.journal seam search/read/research use.
      const scienceCapture: ServingCapture | undefined = scienceJournaling ? {} : undefined;
      // T10: `science get` fallback honors the kill-switch with the
      // SAME precedence as the credentialed path (review): the
      // `--no-fallback` flag, then SCOUTLINE_NO_FALLBACK env, then the
      // persisted `config.fallbackEnabled` (the wizard's Step-5
      // preference); `true` is the always-on default.
      const scienceFallback = !(
        noFallback ||
        (typeof env.SCOUTLINE_NO_FALLBACK === "string" && env.SCOUTLINE_NO_FALLBACK.length > 0) ||
        scienceConfig?.fallbackEnabled === false
      );
      // File-configured Science credentials (review): the credential-
      // free arm never runs the credentialed env resolution, so a key
      // stored via `scoutline init` (the openalex/pubmed keyed opt-in)
      // was invisible to the science suppliers. Resolve through the
      // SAME seam the credentialed path uses — an env value always
      // wins over the file key, and a missing/invalid config degrades
      // to the raw env (the fail-open posture is unchanged).
      const scienceEnv =
        scienceConfig !== undefined
          ? resolveEnvFromConfig(env, scienceConfig, providerDescriptors)
          : env;
      const scienceDeps = buildHandlerDeps(
        scienceEnv,
        configuredSecrets(scienceEnv),
        scienceFallback,
      );
      // --save on science (ruling): the science arm dispatches
      // credential-free BEFORE the shared saveRequest wiring below, so
      // it runs its own T3 pre-dispatch guard and builds its own save
      // wiring. The save and the journal share ONE capture cell — the
      // journal entry of the SAME run carries saveRef (the T2a
      // cross-link the other handlers get through
      // handlerDepsWithSave); a save-only run still wraps the
      // descriptors around the save's own cell so the artifact's
      // provider routing records the supplier that ACTUALLY served.
      const saveScienceRequest =
        extracted.save !== undefined && SAVE_CAPABLE_COMMANDS.has(command) && !isHelpInvocation
          ? extracted.save
          : undefined;
      if (saveScienceRequest !== undefined) {
        try {
          await assertExportTargetAcceptable(saveScienceRequest);
        } catch (error) {
          invocation.writeStderr(formatErrorOutput(error, outputMode, envSecrets));
          return getErrorExitCode(error);
        }
      }
      const scienceJournalDescriptors =
        scienceCapture === undefined
          ? providerDescriptors
          : captureServingDescriptors(providerDescriptors, scienceCapture);
      const scienceSave = buildSaveWiring(
        saveScienceRequest,
        scienceJournalDescriptors,
        scienceCapture,
      );
      const scienceHandlerDeps =
        scienceCapture === undefined && scienceSave === undefined
          ? scienceDeps
          : {
              ...scienceDeps,
              providerDescriptors:
                scienceSave === undefined ? scienceJournalDescriptors : scienceSave.descriptors,
              ...(scienceCapture === undefined
                ? {}
                : {
                    journal: {
                      capability: "science" as const,
                      capture: scienceCapture,
                    },
                  }),
              ...(scienceSave === undefined ? {} : { save: scienceSave.input }),
            };
      return await handleScience(commandArgs, outputMode, scienceHandlerDeps, {
        explicitProvider: provider,
      });
    } catch (error) {
      invocation.writeStderr(formatErrorOutput(error, outputMode, envSecrets));
      return getErrorExitCode(error);
    }
  }

  // save-artifacts T3 — pre-dispatch guards (DESIGN D6 step 2). The save
  // request only exists for a save-capable command with `--save` present;
  // every other command (capable-but-no-save, non-capable) already had the
  // `--save*` flags stripped in extraction and proceeds untouched. The
  // guards run BEFORE the credentialed config load and any provider or
  // network work: a refused overwrite must not spend the run. Empty stdout
  // is preserved by construction — nothing has written stdout at this
  // point, and the guard surfaces a FILE_ERROR envelope via stderr only.
  // `saveRequest` is the typed seam ticket T4 consumes to perform the
  // actual write; in T3 it stays inert (nothing on this path writes).
  const saveRequest =
    extracted.save !== undefined && SAVE_CAPABLE_COMMANDS.has(command) ? extracted.save : undefined;
  if (saveRequest !== undefined && !isHelpInvocation) {
    try {
      await assertExportTargetAcceptable(saveRequest);
    } catch (error) {
      invocation.writeStderr(formatErrorOutput(error, outputMode, envSecrets));
      return getErrorExitCode(error);
    }
  }

  // Credentialed path: load the config file (T2a — Plan A). T3b makes
  // the load TOLERANT so command help remains usable under a corrupt
  // config (review item 9: "do not force a credential check merely to
  // render help"). The injected reader (when provided) is still strict
  // for backward compatibility with existing tests; the production
  // path uses `inspectConfig`.
  //
  // Classification of the corrupt case:
  //   - command help (`<cmd> --help`): proceed with an empty config so
  //     the handler can render its help. The handler's own help
  //     short-circuit never touches config.
  //   - everything else (including observational `doctor`/`quota`):
  //     refuse with the existing CONFIGURATION_ERROR (exit 3). The
  //     error's help points at `init` as the recovery path.
  // Observational commands do NOT bypass the corrupt refuse — they
  // still need `resolvedEnv` (which needs config) to probe/report.
  const isObservational = OBSERVATIONAL_COMMANDS.has(command);

  let config: ScoutlineConfig;
  if (loadScoutlineConfig) {
    try {
      config = await loadScoutlineConfig();
    } catch (error) {
      if (isHelpInvocation) {
        config = { version: 1, providers: {} };
      } else {
        invocation.writeStderr(formatErrorOutput(error, outputMode, envSecrets));
        return getErrorExitCode(error);
      }
    }
  } else {
    const inspection = await inspectConfig();
    if (inspection.status === "corrupt") {
      if (isHelpInvocation) {
        config = { version: 1, providers: {} };
      } else {
        invocation.writeStderr(formatErrorOutput(inspection.error, outputMode, envSecrets));
        return getErrorExitCode(inspection.error);
      }
    } else if (inspection.status === "absent") {
      config = { version: 1, providers: {} };
    } else {
      // Review round (cubic, wave-2): readConfig's default onWarning
      // prints these to stderr, but the production inspectConfig path
      // silently DROPPED them — a malformed non-boolean `journal` then
      // enabled journaling with no user-visible notice. Forward one
      // concise stderr line per warning through the same advisory
      // channel the env-only hint uses (stdout stays data-only). The
      // injected loadScoutlineConfig path returns a bare config with
      // no warnings, so this loop is production-only by construction.
      for (const warning of inspection.warnings) {
        invocation.writeStderr(`⚠️  config: ${warning.message}
`);
      }
      config = inspection.config;
    }
  }

  // Build resolvedEnv: the injected env with file-configured API keys
  // layered in for any Provider NOT already configured via env (env
  // overrides file; alias precedence preserved). process.env is never
  // mutated — the returned object is a fresh shallow copy owned by this
  // invocation.
  const resolvedEnv = resolveEnvFromConfig(env, config, providerDescriptors);
  // The OWNED judge-settings snapshot of the loaded config (frozen
  // clone). It is resolved ONCE here and threaded down; the runtime
  // never rereads the config and never borrows its mutable object.
  const judgeSettings = snapshotJudgeSettings(config.judge);
  // F5: the redaction basis is the environment's credentials UNION the
  // stored judge credentials of BOTH routes — including an inactive or
  // overridden one. A stored credential is still a credential.
  const secrets = [...new Set([...configuredSecrets(resolvedEnv), ...collectJudgeSecrets(resolvedEnv, judgeSettings ?? {})])];

  if (callerRequest !== undefined) {
    const callerSecrets = [...secrets];
    try {
      const root = resolvedEnv.SCOUTLINE_INVESTIGATIONS_DIR ?? path.join(resolveConfigRootPure(resolvedEnv,{homedir:os.homedir()}),"investigations");
      return await invokeCommand(invocation,()=>handleInvestigateCaller(callerRequest,root,{
        onJudgeDisabled: () => writeJudgeDisabledNotice(invocation),
        readFile:p=>readRequirementsFileBounded(p,MAX_REQUIREMENTS_BYTES_HANDLER),readStdin:s=>invocation.readStdin(MAX_REQUIREMENTS_BYTES_HANDLER,s),now:Date.now,
        requirementsRuntime:dependencies.requirementsRuntime,
        registerUserInterrupt: listener => {const abort=()=>listener();callerInterrupt!.signal.addEventListener("abort",abort);if(callerInterrupt!.signal.aborted)listener();return ()=>callerInterrupt!.signal.removeEventListener("abort",abort);},
        onRuntimeSecrets: values=>{for(const s of values)if(s&&!callerSecrets.includes(s))callerSecrets.push(s);},
      },{env:resolvedEnv,secrets:callerSecrets,provider,noCache:commandArgs.includes("--no-cache"),cache:searchCache,sleep:searchSleep,random:searchRandom,routing:dependencies.routing??config.routing,quotaState,readQuotaSnapshot:dependencies.readRequirementsQuotaSnapshot??requirementsSnapshotReader,providerDescriptors,judgeSettings}),outputMode,undefined,callerSecrets);
    } finally {callerRelease?.();}
  }

  // Trigger detection (T3b — Option B). The ONLY interception here is
  // the env-only one-time hint: when the user is running on
  // environment-variable credentials and has never been through
  // `scoutline init`, we emit a single stderr hint pointing at the
  // wizard and persist `config.json.hintShown` so it never repeats.
  // The command then runs normally and preserves its natural output/exit.
  //
  // The "missing credential everywhere" case is NOT intercepted here:
  // the handler's own preflight already surfaces the existing
  // `CONFIGURATION_ERROR` exit 3 (see
  // {@link missingCredentialError} in trigger-detection.ts for the
  // shared error contract). Intercepting it pre-dispatch would break
  // the locked validation-before-configuration ordering (an invalid
  // `--count` must exit 1 with VALIDATION_ERROR even when no credential
  // is present — see search.test.js "count validation ordering").
  //
  // Hermeticity: trigger detection runs ONLY in full production mode
  // (no injected `loadScoutlineConfig` AND no injected
  // `providerDescriptors`). Either injection signals a test that owns
  // its own config/descriptor construction; fake descriptors routinely
  // lie about `isConfigured`, so trusting them here would mis-classify.
  // Dedicated trigger-detection tests run via subprocess (the real
  // binary) or via `main()` without injecting either, optionally
  // pointed at a temp `SCOUTLINE_CONFIG_DIR`.
  const triggerDetectionEnabled = !loadScoutlineConfig && !dependencies.providerDescriptors;
  if (triggerDetectionEnabled && !isHelpInvocation && !isObservational) {
    const state = classifyCredentialState({
      descriptors: providerDescriptors,
      env,
      resolvedEnv,
      config,
    });
    if (state.kind === "env-only" && config.hintShown !== true) {
      invocation.writeStderr(formatEnvOnlyHint());
      // Persist hintShown best-effort. A write failure is isolated: the
      // hint simply does not repeat within this process; the next run
      // tries again. The injected store keeps tests hermetic.
      // #188: the hintShown marker is a SHARED-config-root write (the
      // default store resolves the ambient root) — under --isolated it is
      // skipped entirely: an isolated run never creates or writes the
      // shared config, and the one-time hint simply repeats next run.
      if (!isolated) {
        const hintStore = dependencies.hintShownStore ?? createDefaultHintShownStore();
        try {
          await hintStore.setHintShown();
        } catch {
          // Best-effort: do not turn a hint into a failure.
        }
      }
    }
  }

  // Provider-fallback resolution (T2a — review blocker 5). Precedence:
  //   1. Invocation opt-out (`--no-fallback` flag or `SCOUTLINE_NO_FALLBACK`
  //      env non-empty) — either disables the cross-Provider candidate
  //      loop, matching the 0.11.0 kill-switch contract.
  //   2. `config.fallbackEnabled` — the wizard's Step-5 preference, so the
  //      onboarding answer is no longer write-only.
  //   3. Default `true` (the 0.11.0 always-on contract).
  const envDisablesFallback =
    typeof env.SCOUTLINE_NO_FALLBACK === "string" && env.SCOUTLINE_NO_FALLBACK.length > 0;
  const fallbackEnabled =
    noFallback || envDisablesFallback ? false : (config.fallbackEnabled ?? true);

  // Ticket 3 — resolve the fan-out activation switch. The injected
  // `MainDependencies.configFanout` (tests) wins over the file-configured
  // value; the typed registry row + `config set fanout` surface arrive in
  // Ticket 4. Read leniently: an absent or non-boolean field simply means
  // fan-out stays off.
  const configFanout =
    dependencies.configFanout ?? (config as { fanout?: unknown }).fanout === true;
  // Fusion seed-24: resolve the effective ranking mode ONCE per
  // invocation, injectable-wins exactly like configFanout above.
  // Strict: a non-enum SCOUTLINE_FUSION throws here (exit 1) — typos
  // never silently fall back to rrf.
  const fusionMode = dependencies.fusionMode ?? resolveFusionMode(env, config);
  const handlerDeps = buildHandlerDeps(
    resolvedEnv,
    secrets,
    fallbackEnabled,
    // #72: injectable-wins, mirroring configFanout above.
    dependencies.routing ?? config.routing,
    configFanout,
    fusionMode,
    // The owned judge snapshot reaches the requirements/caller lanes
    // through the handler deps.
    judgeSettings,
  );

  // PB-T5 — derive Plan A verification records from the loaded config
  // AFTER `config` is in scope. `buildHandlerDeps` runs once BEFORE
  // config load (the cache short-circuit), so this derivation cannot
  // live inside it (TDZ on `config`). Returned as a fresh spread so
  // the cache/init paths that already returned are unaffected; only
  // the credentialed handler chain sees the verification records.
  // Returns `undefined` when no Provider has a verification record,
  // leaving the field absent (Doctor's report builder omits the
  // `verification` field in that case — backward-compatible).
  const verificationRecords = loadVerificationRecords(config, dependencies);
  const handlerDepsWithVerification: HandlerDependencies =
    verificationRecords === undefined ? handlerDeps : { ...handlerDeps, verificationRecords };

  // PB-T1 — Quota snapshot refresh lifecycle.
  //
  // The refresh is awaited and bounded (review blocker 3): every
  // refresh and store write is awaited before `main` returns so it
  // survives the bin's immediate `process.exit(status)`. There is no
  // fire-and-forget tail.
  //
  // Two triggers:
  //   1. Explicit `quota`/`doctor` refresh (force) — runs BEFORE the
  //      handler so the dashboard/report reflects fresh data. The
  //      cadence gate is bypassed (the user asked for fresh data); the
  //      per-provider transport timeout + single-attempt contract
  //      still applies.
  //   2. After-command due-refresh (cadence-gated) — runs AFTER every
  //      other recognized credentialed command. A provider whose
  //      `observedAt` is within the staleness threshold is skipped
  //      (Tavily's 10/10min is the floor). This keeps the snapshot
  //      live between explicit refreshes without excessive polling.
  //
  // Failure policy: best-effort. A per-provider refresh failure is
  // routed to a stderr notice and never rejects the outer promise. The
  // snapshot stays stale; the next due-refresh retries.
  //
  // Lock scope: each provider's `capability.invoke()` runs in parallel
  // (Promise.all). Store writes are serialized within the process by
  // the per-file async mutex in `createDefaultQuotaStore`. Cross-process
  // concurrency is last-write-wins (acceptable for an observational
  // heuristic; the atomic rename keeps the final state crash-safe).
  //
  // Hermeticity gate: the refresh runs ONLY in full production mode
  // (no injected `loadScoutlineConfig` AND no injected
  // `providerDescriptors`). Either injection signals a test that owns
  // its own descriptor/config construction; fake descriptors routinely
  // count `invoke()` calls and would see the refresh as a stray
  // invocation. Dedicated refresh lifecycle tests run via subprocess
  // (the real binary) or through `refreshQuotaSnapshots` directly.
  // This mirrors the trigger-detection gate (T3b).
  //
  // (`quotaRefreshEnabled`, `quotaStore`, and `consume` are declared
  // earlier alongside `buildHandlerDeps` so the sink closes over a
  // defined binding — see PB-T2 above.)
  const isQuotaObservationalCommand = command === "quota" || command === "doctor";
  // Dry-run batches (`batch --dry-run`, `vision batch --dry-run`) promise
  // a no-transport preview (batch DESIGN D7/D10) — the due-refresh below
  // must not live-probe stale providers for them (review fix).
  const isDryRunBatch = isDryRunBatchInvocation(command, commandArgs);
  const refreshOnError = (_providerId: string, _error: unknown): void => {
    // Silent: quota-refresh failures are best-effort. Writing to stderr
    // would violate the JSON error contract (stderr is reserved for the
    // structured error envelope; data-only stdout).
  };

  if (quotaRefreshEnabled && !isolated && isQuotaObservationalCommand && !isHelpInvocation) {
    await refreshQuotaSnapshots({
      descriptors: providerDescriptors,
      env: resolvedEnv,
      store: quotaStore,
      now: now ?? Date.now,
      force: true,
      onError: refreshOnError,
    });
  }

  // PB-T4: read the quota snapshot once for selection, AFTER any
  // pre-command refresh so observational commands' fresh data is
  // reflected. `quotaStore.read()` is fail-open (a corrupt or absent
  // `state.json` yields an empty state + warning, never a throw), so
  // this can never block dispatch. Tests that need a specific
  // selection outcome inject `MainDependencies.quotaState` directly,
  // which short-circuits this read. The snapshot is observational; the
  // resolver never writes or decrements it.
  if (dependencies.quotaState === undefined && quotaRefreshEnabled) {
    quotaState = await quotaStore.read();
  }
  // Thread the resolved snapshot into the handler deps. When undefined
  // (test path that didn't opt in, or non-production mode without an
  // injected snapshot), `resolveEffectiveProvider` degrades to
  // first-eligible — the pre-PB-T4 behaviour. Built on top of
  // `handlerDepsWithVerification` so PB-T5's verification records also
  // reach every handler.
  const handlerDepsWithSelection: HandlerDependencies =
    quotaState === undefined
      ? handlerDepsWithVerification
      : { ...handlerDepsWithVerification, quotaState };

  // save-artifacts T4 - build the save wiring once, only when a save will
  // actually happen (save-capable command + --save, never a help
  // invocation: help is documentation, not a run). The wrapped descriptors
  // flow ONLY into handler execution; quota refresh and every other
  // consumer keep the original list. Without a save this is the identical
  // deps object and the whole path is byte-identical to pre-T4.
  //
  // History-journal merge T2a: the journal wiring builds FIRST when this
  // run will journal (journalable command + not help + journaling on —
  // the always-on posture, ADR-0008), so its capture-wrapped descriptors
  // underpin BOTH hooks: a save on a journaling run wraps the ALREADY
  // wrapped descriptors and shares the journal capture cell (the saveRef
  // cross-link). A save without journaling keeps the exact pre-T2a wiring.
  // History-journal merge T2a: journaling fires on the journalable
  // commands (search/read/research) unless switched off — per-call
  // `--no-journal` or config `"journal": false` (absent/unset = ON,
  // the inverted fanout idiom). The capture cell is shared with any
  // same-run save wiring below.
  const journalCapture: ServingCapture | undefined =
    !isHelpInvocation &&
    ACCEPT_NO_JOURNAL_COMMANDS.has(command) &&
    !noJournal &&
    (config as { journal?: unknown }).journal !== false
      ? {}
      : undefined;
  // M1 (glm-ocr review): journal/save chains build from the ledger-
  // rebuilt list so --save vision runs keep the adapter-owned
  // extract-text seam (marker survives the capture spread).
  const journalingDescriptors =
    journalCapture === undefined
      ? productionZaiLedgerDescriptors
      : captureServingDescriptors(productionZaiLedgerDescriptors, journalCapture);
  const journalWiring =
    journalCapture === undefined
      ? undefined
      : {
          // investigate-pipeline T6: the run journals its UNDERLYING
          // search/read ops under the umbrella capability "search" —
          // JournalableCapability is closed over
          // {search,read,research,science} (lib/journal.ts is a
          // read-only seam for this lane) and a literal "investigate"
          // entry would fail asJournalEntry validation and poison the
          // whole log (fail-open drop + corruption notice). The
          // underlying ops ARE search/read; running them standalone
          // journals exactly so (orchestrator ruling 2026-09-20).
          capability: (command === "investigate" ? "search" : command) as JournalableCapability,
          capture: journalCapture,
        };
  const saveWiring =
    saveRequest === undefined || isHelpInvocation
      ? undefined
      : buildSaveWiring(saveRequest, journalingDescriptors, journalCapture);
  const handlerDepsWithSave: HandlerDependencies =
    saveWiring === undefined && journalWiring === undefined
      ? command === "batch" &&
        !isHelpInvocation &&
        (config as { journal?: unknown }).journal !== false
        ? // T2a must-fix 1: the batch noun journals PER-OP — the runner
          // wraps the descriptors around each op's OWN capture cell and
          // builds the op's journal input from its own command. The
          // unwrapped descriptors flow through here deliberately.
          {
            ...handlerDepsWithSelection,
            journalBatchEnabled: true,
          }
        : handlerDepsWithSelection
      : saveWiring === undefined
        ? {
            ...handlerDepsWithSelection,
            providerDescriptors: journalingDescriptors,
            journal: journalWiring,
          }
        : {
            ...handlerDepsWithSelection,
            providerDescriptors: saveWiring.descriptors,
            save: saveWiring.input,
            // A save on a journaling run shares the journal's capture
            // cell (the descriptors are already journal-wrapped, and
            // buildSaveWiring wraps them AGAIN around the same cell) —
            // one cell, both hooks, the saveRef cross-link works.
            ...(journalWiring === undefined ? {} : { journal: journalWiring }),
          };
  let exitCode: number;
  let commandRecognized = false;
  // Requirements-lane refresh disposition (cold-review finding 4):
  // REQUEST-LOCAL — an overlapping/reentrant main() entry owns its own
  // cell and can never clear or set this one. True only when THIS
  // invocation's requirements run errored, including after acquisition;
  // ordinary commands and successful runs keep the standard refresh.
  const requirementsRefreshDisposition = { value: false };
  try {
    switch (command) {
      case "vision":
        commandRecognized = true;
        exitCode = await handleVision(commandArgs, outputMode, handlerDepsWithSave);
        break;
      case "search":
        commandRecognized = true;
        exitCode = await handleSearch(commandArgs, outputMode, handlerDepsWithSave);
        break;
      case "read":
        commandRecognized = true;
        exitCode = await handleRead(commandArgs, outputMode, handlerDepsWithSave, forceRaw);
        break;
      case "crawl":
        commandRecognized = true;
        // #157b: crawl is stateful (async-job resume state lives under
        // SCOUTLINE_CACHE_DIR/crawl). A per-pid isolated state dir is
        // invisible to any later resume run, silently defeating the
        // double-charge guard — reject at parse time (watch precedent).
        if (isolated) {
          throw new ValidationError(
            "crawl cannot run under --isolated.",
            "crawl is stateful: async-job resume state lives under SCOUTLINE_CACHE_DIR/crawl (default ~/.scoutline/crawl). Drop --isolated to keep resume state.",
          );
        }
        exitCode = await handleCrawl(commandArgs, outputMode, handlerDepsWithSave);
        break;
      case "map":
        commandRecognized = true;
        exitCode = await handleMap(commandArgs, outputMode, handlerDepsWithSave);
        break;
      case "research":
        commandRecognized = true;
        // #157b: research is stateful (async-job resume state lives under
        // SCOUTLINE_CACHE_DIR/research). Same per-pid resume break as
        // crawl — reject at parse time (watch precedent).
        if (isolated) {
          throw new ValidationError(
            "research cannot run under --isolated.",
            "research is stateful: async-job resume state lives under SCOUTLINE_CACHE_DIR/research (default ~/.scoutline/research). Drop --isolated to keep resume state.",
          );
        }
        exitCode = await handleResearch(commandArgs, outputMode, handlerDepsWithSave);
        break;
      case "repo":
        commandRecognized = true;
        exitCode = await handleRepo(commandArgs, outputMode, handlerDepsWithSave);
        break;
      case "batch":
        commandRecognized = true;
        // T2a must-fix 1: batch rides handlerDepsWithSave so the
        // journalBatchEnabled switch flows into the runner (no save
        // wiring exists for batch — the flag is the only extra field).
        exitCode = await handleBatch(commandArgs, outputMode, handlerDepsWithSave);
        break;
      case "tools":
        commandRecognized = true;
        exitCode = await handleTools(commandArgs, outputMode, handlerDepsWithSelection);
        break;
      case "tool":
        commandRecognized = true;
        exitCode = await handleTool(commandArgs, outputMode, handlerDepsWithSelection);
        break;
      case "call":
        commandRecognized = true;
        exitCode = await handleCall(commandArgs, outputMode, handlerDepsWithSelection, rawCommandArgs.includes(rawCallBareMarker));
        break;
      case "doctor":
        commandRecognized = true;
        exitCode = await handleDoctor(commandArgs, outputMode, handlerDepsWithSelection);
        break;
      case "quota":
        commandRecognized = true;
        exitCode = await handleQuota(commandArgs, outputMode, handlerDepsWithSelection);
        break;
      case "investigate":
        commandRecognized = true;
        // PRD AC-9: --isolated is ACCEPTED (never rejected — investigate
        // has no stateful dir; resumability is pure cache replay, and the
        // isolated/<pid>-<token> cache segment is exactly the right namespace).
        exitCode = await handleInvestigate(commandArgs, outputMode, {
          ...handlerDepsWithSave,
          requirementsRefreshSuppressed: requirementsRefreshDisposition,
        });
        break;
      case "code":
        commandRecognized = true;
        exitCode = await handleCode(commandArgs, outputMode, handlerDepsWithSelection);
        break;
      default:
        invocation.writeStderr(
          formatErrorOutput(
            new ValidationError(
              `Unknown command: ${command}`,
              'Run "scoutline --help" for available commands',
            ),
            outputMode,
            secrets,
          ),
        );
        exitCode = 1;
        break;
    }
  } catch (error) {
    // Fixup C — B10: pre-invocation validation errors (provider
    // resolution, missing credential, count parsing, etc.) MUST be
    // formatted in the resolved output mode — they used to be hardcoded
    // to "data" regardless of what the user asked for.
    invocation.writeStderr(formatErrorOutput(error, outputMode, secrets));
    exitCode = getErrorExitCode(error);
    commandRecognized = true;
  }

  // After-command due-refresh (cadence-gated). Skip for:
  //   - `quota`/`doctor` (already force-refreshed before the handler)
  //   - help invocations (`<cmd> --help` exits 0 but did no real work)
  //   - unrecognized commands (the default case above)
  //   - dry-run batch invocations — the preview contract promises no
  //     transport, and this refresh live-probes stale providers
  //   - any requirements-lane error, including a failure after
  //     acquisition started. Preflight rejection must not trigger quota
  //     HTTP; post-acquisition errors conservatively use the same
  //     suppression. The request-local flag starts false and error paths
  //     set it true. Workflow mode additionally suppresses the refresh
  //     until a successful run is known to have dispatched acquisition.
  // For other command lanes, run even when the handler threw
  // (commandRecognized + caught):
  // the refresh is independent of the command's outcome and the
  // snapshot stays live regardless. The staleness check inside
  // `refreshQuotaSnapshots` skips providers whose `observedAt` is
  // within the threshold, so the common case (fresh snapshot) is a
  // single state-file read + no transport calls.
  if (
    quotaRefreshEnabled &&
    !isolated &&
    commandRecognized &&
    !isQuotaObservationalCommand &&
    !isHelpInvocation &&
    !isDryRunBatch &&
    !requirementsRefreshDisposition.value
  ) {
    await refreshQuotaSnapshots({
      descriptors: providerDescriptors,
      env: resolvedEnv,
      store: quotaStore,
      now: now ?? Date.now,
      force: false,
      // Silent: background quota-refresh failures must not pollute the
      // command's stderr (best-effort observational; use `scoutline quota`
      // or `doctor` to see refresh errors).
      onError: () => {},
    });
  }

  return exitCode;
  } finally { callerRelease?.(); }
}
