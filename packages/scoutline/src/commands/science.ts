/**
 * Science command layer (DESIGN D6/D6b; PRD AC-4b, AC-5d, AC-7, AC-7b).
 *
 *   - `scoutline science search <query> [--author --year --venue
 *     --type --provider]` — data CommandResult with ScienceWork[].
 *   - `scoutline science get <identifier>` — data CommandResult with
 *     one ScienceWork.
 *
 * Handlers RETURN CommandResult through the invocation seam
 * (`invokeCommand`) — the removed global command-output API was
 * retired in 22337a1 and is test-forbidden (tests/output.test.js; the
 * D6 envelope correction). The command is dispatched credential-free
 * by the `if (command === "science") {` arm in src/index.ts (the
 * `archive` precedent): the science suppliers are keyless, so a
 * corrupt or missing ~/.scoutline/config.json never blocks a run.
 *
 * Parse-level rejections (PRD AC-7/AC-7b/AC-4b) fire BEFORE any
 * supplier access:
 *   - `--type` accepts exactly the union vocabulary; `component` (and
 *     any non-union value) is rejected — never surfaced, never
 *     requestable.
 *   - `--year` accepts only "2020" | "2018:2022"; empty, malformed,
 *     and reversed ranges throw.
 *   - a missing query / identifier, a `doi:`-prefixed identifier, and
 *     free-text identifiers throw ValidationError.
 *
 * Selection (T10, the full D5 grammar): no pin or `--provider all` →
 * fan-out across every enabled science supplier in the D5
 * openalex-first arm order, merged with DOI-first dedup identity
 * (exact-url fallback) and D12 field-wise union enrichment;
 * `--provider <id>` pins one arm. Control-rejecting arms are EXCLUDED
 * at validation with a per-arm stderr notice (never a silent drop);
 * all enabled arms rejecting fails UNSUPPORTED_OPTION. `science get`
 * reroutes along the id-type-filtered arm order on supplier failure
 * with a stderr note; `--no-fallback` fails strict.
 */

import type { CommandResult, SaveHook, TextOutputMode } from "../command-invocation.js";
import { invokeCommand } from "../command-invocation.js";
import { normalizeEqualsFormFlags } from "../lib/equals-form.js";
import type {
  ScienceControls,
  ScienceGetRequest,
  ScienceSearchRequest,
  ScienceWork,
} from "../capabilities/science.js";
import {
  decodeScienceWork,
  decodeScienceWorks,
  parseScienceIdentifier,
} from "../capabilities/science.js";
import { applyBudget, type BudgetLadder, type LadderRule } from "../lib/output-budget.js";
import { persistCompaction } from "../lib/output-budget-persistence.js";
import { redactCredentialString, redactSecrets } from "../lib/redact.js";
import { ApiError, TimeoutError, UnsupportedOptionError, ValidationError } from "../lib/errors.js";
import { executeProviderOperation } from "../lib/execution.js";
import type { OutputMode } from "../lib/output.js";
import type { HandlerDependencies } from "../index.js";
import { parseBriefMaxChars } from "./repo.js";
import { createSaveArtifactHook } from "../lib/save-artifacts.js";
import { resolveArtifactsDir } from "../lib/artifacts.js";
import { buildProviderCacheKey } from "../lib/cache.js";
import type { ProviderRouting } from "../lib/artifacts.js";
import type { ProviderId } from "../providers/types.js";
import {
  appendJournalEntry,
  appendJournalEntryMaybeRepeat,
  buildJournalEntry,
  buildJournalRepeatMarker,
  buildSearchSkeleton,
  type JournalSkeleton,
} from "../lib/journal.js";

// ---------------------------------------------------------------------------
// D5 arm order (executor-side rule, NOT the registry listing order)
// ---------------------------------------------------------------------------

/**
 * The D5 openalex-first arm order. Governs the interim single-supplier
 * walk and, later, the T10 fan-out merge preference. Deliberately
 * distinct from `SCIENCE_SUPPLIER_IDS` (the D2 registry listing
 * order).
 */
const D5_ARM_ORDER = ["openalex", "arxiv", "crossref", "pubmed", "europepmc"] as const;

/**
 * id-type → supplier membership (D6/D10 Q3, probe-verified 2026-09-08):
 * DOI → all but arxiv; PMID → openalex/europepmc/pubmed; arXiv → arxiv
 * only. `science get` routes by identifier kind through this table
 * over the D5 arm order.
 */
const ID_TYPE_SUPPLIERS: Readonly<Record<"doi" | "pmid" | "arxiv", readonly string[]>> = {
  doi: ["openalex", "crossref", "pubmed", "europepmc"],
  pmid: ["openalex", "europepmc", "pubmed"],
  arxiv: ["arxiv"],
};

// ---------------------------------------------------------------------------
// Help
// ---------------------------------------------------------------------------

const SCIENCE_HELP = `
scoutline science — scholarly literature search and retrieval

Keyless by default: the five scholarly suppliers (openalex, arxiv,
crossref, pubmed, europepmc) serve without any API key.

Usage:
  scoutline science search <query> [options]
  scoutline science get <identifier>

Subcommands:
  search <query>   Search scholarly works across suppliers
  get <identifier> Fetch one work by bare DOI, numeric PMID, or arXiv id

Search options:
  --author <name>    Filter by author name
  --year <y|y:y>     Filter by publication year ("2020" or "2018:2022")
  --venue <name>     Filter by venue (journal/proceedings name)
  --type <type>      Filter by work type: article, preprint,
                     conference-paper, chapter, dataset, review, other
  --provider <id>    Pin one supplier (${D5_ARM_ORDER.join(", ")}); "all" is the default fan-out
                     Supplier IDs ignore case and surrounding whitespace
  --no-cache         Bypass the response cache for this invocation (search and get)

Supplier HTTP deadlines also apply while reading the response body.

Identifier grammar (get):
  DOI    10.1038/nature12373      (bare — no "doi:" prefix)
  PMID   31672840                  (numeric)
  arXiv  2401.12345 | cs/0501001  (modern | legacy)

Examples:
  scoutline science search "graph transformers" --year 2020:2024
  scoutline science search "attention" --author Vaswani --provider crossref
  scoutline science get 10.1038/nature12373
`.trim();

// ---------------------------------------------------------------------------
// --type union vocabulary (PRD AC-7)
// ---------------------------------------------------------------------------

/**
 * The exact `--type` vocabulary. `component` is NOT a member — the
 * junk filter is supplier-output side (Crossref adapter), never a
 * requestable flag value.
 */
const SCIENCE_TYPE_UNION: ReadonlySet<string> = new Set([
  "article",
  "preprint",
  "conference-paper",
  "chapter",
  "dataset",
  "review",
  "other",
]);

// ---------------------------------------------------------------------------
// Output Budget ladder (DESIGN D6b, PRD AC-5d)
// ---------------------------------------------------------------------------

/**
 * Apply `fn` to every ScienceWork in a bare-array, `{results}`-wrapped,
 * or single-work envelope. The wrapper variants exist because the
 * budget walk hands rules the MEASURED envelope (the search seam wraps
 * the bare array in `{results}`), while deep importers may hand the
 * raw shapes.
 */
function mapWorks(
  envelope: unknown,
  fn: (row: Record<string, unknown>) => Record<string, unknown>,
): unknown {
  if (Array.isArray(envelope)) return envelope.map(fn);
  if (envelope !== null && typeof envelope === "object") {
    const wrapped = (envelope as { results?: unknown }).results;
    if (Array.isArray(wrapped)) return { ...envelope, results: wrapped.map(fn) };
    return fn(envelope as Record<string, unknown>);
  }
  return envelope;
}

/**
 * SCIENCE_LADDER (D6b): cheapest losses first — `summary` trims, then
 * the `authors` tail halves, then `venue` drops, then trailing rows
 * drop. `title`/`url`/`identifiers` are never cut: expressed by
 * omission (no rule ever touches them). The search envelope is the
 * bare works array (measured `{results}`-wrapped); the get envelope is
 * one work object — the same ladder serves both verbs (get budgets
 * the single-work envelope).
 */
