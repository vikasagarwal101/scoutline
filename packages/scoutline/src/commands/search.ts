/**
 * Web search command.
 *
 * P2-05: the command receives an injected SearchCapability and shared
 * execution dependencies instead of constructing a Provider client.
 * The command owns query splitting, parallel scheduling, normalized
 * merge, rank, occurrence, truncation, projection, notices, and
 * presentations; the Adapter owns credentials, transport, and Provider
 * field mapping. Count is applied AFTER normalization by shared
 * execution and never enters an Adapter request or cache identity.
 */

import type { CommandContext, CommandResult, DataCommandResult } from "../command-invocation.js";
import type {
  SearchCapability,
  SearchControls,
  SearchRequest,
  SearchSource,
  SearchTopic,
  SearchType,
} from "../capabilities/search.js";
import type { ResponseCache } from "../lib/cache.js";
import type { FusionMode } from "../lib/config-store.js";
import type { RetryPolicy } from "../lib/execution.js";
import { executeSearch } from "../lib/execution.js";
import { rejectSmuggledMaxChars, type LadderRule } from "../lib/output-budget.js";
import { canonicalUrl } from "../lib/url.js";
import type { ProviderDescriptor, ProviderId } from "../providers/types.js";
import { SHARED_PROVIDER_FLAG_IDS, SHARED_PROVIDER_IDS } from "../providers/catalog.js";
import { formatSearchResultsPretty, type SearchResultLike } from "../lib/tty.js";
import {
  ValidationError,
  UnsupportedOptionError,
  UnsupportedCapabilityError,
} from "../lib/errors.js";
import { redactCredentialString } from "../lib/redact.js";
import type { ConsumptionSink } from "../lib/consumption.js";
import { parseProviderId, parseProviderIds } from "../providers/selection.js";

type RecencyFilter = "oneDay" | "oneWeek" | "oneMonth" | "oneYear" | "noLimit";

export interface SearchOptions {
  count?: number;
  domain?: string;
  recency?: RecencyFilter;
  contentSize?: "medium" | "high";
  location?: "cn" | "us";
  topic?: SearchTopic;
  type?: SearchType;
  maxSummary?: number;
  fields?: string[];
  noCache?: boolean;
  merge?: boolean;
}

/**
 * Shared execution dependencies the search command consumes. The
 * Capability and cache/sleep/random are injected so tests run fully
 * offline; production wires the real Adapter from the selected Provider
 * and the default on-disk cache.
 */
export interface SearchExecutionDependencies {
  readonly capability: SearchCapability;
  readonly cache: ResponseCache;
  readonly sleep: (ms: number) => Promise<void>;
  readonly random: () => number;
  readonly retryPolicy?: RetryPolicy;
  /**
   * Optional consumption sink (usage-ledger DESIGN D7 — PB-T2 parity
   * with the fan-out executor and the other billable handlers). When
   * present, every sub-query's `executeSearch` emits one consumption
   * event per billable invoke attempt through it. When absent (the
   * default), no event is emitted and behavior is byte-for-byte
   * identical to before.
   */
  readonly consume?: ConsumptionSink;
  /** Timestamp source for consumption events; defaults to `Date.now`. */
  readonly now?: () => number;
  /**
   * Fusion ranking mode (seed-24 T3). Resolved ONCE at the handler seam
   * via `resolveFusionMode` (env > config > default "rrf") and threaded
   * here so the command never parses a flag or a config file itself.
   * Omitted (tests and other direct callers) → "rrf", the standing
   * default; the merge seam still requires an explicit value, so this
   * default lives at the caller and never inside `mergeResults`.
   */
  readonly fusionMode?: FusionMode;
}

export interface FormattedResult {
  rank: number;
  title: string;
  url: string;
  summary: string;
  source?: string;
  date?: string;
  /** Set when merging multiple queries: how many sub-queries surfaced this URL. */
  occurrences?: number;
  /**
   * Provenance (fan-out only, DESIGN D3): distinct providers that
   * surfaced this URL, in first-encounter order. Omitted on the
   * single-provider path — SCHEMA.md.
   */
  mergedFrom?: ProviderId[];
  /**
   * Near-duplicate clustering (DESIGN D4, fan-out lane T5): on a cluster
   * representative, every OTHER member's emitted url, verbatim, in
   * first-encounter order. Absent on unclustered rows — the key is never
   * emitted at all rather than emitted empty.
   */
  clusterUrls?: string[];
}

function truncate(text: string | undefined, max?: number): string {
  if (!text) return "";
  if (!max || max <= 0 || text.length <= max) return text;
  return text.slice(0, max - 1).trimEnd() + "…";
}

/**
 * Output Budget ladder for search (ADR-0007, T3): cheapest losses
 * first — summaries trim, then `source`/`date` drop, then the lowest
 * ranks drop LAST. url/title/rank are never cut: expressed by
 * omission (no rule ever touches them). `occurrences`/`mergedFrom`
 * ride along on surviving rows (provenance shrinks only when its row
 * does — the artifact keeps the full envelope either way).
 *
 * Each rule is one pure whole-envelope step; the engine (T1) applies
 * rules to fixpoint, so a halving trim converges deterministically
 * without any search-command walk logic.
 */
const budgetedResults = (apply: (results: unknown[]) => unknown[]) => (envelope: unknown) => {
  const e = envelope as { results?: unknown[] };
  return { ...e, results: apply(e.results ?? []) };
};

const trimSummariesRule: LadderRule = {
  name: "trim-summaries",
  apply: budgetedResults((results) =>
    results.map((r) => {
      const row = r as { summary?: string };
      if (!row.summary) return r;
      // Fix-round (review): halve the STRIPPED text — repeated passes
      // keep ONE omission marker (never "………" accumulation) and each
      // pass strictly shrinks (the engine's exhaust check).
      const clean = row.summary.replace(/^…+/, "").replace(/…$/, "");
      const half = Math.floor(clean.length / 2);
      return { ...row, summary: half > 0 ? "…" + clean.slice(0, half) : "" };
    }),
  ),
};

const dropSourceDateRule: LadderRule = {
  name: "drop-source-date",
  apply: budgetedResults((results) => {
    const next = results.map((r) => {
      const { source: _s, date: _d, ...rest } = r as Record<string, unknown>;
      void _s;
      void _d;
      return rest;
    });
    return next;
  }),
};

const dropLowestRankRule: LadderRule = {
  name: "drop-lowest-rank",
  apply: budgetedResults((results) => (results.length <= 1 ? results : results.slice(0, -1))),
};

/** The search Output Budget ladder (ordered; see ADR-0007 T3). */
export const SEARCH_LADDER = [trimSummariesRule, dropSourceDateRule, dropLowestRankRule] as const;

function filterFields(result: FormattedResult, fields?: string[]): Partial<FormattedResult> {
  if (!fields || fields.length === 0) return result;
  const allowed = new Set(fields);
  const filtered: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(result)) {
    if (allowed.has(key)) {
      filtered[key] = value;
    }
  }
  return filtered;
}

