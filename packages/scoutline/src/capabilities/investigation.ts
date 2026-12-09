/**
 * EvidencePack schema + total decoder (T1, docs/plans/investigate-pipeline
 * PRD AC-6; ADR-0013 §7).
 *
 * The EvidencePack is the self-contained deliverable of an Investigation
 * (CONTEXT.md glossary): question, sub-queries, sources with per-source
 * content hashes and extracted passages, and a coverage block. The pack is
 * data, not prose — agent-synthesis is the contract; `--synthesize` (T7)
 * attaches a `brief` additively and is not part of this schema.
 *
 * This module declares the pack type, its total decoder, and the
 * contentSha256 shape predicate. It imports NOTHING from other src modules
 * (self-contained by ticket contract; hashing itself lands in T5 — this
 * module only validates hash *shape*).
 *
 * Decoder discipline mirrors capabilities/reader.ts exactly:
 *   - accepts `unknown`, returns the pack or `null`, never throws,
 *     never trusts a generic cast;
 *   - reject primitives and arrays at the top level;
 *   - `schemaVersion` MUST be the literal number 1 (rejects "1", 1.5,
 *     bigints, any future version);
 *   - `title: null` is a valid decoded value (reader parity);
 *   - optional fields preserved verbatim when present.
 */

// ---------------------------------------------------------------------------
// Pack schema (PRD AC-6)
// ---------------------------------------------------------------------------

/** `[start, end)` character offsets into the source `content` string. */
export type CharRange = readonly [number, number];

/**
 * One extracted passage. `quote` is pinned to the content by `charRange`:
 * `content.slice(...charRange) === quote` for every passage (D4). The pin
 * is enforced where content is available (assembly in T5, extraction in
 * T3); the decoder enforces the shape so a decoded pack is at least
 * structurally sound.
 */
export interface EvidencePassage {
  readonly quote: string;
  readonly charRange: CharRange;
}

/** One read source: reader-envelope fields + passages. */
export interface EvidenceSource {
  readonly url: string;
  /** The URL the Reader actually fetched (provider rewrite possible). */
  readonly finalUrl: string;
  /** Page title if the provider returned one; `null` if absent (reader parity). */
  readonly title: string | null;
  /** ISO-8601 UTC Z timestamp captured when the read resolved (D5). */
  readonly fetchedAt: string;
  /** Provider id that surfaced the source (search-arm winner). */
  readonly provider: string;
  /** Mirrors the read `format`; `"markdown"` or `"text"`. */
  readonly contentFormat: "markdown" | "text";
  /** Lowercase hex SHA-256 of the UTF-8 normalized content string (D5). */
  readonly contentSha256: string;
  readonly passages: readonly EvidencePassage[];
}

/**
 * Closed classification of a dropped search arm (#354): the public error
 * codes a search arm's pipeline can fail with. This list is the ONLY source
 * of an arm `reason` — the producer and the decoder both check membership
 * at RUNTIME (the legacy `ZaiError` stores any string as its `code`), so no
 * other string can become one.
 */
const ARM_DROP_REASONS = [
  "AUTH_ERROR",
  "QUOTA_ERROR",
  "TIMEOUT_ERROR",
  "NETWORK_ERROR",
  "VALIDATION_ERROR",
  "UNSUPPORTED_OPTION",
  "UNSUPPORTED_CAPABILITY",
  "API_ERROR",
  "FILE_ERROR",
  "CONFIGURATION_ERROR",
  "UNKNOWN_ERROR",
] as const;

/** A member of the closed dropped-arm classification. */
export type ArmDropReason = (typeof ARM_DROP_REASONS)[number];

/**
 * One search arm's outcome (#354). An `ok` arm counts the rows it returned
 * BEFORE fusion, across its sub-queries — 0 means it succeeded and found
 * nothing, which is NOT a drop. A `dropped` arm failed and contributed no
 * rows; its `reason` is a closed classification, never error prose (house
 * rule, D5).
 */
export type EvidenceArm =
  | { readonly provider: string; readonly status: "ok"; readonly results: number }
  | { readonly provider: string; readonly status: "dropped"; readonly reason: ArmDropReason };