const trimSummaryRule: LadderRule = {
  name: "trim-summaries",
  apply: (envelope) =>
    mapWorks(envelope, (row) => {
      const work = row as { summary?: string };
      if (!work.summary) return row;
      const clean = work.summary.replace(/^…+/, "").replace(/…$/, "");
      const half = Math.floor(clean.length / 2);
      return { ...row, summary: half > 0 ? `…${clean.slice(0, half)}` : "" };
    }),
};

const dropAuthorsTailRule: LadderRule = {
  name: "drop-authors-tail",
  apply: (envelope) =>
    mapWorks(envelope, (row) => {
      const work = row as { authors?: string[] };
      if (!Array.isArray(work.authors) || work.authors.length === 0) return row;
      return { ...row, authors: work.authors.slice(0, Math.ceil(work.authors.length / 2)) };
    }),
};

const dropVenueRule: LadderRule = {
  name: "drop-venue",
  apply: (envelope) =>
    mapWorks(envelope, (row) => {
      const { venue: _venue, ...rest } = row as Record<string, unknown>;
      void _venue;
      return rest;
    }),
};

const dropLastWorkRule: LadderRule = {
  name: "drop-last-work",
  apply: (envelope) => {
    const rows = Array.isArray(envelope)
      ? envelope
      : envelope !== null &&
          typeof envelope === "object" &&
          Array.isArray((envelope as { results?: unknown[] }).results)
        ? (envelope as { results: unknown[] }).results
        : undefined;
    if (rows === undefined || rows.length <= 1) return envelope;
    return Array.isArray(envelope)
      ? envelope.slice(0, -1)
      : { ...(envelope as Record<string, unknown>), results: rows.slice(0, -1) };
  },
};

/** The science Output Budget ladder (D6b; single ladder, both verbs). */
export const SCIENCE_LADDER: BudgetLadder = [
  trimSummaryRule,
  dropAuthorsTailRule,
  dropVenueRule,
  dropLastWorkRule,
];

/**
 * Output Budget (ADR-0007) at the science handler seam (D6b): applied
 * AFTER the capability returns its works, before the CommandResult is
 * emitted. `--max-chars` parses with the brief surface's strict
 * positive-integer gate (parseMaxCharsFlag wording for a valueless
 * flag). The search envelope is the bare works array (measured wrapped
 * in `{results}` — the search seam's precedent); the get envelope is
 * the single work object. When compaction fires, the FULL untrimmed
 * envelope is persisted through persistCompaction and a notice names
 * the artifact ref. Without the flag (or when the envelope already
 * fits) this is the identity function — the zero-diff invariant.
 */
async function applyScienceOutputBudget(
  result: CommandResult,
  maxChars: number | undefined,
  options: {
    readonly subcommand: "search" | "get";
    readonly context: { notice(message: string): void };
    readonly deps: HandlerDependencies;
    readonly outputMode: OutputMode;
    readonly explicitProvider?: string;
    /** #518: the resolved routing — the same record the save hook receives. */
    readonly providerRouting: ProviderRouting;
    /** #140 wave 1 (F1): rides the compaction artifact metadata. */
    readonly noCache?: boolean;
  },
): Promise<CommandResult> {
  if (maxChars === undefined || result.kind !== "data") return result;
  const isSearch = options.subcommand === "search";
  const data = result.data;
  if (isSearch && !Array.isArray(data)) return result;
  if (!isSearch && (data === null || typeof data !== "object")) return result;
  const measured = isSearch ? { results: data } : data;
  const outcome = applyBudget(measured, maxChars, SCIENCE_LADDER);
  if (outcome.compaction === undefined) return result;
  const redactedEnvelope = redactSecrets(data, options.deps.secrets);
  const compaction = await persistCompaction(
    redactedEnvelope,
    outcome.compaction,
    {
      command: "science",
      args: {
        ...(options.explicitProvider !== undefined ? { provider: options.explicitProvider } : {}),
        ...(options.noCache ? { "no-cache": true } : {}),
      },
      provider: options.providerRouting,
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
  const projected = outcome.projection as { results: unknown };
  const projection: unknown = isSearch ? projected.results : outcome.projection;
  // Rebuild the text presentations from the projection (review, R5
  // search.ts precedent): without this, a text output mode prints the
  // ORIGINAL unbudgeted render while the data envelope carries the
  // projected one. Field defaults keep the renderers from printing
  // `undefined` under an aggressive ladder step.
  const projectedText = isSearch
    ? renderWorksText(
        (projection as readonly Partial<ScienceWork>[]).map((w) => ({
          title: "",
          url: "",
          ...w,
        })) as readonly ScienceWork[],
      )
    : renderWorkText({
        title: "",
        url: "",
        ...(projection as Partial<ScienceWork>),
      } as ScienceWork);
  return {
    ...result,
    data: isSearch
      ? { results: projection, compaction }
      : { ...(projection as Record<string, unknown>), compaction },
    presentations: sciencePresentations(projectedText),
  };
}

// ---------------------------------------------------------------------------
// Arg parsing (parseArchiveArgs shape: --help-aware, leading flags
// never displace the subcommand)
// ---------------------------------------------------------------------------

// #280 L2: the EXPORTED entry applies the #263 equals-form seam for
// direct raw-argv callers — `--year=2020` ≡ `--year 2020`. main()'s
// dispatch path calls parseScienceTokens with already-normalized
// tokens — single-application by construction (see parseArchiveArgs
// for the full rationale).
export function parseScienceArgs(args: readonly string[]): {
  readonly subcommand?: string;
  readonly positional: readonly string[];
  readonly flags: Record<string, string | boolean>;
  readonly showHelp: boolean;
} {
  return parseScienceTokens(normalizeEqualsFormFlags(args));
}

function parseScienceTokens(tokens: readonly string[]): {
  readonly subcommand?: string;
  readonly positional: readonly string[];
  readonly flags: Record<string, string | boolean>;
  readonly showHelp: boolean;
} {
  let showHelp = false;
  const flags: Record<string, string | boolean> = {};
  const positional: string[] = [];
  let i = 0;
  while (i < tokens.length) {
    const arg = tokens[i];
    if (arg === undefined) break;
    if (arg === "--help" || arg === "-h") {
      showHelp = true;
      i++;
    } else if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const next = tokens[i + 1];
      if (next && !next.startsWith("-")) {
        flags[key] = next;
        i += 2;
      } else {
        flags[key] = true;
        i++;
      }
    } else if (!arg.startsWith("-")) {
      positional.push(arg);
      i++;
    } else {
      i++;
    }
  }
  return { subcommand: positional[0], positional: positional.slice(1), flags, showHelp };
}

// ---------------------------------------------------------------------------
// Parse-level validation
// ---------------------------------------------------------------------------

function parseScienceType(raw: string | boolean | undefined): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== "string") {
    throw new ValidationError(
      "--type requires a value.",
      `Use one of: ${[...SCIENCE_TYPE_UNION].join(", ")}.`,
    );
  }
  if (!SCIENCE_TYPE_UNION.has(raw)) {
    throw new ValidationError(
      `Invalid --type value "${raw}": must be one of ${[...SCIENCE_TYPE_UNION].join(", ")}`,
      `Use one of: ${[...SCIENCE_TYPE_UNION].join(", ")}.`,
    );
  }
  return raw;
}

function validateYearGrammar(year: string): void {
  const match = /^(\d{4})(?::(\d{4}))?$/.exec(year);
  if (!match) {
    throw new ValidationError(
      `Invalid --year value "${year}": expected a year "2020" or closed range "2018:2022"`,
      'Use "2020" or "2018:2022".',
    );
  }
  if (match[2] !== undefined && Number(match[1]) > Number(match[2])) {
    throw new ValidationError(
      `Invalid --year range "${year}": the start year must not exceed the end year`,
      'Use "2020" or "2018:2022".',
    );
  }
}

function buildScienceControls(
  flags: Record<string, string | boolean>,
): ScienceControls | undefined {
  const type = parseScienceType(flags.type);
  const controls: ScienceControls = {};
  // Value-required gates (review): a valueless `--author`/`--venue`
  // parses as boolean `true` — silently omitting it broadens the
  // search instead of erroring. Reject like `--year`/`--type` do.
  if (flags.author !== undefined) {
    if (typeof flags.author !== "string") {
      throw new ValidationError("--author requires a value.");
    }
    controls.author = flags.author;
  }
  if (flags.venue !== undefined) {
    if (typeof flags.venue !== "string") {
      throw new ValidationError("--venue requires a value.");
    }
    controls.venue = flags.venue;
  }
  if (type !== undefined) controls.type = type;
  if (flags.year !== undefined) {
    if (typeof flags.year !== "string") {
      throw new ValidationError("--year requires a value.", 'Use "2020" or "2018:2022".');
    }
    // Year grammar (PRD AC-7b) validated here so the rejection is
    // parse-time — zero supplier invokes.
    validateYearGrammar(flags.year);
    controls.year = flags.year;
  }
  return Object.keys(controls).length > 0 ? controls : undefined;
}