/**
 * Build Provider controls from command options. Every field is optional;
 * an Adapter that does not accept a control (MiniMax) rejects it inside
 * `validate` before any SDK access (FR-012).
 */
function buildControls(options: SearchOptions): SearchControls | undefined {
  const controls: SearchControls = {};
  if (options.domain) controls.domain = options.domain;
  if (options.recency) controls.recency = options.recency;
  if (options.contentSize) controls.contentSize = options.contentSize;
  if (options.location) controls.location = options.location;
  if (options.topic) controls.topic = options.topic;
  if (options.type) controls.type = options.type;
  return Object.keys(controls).length > 0 ? controls : undefined;
}

/**
 * One arm of a merge grid: a Provider's results split into sub-queries.
 * `provider` is absent on the single-provider `--merge` path (no
 * provenance is tracked there); the fan-out path always sets it.
 */
export interface MergeGridArm {
  provider?: ProviderId;
  results: FormattedResult[][];
}

export interface MergeResultsOptions {
  /**
   * Ranking algorithm. REQUIRED — the caller resolves it (production:
   * `deps.fusionMode`, defaulting to "rrf" at the handler seam), so the
   * seam cannot silently drift to a default inside the merge. A value
   * that is neither mode throws a plain Error (internal invariant, not
   * a user-facing ValidationError).
   */
  mode: FusionMode;
  /** Emit mergedFrom provenance on every result (fan-out active). */
  emitMergedFrom?: boolean;
  /** Post-merge --count cap. Each arm was already asked for this count. */
  count?: number;
}

/**
 * Reciprocal-rank-fusion constant (DESIGN D2). Fixed by the fusion
 * contract — deliberately NOT a knob, a parameter, or a config value:
 * the fusionScore for every row must stay comparable across runs,
 * providers, and machines.
 */
const RRF_K = 60;

/** A merge map row: emitted fields + the ranking bookkeeping. */
type MergedRow = FormattedResult & {
  occurrences: number;
  bestPos: number;
  mergedFrom: ProviderId[];
  /** Raw RRF sum; only ever accumulated under mode "rrf". */
  score: number;
};

/**
 * Near-duplicate title clustering constant (DESIGN D4). A fixed contract,
 * not a knob: the same title pair must cluster on every machine and run.
 */
const CLUSTER_JACCARD_MIN = 0.8;
/** Shingle width (DESIGN D4): a 3-word sliding window over the title. */
const SHINGLE_SIZE = 3;
/**
 * Titles yielding fewer shingles than this are never clustered: at 3
 * shingles a one-word difference swings Jaccard too far for the signal to
 * mean anything (two 5-word titles share 3 shingles → J = 1.0 on 3
 * samples). 6 words → 4 shingles is the smallest title that can cluster.
 */
const CLUSTER_MIN_SHINGLES = 4;

/**
 * Lowercased 3-word shingles of a title, whitespace-collapsed and deduped
 * (DESIGN D4 #1). The set — not the multiset — is the Jaccard operand, so a
 * repeated phrase counts once.
 */
function titleShingles(title: string): Set<string> {
  const words = title.toLowerCase().split(/\s+/).filter(Boolean);
  const shingles = new Set<string>();
  for (let i = 0; i + SHINGLE_SIZE <= words.length; i++) {
    shingles.add(words.slice(i, i + SHINGLE_SIZE).join(" "));
  }
  return shingles;
}

/** Jaccard similarity over two shingle sets: |∩| / |∪|. */
export function jaccard(a: Set<string>, b: Set<string>): number {
  // Intersect the smaller set — same result, fewer probes.
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let intersection = 0;
  for (const shingle of small) if (large.has(shingle)) intersection += 1;
  // Issue #243 total guard: the CLUSTER_MIN_SHINGLES eligibility gate in
  // clusterNearDuplicates keeps both operands at >= 4 shingles, so the
  // union can never be 0 on that path — but jaccard is exported and
  // callable directly. An empty-set pair scores 0 (no overlap) by
  // definition, never 0/0 = NaN (NaN compares >= 0.8 false only by
  // accident of IEEE semantics).
  const union = a.size + b.size - intersection;
  if (union === 0) return 0;
  return intersection / union;
}

/**
 * Union the near-duplicate rows of `rows` in place (DESIGN D4, fan-out lane
 * T5): pairwise Jaccard ≥ 0.80 over title shingles, merged via union-find,
 * to a fixed point — transitive chains collapse into one cluster.
 *
 * `rows` must be insertion-ordered (the map's value order); that order is
 * authoritative for pair enumeration, first-encounter tiebreaks, the
 * `mergedFrom` union, and `clusterUrls`. This step never re-sorts — ranking
 * happens after it, so accumulated `occurrences` participate in tiebreaks.
 *
 * Cost is O(n² · shingles) over n ≤ ~count × arms rows after dedupe — a few
 * hundred at most, so the pairwise scan is bounded and needs no index.
 * Correctness of the order-sensitive merges piggybacks on that: only an
 * already-merged row can be merged again, so `mergedFrom` is already a
 * first-encounter union by the time it is extended.
 */
function clusterNearDuplicates(rows: MergedRow[]): MergedRow[] {
  // Shingle once per row; rows below the floor can never merge, so they
  // take no part in the pairwise scan at all.
  const shingles = rows.map((row) => titleShingles(row.title ?? ""));
  const eligible = shingles.map((set) => set.size >= CLUSTER_MIN_SHINGLES);

  const parent = rows.map((_, i) => i);
  const find = (i: number): number => {
    let root = i;
    while (parent[root]! !== root) root = parent[root]!;
    while (parent[i]! !== root) [parent[i], i] = [root, parent[i]!];
    return root;
  };

  for (let i = 0; i < rows.length; i++) {
    if (!eligible[i]) continue;
    for (let j = i + 1; j < rows.length; j++) {
      if (!eligible[j]) continue;
      // Size short-circuit (DESIGN D4 #5): J ≤ min/|max|, so a pair whose
      // smaller shingle set is under 80% of the larger one cannot reach the
      // threshold at all — skip it without intersecting anything.
      // Compared as 5·min < 4·max rather than min < 0.8·max: the integer
      // form is exact (0.8·5 is not 4 in binary floating point, which would
      // misjudge the boundary pair the suite pins).
      const small = Math.min(shingles[i]!.size, shingles[j]!.size);
      const large = Math.max(shingles[i]!.size, shingles[j]!.size);
      if (small * 5 < large * 4) continue;
      if (jaccard(shingles[i]!, shingles[j]!) < CLUSTER_JACCARD_MIN) continue;
      const rootI = find(i);
      const rootJ = find(j);
      if (rootI !== rootJ) parent[Math.max(rootI, rootJ)] = Math.min(rootI, rootJ);
    }
  }

  // Members per cluster, first-encounter order — one pass suffices because
  // the loop is ordered and this array is saved before anything mutates.
  const members = new Map<number, number[]>();
  for (let i = 0; i < rows.length; i++) {
    // A row that can never merge is its own cluster: skip the find() walk.
    const root = eligible[i] ? find(i) : i;
    const bucket = members.get(root);
    if (bucket) bucket.push(i);
    else members.set(root, [i]);
  }

  const survivors: MergedRow[] = [];
  for (let i = 0; i < rows.length; i++) {
    // A merged-away row is simply absent from the output; this walk stays
    // independent of the mutation happening around it.
    if (find(i) !== i) continue;
    const clusterRows: MergedRow[] = [];
    for (const index of members.get(i) ?? [i]) clusterRows.push(rows[index]!);
    if (clusterRows.length === 1) {
      // SINGLETON — the overwhelmingly common path. Leave the row's key
      // order and identity untouched: it is the object already in the map,
      // returned as-is.
      survivors.push(clusterRows[0]!);
      continue;
    }
    survivors.push(mergeCluster(clusterRows));
  }
  return survivors;
}