/** Coverage block: how much of the planned grid actually produced evidence. */
export interface EvidenceCoverage {
  /** Number of planned sub-queries. */
  readonly subQueries: number;
  /** Number of search arms actually used. */
  readonly armsUsed: number;
  /** Number of post-cluster candidate sources surfaced. */
  readonly sourcesConsidered: number;
  /** Number of sources whose read resolved successfully. */
  readonly sourcesRead: number;
  /** Count of search arms + reads served warm from cache (D5). */
  readonly cacheHits: number;
  /**
   * Sources surfaced but not read, each with a reason code only —
   * redacted, no error prose crossing the interface (house rule, D5).
   */
  readonly unread: readonly { readonly url: string; readonly reason: string }[];
  /**
   * Per-arm search outcomes (#354): one row per PLANNED arm, in plan
   * order. ABSENT whenever the plan has a single arm — a single pin, or a
   * fan-out that resolved to one arm; those packs are byte-identical to
   * before. Present only when a fan-out with more than one arm assembled
   * the pack. `armsUsed` stays the PLANNED count — a dropped arm is
   * disclosed here, never by shrinking it.
   */
  readonly arms?: readonly EvidenceArm[];
}

/** The self-contained Investigation deliverable (PRD AC-6). */
export interface EvidencePack {
  readonly schemaVersion: 1;
  readonly question: string;
  readonly subQueries: readonly string[];
  readonly sources: readonly EvidenceSource[];
  readonly coverage: EvidenceCoverage;
  /**
   * investigate-verify lane T2 (PRD AC-6): the additive claim-
   * corroboration block. ABSENT on question-mode packs (byte-identity
   * pin); present only when `investigate --verify` assembled the pack.
   */
  readonly verify?: VerifyBlock;
}

// ---------------------------------------------------------------------------
// Verify block (investigate-verify lane, DESIGN D4; PRD AC-5/AC-6)
// ---------------------------------------------------------------------------

/** The deterministic verdict vocabulary (cue heuristic, PRD AC-5). */
export type ClaimVerdict = "corroborated" | "contradicted" | "unresolved";

/**
 * How strongly a passage matches its claim (#566). An `anchored` passage
 * carries the claim's anchor terms, every numeric literal of the claim
 * as a whole literal, and most of its other terms — only anchored
 * passages decide a verdict. A `hint` is any lesser term overlap: a
 * citable lead, never a verdict.
 */
export type EvidenceMatch = "anchored" | "hint";

/** One evidence pointer into the pack's own `sources` array. */
export interface ClaimEvidencePointer {
  readonly sourceIndex: number;
  readonly passageIndex: number;
  /** Absent on packs saved before #566; the decoder never invents one. */
  readonly match?: EvidenceMatch;
}

/**
 * One claim row: the claim text, its verdict, the count of cue-bearing
 * ANCHORED matching passages (agent re-judgment input — the cue heuristic
 * is DISCLOSED hint-grade), and first-encounter evidence pointers.
 */
export interface ClaimRow {
  readonly text: string;
  readonly verdict: ClaimVerdict;
  readonly negationCues: number;
  readonly evidence: readonly ClaimEvidencePointer[];
}

/** The additive verify block: the statement plus one row per claim. */
export interface VerifyBlock {
  readonly statement: string;
  readonly claims: readonly ClaimRow[];
}

// ---------------------------------------------------------------------------
// Field predicates
// ---------------------------------------------------------------------------

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * `contentSha256` validity: a 64-character lowercase hex string —
 * the exact shape of `createHash("sha256")…digest("hex")` output.
 * Ruling (ticket T1): hex-shape is enforced at decode, so an
 * uppercased, truncated, or non-hex string fails closed. Full
 * recompute-vs-content binding belongs to assembly (T5), which is the
 * only place the paired content string exists.
 */
export function isValidContentSha256(value: unknown): value is string {
  if (typeof value !== "string" || value.length !== 64) return false;
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    const isDigit = code >= 48 && code <= 57;
    const isLowerHex = (code >= 97 && code <= 102) || isDigit;
    if (!isLowerHex) return false;
  }
  return true;
}

/** {@link ArmDropReason} shape predicate — the decoder and the assembly seam share it. */
export function isArmDropReason(value: unknown): value is ArmDropReason {
  return (ARM_DROP_REASONS as readonly string[]).includes(value as string);
}

// ---------------------------------------------------------------------------
// Total decoder
// ---------------------------------------------------------------------------

function decodeCharRange(value: unknown): value is CharRange {
  // PR #264 F2: the documented `[start, end)` invariant, enforced at
  // decode — safe integers, non-negative start, strictly increasing
  // (an empty range cannot quote a non-empty passage).
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    Number.isSafeInteger(value[0]) &&
    Number.isSafeInteger(value[1]) &&
    (value[0] as number) >= 0 &&
    (value[1] as number) > (value[0] as number)
  );
}

function decodePassage(value: unknown): EvidencePassage | null {
  if (!isPlainObject(value)) return null;
  if (!isNonEmptyString(value.quote)) return null;
  if (!decodeCharRange(value.charRange)) return null;
  return { quote: value.quote, charRange: [value.charRange[0], value.charRange[1]] };
}