// ---------------------------------------------------------------------------
// Supplier selection (T10: the full D5 fan-out grammar)
// ---------------------------------------------------------------------------

interface ScienceDescriptorLike {
  readonly id: string;
  isConfigured(env: NodeJS.ProcessEnv, capabilityId?: string): boolean;
  capabilities(): ReadonlySet<string>;
  create(context: { env: NodeJS.ProcessEnv }): {
    science?: {
      search?: {
        validate(request: ScienceSearchRequest): void;
        /** Present on every real supplier adapter; test doubles may omit it. */
        cacheIdentity?(request: ScienceSearchRequest): unknown;
        invoke(request: ScienceSearchRequest, signal?: AbortSignal): Promise<readonly ScienceWork[]>;
      };
      get?: {
        validate(request: ScienceGetRequest): void;
        /** Present on every real supplier adapter; test doubles may omit it. */
        cacheIdentity?(request: ScienceGetRequest): unknown;
        invoke(request: ScienceGetRequest, signal?: AbortSignal): Promise<ScienceWork>;
      };
    };
  };
}

interface SupplierSelection {
  readonly explicitProvider?: string;
  readonly env: NodeJS.ProcessEnv;
  readonly descriptors: readonly unknown[];
}

function scienceDescriptorIndex(
  descriptors: readonly unknown[],
): Map<string, ScienceDescriptorLike> {
  return new Map(
    descriptors
      .filter(
        (d): d is ScienceDescriptorLike =>
          d !== null && typeof d === "object" && "id" in d && "create" in d,
      )
      .map((d) => [d.id, d]),
  );
}

/**
 * Resolve the D5 arm set for a science capability (T10): an explicit
 * `--provider <id>` pin narrows the set to that ONE supplier (eligible
 * checks still apply); no pin or `--provider all` selects EVERY
 * configured+capable supplier in the D5 arm order. `notice` receives
 * one line per EXCLUDED control-rejecting arm (D5 ruling: visible
 * narrowing, never a silent drop) — the caller runs inside the
 * invokeCommand behavior so notices flush on both the success and
 * failure paths.
 */
function resolveScienceArms(
  capabilityId: "science.search" | "science.get",
  opts: SupplierSelection,
  request: { controls?: ScienceControls } | { identifier: string },
  notice: (message: string) => void,
): readonly ScienceDescriptorLike[] {
  const byId = scienceDescriptorIndex(opts.descriptors);
  const pinned =
    opts.explicitProvider !== undefined && opts.explicitProvider !== "all"
      ? byId.get(opts.explicitProvider)
      : undefined;
  if (
    opts.explicitProvider !== undefined &&
    opts.explicitProvider !== "all" &&
    pinned === undefined
  ) {
    throw new ValidationError(
      `Unknown provider "${opts.explicitProvider}".`,
      `Science suppliers: ${D5_ARM_ORDER.join(", ")}.`,
    );
  }
  const candidates: readonly string[] = pinned !== undefined ? [pinned.id] : D5_ARM_ORDER;
  const arms: ScienceDescriptorLike[] = [];
  for (const id of candidates) {
    const descriptor = pinned ?? byId.get(id);
    if (descriptor === undefined) continue;
    if (!descriptor.isConfigured(opts.env, capabilityId)) continue;
    if (!descriptor.capabilities().has(capabilityId)) continue;
    arms.push(descriptor);
  }
  // Controls vs fan-out (D5 audit-round-2 ruling): validate EVERY arm
  // up front; a rejecting arm is excluded with a per-arm notice naming
  // supplier + control. Never the house classifyError silent-skip path.
  const controls =
    "controls" in request && request.controls !== undefined ? request.controls : undefined;
  const accepting: ScienceDescriptorLike[] = [];
  for (const arm of arms) {
    const capability = arm.create({ env: opts.env }).science?.[
      capabilityId === "science.search" ? "search" : "get"
    ];
    if (capability === undefined) {
      throw new ValidationError(
        `Provider "${arm.id}" does not provide science ${
          capabilityId === "science.search" ? "search" : "get"
        }.`,
        `Science suppliers: ${D5_ARM_ORDER.join(", ")}.`,
      );
    }
    if (controls === undefined) {
      accepting.push(arm);
      continue;
    }
    try {
      if (capabilityId === "science.search") {
        (capability as { validate(r: ScienceSearchRequest): void }).validate(
          request as ScienceSearchRequest,
        );
      } else {
        (capability as { validate(r: ScienceGetRequest): void }).validate(
          request as ScienceGetRequest,
        );
      }
    } catch (error) {
      if (!(error instanceof UnsupportedOptionError)) throw error;
      // The notice names the control the arm's error actually carried
      // (PRD AC-1/AC-3: supplier+control) — never the full requested
      // set, which would misattribute controls the arm accepts.
      // ponytail: one notice per caught error; adapters throw the
      // first rejected control per validate() pass. A future
      // aggregate multi-reject validate would collect here.
      notice(
        `scoutline: ${arm.id} does not support ${error.option} — excluded from this science fan-out.`,
      );
      continue;
    }
    accepting.push(arm);
  }
  if (accepting.length === 0) {
    if (arms.length === 1 && arms[0] !== undefined && capabilityId === "science.search") {
      // The pin (or a narrowed set) is the whole arm set: exclusion
      // empties it — fail loud with the rejecting arm's own error by
      // re-validating the single arm so its UnsupportedOptionError
      // surfaces verbatim (AC-5b: control rejection is NOT fallback).
      const capability = arms[0].create({ env: opts.env }).science?.search;
      if (capability !== undefined && controls !== undefined) {
        (capability as { validate(r: ScienceSearchRequest): void }).validate(
          request as ScienceSearchRequest,
        );
      }
    }
    if (controls === undefined) {
      // No controls to reject: this is an AVAILABILITY failure (a pin
      // to an unconfigured/incapable supplier, or every supplier
      // disabled) — the stderr JSON contract demands the error class
      // describe the actual failure, not a nonsense
      // "does not support option request" sentence.
      throw new ValidationError(
        `Provider "${arms[0]?.id ?? opts.explicitProvider ?? "science"}" is not configured/capable for ${capabilityId}.`,
        `Science suppliers: ${D5_ARM_ORDER.join(", ")}.`,
      );
    }
    throw new UnsupportedOptionError("science", capabilityId, Object.keys(controls).join(", "));
  }
  return accepting;
}

// ---------------------------------------------------------------------------
// T10 fan-out merge (DESIGN D5 audit round 2 correction + D12 union)
// ---------------------------------------------------------------------------

/**
 * Dedup identity (D5): identifiers.doi FIRST; exact normalized-url
 * fallback for DOI-less works. Normalization is the exact-twin floor
 * (trim + lowercase); further trimming is deliberate latitude.
 */
function scienceMergeKey(work: ScienceWork): string | undefined {
  const doi = work.identifiers?.doi;
  if (doi !== undefined && doi.trim() !== "") return `doi:${doi.trim().toLowerCase()}`;
  const url = work.url?.trim().toLowerCase();
  return url !== undefined && url !== "" ? `url:${url}` : undefined;
}

/**
 * D12 field-wise union enrichment: fill fields the first arm's body
 * lacks from a duplicate later arm's body (nothing hidden), merge
 * `identifiers` subfield-wise, and KEEP the first arm's value on any
 * conflicting scalar (D5 first-supplier-wins preference). Returns a
 * NEW row; both inputs stay untouched.
 */
function unionScienceWorks(first: ScienceWork, later: ScienceWork): ScienceWork {
  const merged: Record<string, unknown> = { ...first };
  for (const [key, value] of Object.entries(later)) {
    if (key === "identifiers") continue;
    if (merged[key] === undefined) merged[key] = value;
  }
  const ids = { ...(later.identifiers ?? {}), ...(first.identifiers ?? {}) };
  if (Object.keys(ids).length > 0) merged.identifiers = ids;
  return merged as unknown as ScienceWork;
}