/**
 * Collapse one cluster's members into a single representative row (DESIGN
 * D4 #4). `members` must be in first-encounter order — that order is the
 * fallback for both the representative pick and `clusterUrls`.
 *
 * The representative is the member the D2 chain selects: highest raw score →
 * occurrences desc → bestPos asc → first-encounter. Under "occurrence" every
 * score is 0, so the chain falls straight through to occurrences → bestPos →
 * first-encounter, which keeps the identity layer rank-independent as
 * required. It KEEPS its own title/summary/url and key order.
 *
 * Accumulation is deliberately partial: `occurrences` sums over the members
 * and `mergedFrom` unions in first-encounter order, but the representative's
 * raw `score` is left alone — its `fusionScore` is the REPRESENTATIVE's own
 * rank score, not the cluster's total. Sorting runs after this, so the
 * accumulated occurrences participate in tiebreaks.
 */
function mergeCluster(members: MergedRow[]): MergedRow {
  let representative = members[0]!;
  for (const member of members) {
    if (
      member.score > representative.score ||
      (member.score === representative.score &&
        (member.occurrences > representative.occurrences ||
          (member.occurrences === representative.occurrences &&
            member.bestPos < representative.bestPos)))
    ) {
      representative = member;
    }
  }
  const clusterUrls: string[] = [];
  const mergedFrom: ProviderId[] = [];
  let occurrences = 0;
  for (const member of members) {
    if (member !== representative) clusterUrls.push(member.url);
    occurrences += member.occurrences;
    for (const provider of member.mergedFrom) {
      if (!mergedFrom.includes(provider)) mergedFrom.push(provider);
    }
  }
  return {
    ...representative,
    occurrences,
    mergedFrom,
    clusterUrls,
  };
}

/**
 * Merge results from an (arm × sub-query) grid (DESIGN D3, D2). Generalizes
 * the pre-fan-out sub-query merge with two new keys: dedupe by
 * `canonicalUrl(url)` (DESIGN D4) instead of the raw string, and a
 * caller-supplied ranking `mode`.
 *
 * First-writer-wins: the earlier arm's title/summary/url win a collision
 * (arm order is the tiebreak priority). Every URL accumulates
 * `mergedFrom` (distinct providers, first-encounter order) when
 * `emitMergedFrom` is set, and the merged list is sliced to `count`
 * post-merge. The single-provider `--merge` path and the fan-out path
 * share this one implementation.
 *
 * Ranking:
 *   - `"occurrence"` (legacy): occurrence count desc → best position asc,
 *     over a stable sort. Byte-identical to the pre-fusion merge.
 *   - `"rrf"`: raw reciprocal-rank score desc (`Σ 1/(RRF_K + rank)` over
 *     every grid occurrence) → occurrences desc → bestPos asc →
 *     first-encounter (the stable sort's insertion order). The sort runs
 *     on the RAW double, never on the rounded display value: two rows
 *     that round to the same `fusionScore` still order by their true
 *     scores. Under this mode every row emits `fusionScore` (exactly
 *     three decimals, locale-independent); under "occurrence" the key is
 *     absent entirely.
 *
 * `bestPos` is internal bookkeeping in both modes and never emitted.
 */
export function mergeResults(
  grid: MergeGridArm[],
  options: MergeResultsOptions,
): FormattedResult[] {
  const { mode, emitMergedFrom = false, count } = options ?? ({} as MergeResultsOptions);
  if (mode !== "rrf" && mode !== "occurrence") {
    throw new Error(
      `mergeResults requires an explicit mode ("rrf" | "occurrence"); got ${JSON.stringify(mode)}.`,
    );
  }
  const isRrf = mode === "rrf";
  const map = new Map<string, MergedRow>();
  for (const arm of grid) {
    for (const results of arm.results) {
      for (const r of results) {
        // canonicalUrl is the Map key only; the emitted url stays the
        // first writer's original string (DESIGN D3 "Identity").
        const key = canonicalUrl(r.url);
        const existing = map.get(key);
        if (existing) {
          existing.occurrences += 1;
          existing.bestPos = Math.min(existing.bestPos, r.rank);
          // Score accumulation shares the map-build loop; under
          // "occurrence" it is never computed at all (the legacy path
          // stays byte-identical and cheap).
          if (isRrf) existing.score += 1 / (RRF_K + r.rank);
          if (emitMergedFrom && arm.provider && !existing.mergedFrom.includes(arm.provider)) {
            existing.mergedFrom.push(arm.provider);
          }
        } else {
          map.set(key, {
            ...r,
            occurrences: 1,
            bestPos: r.rank,
            score: isRrf ? 1 / (RRF_K + r.rank) : 0,
            mergedFrom: emitMergedFrom && arm.provider ? [arm.provider] : [],
          });
        }
      }
    }
  }
  let merged = clusterNearDuplicates(Array.from(map.values()));
  if (isRrf) {
    // Raw double first — occurrences and bestPos only break exact ties.
    // The stable sort leaves full ties in insertion (first-encounter)
    // order, so no explicit encounter index is needed.
    merged.sort(
      (a, b) => b.score - a.score || b.occurrences - a.occurrences || a.bestPos - b.bestPos,
    );
  } else {
    merged.sort((a, b) => {
      if (b.occurrences !== a.occurrences) return b.occurrences - a.occurrences;
      return a.bestPos - b.bestPos;
    });
  }
  // Post-merge --count slice (each arm was already asked for this count).
  if (count !== undefined) {
    merged = merged.slice(0, Math.max(0, count));
  }
  return merged.map((r, i) => {
    const { bestPos: _bp, score: _score, ...rest } = r;
    void _bp;
    void _score;
    const rank = i + 1;
    // fusionScore is appended AFTER the emitted fields (key-order pin)
    // and only under rrf; a result row keeps the first writer's key
    // order otherwise, so `rank` overwrites in place.
    const row = isRrf ? { ...rest, fusionScore: r.score.toFixed(3) } : rest;
    if (!emitMergedFrom) {
      // Omit mergedFrom entirely on the single path (SCHEMA.md) so the
      // emitted objects stay byte-identical to the pre-fan-out merge.
      const { mergedFrom: _mf, ...restNoProvenance } = row;
      void _mf;
      return { ...restNoProvenance, rank };
    }
    return { ...row, rank };
  });
}