function decodeSource(value: unknown): EvidenceSource | null {
  if (!isPlainObject(value)) return null;
  if (!isNonEmptyString(value.url)) return null;
  if (!isNonEmptyString(value.finalUrl)) return null;
  const title = value.title;
  if (title !== null && typeof title !== "string") return null;
  if (!isNonEmptyString(value.fetchedAt)) return null;
  if (!isNonEmptyString(value.provider)) return null;
  if (value.contentFormat !== "markdown" && value.contentFormat !== "text") return null;
  if (!isValidContentSha256(value.contentSha256)) return null;
  if (!Array.isArray(value.passages)) return null;

  const passages: EvidencePassage[] = [];
  for (const raw of value.passages) {
    const passage = decodePassage(raw);
    if (passage === null) return null;
    passages.push(passage);
  }
  return {
    url: value.url,
    finalUrl: value.finalUrl,
    title: title as string | null,
    fetchedAt: value.fetchedAt,
    provider: value.provider,
    contentFormat: value.contentFormat,
    contentSha256: value.contentSha256,
    passages,
  };
}

/**
 * Decode one arm row (#354). Rows are discriminated by `status`: an `ok`
 * row counts its rows, a `dropped` row carries a closed classification.
 * Anything else — an open-ended reason, prose, a swapped field — is
 * malformed, so the pack fails closed.
 */
function decodeArm(value: unknown): EvidenceArm | null {
  if (!isPlainObject(value)) return null;
  if (!isNonEmptyString(value.provider)) return null;
  if (value.status === "ok") {
    // A row count is a finite, safe, non-negative integer.
    return isSafeIndex(value.results)
      ? { provider: value.provider, status: "ok", results: value.results }
      : null;
  }
  if (value.status === "dropped") {
    return isArmDropReason(value.reason)
      ? { provider: value.provider, status: "dropped", reason: value.reason }
      : null;
  }
  return null;
}

function decodeCoverage(value: unknown): EvidenceCoverage | null {
  if (!isPlainObject(value)) return null;
  if (!isFiniteNumber(value.subQueries)) return null;
  if (!isFiniteNumber(value.armsUsed)) return null;
  if (!isFiniteNumber(value.sourcesConsidered)) return null;
  if (!isFiniteNumber(value.sourcesRead)) return null;
  if (!isFiniteNumber(value.cacheHits)) return null;
  if (!Array.isArray(value.unread)) return null;
  const unread: { url: string; reason: string }[] = [];
  for (const raw of value.unread) {
    if (!isPlainObject(raw)) return null;
    if (!isNonEmptyString(raw.url)) return null;
    if (!isNonEmptyString(raw.reason)) return null;
    unread.push({ url: raw.url, reason: raw.reason });
  }
  // #354: additive-optional `arms` — absent keeps the canonical subset
  // (single-arm byte identity); present is validated row by row and fails
  // closed on any malformed row.
  const arms: EvidenceArm[] = [];
  if (value.arms !== undefined) {
    if (!Array.isArray(value.arms)) return null;
    for (const raw of value.arms) {
      const arm = decodeArm(raw);
      if (arm === null) return null;
      arms.push(arm);
    }
    // One row per planned arm — a short or long list contradicts armsUsed.
    if (arms.length !== value.armsUsed) return null;
  }
  return {
    subQueries: value.subQueries,
    armsUsed: value.armsUsed as number,
    sourcesConsidered: value.sourcesConsidered,
    sourcesRead: value.sourcesRead,
    cacheHits: value.cacheHits as number,
    unread,
    ...(value.arms !== undefined ? { arms } : {}),
  };
}

/**
 * Decode an `unknown` value into a canonical `EvidencePack`. Returns the
 * typed pack on success, `null` for any malformed value. NEVER throws,
 * NEVER trusts a generic cast.
 *
 * `title: null` is valid (reader parity). `sources` and `passages` may be
 * empty arrays (a pack whose every read failed is still a valid, sad pack).
 * `brief` (T7) is additive: unknown keys are NOT rejected — a decoded pack
 * carries exactly the AC-6 keys, and an input carrying extra keys decodes
 * to the canonical subset.
 */
export function decodeInvestigationPack(value: unknown): EvidencePack | null {
  // PR #264 F1: total containment for the never-throws contract — a
  // throwing getter or Proxy trap on untrusted input must surface as
  // a fail-closed null, never as an exception out of the decoder.
  try {
    return decodeInvestigationPackInner(value);
  } catch {
    return null;
  }
}