/**
 * Merge multi-arm result sets (T10): concatenate, then collapse
 * duplicates in FIRST-OCCURRENCE order — the D5 arm order of the
 * caller's `works` (openalex first) governs which body survives;
 * union enrichment fills the survivor. Distinct works keep their
 * relative order.
 */
function mergeScienceWorks(works: readonly ScienceWork[]): ScienceWork[] {
  const byKey = new Map<string, ScienceWork>();
  const order: string[] = [];
  const keyless: ScienceWork[] = [];
  for (const work of works) {
    const key = scienceMergeKey(work);
    if (key === undefined) {
      keyless.push(work);
      continue;
    }
    const prior = byKey.get(key);
    if (prior === undefined) {
      byKey.set(key, work);
      order.push(key);
    } else {
      byKey.set(key, unionScienceWorks(prior, work));
    }
  }
  return [...order.map((key) => byKey.get(key) as ScienceWork), ...keyless];
}

/**
 * #600: the message of a failed arm for a stderr notice. The notice channel
 * has no output-boundary scrub, so the invocation's configured literals are
 * redacted where the line is composed (the #454 rule for the fan-out notice).
 */
function noticeErrorMessage(error: unknown, secrets: string[]): string {
  const raw = error instanceof Error ? error.message : String(error);
  return redactCredentialString(raw, secrets);
}

/**
 * Pinned-search reroute walk (ruling): a one-arm search run whose
 * pinned supplier SUCCEEDS returns undefined (the caller proceeds to
 * the fan-out path with its single arm). When the pinned supplier
 * FAILS at invoke time, the walk reroutes to the next D5-order
 * science.search-accepting supplier with the get-path's "X failed —
 * rerouting to Y" stderr notice, and returns the serving arm's works
 * plus its journal identity (so the hook's cacheKey follows the
 * SERVING supplier, never the failed pin).
 *
 * Validation rejections (UnsupportedOptionError — e.g. a control the
 * pin doesn't consume) are NOT reroutes: validate() runs first here
 * and throws before any invoke can fail. A one-element `descriptors`
 * list with an unreachable pin surfaces its own error, same as the
 * get path's effective-arm behavior.
 */
async function runScienceSearchWithReroute(
  pinned: ScienceDescriptorLike,
  options: {
    readonly request: ScienceSearchRequest;
    readonly capabilityId: "science.search";
    readonly env: NodeJS.ProcessEnv;
    readonly descriptors: readonly unknown[];
    readonly notice: (message: string) => void;
    /** #600: configured literals redacted from every reroute notice. */
    readonly secrets: string[];
    readonly journal: boolean;
    /** #140: the response cache consulted per attempt (the science seam). */
    readonly cache: import("../lib/cache.js").ResponseCache;
    /** #140: `--no-cache` skips the consult and the set. */
    readonly noCache: boolean;
    readonly sleep: (ms: number) => Promise<void>;
    readonly random: () => number;
    readonly signal?: AbortSignal;
  },
): Promise<
  | {
      readonly works: readonly ScienceWork[];
      readonly identity: unknown;
      readonly armId: string;
      /** #140: whether the serving attempt came from the cache (T5 journal truth). */
      readonly servedFrom: "live" | "cache";
    }
  | undefined
> {
  const { request, env, descriptors, notice, secrets, journal, signal, sleep, random } = options;
  const capability = pinned.create({ env }).science?.search;
  if (capability === undefined) {
    throw new ValidationError(
      `Provider "${pinned.id}" does not provide science search.`,
      `Science suppliers: ${D5_ARM_ORDER.join(", ")}.`,
    );
  }
  capability.validate(request);
  // #140 ruling 5: the identity consult is no longer journal-gated —
  // the response cache needs the key whenever it is consulted.
  const identity = capability.cacheIdentity?.(request);
  const cacheKey = scienceCacheKey(identity);
  // #140 T3: consult before invoke. A hit serves with ZERO invokes and
  // no reroute notice (the cache never failed).
  if (!options.noCache && cacheKey !== undefined) {
    const cached = await options.cache.get(cacheKey, decodeScienceWorks);
    if (cached !== null) {
      // Wave 1 F4: a pre-aborted signal must never serve warm results
      // (#47/#151 — the consult sits outside the retry executor's own
      // pre-invoke check, so the guard lives at the hit).
      if (signal?.aborted) {
        throwCallerAborted();
      }
      return { works: cached, identity, armId: pinned.id, servedFrom: "cache" };
    }
  }
  try {
    const works = await executeProviderOperation(
      "science-search",
      () => capability.invoke(request, signal),
      { sleep, random },
      undefined,
      undefined,
      signal,
    );
    if (!options.noCache && cacheKey !== undefined) {
      await options.cache.set(cacheKey, works);
    }
    return { works, identity, armId: pinned.id, servedFrom: "live" };
  } catch (error) {
    // A caller cancel ends the walk. Rerouting from a user's Ctrl-C would
    // attempt the next arm only to fast-fail at its pre-abort check and
    // emit a misleading "rerouting to <arm>" notice for a cancellation.
    if (signal?.aborted) {
      throwCallerAborted();
    }
    // eligible = configured + capable + validating, D5 order, pin first
    const order = [pinned.id, ...D5_ARM_ORDER.filter((id) => id !== pinned.id)];
    const byId = scienceDescriptorIndex(descriptors);
    for (const id of order.slice(1)) {
      // A caller cancel BETWEEN reroute attempts ends the walk too —
      // the remaining arms would only fast-fail at their pre-abort
      // checks while emitting misleading reroute notices.
      // defense-in-depth: the per-attempt guard below normally fires first
      if (signal?.aborted) {
        throwCallerAborted();
      }
      const next = byId.get(id);
      if (next === undefined) continue;
      if (!next.isConfigured(env, "science.search")) continue;
      if (!next.capabilities().has("science.search")) continue;
      const nextCapability = next.create({ env }).science?.search;
      if (nextCapability === undefined) continue;
      try {
        nextCapability.validate(request);
      } catch {
        continue; // a rejecting arm is excluded, never the reroute target
      }
      // #140 ruling 5: identity unconditional at the consult site.
      const nextIdentity = nextCapability.cacheIdentity?.(request);
      const nextCacheKey = scienceCacheKey(nextIdentity);
      if (!options.noCache && nextCacheKey !== undefined) {
        const cachedNext = await options.cache.get(nextCacheKey, decodeScienceWorks);
        if (cachedNext !== null) {
          // Wave 1 F4: same pre-abort guard on the reroute-arm consult.
          if (signal?.aborted) {
            throwCallerAborted();
          }
          // The PINNED arm failed at invoke — its failure is still
          // disclosed (visible narrowing); the serving attempt itself
          // was a cache hit, so it emits nothing of its own.
          notice(
            `scoutline: ${pinned.id} search failed (${
              noticeErrorMessage(error, secrets)
            }) — rerouting to ${next.id}.`,
          );
          return { works: cachedNext, identity: nextIdentity, armId: next.id, servedFrom: "cache" };
        }
      }
      try {
        const works = await executeProviderOperation(
          "science-search",
          () => nextCapability.invoke(request, signal),
          { sleep, random },
          undefined,
          undefined,
          signal,
        );
        if (!options.noCache && nextCacheKey !== undefined) {
          await options.cache.set(nextCacheKey, works);
        }
        notice(
          `scoutline: ${pinned.id} search failed (${
            noticeErrorMessage(error, secrets)
          }) — rerouting to ${next.id}.`,
        );
        return { works, identity: nextIdentity, armId: next.id, servedFrom: "live" };
      } catch (nextError) {
        // A caller cancel DURING a reroute attempt surfaces that
        // attempt's honest abort error and ends the walk — no further
        // arms, no "dropped from this reroute walk" notice.
        if (signal?.aborted) {
          throwCallerAborted();
        }
        notice(
          `scoutline: ${next.id} search failed (${
            noticeErrorMessage(nextError, secrets)
          }) — dropped from this reroute walk.`,
        );
        continue;
      }
    }
    // No eligible reroute arm served: the PINNED supplier's own error
    // surfaces (get-path effective-arm behavior).
    throw error;
  }
}