function renderTextFormat(
  results: readonly Partial<FormattedResult>[],
  mode: "compact" | "markdown" | "refs",
): string {
  if (results.length === 0) return "";
  const lines: string[] = [];
  let rank = 0;
  for (const row of results) {
    // R5: the budget seam rebuilds presentations from the projection,
    // which under `--fields` is field-filtered (title/url/rank may be
    // absent). Never print `undefined` — omit what the allowlist took.
    rank += 1;
    const r = { rank, title: "", url: "", ...row } as FormattedResult;
    // ×N badge (DESIGN D5): N counts the row's merged occurrences AND,
    // under near-duplicate clustering (fan-out lane T5), the absorbed
    // cluster members — occurrences accumulates both contributions.
    const occBadge = r.occurrences && r.occurrences > 1 ? ` ×${r.occurrences}` : "";
    if (mode === "compact") {
      lines.push(
        r.title && r.url ? `${r.title}${occBadge} — ${r.url}` : r.url || r.title || r.summary || "",
      );
    } else if (mode === "markdown") {
      if (r.title && r.url) {
        lines.push(`${r.rank}. [${r.title}](${r.url})${occBadge}`);
      } else if (r.url) {
        lines.push(`${r.rank}. ${r.url}${occBadge}`);
      } else if (r.title) {
        lines.push(`${r.rank}. ${r.title}${occBadge}`);
      }
      if (r.summary) lines.push(`   ${r.summary}`);
    } else if (mode === "refs") {
      lines.push(
        r.title && r.url
          ? `[${r.rank}]${occBadge} ${r.title} — ${r.url}`
          : `[${r.rank}]${occBadge} ${r.url || r.title || ""}`,
      );
    }
  }
  return lines.join("\n");
}

function buildPresentations(
  formattedResults: readonly Partial<FormattedResult>[],
): NonNullable<DataCommandResult["presentations"]> {
  return {
    compact: renderTextFormat(formattedResults, "compact"),
    markdown: renderTextFormat(formattedResults, "markdown"),
    refs: renderTextFormat(formattedResults, "refs"),
    tty: formatSearchResultsPretty(formattedResults as SearchResultLike[]),
  };
}

/**
 * Output Budget T3: rebuild every text presentation from a budgeted
 * projection so -O compact/markdown/refs/tty reflect the shrunken
 * envelope (urls/titles/ranks stay visible by the ladder's never-cut
 * invariant). Exported for the handler seam (index.ts); a thin passthrough
 * over `buildPresentations` — no separate render logic to drift.
 */
export function rebuildBudgetedPresentations(
  budgetedResults: readonly unknown[],
): NonNullable<DataCommandResult["presentations"]> {
  // R5: budgeted rows may be `--fields`-filtered (title/url/rank
  // absent). Renumber ranks in display order (drop-lowest-rank keeps
  // the surviving ranks non-contiguous — renumber so refs/markdown
  // read 1..N) and let renderTextFormat omit absent fields.
  const rows = (budgetedResults as Partial<FormattedResult>[]).map((r, i) => ({
    title: "",
    url: "",
    ...r,
    rank: i + 1,
  }));
  return buildPresentations(rows);
}

/** Format a normalized SearchSource[] into ranked FormattedResult[]. */
function formatSources(sources: readonly SearchSource[], maxSummary?: number): FormattedResult[] {
  return sources.map((s, i) => {
    const formatted: FormattedResult = {
      rank: i + 1,
      title: s.title,
      url: s.url,
      summary: truncate(s.summary, maxSummary),
    };
    if (s.source) formatted.source = s.source;
    if (s.date) formatted.date = s.date;
    return formatted;
  });
}

/**
 * The `--merge` split grammar: split on unescaped `|` (a literal pipe
 * is escaped as `\|`). Exported so `investigate-planner` shares the
 * exact pattern (explicit pipe tier) instead of pinning a duplicate.
 */
export const MERGE_SPLIT_PATTERN = /(?<!\\)\|/;

/**
 * Split a `--merge` query into sub-queries: split on unescaped `|` (a
 * literal pipe is escaped as `\|`), trim, and drop empty fragments. A
 * merge query with no non-empty fragments is a usage error. Shared by
 * the single-provider path and the fan-out executor — DESIGN D3's merge
 * grid is (arm × sub-query), so every arm runs every sub-query.
 * Exported so `investigate-planner` reuses the identical splitter (and
 * its fail-loud message) instead of pinning a duplicate.
 */
export function splitMergeSubQueries(query: string): string[] {
  const subQueries = query
    .split(MERGE_SPLIT_PATTERN)
    .map((q) => q.replace(/\\\|/g, "|").trim())
    .filter((q) => q.length > 0);
  if (subQueries.length === 0) {
    throw new Error("--merge requires at least one non-empty query (split with '|')");
  }
  return subQueries;
}

/** Wait for every started query while preserving Promise.all's first rejection. */
async function joinStartedQueries<T>(queries: Promise<T>[]): Promise<T[]> {
  try {
    return await Promise.all(queries);
  } catch (error) {
    await Promise.allSettled(queries);
    throw error;
  }
}

export async function search(
  query: string,
  options: SearchOptions = {},
  deps: SearchExecutionDependencies,
  context?: CommandContext,
): Promise<CommandResult> {
  // Issue #105: `maxChars` is not a search option — the dispatcher seam
  // owns `--max-chars` (SEARCH_LADDER whole-envelope budget); a smuggled
  // value must fail loud, not silently no-budget.
  rejectSmuggledMaxChars(options, "search");

  const { capability, cache, sleep, random, retryPolicy, consume, now, fusionMode } = deps;

  // Split query on `|` if --merge is set. Empty fragments are dropped.
  // A literal pipe in a single query can be escaped as `\|` (won't split).
  let subQueries: string[] = [query];
  if (options.merge) {
    subQueries = splitMergeSubQueries(query);
  }

  const isMerge = subQueries.length > 1;
  const controls = buildControls(options);
  // DESIGN D7: thread the optional consumption sink + clock through the
  // same conditional-spread shape the fan-out executor uses, so the
  // single-pin path bills exactly like a fan-out arm.
  const executionDeps = {
    cache,
    sleep,
    random,
    ...(consume !== undefined ? { consume } : {}),
    ...(now !== undefined ? { now } : {}),
  };
  // One executeSearch per sub-query. Each Adapter isolates its own
  // transport per invocation, so the command does not manage client
  // counts or close transports.
  const perQuerySources = await joinStartedQueries(
    subQueries.map((q) => {
      const request: SearchRequest = controls ? { query: q, controls } : { query: q };
      return executeSearch(
        capability,
        request,
        {
          count: options.count,
          noCache: options.noCache,
          retryPolicy,
        },
        executionDeps,
      );
    }),
  );
  const perQueryFormatted: FormattedResult[][] = perQuerySources.map((sources) =>
    formatSources(sources, options.maxSummary),
  );

  // The single-provider --merge path and the fan-out path (Ticket 3)
  // share one merge implementation. The single path passes no provider
  // and no count, so its output is byte-identical to the pre-fan-out
  // merge (no mergedFrom field, no post-merge slice). Seed-24 T3: the
  // ranking mode is named here, at the caller — the seam never defaults.
  const formattedResults: FormattedResult[] = isMerge
    ? mergeResults([{ results: perQueryFormatted }], { mode: fusionMode ?? "rrf" })
    : perQueryFormatted[0] || [];

  if (isMerge && context) {
    context.notice(
      `ℹ️  merged ${subQueries.length} queries → ${formattedResults.length} unique results`,
    );
  }

  const presentations = buildPresentations(formattedResults);

  const data =
    options.fields && options.fields.length > 0
      ? formattedResults.map((r) => filterFields(r, options.fields))
      : formattedResults;

  return { kind: "data", data, presentations, rawRows: formattedResults };
}