function decodeInvestigationPackInner(value: unknown): EvidencePack | null {
  if (!isPlainObject(value)) return null;
  if (value.schemaVersion !== 1) return null;
  if (!isNonEmptyString(value.question)) return null;
  if (!Array.isArray(value.subQueries)) return null;
  for (const q of value.subQueries) {
    if (!isNonEmptyString(q)) return null;
  }
  if (!Array.isArray(value.sources)) return null;
  const sources: EvidenceSource[] = [];
  for (const raw of value.sources) {
    const source = decodeSource(raw);
    if (source === null) return null;
    sources.push(source);
  }
  const coverage = decodeCoverage(value.coverage);
  if (coverage === null) return null;
  // investigate-verify lane T2 (D4): additive-optional `verify` — absent
  // keeps the canonical subset (question-mode byte identity); present is
  // validated row-by-row and fails closed on any malformed row.
  const verify = decodeVerifyBlock(value.verify, sources.length, (sourceIndex) =>
    sources[sourceIndex] === undefined ? 0 : sources[sourceIndex]!.passages.length,
  );
  if (verify === undefined) return null;
  return {
    schemaVersion: 1,
    question: value.question,
    subQueries: [...value.subQueries],
    sources,
    coverage,
    ...(verify !== null ? { verify } : {}),
  };
}

const CLAIM_VERDICTS: readonly string[] = ["corroborated", "contradicted", "unresolved"];
const EVIDENCE_MATCHES: readonly string[] = ["anchored", "hint"];

/**
 * Decode the additive verify block. `undefined` = malformed (the caller
 * fails closed); `null` = absent (the canonical subset stands); the
 * decoded block = present + valid.
 *
 * PR #270 babysit: pointer RANGE is cross-checked against the decoded
 * sources of the SAME pack (sourceIndex < sourceCount; passageIndex <
 * that source's passage count) — a shape-safe but out-of-range pointer
 * is malformed, INCLUDING any pointer into a zero-source pack (it can
 * never dereference; assembly emits empty evidence there by
 * construction, so only hand-built input reaches that arm).
 */
function decodeVerifyBlock(
  value: unknown,
  sourceCount: number,
  passageCountAt: (sourceIndex: number) => number,
): VerifyBlock | null | undefined {
  if (value === undefined) return null;
  if (!isPlainObject(value)) return undefined;
  if (!isNonEmptyString(value.statement)) return undefined;
  if (!Array.isArray(value.claims)) return undefined;
  const claims: ClaimRow[] = [];
  for (const raw of value.claims) {
    if (!isPlainObject(raw)) return undefined;
    if (!isNonEmptyString(raw.text)) return undefined;
    if (typeof raw.verdict !== "string" || !CLAIM_VERDICTS.includes(raw.verdict)) {
      return undefined;
    }
    if (
      typeof raw.negationCues !== "number" ||
      !Number.isSafeInteger(raw.negationCues) ||
      raw.negationCues < 0
    ) {
      return undefined;
    }
    if (!Array.isArray(raw.evidence)) return undefined;
    const evidence: ClaimEvidencePointer[] = [];
    for (const pointer of raw.evidence) {
      if (!isPlainObject(pointer)) return undefined;
      if (!isSafeIndex(pointer.sourceIndex) || !isSafeIndex(pointer.passageIndex)) {
        return undefined;
      }
      if (
        pointer.sourceIndex >= sourceCount ||
        pointer.passageIndex >= passageCountAt(pointer.sourceIndex)
      ) {
        return undefined;
      }
      // #566: the grade is additive — kept when present, absent on packs
      // saved before it existed (never invented here), closed to its two
      // values. Check own-property presence so explicit `match: undefined`
      // fails closed instead of reading as a legacy omission.
      const hasMatch = Object.prototype.hasOwnProperty.call(pointer, "match");
      if (hasMatch && !EVIDENCE_MATCHES.includes(pointer.match as string)) {
        return undefined;
      }
      evidence.push({
        sourceIndex: pointer.sourceIndex,
        passageIndex: pointer.passageIndex,
        ...(hasMatch ? { match: pointer.match as EvidenceMatch } : {}),
      });
    }
    claims.push({
      text: raw.text,
      verdict: raw.verdict as ClaimVerdict,
      negationCues: raw.negationCues,
      evidence,
    });
  }
  return { statement: value.statement, claims };
}

/** Finite, safe, non-negative integer index (evidence pointer guard). */
function isSafeIndex(value: unknown): value is number {
  return (
    typeof value === "number" && Number.isSafeInteger(value) && value >= 0
  );
}
