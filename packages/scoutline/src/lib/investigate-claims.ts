/**
 * Deterministic claim splitting + claim↔evidence matching for
 * `investigate --verify` (investigate-verify lane, Ticket T1; DESIGN
 * D2, PRD AC-2/AC-4/AC-5).
 *
 * splitClaims: the extract grammar's terminator rules — the SHARED
 * splitWindows seam (lib/investigate-extract.ts, issue #276): `[.!?]`
 * followed by a space (or end of input), the unconditional
 * ideographic set 。！？, or a newline; the terminator char belongs
 * to the window, the separator run (spaces/tabs) to neither. The
 * splitter is PURE: the ≤ 8 claim cap is the CALLER's fail-loud
 * validation (commands/investigate.ts, T3) — a 9-sentence statement
 * returns 9 claims here, never a throw, never a truncation.
 *
 * matchClaimsToEvidence: zero-model, deterministic. Per claim —
 * terms = normalizeTerms over the claim's stopword-filtered tokens
 * (reused from lib/investigate-extract.ts, imports only); every passage
 * containing ≥ 1 term whole-word case-folded becomes an evidence
 * pointer in first-encounter order (source order, then passage order),
 * graded `anchored` or `hint` (#566). An ANCHORED passage carries the
 * claim's anchor terms — its opening term and every capitalized name —
 * every numeric literal of the claim as a whole literal, AND a strict
 * majority of its non-copula terms; only anchored passages are scanned
 * for negation cues and decide the verdict, a hint is a citable lead.
 * Generic word overlap, a wrong subject or a wrong number therefore
 * cannot yield corroborated or contradicted on its own, and
 * negationCues counts cue-bearing ANCHORED passages.
 *
 * Byte-stable: no clocks, no randomness, no locale-dependent casing
 * beyond toLowerCase.
 */

import { STOPWORDS, tokenizeTerms } from "./context-file.js";
import { compileWholeWordPattern, normalizeTerms, splitWindows } from "./investigate-extract.js";
import type { EvidenceMatch, EvidenceSource } from "../capabilities/investigation.js";

// ---------------------------------------------------------------------------
// Claim splitting (extract-grammar terminators)
// ---------------------------------------------------------------------------

const STOPWORD_SET: ReadonlySet<string> = new Set(STOPWORDS);

/**
 * The verify-mode claim cap (PRD AC-1: > 8 sentence-claims is a
 * fail-loud VALIDATION_ERROR, the R1 pipe-cap precedent — fail, never
 * truncate). Exported so the command's error message names the cap
 * from the single source of truth.
 */
export const MAX_VERIFY_CLAIMS = 8;

// splitWindows and its Window shape live in lib/investigate-extract.ts
// (issue #276: the terminator grammar is ONE shared seam — the ideographic
// set extends both extract and claims from the single definition).

/**
 * Split a statement into sentence-claims: extract-grammar windows,
 * whitespace-only sentences dropped, quotes trimmed. Deterministic —
 * the same statement yields the identical claim array byte-stably.
 * `|` needs no handling: claims split on sentences, never pipes.
 */
export function splitClaims(statement: string): string[] {
  const claims: string[] = [];
  for (const window of splitWindows(statement)) {
    const claim = statement.slice(window.start, window.end).trim();
    if (claim.length > 0) {
      claims.push(claim);
    }
  }
  return claims;
}

// ---------------------------------------------------------------------------
// Negation cues (frozen, versioned contract — PRD AC-5)
// ---------------------------------------------------------------------------

/**
 * The negation-cue list behind `contradicted`. FROZEN and versioned:
 * additions change verdicts and are release-visible (the parent-owned
 * CHANGELOG bullet names them). Every cue is a LITERAL whole-word
 * string (fix-round m1: the parenthesized inflection grammar is gone —
 * variants spell out; a missing-absence family covers "without",
 * "lacks", "untrue", "false", "absent", "rarely", "seldom").
 *
 * DISCLOSED as hint-grade: `contradicted` means "an ANCHORED passage
 * carries a negation cue", NOT semantic contradiction — semantic
 * judgment stays with the calling agent (agent-synthesis contract);
 * the per-claim cue count exists for exactly that re-judgment.
 */