// ---------------------------------------------------------------------------
// Fan-out activation resolver (Ticket 3 — DESIGN D1, pure)
//
// Pure, deterministic resolution of the activation tier + ordered arm list.
// Called once at the top of `handleSearch`. Decides between the existing
// single-pin path (Tier 2) and the new multi-provider fan-out path
// (Tiers 1, 3, 4 default). Untrusted tier boundaries are pinned by
// ADR-0004: explicit raw has the highest precedence; fanout=true is the
// ambient switch; absence falls through to today's single-pinned path
// unchanged. The resolver never performs I/O, reads credentials, or
// constructs an Adapter.
// ---------------------------------------------------------------------------

/**
 * Resolved activation plan. `mode` is the dispatcher hinge; `arms` is
 * the ordered Provider list to execute (already expanded and
 * filtered — never the `"all"` sentinel; the resolver owns the
 * expansion against its injected descriptors). `suppress` is the
 * human-readable reason the resolver ignored fan-out (e.g. "explicit
 * pin: fan-out ignored"); emitted on the single-pin path so the user
 * understands why fan-out did not engage.
 */
export interface FanoutPlan {
  readonly mode: "single" | "fanout";
  readonly arms: ProviderId[];
  readonly suppress?: string;
}

/**
 * Options for {@link resolveFanoutPlan}. The resolver is pure: every
 * input is an injected value, no I/O, no environment reads. `configFanout`
 * is the lone scalar read from the user config (Ticket 4 owns the
 * registry row); `routing` is the typed routing table already in
 * `HandlerDependencies`. `descriptors` is the live provider registry —
 * the resolver uses it for `isConfigured(env)` + `capabilities()`
 * filtering (the same gate `resolveEffectiveProvider` uses) so the
 * arm list the executor sees is the same list the executor would
 * otherwise walk, giving the dispatcher a single source of truth.
 */
export interface ResolveFanoutPlanOptions {
  /** Raw `--provider` value (or undefined). A present empty value is invalid. */
  readonly explicitProviderRaw: string | undefined;
  /** The resolved env the handler runs under (env + file-configured keys). */
  readonly env: NodeJS.ProcessEnv;
  /** Whether `fanout` is enabled in the active config. */
  readonly configFanout: boolean;
  /** Resolved per-capability routing table (routing-table plan). */
  readonly routing?: Readonly<Record<string, readonly ProviderId[]>>;
  /** Live provider registry; the resolver filters by capability "search". */
  readonly descriptors: readonly ProviderDescriptor[];
}

/**
 * Configured ∩ advertising descriptors for `search`, in the registry
 * order the descriptors were injected (production passes the stable
 * `PROVIDER_IDS` order). Shared by the `"all"` expansion and the
 * tier-3 default fan-out arms.
 */
function eligibleSearchArms(
  descriptors: readonly ProviderDescriptor[],
  env: NodeJS.ProcessEnv,
): ProviderId[] {
  const arms: ProviderId[] = [];
  for (const descriptor of descriptors) {
    if (!descriptor.isConfigured(env, "search")) continue;
    if (!descriptor.capabilities().has("search")) continue;
    arms.push(descriptor.id);
  }
  return arms;
}

/**
 * Resolve the activation plan (D1). Tiers in precedence order:
 *
 *   1. **Explicit raw** (D1.1): a comma list or `"all"` → fanout
 *      (`"all"` expands to configured ∩ advertising in registry
 *      order); a single id → single (with suppress when
 *      `configFanout=true`).
 *   2. **SCOUTLINE_PROVIDER env** (D1.2): a pin → single (suppress
 *      when `configFanout=true`).
 *   3. **`configFanout=true` with no pin** (D1.3): fanout; arms =
 *      `routing.search` filtered/deduped (if set), else configured ∩
 *      advertising in registry order.
 *   4. **Default** (D1.4): single; arm = first configured ∩
 *      advertising in registry order (informational — the dispatcher
 *      still consults `resolveEffectiveProvider` for quota ranking).
 *
 * The resolver exposes its decision only through the returned
 * `FanoutPlan`; the dispatcher hinges on `mode`. The truth table is
 * pinned by Ticket 3 tests.
 */
export function resolveFanoutPlan(options: ResolveFanoutPlanOptions): FanoutPlan {
  const { explicitProviderRaw, env, configFanout, routing, descriptors } = options;

  // Tier 1: explicit raw. parseProviderIds does the heavy lifting:
  // comma-list → IDs, "all" → sentinel, single id → one-element
  // array, garbage → null. We then translate each result into the
  // dispatcher-facing mode. Present empty or unknown values must fail
  // before a lower-priority tier can activate billable fan-out.
  if (explicitProviderRaw !== undefined) {
    const parsed = parseProviderIds(explicitProviderRaw);
    if (parsed === "all") {
      // `"all"` expands NOW so the executor never sees the sentinel.
      return { mode: "fanout", arms: eligibleSearchArms(descriptors, env) };
    }
    if (Array.isArray(parsed)) {
      if (parsed.length > 1) {
        return { mode: "fanout", arms: parsed };
      }
      // Single id → single mode. Suppress notice when fanout=true so the
      // user knows the explicit pin precedence overrode the switch.
      const arm = parsed[0] as ProviderId;
      if (configFanout) {
        return { mode: "single", arms: [arm], suppress: `explicit pin: fan-out ignored` };
      }
      return { mode: "single", arms: [arm] };
    }
    // parsed === null: an explicit value that names no valid
    // id, comma list, or the "all" sentinel. Surface the typed
    // VALIDATION_ERROR HERE (parseProviderId owns the CLI's
    // provider-error wording and throws for every input this parse
    // rejects) — falling through would let tier 3 (fanout=true)
    // silently convert the typo'd pin into a fan-out activation and
    // the error would never surface (review fix, PR #36).
    parseProviderId(explicitProviderRaw);
    // Unreachable: parseProviderId throws for every null-parse input.
    // The return keeps the branch total should the parsers diverge.
    return { mode: "single", arms: [] };
  }

  // Tier 2: SCOUTLINE_PROVIDER env pin → single.
  const envProvider = env.SCOUTLINE_PROVIDER;
  if (envProvider !== undefined) {
    const arm = parseProviderId(envProvider);
    if (configFanout) {
      return { mode: "single", arms: [arm], suppress: `SCOUTLINE_PROVIDER pin: fan-out ignored` };
    }
    return { mode: "single", arms: [arm] };
  }

  // Tier 3: fanout=true with no pin → fanout; arms = routing.search
  // (filtered/deduped) when set, else configured ∩ advertising in
  // registry order.
  if (configFanout) {
    const routed = routing?.["search"];
    if (routed !== undefined && routed.length > 0) {
      // Filter against configured∩advertising while preserving the
      // routed order; dedupe by first encounter (the routing list is
      // a user-supplied preference, so first-write wins on the user's
      // intent).
      const eligible = new Set(eligibleSearchArms(descriptors, env));
      const arms: ProviderId[] = [];
      const seen = new Set<string>();
      for (const id of routed) {
        if (seen.has(id)) continue;
        seen.add(id);
        if (!eligible.has(id)) continue;
        arms.push(id);
      }
      return { mode: "fanout", arms };
    }
    return { mode: "fanout", arms: eligibleSearchArms(descriptors, env) };
  }

  // Tier 4: default single path. The dispatcher still consults
  // `resolveEffectiveProvider` for quota-ranked first-pick; the arm
  // reported here is the informational first-eligible in registry
  // order.
  const firstEligible = eligibleSearchArms(descriptors, env);
  return { mode: "single", arms: firstEligible.slice(0, 1) };
}