/**
 * Wave 3 (Kody, PR #182): the one honest caller-cancellation error every
 * science abort site throws — walk cancels, consult pre-abort guards,
 * per-arm warm-hit guards, and the post-settle warm re-check. Named so
 * the byte-identical message lives in exactly one place.
 */
function throwCallerAborted(): never {
  throw new ApiError(
    "science request was aborted by the caller (Ctrl-C or external signal)",
    499,
  );
}

function isAbortClassed(reason: unknown): boolean {
  if (reason instanceof ApiError && reason.statusCode === 499) return true;
  if (reason instanceof Error && /aborted by the caller/.test(reason.message)) return true;
  // #140 fix round (external review F1/F2): the retry executor classifies
  // caller cancellation as TimeoutError, but the abort wording lives in
  // TimeoutError.HELP — .message is always "Request timed out after Nms",
  // so the old /aborted/-on-.message branch was dead code and an
  // abort-during-backoff arm printed a misleading drop notice. Match the
  // help field; a genuine pre-abort failure (plain ApiError 5xx) keeps
  // its disclosure (#151 r2 pin).
  if (reason instanceof TimeoutError && /aborted/.test(String(reason.help ?? ""))) {
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Presentation helpers
// ---------------------------------------------------------------------------

function sciencePresentations(text: string): Partial<Record<TextOutputMode, string>> {
  return { tty: text, compact: text, markdown: text, refs: text };
}

function renderWorksText(works: readonly ScienceWork[]): string {
  if (works.length === 0) return "science: 0 works";
  const lines = [`science: ${works.length} work(s)`];
  for (const work of works) {
    const year = work.year !== undefined ? ` (${work.year})` : "";
    lines.push(`- ${work.title}${year}\n  ${work.url}`);
  }
  return lines.join("\n");
}

function renderWorkText(work: ScienceWork): string {
  const year = work.year !== undefined ? ` (${work.year})` : "";
  return `- ${work.title}${year}\n  ${work.url}`;
}

// ---------------------------------------------------------------------------
// Handler
// ---------------------------------------------------------------------------

export interface HandleScienceOptions {
  /** Pin from the global `--provider` flag (command-local wins). */
  readonly explicitProvider?: string;
  /**
   * Optional interrupt registrar injection (matches research.ts precedent).
   * Accepts a handler closure and returns a teardown. When absent, defaults
   * to process.on("SIGINT", handler) and returns () => process.off("SIGINT", handler).
   */
  readonly registerInterrupt?: (handler: () => void) => () => void;
}

/**
 * T7: derive the journal entry's cacheKey from a supplier science
 * cache identity. Science identities are `{supplier, capability:
 * "science.search"|"science.get", credentialFingerprint, request}` —
 * the `supplier`/`capability` naming differs from the
 * provider-capability identities the capture wrapper keys off, so the
 * journal derives the SAME partitioned-key shape the supplier's
 * response cache is keyed under (since #140 science consults and
 * fills that cache at its own invoke sites, deriving the key right
 * there): `buildProviderCacheKey` over the identity, namespace
 * verbatim.
 */
export function scienceCacheKey(identity: unknown): string | undefined {
  if (identity === null || typeof identity !== "object") return undefined;
  const record = identity as {
    supplier?: unknown;
    capability?: unknown;
    credentialFingerprint?: unknown;
    request?: unknown;
  };
  if (
    typeof record.supplier !== "string" ||
    typeof record.capability !== "string" ||
    typeof record.credentialFingerprint !== "string"
  ) {
    return undefined;
  }
  return buildProviderCacheKey({
    provider: record.supplier as ProviderId,
    capability: record.capability,
    credentialFingerprint: record.credentialFingerprint,
    request: record.request,
  });
}

/**
 * T7 journal hook — the science twin of main's `createJournalHook`,
 * scoped to the direct-invoke executor (which since #140 consults the
 * response cache per arm/attempt before invoking, and invokes through
 * the shared `executeProviderOperation` retry seam — one retry on
 * transient timeout/network/429/5xx failures, QuotaError terminal).
 * Facts, all read AFTER dispatch
 * resolves (thunks, matching the search precedent):
 *   - query: what the USER passed verbatim — the search query or the
 *     get identifier (AC-12: journaled identity = user-visible
 *     identity, never a supplier-munged form).
 *   - provider: {mode:"fanout", arms} for a run that fanned out,
 *     {mode:"single", effective, servedFrom} otherwise. servedFrom and
 *     the every-arm-cache gate read the per-arm hit truth threaded in
 *     by handleScience (#140 T5, ruling 4 — never the capture cell).
 *   - cacheKey/skeleton: the supplier's own science cacheIdentity
 *     recomputed through the capture wrapper's key derivation, and the
 *     url+title skeleton — the merged result-set list (search) or the
 *     single-work row (get).
 * A cache-served run appends via appendJournalEntryMaybeRepeat — the
 * tiny repeat marker when the cacheKey map resolves a prior FULL
 * entry, journal-cold → that same full entry (honest servedFrom).
 * Runs where no supplier resolved (pre-dispatch failures threw before
 * this hook could exist) journal nothing; a capture without a
 * cacheKey skips rather than poisons the log (validator NIT 1).
 */
function createScienceJournalHook(
  deps: HandlerDependencies,
  meta: {
    readonly journal: NonNullable<HandlerDependencies["journal"]>;
    readonly query: string;
    readonly resultRows: () => readonly ScienceWork[] | undefined;
    /** The science cache key, derived from the supplier identity (thunk — resolved post-dispatch). */
    readonly cacheKey: () => string | undefined;
    /**
     * T10/T3: the journaled arm ids (thunk — resolved post-dispatch).
     * For a fan-out run these are the SURVIVORS: the arms that actually
     * served, never the attempted set.
     */
    readonly arms?: () => readonly string[] | undefined;
    /**
     * T3: whether the run FANNED OUT — >=2 arms attempted at resolution
     * (thunk). THIS, not the survivor count, picks the routing shape: a
     * five-arm run narrowed to one survivor stays {mode:"fanout"}, and a
     * pinned one-arm run that rerouted stays {mode:"single"}.
     */
    readonly fannedOut?: () => boolean;
    /**
     * #140 T5: whether the serving attempt was CACHE-served — the single
     * shape's truth (thunk). Sources: the reroute walk's `servedFrom`
     * (pinned search) and `journalCacheHit` (get). Defaults "live".
     */
    readonly servedFrom?: () => "live" | "cache";
    /**
     * #140 T5: whether EVERY attempted arm of a fan-out was cache-served
     * (thunk) — the every-arm-cache gate. Any live (or rejected) arm
     * means a fresh generation → full entry. Defaults false.
     */
    readonly everyArmCache?: () => boolean;
  },
): SaveHook {
  const { capability, capture } = meta.journal;
  return async ({ resolvedSecrets, now }) => {
    const artifactsDir = resolveArtifactsDir(deps.env);
    const servedProvider = capture.servedProvider;
    if (servedProvider === undefined) return;
    const cacheKey = meta.cacheKey() ?? capture.cacheKey;
    if (cacheKey === undefined) return;
    const works = meta.resultRows();
    if (works === undefined) return;
    const skeleton = buildSearchSkeleton(works);
    // T10 fan-out routing (AC-12c) + T3 shape ruling: the shape records
    // whether the run FANNED OUT (>=2 arms attempted), not how many arms
    // survived. A fan-out journals its SURVIVOR arm set; a genuinely
    // single-arm run (pin, a one-arm run under `--no-fallback`, or
    // `science get`'s single-serving walk) keeps the single shape. The
    // arms array is always non-empty when an entry is written — an
    // all-rejected run throws before resultRows resolves.
    const arms = meta.arms?.();
    const fannedOut = meta.fannedOut?.() === true;
    // #140 T5 (ruling 4): the routing picks its own cache truth — the
    // fan-out gate is EVERY attempted arm cache-served; the single shape
    // reads the serving attempt's servedFrom. NEVER the capture cell
    // (last-write-wins across arms; the save hook's seam).
    const fanoutShape = fannedOut && arms !== undefined && arms.length > 0;
    const everyArmCache = meta.everyArmCache?.() === true;
    const servedFrom = meta.servedFrom?.() === "cache" ? "cache" : "live";
    const provider: ProviderRouting = fanoutShape
      ? { mode: "fanout", arms }
      : { mode: "single", effective: servedProvider, servedFrom };
    const entry = buildJournalEntry({
      capability,
      provider,
      query: meta.query,
      cacheKey,
      skeleton,
      now,
      secrets: resolvedSecrets,
      ...(capture.savedRequestId !== undefined ? { saveRef: capture.savedRequestId } : {}),
    });
    // #140 T5: a cache-served run (fan-out: every arm; single: the
    // serving attempt) is a warm re-ask — tiny repeat marker when the
    // cacheKey map resolves a prior FULL entry, journal-cold → the SAME
    // full entry (honest servedFrom). Any live arm → full entry.
    if ((fanoutShape && everyArmCache) || (!fanoutShape && servedFrom === "cache")) {
      await appendJournalEntryMaybeRepeat(artifactsDir, entry, (repeatOf) =>
        buildJournalRepeatMarker({
          capability,
          provider,
          repeatOf,
          ...(capture.savedRequestId !== undefined ? { saveRef: capture.savedRequestId } : {}),
          now,
        }),
      );
      return;
    }
    await appendJournalEntry(artifactsDir, entry);
  };
}

export async function handleScience(
  args: string[],
  outputMode: OutputMode,
  deps: HandlerDependencies,
  options: HandleScienceOptions = {},
): Promise<number> {
  // args are main()-normalized dispatch tokens (the #263 seam has
  // already applied) — parseScienceTokens, never the wrapper (#280 L2).
  const { subcommand, positional, flags, showHelp } = parseScienceTokens(args);
  // #140: `--no-cache` skips BOTH the response-cache read and write for
  // this invocation (house idiom: the valueless boolean flag form).
  const noCache = flags["no-cache"] === true;

  if (showHelp || subcommand === undefined) {
    deps.invocation.writeStdout(SCIENCE_HELP);
    return 0;
  }

  if (subcommand !== "search" && subcommand !== "get") {
    throw new ValidationError(
      `Unknown science subcommand "${subcommand}". Valid subcommands: search, get.`,
      "Run `scoutline science search <query>` or `scoutline science get <identifier>`.",
    );
  }

  // `--provider` pin for this run: the global flag was extracted by
  // extractGlobalOptions, but it also parses command-locally — accept
  // both spellings (command-local overrides when both appear). With no
  // flag anywhere, SCOUTLINE_PROVIDER narrows the run to ONE supplier
  // (ruling: flag > env > fan-out); an unset/empty env fans out across
  // all five.
  const flagProvider = typeof flags.provider === "string" ? flags.provider : undefined;
  const envProvider =
    typeof deps.env.SCOUTLINE_PROVIDER === "string" && deps.env.SCOUTLINE_PROVIDER.trim() !== ""
      ? deps.env.SCOUTLINE_PROVIDER
      : undefined;
  const explicitProvider = flagProvider ?? options.explicitProvider ?? envProvider;
  // --save on science (ruling): the save hook beside the journal hook,
  // same invocation seam as every save-capable handler. Provider
  // routing resolves after dispatch from the settled science outcome
  // (fan-out records {mode:"fanout", arms} in deterministic D5 order;
  // single runs record requested + effective + servedFrom).
  let saveProvider: ProviderRouting | undefined;
  const saveArgs = {
    ...(explicitProvider !== undefined ? { provider: explicitProvider } : {}),
    ...(deps.fallbackEnabled ? {} : { "no-fallback": true }),
    ...(noCache ? { "no-cache": true } : {}),
  };
  const fallbackSaveProvider: ProviderRouting = {
    mode: "single",
    ...(explicitProvider !== undefined ? { requested: explicitProvider } : {}),
    effective:
      explicitProvider !== undefined && explicitProvider !== "all"
        ? (explicitProvider as ProviderId)
        : "openalex",
  };
  const saveHook: SaveHook | undefined =
    deps.save === undefined
      ? undefined
      : async (hookContext) => {
          const delegate = createSaveArtifactHook(deps, {
            command: "science",
            outputMode,
            args: saveArgs,
            provider: saveProvider ?? fallbackSaveProvider,
          });
          if (delegate !== undefined) {
            await delegate(hookContext);
          }
        };

  // Canonicalize science IDs for routing. Keep the original spelling
  // for request metadata and unknown-provider errors.
  const normalizedProvider = explicitProvider?.trim().toLowerCase();
  const selectedProvider = D5_ARM_ORDER.find((id) => id === normalizedProvider) ?? explicitProvider;
  const selectionOpts: SupplierSelection = {
    ...(selectedProvider !== undefined ? { explicitProvider: selectedProvider } : {}),
    env: deps.env,
    descriptors: deps.providerDescriptors,
  };

  const controller = new AbortController();
  const registerInterrupt =
    options.registerInterrupt ??
    ((handler: () => void) => {
      process.on("SIGINT", handler);
      return () => {
        process.off("SIGINT", handler);
      };
    });
  let cleanup: (() => void) | undefined;

  try {
    cleanup = registerInterrupt(() => {
      controller.abort();
    });
    if (subcommand === "search") {
    // Multiple positionals join with spaces (deep-review fix; the main
    // search command's `positional.join(" ")` idiom). Taking only
    // positional[0] silently dropped every word after the first, and
    // the JOINED text is what gets journaled.
    const query = positional.join(" ");
    if (query.trim() === "") {
      throw new ValidationError(
        "Query is required for science search.",
        'Example: scoutline science search "graph transformers" --year 2020:2024.',
      );
    }
    const controls = buildScienceControls(flags);
    const request: ScienceSearchRequest = controls !== undefined ? { query, controls } : { query };

    // Output Budget parse (strict positive-integer gate; valueless
    // flag wording per the T4 surfaces).
    const rawMaxChars = flags["max-chars"];
    if (rawMaxChars === true) {
      throw new ValidationError("--max-chars requires a value.");
    }
    const maxChars = rawMaxChars === undefined ? undefined : parseBriefMaxChars(rawMaxChars);
    let journalRows: readonly ScienceWork[] | undefined;
    let journalIdentity: unknown;
    let journalArms: readonly string[] | undefined;
    // #140 T5: the single shape's cache truth — set by the reroute walk
    // (pinned search) or the single-arm allSettled path below.
    let journalServedFrom: "live" | "cache" = "live";
    // #140 T5: the every-arm-cache gate — computed from `armCacheHits`
    // after the fan-out settles (every ATTEMPTED arm cache-served).
    let journalEveryArmCache = false;
    // T3: >=2 arms ATTEMPTED at resolution — captured before the one-arm
    // reroute below (and before survivors are recomputed) so the routing
    // SHAPE survives narrowing. `mode` follows this, not arms.length.
    let journalFannedOut = false;
    return await invokeCommand(
      deps.invocation,
      async (context) => {
        // T10 fan-out: resolve the arm set INSIDE the behavior so the
        // per-arm exclusion notices ride the invokeCommand notice
        // channel (flushed on both success and failure). Controls vs
        // fan-out (D5 ruling): rejecting arms are excluded at
        // validation with one notice each — never the silent
        // classifyError continue path.
        const arms = resolveScienceArms("science.search", selectionOpts, request, context.notice);
        journalArms = arms.map((arm) => arm.id);
        journalFannedOut = arms.length > 1;
        // Pinned-search reroute (ruling): a one-arm run is a get-style
        // walk, not a fan-out — if the pinned supplier FAILS at invoke
        // time and fallback is on, reroute to the next D5-order arm
        // that accepts the request (the get-path's semantics + stderr
        // notice). Ruling out (UnsupportedOptionError at validate) is
        // never a reroute: validate() runs first and throws before any
        // invoke can fail.
        if (arms.length === 1 && deps.fallbackEnabled !== false) {
          const served = await runScienceSearchWithReroute(
            arms[0] as ScienceDescriptorLike,
            {
              request,
              capabilityId: "science.search",
              env: selectionOpts.env,
              descriptors: selectionOpts.descriptors,
              notice: context.notice,
              secrets: deps.secrets,
              journal: deps.journal !== undefined,
              cache: deps.scienceCache,
              noCache,
              sleep: deps.scienceSleep,
              random: deps.scienceRandom,
              signal: controller.signal,
            },
          );
          if (served !== undefined) {
            journalRows = served.works;
            if (deps.journal !== undefined) {
              journalIdentity = served.identity;
            }
            journalArms = [served.armId];
            // #140 T5: the reroute walk's serving attempt is the single
            // shape's cache truth (direct knowledge from the consult
            // owner — never the capture cell).
            journalServedFrom = served.servedFrom;
            saveProvider = {
              mode: "single",
              requested: explicitProvider ?? arms[0]?.id ?? served.armId,
              effective: served.armId,
              servedFrom: served.servedFrom,
            };
            const single: CommandResult = {
              kind: "data",
              data: served.works,
              presentations: sciencePresentations(renderWorksText(served.works)),
            };
            return applyScienceOutputBudget(single, maxChars, {
              subcommand: "search",
              context,
              deps,
              outputMode,
              ...(explicitProvider !== undefined ? { explicitProvider } : {}),
              providerRouting: saveProvider,
              noCache,
            });
          }
        }
        // Parallel arms, one client per arm (the search fan-out
        // orchestration shape). allSettled: a later arm's failure must
        // not discard an earlier arm's already-merged works.
        const armIdentities: unknown[] = [];
        // #140 T2: per-arm cache-hit flags — direct truth from the
        // consult owner. The journal's every-arm-cache gate (T5) reads
        // THESE, never the capture cell (last-write-wins across arms
        // and stays the save hook's seam).
        const armCacheHits: boolean[] = [];
        const settled = await Promise.allSettled(
          arms.map(async (arm, index) => {
            const capability = arm.create({ env: deps.env }).science?.search;
            if (capability === undefined) {
              throw new ValidationError(
                `Provider "${arm.id}" does not provide science search.`,
                `Science suppliers: ${D5_ARM_ORDER.join(", ")}.`,
              );
            }
            capability.validate(request);
            // T7: the direct-invoke executor runs outside the shared
            // execution layer's cache step, so the supplier's
            // (capture-wrapped) cacheIdentity is consulted HERE —
            // pre-invoke, matching execution.ts step 2. Science
            // identities use `supplier` (not `provider`); per-arm
            // identities are captured here and the journal cacheKey is
            // derived from the FIRST FULFILLED arm below (review: a
            // failed first arm must not stamp the journal's provider
            // partition).
            // #140 ruling 5: the identity consult is no longer
            // journal-gated — the response cache needs the key
            // whenever it is consulted; extra capture-wrapper
            // stamping on the added calls is harmless.
            const identity = capability.cacheIdentity?.(request);
            if (deps.journal !== undefined) {
              armIdentities[index] = identity;
            }
            const cacheKey = scienceCacheKey(identity);
            // #140 T2: per-arm cache consult. A hit is a FULFILLED arm
            // (allSettled shape preserved — no invoke, no transport);
            // a miss invokes and sets the FULL normalized works.
            if (!noCache && cacheKey !== undefined) {
              const cached = await deps.scienceCache.get(cacheKey, decodeScienceWorks);
              if (cached !== null) {
                // Wave 1 F4: a cancelled caller never receives warm
                // results (the consult bypasses the executor's
                // pre-invoke check — the guard lives at the hit).
                if (controller.signal.aborted) {
                  throwCallerAborted();
                }
                armCacheHits[index] = true;
                return cached;
              }
            }
            const works = await executeProviderOperation(
              "science-search",
              () => capability.invoke(request, controller.signal),
              { sleep: deps.scienceSleep, random: deps.scienceRandom },
              undefined,
              undefined,
              controller.signal,
            );
            if (!noCache && cacheKey !== undefined) {
              await deps.scienceCache.set(cacheKey, works);
            }
            return works;
          }),
        );
        // Wave 2 F6 (parent ruling, scoped): post-settle abort re-check
        // for the WARM path — a cancelled caller never receives results
        // no live work produced. Scoped to every-fulfilled-arm-was-cache-
        // served (armCacheHits is recorded at consult time REGARDLESS of
        // journaling, so a --no-journal run gets the same 499): the
        // #151 live-partial-abort contract (exit 0, survivors serve +
        // journal) is a deliberate, twice-pinned product ruling and
        // stays intact — an abort after genuinely-live completed arms
        // still serves. The per-arm hit guards (wave 1 F4) established
        // aborted+warm=499 at consult time; this closes the identical
        // gap between a passed guard and the merge.
        const warmOnly =
          settled.length > 0 &&
          settled.every((outcome, index) => outcome.status !== "fulfilled" || armCacheHits[index] === true);
        if (warmOnly && controller.signal.aborted) {
          throwCallerAborted();
        }
        // Deterministic failure: if every arm rejected, surface the
        // FIRST arm's (D5 order) error — never a silent all-fail.
        const firstRejected = settled.find((outcome) => outcome.status === "rejected") as
          | PromiseRejectedResult
          | undefined;
        const works = settled.flatMap((outcome) =>
          outcome.status === "fulfilled" ? outcome.value : [],
        );
        // Journal partition follows the FIRST FULFILLED arm in D5
        // order (review) — the identity of an arm that failed must
        // not produce a cache key for the wrong provider partition.
        if (deps.journal !== undefined) {
          for (let i = 0; i < settled.length; i += 1) {
            if (settled[i]?.status === "fulfilled") {
              journalIdentity = armIdentities[i];
              break;
            }
          }
        }
        // Fail only when EVERY arm rejected (review): a fulfilled arm
        // may validly return an empty result set — an empty-but-
        // successful fan-out with one failed sibling still succeeds,
        // with the sibling's failure disclosed per-arm on stderr.
        if (
          firstRejected !== undefined &&
          settled.every((outcome) => outcome.status === "rejected")
        ) {
          if (controller.signal.aborted) {
            throwCallerAborted();
          }
          throw firstRejected.reason;
        }
        // D5 visible narrowing — never a silent drop: an arm that
        // failed at INVOKE time (ApiError/network) while other arms
        // serve is disclosed per-arm on stderr (search-command
        // armNotice precedent), then the partial set merges. settled
        // order equals arms order, so the index recovers the arm id.
        settled.forEach((outcome, index) => {
          if (outcome.status !== "rejected") return;
          if (isAbortClassed(outcome.reason)) return;
          const rawMessage =
            outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason);
          // #454: the notice channel has no output-boundary scrub, so an arm
          // error echoing a configured credential would reach stderr verbatim.
          // Apply the same invocation redaction the search arm notice uses
          // (#408) at the point the line is composed.
          const message = redactCredentialString(rawMessage, deps.secrets);
          context.notice(
            `scoutline: ${arms[index]?.id ?? "unknown"} arm failed (${message}) — dropped from this fan-out.`,
          );
        });
        // T3 routing record: `mode:"fanout"` records that the run FANNED
        // OUT (>=2 arms attempted) — narrowing to one survivor stays a
        // fanout, it never collapses to a single/served shape. `arms`
        // records the arms that actually SERVED: journaling the attempted
        // set made a run with failed arms indistinguishable from a clean
        // full merge. settled order equals arms order (as above).
        journalArms = settled.flatMap((outcome, index) =>
          outcome.status === "fulfilled" ? [arms[index]?.id ?? "unknown"] : [],
        );
        // #140 T5 (ruling 4): the gate reads the per-arm hit flags —
        // every ATTEMPTED arm cache-served (a rejected arm's slot is
        // never true, so a mixed run stays a full entry). A !fannedOut
        // single-arm arrival through this path derives its servedFrom
        // from the same truth (arm index 0).
        journalEveryArmCache =
          settled.length > 0 && settled.every((_, index) => armCacheHits[index] === true);
        if (!journalFannedOut && settled.length === 1) {
          journalServedFrom = armCacheHits[0] === true ? "cache" : "live";
        }
        const fanoutRouting: ProviderRouting | undefined = journalFannedOut
          ? {
              mode: "fanout",
              ...(explicitProvider !== undefined ? { requested: explicitProvider } : {}),
              arms: journalArms,
            }
          : undefined;
        if (fanoutRouting !== undefined) {
          saveProvider = fanoutRouting;
        } else {
          const singleArmId = journalArms[0] ?? arms[0]?.id ?? "openalex";
          saveProvider = {
            mode: "single",
            requested: explicitProvider ?? singleArmId,
            effective: singleArmId,
            servedFrom: journalServedFrom,
          };
        }
        // T10 merge: DOI-first dedup identity (exact-url fallback) +
        // D12 field-wise union enrichment, first-arm (D5 order)
        // preference — mergeScienceWorks below.
        const merged = mergeScienceWorks(works);
        journalRows = merged;
        const result: CommandResult = {
          kind: "data",
          data: merged,
          presentations: sciencePresentations(renderWorksText(merged)),
        };
        return applyScienceOutputBudget(result, maxChars, {
          subcommand: "search",
          context,
          deps,
          outputMode,
          ...(explicitProvider !== undefined ? { explicitProvider } : {}),
          providerRouting: saveProvider,
          noCache,
        });
      },
      outputMode,
      deps.now,
      deps.secrets,
      saveHook,
      deps.journal === undefined
        ? undefined
        : createScienceJournalHook(deps, {
            journal: deps.journal,
            query,
            resultRows: () => journalRows,
            cacheKey: () => scienceCacheKey(journalIdentity),
            arms: () => journalArms,
            fannedOut: () => journalFannedOut,
            servedFrom: () => journalServedFrom,
            everyArmCache: () => journalEveryArmCache,
          }),
    );
  }

  // get
  const identifier = positional[0];
  if (identifier === undefined) {
    throw new ValidationError(
      "Identifier is required for science get.",
      "Bare forms only: 10.1038/nature12373, 31672840, 2401.12345, cs/0501001.",
    );
  }
  if (parseScienceIdentifier(identifier) === null) {
    throw new ValidationError(
      `Invalid identifier "${identifier}": expected a bare DOI, numeric PMID, or arXiv id`,
      'Bare forms only: 10.1038/nature12373, 31672840, 2401.12345, cs/0501001 (no "doi:" prefix).',
    );
  }
  const request: ScienceGetRequest = { identifier };
  // Output Budget parse (strict positive-integer gate; valueless
  // flag wording per the T4 surfaces).
  const rawMaxChars = flags["max-chars"];
  if (rawMaxChars === true) {
    throw new ValidationError("--max-chars requires a value.");
  }
  const maxChars = rawMaxChars === undefined ? undefined : parseBriefMaxChars(rawMaxChars);
  let journalWork: ScienceWork | undefined;
  let journalIdentity: unknown;
  // #140 T3: whether the serving get attempt was cache-served (the
  // direct consult truth the T5 journal hook reads).
  let journalCacheHit = false;
  return await invokeCommand(
    deps.invocation,
    async (context) => {
      // T10 get fallback (AC-5b): walk the id-type-filtered D5 arm
      // order; a supplier ApiError reroutes to the next configured arm
      // with a stderr note naming the failed supplier AND the reroute
      // target. `--no-fallback` (fallbackEnabled === false) fails
      // strict — the effective arm's own error surfaces, no reroute.
      const kind = parseScienceIdentifier(identifier);
      const byId = scienceDescriptorIndex(deps.providerDescriptors);
      const pinnedId =
        selectedProvider !== "all" ? selectedProvider : undefined;
      if (pinnedId !== undefined && !byId.has(pinnedId)) {
        throw new ValidationError(
          `Unknown provider "${pinnedId}".`,
          `Science suppliers: ${D5_ARM_ORDER.join(", ")}.`,
        );
      }
      const ordered =
        pinnedId !== undefined
          ? [pinnedId]
          : kind !== null
            ? D5_ARM_ORDER.filter((id) => ID_TYPE_SUPPLIERS[kind].includes(id))
            : [];
      const arms: ScienceDescriptorLike[] = [];
      for (const id of ordered) {
        const descriptor = byId.get(id);
        if (descriptor === undefined) continue;
        if (!descriptor.isConfigured(deps.env, "science.get")) continue;
        if (!descriptor.capabilities().has("science.get")) continue;
        arms.push(descriptor);
      }
      if (arms.length === 0) {
        throw new ValidationError(
          pinnedId !== undefined
            ? `Provider "${pinnedId}" is not available for science get.`
            : "No configured science supplier serves that identifier type.",
          `Science suppliers: ${D5_ARM_ORDER.join(", ")}.`,
        );
      }
      let work: ScienceWork | undefined;
      let servingArmId: string | undefined;
      for (let attempt = 0; attempt < arms.length; attempt += 1) {
        const arm: ScienceDescriptorLike = arms[attempt] as ScienceDescriptorLike;
        const capability = arm.create({ env: deps.env }).science?.get;
        if (capability === undefined) {
          throw new ValidationError(
            `Provider "${arm.id}" does not provide science get.`,
            `Science suppliers: ${D5_ARM_ORDER.join(", ")}.`,
          );
        }
        capability.validate(request);
        // T7: the direct-invoke executor runs outside the shared
        // execution layer's cache step, so the supplier's
        // (capture-wrapped) cacheIdentity is consulted HERE —
        // pre-invoke, matching execution.ts step 2.
        // REPLACED per attempt (review): retaining the first supplier's
        // identity would journal the fingerprint of a supplier that
        // failed and rerouted; the loop breaks on success, so the last
        // assignment is always the arm that actually served.
        // #140 ruling 5: identity unconditional at the consult site.
        const identity = capability.cacheIdentity?.(request);
        if (deps.journal !== undefined) {
          journalIdentity = identity;
        }
        const cacheKey = scienceCacheKey(identity);
        // #140 T3: consult per attempt. A hit breaks the walk with the
        // cached work — no invoke, no reroute toward later arms.
        if (!noCache && cacheKey !== undefined) {
          const cached = await deps.scienceCache.get(cacheKey, decodeScienceWork);
          if (cached !== null) {
            // Wave 1 F4: same pre-abort guard on the get-walk consult.
            if (controller.signal.aborted) {
              throwCallerAborted();
            }
            work = cached;
            servingArmId = arm.id;
            journalCacheHit = true;
            break;
          }
        }
        try {
          work = await executeProviderOperation(
            "science-get",
            () => capability.invoke(request, controller.signal),
            { sleep: deps.scienceSleep, random: deps.scienceRandom },
            undefined,
            undefined,
            controller.signal,
          );
          if (!noCache && cacheKey !== undefined) {
            await deps.scienceCache.set(cacheKey, work);
          }
          servingArmId = arm.id;
          break;
        } catch (error) {
          // A caller cancel ends the walk (same ruling as the pinned-search
          // reroute walk): the remaining arms would only fast-fail at their
          // pre-abort check while emitting a misleading reroute notice.
          if (controller.signal.aborted) {
            throwCallerAborted();
          }
          const next: ScienceDescriptorLike | undefined = arms[attempt + 1];
          if (next === undefined || deps.fallbackEnabled === false) throw error;
          // AC-5b reroute note: failed supplier AND reroute target.
          context.notice(
            `scoutline: ${arm.id} get failed (${
              noticeErrorMessage(error, deps.secrets)
            }) — rerouting to ${next.id}.`,
          );
        }
      }
      if (work === undefined) {
        throw new ValidationError(
          "science get did not resolve a work.",
          "This is an internal error.",
        );
      }
      const effectiveGetArm = servingArmId ?? arms[0]?.id ?? "openalex";
      saveProvider = {
        mode: "single",
        requested: explicitProvider ?? arms[0]?.id ?? effectiveGetArm,
        effective: effectiveGetArm,
        servedFrom: journalCacheHit ? "cache" : "live",
      };
      journalWork = work;
      const result: CommandResult = {
        kind: "data",
        data: work,
        presentations: sciencePresentations(renderWorkText(work)),
      };
      return applyScienceOutputBudget(result, maxChars, {
        subcommand: "get",
        context,
        deps,
        outputMode,
        ...(explicitProvider !== undefined ? { explicitProvider } : {}),
        providerRouting: saveProvider,
        noCache,
      });
    },
    outputMode,
    deps.now,
    deps.secrets,
    saveHook,
    deps.journal === undefined
      ? undefined
      : createScienceJournalHook(deps, {
          journal: deps.journal,
          query: identifier,
          // Single-work identity (AC-11 amendment 2): exactly one row.
          resultRows: () => (journalWork === undefined ? undefined : [journalWork]),
          cacheKey: () => scienceCacheKey(journalIdentity),
          // #140 T5: the get walk's own consult truth — never the
          // capture cell.
          servedFrom: () => (journalCacheHit ? "cache" : "live"),
        }),
  );
  } finally {
    cleanup?.();
  }
}