export const NEGATION_CUES: readonly string[] = Object.freeze([
  "not",
  "no",
  "never",
  "none",
  "cannot",
  "can't",
  "isn't",
  "aren't",
  "wasn't",
  "weren't",
  "doesn't",
  "don't",
  "didn't",
  "won't",
  "wouldn't",
  "fail to",
  "fails to",
  "failed to",
  "denies",
  "denied",
  "refutes",
  "refuted",
  "disputes",
  "disputed",
  "without",
  "lacks",
  "untrue",
  "false",
  "absent",
  "rarely",
  "seldom",
]);

const CUE_PATTERNS = NEGATION_CUES.map(compileWholeWordPattern);

// ---------------------------------------------------------------------------
// Claim↔evidence matching
// ---------------------------------------------------------------------------

/** The deterministic verdict vocabulary (PRD AC-5). */
export type ClaimVerdict = "corroborated" | "contradicted" | "unresolved";

/** One evidence pointer into the pack's own sources array. */
export interface ClaimEvidencePointer {
  readonly sourceIndex: number;
  readonly passageIndex: number;
  readonly match: EvidenceMatch;
}

/** One claim row: text, verdict, cue count, evidence pointers. */
export interface ClaimRow {
  readonly text: string;
  readonly verdict: ClaimVerdict;
  /** Number of cue-bearing ANCHORED passages (agent re-judgment input). */
  readonly negationCues: number;
  readonly evidence: readonly ClaimEvidencePointer[];
}

/** The additive verify block (PRD AC-6): statement + per-claim rows. */
export interface VerifyBlock {
  readonly statement: string;
  readonly claims: readonly ClaimRow[];
}

export interface MatchClaimsArgs {
  readonly statement: string;
  readonly claims: readonly string[];
  readonly sources: readonly EvidenceSource[];
}

/**
 * Claim terms: lowercase tokens via the shared Unicode tokenizer
 * (issue #271, apostrophe grammar — ASCII behavior byte-identical),
 * stopword-filtered, normalizeTerms-dedupe.
 */
/** Exported for the #271 term-derivation pin (pure; test-observable). */
export function claimTerms(claim: string): string[] {
  const tokens = tokenizeTerms(claim, true).filter((t) => !STOPWORD_SET.has(t));
  return normalizeTerms(tokens);
}

// ---------------------------------------------------------------------------
// Anchors (#566): what a passage must carry to be more than a hint
// ---------------------------------------------------------------------------

/**
 * Complete numeric literals as written — a contiguous unary-sign run and a
 * leading-dot decimal included ("42", "42.195", "3,000", "-5", "+5",
 * "--5", ".5"); every Unicode minus sign (U+2212) normalizes to "-".
 * Embedded digits inside alphanumeric tokens ("T5", "5km", "COVID-19",
 * "3.5kg") are excluded via Unicode letter/number/mark boundaries and a
 * `[.,]\d` lookahead guard against backtracking into decimals; separator
 * signs after a digit ("2024-06-01", "10-20") still yield each numeric
 * component. Terms keep the tokenizer's digit fragments for hint
 * matching, but a quantity anchors by its WHOLE literal on both sides:
 * "42" never rides "42.195", "42.195" never rides "142.195", "--5" never
 * rides "-5", "5" never rides "T5" or "5km", "3" never rides "3.5kg",
 * "2024-06-01" never rides "2024-07-01", and neither "-5", "+5", nor
 * ".5" is "5". (Once every claim literal is in the passage, its digit
 * terms hit too — numerals need no coverage rule.)
 */
const NUMERIC_LITERAL =
  /(?:(?<![\p{L}\p{N}\p{M}_+\-−.])[+\-−]*|(?<=\p{N}[+\-−]))(?:\d+(?:[.,]\d+)*|\.\d+)(?![\p{L}\p{N}\p{M}_]|[.,]\d)/gu;
const numeralsIn = (text: string): string[] =>
  (text.match(NUMERIC_LITERAL) ?? []).map((numeral) => numeral.replaceAll("−", "-"));

/**
 * Copulas never count toward qualifier coverage: "Mars is cold" shares
 * "is" with "Mars is habitable", and that is not evidence.
 */