// ---------------------------------------------------------------------------
// Fan-out executor (Ticket 3 — DESIGN D2, D5, D6)
//
// Parallel per-arm execution with one client per arm. Arms are pinned
// (no `executeWithFallback` per arm, ADR-0004 §1) and the per-arm
// pipeline is the same `executeSearch` we use for the single path,
// so each arm reads/writes its own provider-partitioned cache key
// (`v2.search.<provider>…`). Settled wrapper per arm: an `UnsupportedOptionError`
// is an arm drop (never a whole-invocation failure); any other error
// counts as a failure. ≥1 arm ok → merged output, exit 0; all arms
// failed → throw the last arm's typed error through the standard
// boundary (exit per its code); zero arms → `VALIDATION_ERROR`.
// ---------------------------------------------------------------------------

/**
 * Options for {@link executeFanoutPlan}. The executor owns the
 * per-arm Lifecycle (descriptor.create → adapter → executeSearch →
 * close) and the merged error envelope. `query` is the resolved raw
 * query; when `searchOptions.merge` is set the executor splits it on
 * unescaped `|` and runs EVERY sub-query on EVERY arm — DESIGN D3's
 * (arm × sub-query) merge grid.
 *
 * `dependencies` is a subset of {@link SearchExecutionDependencies}:
 * the per-arm capability is constructed internally by the executor
 * (one per arm), so the caller does not supply a single shared
 * capability. Only the shared cache/policy seams cross arms.
 */
export interface FanoutExecutionDependencies {
  readonly cache: ResponseCache;
  readonly sleep: (ms: number) => Promise<void>;
  readonly random: () => number;
  readonly retryPolicy?: RetryPolicy;
  /**
   * Optional consumption sink (PB-T2 parity with the other billable
   * seams). When present, every arm's `executeSearch` emits one
   * consumption event per billable invoke attempt through it — fan-out
   * arms must not silently skip local quota accounting (review fix,
   * PR #36).
   */
  readonly consume?: ConsumptionSink;
  /** Timestamp source for consumption events; defaults to `Date.now`. */
  readonly now?: () => number;
}

export interface FanoutExecutionOptions {
  readonly descriptors: readonly ProviderDescriptor[];
  readonly env: NodeJS.ProcessEnv;
  readonly query: string;
  readonly searchOptions: SearchOptions;
  /**
   * Fusion ranking mode for the (arm × sub-query) merge (seed-24 T3),
   * threaded from the handler's `deps.fusionMode`. Required: the fan-out
   * merge always names its ranking algorithm explicitly — there is no
   * defaulting inside the executor.
   */
  readonly fusionMode: FusionMode;
  readonly dependencies: FanoutExecutionDependencies;
  readonly secrets?: string[];
  /**
   * #354: opt-in observer for the settled per-arm outcomes. Called ONCE
   * after the arms settle (and only when at least one succeeded), with one
   * {@link FanoutArmOutcome} per planned arm in plan order — the same
   * partition the notices and the merge are built from. Omitted (the
   * `search` command) → the executor does nothing extra.
   */
  readonly onArmOutcomes?: (outcomes: readonly FanoutArmOutcome[]) => void;
}

interface FanoutArmSuccess {
  readonly arm: ProviderId;
  /** One FormattedResult[] per sub-query (DESIGN D3's grid column). */
  readonly results: FormattedResult[][];
}

/**
 * One PLANNED arm's settled outcome (#354), reported to an opt-in observer
 * in plan order. `ok` counts the rows the arm returned BEFORE fusion (0 =
 * it settled empty); `dropped` carries whatever the arm threw for the
 * observer to classify — the executor itself never puts it in a result.
 */
export type FanoutArmOutcome =
  | { readonly arm: ProviderId; readonly status: "ok"; readonly results: number }
  | { readonly arm: ProviderId; readonly status: "dropped"; readonly error: unknown };

/**
 * Run a single arm: create the adapter, run one executeSearch PER
 * SUB-QUERY, and format the normalized sources into one
 * FormattedResult[] per sub-query. The arm owns its transport per
 * call (the one-client-per-query pattern unconditionally — each
 * executeSearch isolates its client exactly like the single-provider
 * `--merge` sub-queries in `search`).
 */
async function runFanoutArm(
  armId: ProviderId,
  subQueries: readonly string[],
  options: FanoutExecutionOptions,
): Promise<FormattedResult[][]> {
  const descriptor = options.descriptors.find((d) => d.id === armId);
  if (!descriptor) {
    // Should never happen — the resolver already filtered — but a
    // surface error here is safer than a bare undefined deref.
    throw new ValidationError(
      `Unknown provider "${armId}" in fan-out plan.`,
      "Re-run with a configured provider.",
    );
  }
  const adapter = descriptor.create({ env: options.env });
  const capability = adapter.search as SearchCapability | undefined;
  if (!capability) {
    throw new UnsupportedCapabilityError(armId, "search");
  }
  const controls = buildControls(options.searchOptions);
  // One executeSearch per (arm × sub-query): sub-queries run in
  // parallel inside the arm (same scheduling as the single-provider
  // `--merge` path) and each call owns its transport. The consumption
  // sink + clock are threaded so every billable call records.
  const perSubQuerySources = await joinStartedQueries(
    subQueries.map((q) => {
      const request: SearchRequest = controls ? { query: q, controls } : { query: q };
      return executeSearch(
        capability,
        request,
        {
          count: options.searchOptions.count,
          noCache: options.searchOptions.noCache,
          retryPolicy: options.dependencies.retryPolicy,
        },
        {
          cache: options.dependencies.cache,
          sleep: options.dependencies.sleep,
          random: options.dependencies.random,
          ...(options.dependencies.consume !== undefined
            ? { consume: options.dependencies.consume }
            : {}),
          ...(options.dependencies.now !== undefined ? { now: options.dependencies.now } : {}),
        },
      );
    }),
  );
  return perSubQuerySources.map((sources) =>
    formatSources(sources, options.searchOptions.maxSummary),
  );
}

/**
 * Build a single arm's notice line (D5). Every failed arm is a "drop"
 * in the D6 sense ("drops as notices + data"): an
 * `UnsupportedOptionError` names the rejected control; any other
 * error names its code and a redacted message. The message is
 * redacted via `redactCredentialString` so a transport error that
 * echoes a credential never reaches stderr verbatim.
 */
function armNotice(armId: ProviderId, error: unknown, secrets: readonly string[]): string {
  if (error instanceof UnsupportedOptionError) {
    return `arm ${armId} dropped: UNSUPPORTED_OPTION (${error.option})`;
  }
  const code = (error as { code?: string })?.code ?? "UNKNOWN_ERROR";
  const rawMessage = (error as { message?: string })?.message ?? String(error);
  const safeMessage = redactCredentialString(rawMessage, [...secrets]);
  return `arm ${armId} dropped: ${code}: ${safeMessage}`;
}

/**
 * Execute the fan-out plan: parallel per-arm search, settled wrapper,
 * per-arm notices, D5/D6 exit policy, combined summary notice. The
 * single-pin path is NOT routed through this executor (Tier 2 / Tier 4
 * stay verbatim through `executeWithFallback`); the executor asserts
 * `mode === "fanout"` on entry so a misuse throws loudly.
 */
export async function executeFanoutPlan(
  plan: FanoutPlan,
  options: FanoutExecutionOptions,
  context?: CommandContext,
): Promise<CommandResult> {
  if (plan.mode !== "fanout") {
    throw new ValidationError(
      "executeFanoutPlan only accepts mode='fanout'.",
      "Use the single-pin path for single mode.",
    );
  }
  const arms = plan.arms;
  if (arms.length === 0) {
    // D6: zero arms resolved → VALIDATION_ERROR naming the configured
    // set and the registry so the operator sees both halves of the
    // mismatch (what could serve vs. what exists).
    const configuredSet =
      options.descriptors
        .filter((d) => d.isConfigured(options.env, "search") && d.capabilities().has("search"))
        .map((d) => d.id)
        .join(", ") || "(none)";
    const registrySet = options.descriptors.map((d) => d.id).join(", ") || "(none)";
    throw new ValidationError(
      `Fan-out produced no arms; configured search providers: ${configuredSet} (registry: ${registrySet}).`,
      "Configure at least one provider's API key, or unset 'fanout' / routing.search.",
    );
  }

  // Sub-query split (DESIGN D3: the merge grid is arms × sub-queries).
  // `--merge` composes with fan-out — every arm runs every sub-query
  // (review fix, PR #36); without it the raw query is one sub-query.
  const subQueries = options.searchOptions.merge
    ? splitMergeSubQueries(options.query)
    : [options.query];

  // Run every arm in parallel. Promise.allSettled ensures one arm's
  // failure does not abort the rest; the per-arm pipeline is isolated
  // (one client per arm, no fallback chain).
  const settled = await Promise.allSettled(
    arms.map((armId) =>
      runFanoutArm(armId, subQueries, options).then((results): FanoutArmSuccess => ({
        arm: armId,
        results,
      })),
    ),
  );

  const successes: FanoutArmSuccess[] = [];
  const failures: { arm: ProviderId; error: unknown }[] = [];
  for (let i = 0; i < settled.length; i++) {
    const entry = settled[i];
    const armId = arms[i]!;
    if (entry !== undefined && entry.status === "fulfilled") {
      successes.push(entry.value);
    } else if (entry !== undefined) {
      failures.push({ arm: armId, error: entry.reason });
    }
  }

  // Per-arm notices (D5). Every non-success arm surfaces here as a
  // drop; UnsupportedOptionError carries the rejected control name.
  if (context) {
    for (const { arm, error } of failures) {
      context.notice(armNotice(arm, error, options.secrets ?? []));
    }
  }

  // D6: all-fail → throw the last arm's typed error through the boundary.
  if (successes.length === 0) {
    const last = failures[failures.length - 1];
    if (last) throw last.error;
    throw new Error(
      "Fan-out produced no successes and no failures; plan was empty after filtering.",
    );
  }

  // #354: the settled partition IS the arm assessment. An opt-in observer
  // gets it ONCE — one row per PLANNED arm, in plan order — the same truth
  // the notices above and the grid below were built from.
  if (options.onArmOutcomes !== undefined) {
    options.onArmOutcomes(
      settled.map((entry, index): FanoutArmOutcome =>
        entry.status === "fulfilled"
          ? {
              arm: arms[index]!,
              status: "ok",
              results: entry.value.results.reduce((total, list) => total + list.length, 0),
            }
          : { arm: arms[index]!, status: "dropped", error: entry.reason },
      ),
    );
  }

  // Build the (arm × sub-query) grid for mergeResults. Each success
  // carries one FormattedResult[] per sub-query; occurrence counting
  // and mergedFrom accumulation span the whole grid (D3).
  const grid: MergeGridArm[] = successes.map((s) => ({
    provider: s.arm,
    results: s.results,
  }));
  // Issue #243: merge WITHOUT the count slice, then slice locally, so the
  // summary notice can report the merge's PRE-slice unique count — the old
  // call passed count into mergeResults and the notice printed the
  // post-slice length as "unique".
  const fullMerged: FormattedResult[] = mergeResults(grid, {
    mode: options.fusionMode,
    emitMergedFrom: true,
  });
  const count = options.searchOptions.count;
  // Same slice semantics as mergeResults' internal cap (rank-mapped rows
  // 1..N; taking the first N is byte-identical to slicing pre-rank-map).
  const merged: FormattedResult[] =
    count === undefined ? fullMerged : fullMerged.slice(0, Math.max(0, count));

  // Summary notice (D5). K = total raw results across the whole
  // arms × sub-queries grid (the post-truncate counts the executor
  // collected); M = the merge's PRE-slice unique count; shown = rows
  // remaining after the --count cap. An arm with 0 results
  // contributes 0 to K — the notice still names the arm so the
  // operator sees the full set.
  const totalRaw = successes.reduce(
    (sum, s) => sum + s.results.reduce((n, list) => n + list.length, 0),
    0,
  );
  if (context) {
    const armList = arms.join(", ");
    context.notice(
      count === undefined
        ? `fanned out to ${arms.length} providers (${armList}) → ${fullMerged.length} unique of ${totalRaw} results`
        : `fanned out to ${arms.length} providers (${armList}) → ${merged.length} shown of ${fullMerged.length} unique of ${totalRaw} results`,
    );
  }

  const presentations = buildPresentations(merged);
  const data =
    options.searchOptions.fields && options.searchOptions.fields.length > 0
      ? merged.map((r) => filterFields(r, options.searchOptions.fields))
      : merged;
  return { kind: "data", data, presentations, rawRows: merged };
}