const COPULAS: ReadonlySet<string> = new Set([
  "am",
  "is",
  "are",
  "was",
  "were",
  "be",
  "been",
  "being",
]);

/**
 * True when the claim capitalizes the term after its first character —
 * the proper-noun heuristic. An opening word is capitalized in every
 * sentence, so it proves nothing there; it anchors anyway as the
 * claim's opening term.
 */
function isName(claim: string, term: string): boolean {
  const pattern = new RegExp(compileWholeWordPattern(term).source, "giu");
  return [...claim.slice(1).matchAll(pattern)].some((m) => m[0] !== m[0].toLowerCase());
}

/**
 * The patterns a passage must ALL contain to anchor the claim (#566):
 * the opening term (its subject) and every capitalized name. Numerals
 * anchor separately, by whole literal.
 *
 * ponytail: lexical, not grammatical. Ceilings, all deliberate: a
 * function word the shared stopword list lacks ("In 1969, ...") becomes
 * the opening anchor, and a re-inflected subject ("reactor" for
 * "reactors") stays a hint. A verify-local function-word list, light
 * stemming, or a judge pass is the upgrade path if a consumer needs one
 * — until then, both verdicts are hints.
 */
function anchorPatterns(claim: string, terms: readonly string[]): RegExp[] {
  return terms
    .filter((term, index) => index === 0 || isName(claim, term))
    .map(compileWholeWordPattern);
}

/**
 * Match claims to evidence: per claim, every (source, passage) whose
 * quote contains ≥ 1 claim term whole-word case-folded becomes an
 * evidence pointer in first-encounter order, graded `anchored` or
 * `hint`. ANCHORED means the passage carries every anchor term, every
 * numeric literal of the claim as a whole literal, AND a strict
 * majority of the claim's non-copula terms; any lesser overlap is a
 * hint. The cue scan and the verdict consider ANCHORED passages only:
 * corroborated = ≥ 1 anchored, 0 cues; contradicted = ≥ 1 cue-bearing
 * anchored passage; unresolved = no anchored passage (hint pointers are
 * kept, cited, never judged).
 */
export function matchClaimsToEvidence({ statement, claims, sources }: MatchClaimsArgs): VerifyBlock {
  const passages = sources.flatMap((source, sourceIndex) =>
    source.passages.map(({ quote }, passageIndex) => ({
      quote,
      normalizedQuote: quote.normalize("NFC"),
      sourceIndex,
      passageIndex,
    })),
  );
  const rows: ClaimRow[] = claims.map((text) => {
    const terms = claimTerms(text);
    const patterns = terms.map(compileWholeWordPattern);
    const anchors = anchorPatterns(text, terms);
    const content = terms.filter((term) => !COPULAS.has(term)).map(compileWholeWordPattern);
    const numerals = numeralsIn(text);
    const evidence: ClaimEvidencePointer[] = [];
    let anchored = 0;
    let cueBearers = 0;
    for (const { quote, normalizedQuote, sourceIndex, passageIndex } of passages) {
      if (!patterns.some((pattern) => pattern.test(normalizedQuote))) continue;
      const quoteNumerals = numeralsIn(quote);
      const contentHits = content.filter((pattern) => pattern.test(normalizedQuote)).length;
      const isAnchored =
        anchors.every((pattern) => pattern.test(normalizedQuote)) &&
        numerals.every((numeral) => quoteNumerals.includes(numeral)) &&
        (content.length === 0 || contentHits * 2 > content.length);
      evidence.push({ sourceIndex, passageIndex, match: isAnchored ? "anchored" : "hint" });
      if (!isAnchored) continue; // a hint's cue never decides the verdict
      anchored += 1;
      const cueText = quote.toLowerCase().normalize("NFC");
      if (CUE_PATTERNS.some((pattern) => pattern.test(cueText))) cueBearers += 1;
    }
    const verdict: ClaimVerdict =
      anchored === 0 ? "unresolved" : cueBearers > 0 ? "contradicted" : "corroborated";
    return { text, verdict, negationCues: cueBearers, evidence };
  });
  return { statement, claims: rows };
}