// Help text
export const SEARCH_HELP = `
Search Command - Real-time web search (all ${SHARED_PROVIDER_IDS.length} Providers)

Usage: scoutline search <query> [options]

Provider selection (precedence: explicit flag, then SCOUTLINE_PROVIDER, then zai):
  --provider <${SHARED_PROVIDER_FLAG_IDS}>   Select the search provider (default: zai)  SCOUTLINE_PROVIDER=<id>                 Fallback when --provider is not passed

Multi-provider fan-out — activation tiers (highest precedence first):
  1. --provider <tavily,exa,...> or --provider all
        Fan-out on the listed providers; \`all\` expands to every
        configured provider that advertises search, registry order.
  2. A single --provider id, or SCOUTLINE_PROVIDER set
        Single provider only — an explicit pin; fan-out is ignored.
  3. \`scoutline config set fanout true\` (with no pin)
        Fan-out on routing.search when set, else every configured
        search provider, registry order.
  4. No pin and fanout off (the default)
        Single provider via the standard selection order.

  Cost (when fan-out is active):
  every search will bill ALL configured search providers — N arms = N billable calls.
  Disable with \`scoutline config set fanout false\`.

  Merging: arms run in parallel (one client each, pinned — no per-arm
  fallback) and are deduped by canonical URL identity: scheme and host
  lowercased; :80/:443 ports, fragments, and trailing slashes stripped;
  utm_* and fbclid parameters removed (names are matched after
  percent-decoding, so ?%66bclid=x collapses with ?fbclid=x; the raw
  path — including dot segments — and userinfo are preserved verbatim).
  The canonical form is a dedupe identity ONLY — the emitted url,
  title, and summary are the first arm's originals. The first arm wins
  metadata collisions; \`occurrences\` counts across all arms; the
  merged list is sliced to --count after merging; \`--merge\` composes
  with fan-out: every arm runs every sub-query and occurrences span
  the arms × sub-queries grid. A failed arm is dropped with a stderr
  notice; if every arm fails, the last arm's error surfaces.

  Ranking (fusion): merged lists — from fan-out and from --merge —
  rank by reciprocal rank fusion over every arm × sub-query occurrence
  (config key \`fusion\`, rrf | occurrence; default rrf). Set
  \`scoutline config set fusion occurrence\` (or SCOUTLINE_FUSION=occurrence)
  to restore the legacy occurrence-count ordering byte-for-byte. There
  is no --fusion flag; the fixed env door is SCOUTLINE_FUSION.

Note: support for the optional controls below varies by provider AND by
control — a control accepted by one provider may be rejected
(UNSUPPORTED_OPTION) by another before invocation. Run
\`scoutline doctor\` for the live per-provider support matrix rather than
relying on a fixed list here.

Options:
  --topic <t>         Search topic hint (all providers): general, news, finance
                      (default: general). Z.AI/MiniMax append a keyword to the
                      query; Tavily passes it natively; Exa maps it to a
                      category; Brave uses a news endpoint for \`news\`.
  --type <video>      Content-type axis; supported by Brave (\`video\`).
                      Mutually exclusive with --topic.
  --domain <d>        Limit to specific domain (provider support varies; e.g., github.com)
  --recency <r>       Filter by time (provider support varies): oneDay, oneWeek, oneMonth, oneYear, noLimit
  --content-size <s>  Depth/size. medium = default. high maps per provider:
                      Z.AI content_size; Tavily search_depth=advanced; Exa accepted;
                      Brave → LLM Context (extracted passages); MiniMax rejected
                      (UNSUPPORTED_OPTION).
  --location <l>      Location hint (provider support varies): cn, us
  --count <n>         Limit number of results (applied after normalization)
                      DeepSeek also forwards count, capped at 50 (wire default 10).
  --max-summary <n>   Truncate each result summary to <n> chars (JSON modes only)
  --max-chars <n>     Fit the whole printed output in ~<n> chars (summaries trim, then
                      source/date drop, then lowest-ranked results drop; urls and titles
                      are never cut; the full result is saved to the artifacts store —
                      recover with "scoutline history show")
  --fields <a,b,c>    Field allowlist for JSON output (e.g. title,url)
  --merge             Treat the query as multiple sub-queries split on '|'.
                      Runs them in parallel, dedupes by URL, ranks by how many
                      sub-queries surfaced each result. Escapes: '\\|' for literal pipe.
  --context <path>    Read a local notes file (max 256 KiB) and derive up
                      to 8 sub-queries from its headings and questions.
                      Your query always runs first; the derived
                      sub-queries are joined with it through the --merge
                      pipeline (deduped, occurrence-ranked).
                      What leaves your machine: the derived sub-query
                      strings become the search queries — the file
                      itself is never sent.
                      Mutually exclusive with \`--merge\` and
                      \`--context-stdin\`.
  --context-stdin     Same as \`--context\`, reading the notes from
                      standard input (no value; pipe the file in).
  --no-journal        Skip the research journal entry for this one call
                      (journaling is on by default; see
                      \`scoutline history --help\`).

  Under fan-out every arm runs every sub-query — one stderr notice
  states the math: N sub-queries × M arms = N×M billable searches. In
  JSON data modes \`--context\` wraps the payload as
  { "context": { counts, sha256 }, "results": [...] } — counts and a
  SHA-256 of the source only, never file content; text modes render the
  results unchanged.

Output formats (--output-format / -O):
  data       JSON array (default, token-efficient)
  json       Envelope-wrapped JSON {success, data, timestamp}
  pretty     Pretty-printed json
  compact    "title — url" per line (no summaries)
  markdown   Numbered markdown list with summaries
  refs       "[N] title — url" per line (citation style)

Examples:
  # DeepSeek: final query including domain/topic/date operators must fit
  # 128 Unicode characters; location, content-size, and video are unsupported.
  scoutline search "TypeScript release notes" --provider deepseek --count 5
  scoutline search "React 19 new features"
  scoutline search "Node.js security" --domain nodejs.org
  scoutline --provider minimax search "AI news"
  SCOUTLINE_PROVIDER=minimax scoutline search "AI news"
  scoutline --provider tavily search "AI funding rounds" --topic news
  scoutline search "x" -O compact                    # ultra-compact
  scoutline search "x" -O markdown --max-summary 80  # chat-ready
  scoutline search "x" --fields title,url            # field-filtered JSON
  scoutline search --merge "rust async|rust tokio|rust runtime"  # multi-query merge
  scoutline search "rust async" --context notes.md              # local-context sub-queries

Default JSON shape:
  [
    {
      "rank": 1,
      "title": "Page title",
      "url": "https://...",
      "summary": "Page summary",
      "source": "example.com",
      "date": "2024-01-15",
      "occurrences": 2   // only present with --merge when >1
      "mergedFrom": ["tavily", "exa"]   // fan-out only: arms that surfaced this result
      "fusionScore": "0.049"   // rrf mode only: rank-fusion score, fixed 3 decimals
      "clusterUrls": ["https://...", ...]   // near-dup cluster members; the representative's own url is excluded
    }
  ]
`.trim();
