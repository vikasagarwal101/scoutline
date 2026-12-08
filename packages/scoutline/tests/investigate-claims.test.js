/**
 * Unit tests for deterministic claim splitting + claim↔evidence
 * matching (investigate-verify lane, Ticket T1; DESIGN D2, PRD AC-2/
 * AC-4/AC-5/AC-6).
 *
 * splitClaims: the extract grammar's terminator rules (pinned to
 * lib/investigate-extract.ts splitWindows) — `[.!?]` followed by a
 * space (or end), or a newline; terminator owned by the window,
 * separator run owned by neither. The splitter is PURE: > 8 claims is
 * the CALLER's fail-loud cap (T3), so a 9-sentence statement returns
 * 9 claims here, no throw.
 *
 * matchClaimsToEvidence hand-computation (D7 fixture):
 *   claim A "Alpha reactors process data quietly."
 *     terms {alpha, reactors, process, data, quietly} → matches
 *     S0.p0 only ("The alpha reactors process incoming data rows.") —
 *     corroborated, 0 cues, evidence [{0,0}].
 *   claim B "Beta turbines never finish work."
 *     terms {beta, turbines, never, finish, work} → matches S0.p1
 *     ("Beta turbines never finish their assigned tasks."), which
 *     carries the whole-word cue "never" — contradicted, 1 cue,
 *     evidence [{0,1}].
 *   claim C "Gamma sensors record nothing."
 *     terms {gamma, sensors, record, nothing} → no matching passage —
 *     unresolved, evidence [].
 *   claim D "Roadmap reviews matter greatly."
 *     terms {roadmap, reviews, matter, greatly} → matches S1.p0
 *     ("Roadmap reviews matter; unrelated prose follows here.") and
 *     S1.p1 ("Nobody ever disputed the old roadmap.") in
 *     first-encounter order. S1.p0 carries the opening term AND most
 *     of the claim (3/4) — anchored; S1.p1 shares "roadmap" only — a
 *     HINT, so its "disputed" cue (dispute(s/d)) no longer decides
 *     anything (#566): corroborated, 0 cues, evidence
 *     [{1,0,anchored},{1,1,hint}].
 *
 * Every pointer carries a match grade (#566): `anchored` passages
 * decide the verdict, `hint` pointers are cited leads only.
 *
 * Cue-scan confinement pin: S1.p1 is cue-bearing but NON-matching for
 * claim A — if the cue scan wrongly ran over all passages, A would
 * flip to contradicted and this suite REDs.
 *
 * 100% offline: no filesystem, no providers; fixture-only.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  NEGATION_CUES,
  claimTerms,
  matchClaimsToEvidence,
  splitClaims,
} from "../dist/lib/investigate-claims.js";

// ---------------------------------------------------------------------------
// EvidenceSource fixtures (hand-built; the matcher reads passages only,
// but rows keep the full decode-valid source shape).
// ---------------------------------------------------------------------------

const S0_P0 = "The alpha reactors process incoming data rows.";
const S0_P1 = "Beta turbines never finish their assigned tasks.";
const S1_P0 = "Roadmap reviews matter; unrelated prose follows here.";
const S1_P1 = "Nobody ever disputed the old roadmap.";

function mkSource(index, passages) {
  return {
    url: `https://e/s${index}`,
    finalUrl: `https://e/s${index}`,
    title: `Source ${index}`,
    fetchedAt: "2026-09-21T00:00:00.000Z",
    provider: "tavily",
    contentFormat: "markdown",
    contentSha256: "0".repeat(64),
    passages: passages.map((quote, passageIndex) => ({
      quote,
      charRange: [0, quote.length + passageIndex],
    })),
  };
}

const SOURCES = [mkSource(0, [S0_P0, S0_P1]), mkSource(1, [S1_P0, S1_P1])];

it("matches canonical claim terms independently of extraction", () => {
  for (const [claim, quote, expected] of [
    ["café", "cafe\u0301", true], ["cafe\u0301", "café", true],
    ["café", "café", true], ["cafe\u0301", "cafe\u0301", true],
    ["cafe", "cafe\u0301", false], ["café", "cafe", false],
    ["q", "q\u0301", false], ["rust", "trust", false], ["東京", "東京は大きい", true],
  ]) {
    const result = matchClaimsToEvidence({ statement: claim, claims: [claim], sources: [mkSource(0, [quote])] });
    assert.equal(result.claims[0].verdict, expected ? "corroborated" : "unresolved", `${claim} / ${quote}`);
    assert.deepEqual(result.claims[0].evidence, expected ? [{ sourceIndex: 0, passageIndex: 0, match: "anchored" }] : []);
  }
});

const STATEMENT =
  "Alpha reactors process data quietly. " +
  "Beta turbines never finish work. " +
  "Gamma sensors record nothing. " +
  "Roadmap reviews matter greatly.";

// ---------------------------------------------------------------------------
// splitClaims — determinism table
// ---------------------------------------------------------------------------

describe("splitClaims (extract-grammar terminators; pure, no cap)", () => {
  it("splits on `.!?` followed by a space; terminator owned by the claim", () => {
    assert.deepEqual(splitClaims("Alpha beta. Gamma delta! Epsilon?"), [
      "Alpha beta.",
      "Gamma delta!",
      "Epsilon?",
    ]);
  });

  it("`.` before a newline is NOT a period-terminator — the newline terminates and owns (extract grammar)", () => {
    // Extract-grammar pin: `[.!?]` needs a SPACE to terminate; "End.\n"
    // ends at the `\n` (newline-owned), which trims away. The observable
    // claim text is identical either way; the row documents the grammar.
    assert.deepEqual(splitClaims("End.\nNext start"), ["End.", "Next start"]);
    assert.deepEqual(splitClaims("End!\nNext"), ["End!", "Next"]);
  });

  it("decimals and dotted abbreviations do not split (no space after the dot)", () => {
    assert.deepEqual(splitClaims("Pi is 3.14159 rounded. Done."), [
      "Pi is 3.14159 rounded.",
      "Done.",
    ]);
  });

  it("whitespace-only sentences drop; separator runs (spaces, tabs) own nothing", () => {
    assert.deepEqual(splitClaims("One.   \n\n  Two."), ["One.", "Two."]);
    assert.deepEqual(splitClaims("One.\n\tTwo."), ["One.", "Two."]);
  });

  it("`|` is literal text — claims split on sentences, never pipes", () => {
    assert.deepEqual(splitClaims("First claim. Second | third."), [
      "First claim.",
      "Second | third.",
    ]);
  });

  it("CRLF safety: trailing \\r never leaks into a claim", () => {
    assert.deepEqual(splitClaims("One.\r\nTwo.\r\n"), ["One.", "Two."]);
  });

  it("a statement without terminators is one claim; empty statements yield []", () => {
    assert.deepEqual(splitClaims("trailing fragment"), ["trailing fragment"]);
    assert.deepEqual(splitClaims(""), []);
    assert.deepEqual(splitClaims("   \n\t  "), []);
  });

  it("pure splitter: a 9-sentence statement returns 9 claims (the cap is the caller's)", () => {
    const nine = Array.from({ length: 9 }, (_, i) => `Claim number ${i}.`).join(" ");
    assert.equal(splitClaims(nine).length, 9);
  });

  it("ideographic terminators 。！？ split claims; clause commas ，、 do not (issue #276 shared grammar)", () => {
    assert.deepEqual(splitClaims("東京は大きい。京都は静かです。"), [
      "東京は大きい。",
      "京都は静かです。",
    ]);
    assert.deepEqual(splitClaims("勝った！本当に？"), ["勝った！", "本当に？"]);
    // ，、 are clause separators inside a sentence — one claim.
    assert.deepEqual(splitClaims("東京、京都、大阪は日本の都市です。"), [
      "東京、京都、大阪は日本の都市です。",
    ]);
  });

  it("deterministic: same statement → identical claim array (byte-stable)", () => {
    const a = splitClaims(STATEMENT);
    const b = splitClaims(STATEMENT);
    assert.deepEqual(a, b);
    assert.strictEqual(JSON.stringify(a), JSON.stringify(b));
  });
});

// ---------------------------------------------------------------------------
// NEGATION_CUES — frozen exported list
// ---------------------------------------------------------------------------

describe("NEGATION_CUES (frozen, versioned contract)", () => {
  it("is frozen and exports exactly the documented cues (fix-round m1 enriched list)", () => {
    assert.ok(Object.isFrozen(NEGATION_CUES));
    assert.deepEqual(NEGATION_CUES, [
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
      // m1: inflected variants spelled out as literal whole-word cues
      // (the parenthesized grammar is gone — every cue is a literal).
      "fail to",
      "fails to",
      "failed to",
      "denies",
      "denied",
      "refutes",
      "refuted",
      "disputes",
      "disputed",
      // m1: missing-absence cues (pre-release ruling).
      "without",
      "lacks",
      "untrue",
      "false",
      "absent",
      "rarely",
      "seldom",
    ]);
  });
});

// ---------------------------------------------------------------------------
// matchClaimsToEvidence — hand-computed verdict fixture
// ---------------------------------------------------------------------------

function runMatcher(claims = splitClaims(STATEMENT)) {
  return matchClaimsToEvidence({ statement: STATEMENT, claims, sources: SOURCES });
}

describe("matchClaimsToEvidence (hand-computed fixture)", () => {
  it("carries the statement verbatim and one row per claim in order", () => {
    const block = runMatcher();
    assert.strictEqual(block.statement, STATEMENT);
    assert.deepEqual(
      block.claims.map((c) => c.text),
      splitClaims(STATEMENT),
    );
  });

  it("claim A: corroborated, 0 cues, evidence [{sourceIndex:0, passageIndex:0,anchored}]", () => {
    const claimA = runMatcher().claims[0];
    assert.strictEqual(claimA.verdict, "corroborated");
    assert.strictEqual(claimA.negationCues, 0);
    assert.deepEqual(claimA.evidence, [{ sourceIndex: 0, passageIndex: 0, match: "anchored" }]);
  });

  it("claim B: contradicted via the whole-word cue 'never', 1 cue-bearing match", () => {
    const claimB = runMatcher().claims[1];
    assert.strictEqual(claimB.verdict, "contradicted");
    assert.strictEqual(claimB.negationCues, 1);
    assert.deepEqual(claimB.evidence, [{ sourceIndex: 0, passageIndex: 1, match: "anchored" }]);
  });

  it("claim C: unresolved — zero matching passages, empty evidence", () => {
    const claimC = runMatcher().claims[2];
    assert.strictEqual(claimC.verdict, "unresolved");
    assert.strictEqual(claimC.negationCues, 0);
    assert.deepEqual(claimC.evidence, []);
  });

  it("claim D: multi-pointer evidence in first-encounter order; a HINT's cue cannot flip the verdict (#566)", () => {
    const claimD = runMatcher().claims[3];
    // S1.p0 anchors the claim (opening term + 3/4 terms, no cue);
    // S1.p1 shares "roadmap" only — kept as a hint, its "disputed" cue
    // scanned by nobody. Before #566 this row read contradicted.
    assert.strictEqual(claimD.verdict, "corroborated");
    assert.strictEqual(claimD.negationCues, 0);
    // Scan order: S1.p0 first, then S1.p1 — a reversed or sorted pointer
    // list REDs here (the pointer-reorder mutation pin).
    assert.deepEqual(claimD.evidence, [
      { sourceIndex: 1, passageIndex: 0, match: "anchored" },
      { sourceIndex: 1, passageIndex: 1, match: "hint" },
    ]);
  });

  it("cue scan is confined to MATCHING passages (S1.p1's cue never leaks into claim A)", () => {
    // S1.p1 ("Nobody ever disputed...") carries cues but matches only
    // claim D — claim A stays corroborated precisely because the cue
    // scan skips non-matching passages.
    const claimA = runMatcher().claims[0];
    assert.strictEqual(claimA.verdict, "corroborated");
  });

  it("negationCues counts cue-bearing ANCHORED passages, not distinct cues or hints", () => {
    // One passage carrying two cues ("never" + "disputed") counts ONE.
    const sources = [
      mkSource(0, [
        "Beta turbines never finish; nobody disputed the roadmap work.",
        "Beta turbines idle instead.",
      ]),
    ];
    const block = matchClaimsToEvidence({
      statement: "Beta turbines never finish work.",
      claims: ["Beta turbines never finish work."],
      sources,
    });
    // p0 anchors the claim (all 5 terms) and carries the cues; p1 shares
    // two terms only — a hint that adds a pointer but never a cue count.
    assert.strictEqual(block.claims[0].negationCues, 1);
    assert.strictEqual(block.claims[0].verdict, "contradicted");
    assert.deepEqual(block.claims[0].evidence, [
      { sourceIndex: 0, passageIndex: 0, match: "anchored" },
      { sourceIndex: 0, passageIndex: 1, match: "hint" },
    ]);
  });

  it("matching is whole-word, case-folded (normalizeTerms semantics)", () => {
    // Case-folds both ways; "rust" inside "rusttrust" is NOT a match.
    const sources = [mkSource(0, ["frustrating rusttrust notes.", "the RUST compiler guide."])];
    const block = matchClaimsToEvidence({
      statement: "The rust compiler exists.",
      claims: ["The rust compiler exists."],
      sources,
    });
    const claim = block.claims[0];
    // Only the whole-word, case-folded passage matches.
    assert.deepEqual(claim.evidence, [{ sourceIndex: 0, passageIndex: 1, match: "anchored" }]);
    assert.strictEqual(claim.verdict, "corroborated");
  });

  it("claim terms are stopword-filtered: a stopword-only claim matches nothing", () => {
    const sources = [mkSource(0, ["the and but with over."])];
    const block = matchClaimsToEvidence({
      statement: "The and but.",
      claims: ["The and but."],
      sources,
    });
    assert.strictEqual(block.claims[0].verdict, "unresolved");
  });

  it("cue words are whole-word only: 'nothing' and 'notably' never fire the 'no'/'not' cues", () => {
    const sources = [mkSource(0, ["Gamma sensors record nothing notable."])];
    const block = matchClaimsToEvidence({
      statement: "Gamma sensors record nothing.",
      claims: ["Gamma sensors record nothing."],
      sources,
    });
    assert.strictEqual(block.claims[0].verdict, "corroborated");
    assert.strictEqual(block.claims[0].negationCues, 0);
  });

  it("multi-word cue forms match their literal spellings (fix-round m1: fails/failed to, refutes)", () => {
    // One ANCHORED, cue-bearing passage per claim — #566: only an anchored
    // passage's cue may decide a verdict (the weak originals moved to the
    // "cue on a weak match" table below).
    const sources = [
      mkSource(0, ["Reactors failed to start reliably.", "This refutes that studies hold up."]),
    ];
    const block = matchClaimsToEvidence({
      statement: "Reactors start reliably. Studies hold up.",
      claims: ["Reactors start reliably.", "Studies hold up."],
      sources,
    });
    assert.strictEqual(block.claims[0].verdict, "contradicted"); // "failed to"
    assert.strictEqual(block.claims[1].verdict, "contradicted"); // "refutes"
  });

  it("m1: 'the study fails to replicate' fires the fails-to cue → contradicted", () => {
    const sources = [
      mkSource(0, ["Replication review notes. The study fails to replicate the earlier findings."]),
    ];
    const block = matchClaimsToEvidence({
      statement: "The study replicates the earlier findings.",
      claims: ["The study replicates the earlier findings."],
      sources,
    });
    assert.strictEqual(block.claims[0].verdict, "contradicted");
    assert.strictEqual(block.claims[0].negationCues, 1);
  });

  it("m1: 'without' fires as a whole-word cue", () => {
    const sources = [
      mkSource(0, ["Coverage review text. The schemas ship without validation guards entirely."]),
    ];
    const block = matchClaimsToEvidence({
      statement: "Schemas carry validation guards.",
      claims: ["Schemas carry validation guards."],
      sources,
    });
    assert.strictEqual(block.claims[0].verdict, "contradicted"); // "without"
    assert.strictEqual(block.claims[0].negationCues, 1);
  });

  it("m1: 'withouts'-class near-misses never fire (whole-word only)", () => {
    const sources = [
      mkSource(0, ["Falsely tagged content stays neutral when cues embed mid-word."]),
    ];
    const block = matchClaimsToEvidence({
      statement: "Tagged content stays neutral.",
      claims: ["Tagged content stays neutral."],
      sources,
    });
    assert.strictEqual(block.claims[0].verdict, "corroborated");
    assert.strictEqual(block.claims[0].negationCues, 0);
  });

  it("zero sources (every read failed) → every claim unresolved, pack still valid", () => {
    const block = matchClaimsToEvidence({
      statement: STATEMENT,
      claims: splitClaims(STATEMENT),
      sources: [],
    });
    assert.ok(block.claims.every((c) => c.verdict === "unresolved"));
    assert.ok(block.claims.every((c) => c.evidence.length === 0));
  });

  it("deterministic: two runs deep-equal (byte-stable)", () => {
    assert.deepEqual(runMatcher(), runMatcher());
  });
});

// ---------------------------------------------------------------------------
// Issue #271 — Unicode/CJK term segmentation
// ---------------------------------------------------------------------------

describe("matchClaimsToEvidence (Unicode/CJK, issue #271)", () => {
  // Single-char particles (は) match any passage containing them, so
  // the issue-case row expects evidence across BOTH passages of S0.
  const JP_STATEMENT = "東京は速い。";
  const JP_SOURCES = [
    mkSource(0, ["東京は人口が多い。", "東京は速い。"]),
    mkSource(1, ["関連のない文章です。"]),
  ];

  it("the issue's case: a Japanese statement over matching Japanese content → corroborated", () => {
    const block = matchClaimsToEvidence({
      statement: JP_STATEMENT,
      claims: splitClaims(JP_STATEMENT),
      sources: JP_SOURCES,
    });
    const row = block.claims[0];
    assert.strictEqual(row.verdict, "corroborated");
    assert.strictEqual(row.negationCues, 0);
    assert.deepEqual(row.evidence, [
      { sourceIndex: 0, passageIndex: 0, match: "anchored" },
      { sourceIndex: 0, passageIndex: 1, match: "anchored" },
    ]);
  });

  it("non-matching Japanese content stays unresolved", () => {
    const block = matchClaimsToEvidence({
      statement: "机器学习很好。",
      claims: splitClaims("机器学习很好。"),
      sources: JP_SOURCES,
    });
    assert.strictEqual(block.claims[0].verdict, "unresolved");
    assert.deepEqual(block.claims[0].evidence, []);
  });

  it("CJK claim terms are Unicode-segmented (particles kept; no 4-char ASCII minimum)", () => {
    // Segments of "東京は速い。": 東京 / は / 速い (。 is not word-like).
    // Under the legacy ASCII tokenizer this claim yields ZERO terms
    // (every segment is non-ASCII) — the corroborated row above is
    // unreachable without the seam.
    assert.deepEqual(claimTerms("東京は速い。"), ["東京", "は", "速い"]);
  });

  it("determinism: same CJK input twice → identical rows", () => {
    const first = matchClaimsToEvidence({
      statement: JP_STATEMENT,
      claims: splitClaims(JP_STATEMENT),
      sources: JP_SOURCES,
    });
    const second = matchClaimsToEvidence({
      statement: JP_STATEMENT,
      claims: splitClaims(JP_STATEMENT),
      sources: JP_SOURCES,
    });
    assert.deepEqual(first, second);
  });
});

// ---------------------------------------------------------------------------
// Issue #566 — anchored evidence vs lexical hints. The dispatcher-level
// proof lives in tests/investigate-verify-anchoring.test.js; these rows pin
// the matcher's boundaries the dispatcher cannot reach.
// ---------------------------------------------------------------------------

/** `[verdict, negationCues, evidence]` of the single claim over one passage. */
function gradeOf(claim, passage) {
  const { claims } = matchClaimsToEvidence({
    statement: claim,
    claims: [claim],
    sources: [mkSource(0, [passage])],
  });
  const { verdict, negationCues, evidence } = claims[0];
  return [verdict, negationCues, evidence];
}

describe("matchClaimsToEvidence: a cue on a weak match stays a hint (#566)", () => {
  // Before #566 any term overlap + a cue read `contradicted`.
  for (const [claim, passage] of [
    ["Roadmap reviews matter greatly.", "Nobody ever disputed the old roadmap."],
    ["Reactors start reliably.", "The reactor failed to start."],
    ["Studies replicate findings.", "The study fails to replicate the earlier findings."],
    ["Schemas carry validation guards.", "The schema ships without validation guards entirely."],
    ["Studies hold up.", "This study refutes that claim about studies."],
  ]) {
    it(`"${claim}" / "${passage}"`, () => {
      assert.deepEqual(gradeOf(claim, passage), [
        "unresolved",
        0,
        [{ sourceIndex: 0, passageIndex: 0, match: "hint" }],
      ]);
    });
  }
});

describe("matchClaimsToEvidence: anchoring boundaries (#566)", () => {
  // [claim, passage, grade] — anchored needs every anchor term (the opening
  // term and each capitalized name), every numeric literal of the claim as a
  // whole literal, AND a strict majority of the non-copula terms.
  for (const [claim, passage, match] of [
    // Anchor term absent although most terms hit (generic tokens only).
    ["Mars is the largest planet.", "Jupiter is the largest planet.", "hint"],
    // A name after the first word is an anchor too (reversed wording).
    ["The largest planet is Mars.", "The largest planet is Jupiter.", "hint"],
    // The numeral is present but the opening term is not.
    ["Jupiter has 79 moons.", "Saturn has 79 moons.", "hint"],
    ["Jupiter has 79 moons.", "Jupiter has 79 moons.", "anchored"],
    // Majority: 2 of 3 non-copula terms anchors, 1 of 3 does not.
    ["Mars is the largest planet.", "Mars is the second planet.", "anchored"],
    ["Mars is the largest planet.", "Mars is dusty.", "hint"],
    // A copula is not a qualifier: subject + "is" is not coverage.
    ["Mars is habitable.", "Mars is cold.", "hint"],
    ["Mars is habitable.", "Mars is habitable.", "anchored"],
    // A numeral matches as a whole literal only — never across its dot.
    ["A marathon is 142.195 kilometres.", "A marathon is 42.195 kilometres.", "hint"],
    ["A marathon is exactly 42 kilometres.", "A marathon is exactly 42.195 kilometres.", "hint"],
    ["A marathon is exactly 42.195 kilometres.", "A marathon is exactly 42.195 kilometres.", "anchored"],
    // Every claim numeral anchors, a standalone one included: "195" is not
    // dropped for sharing digits with "42.195".
    ["Model 195 weighs exactly 42.195 kilograms.", "Model 196 weighs exactly 42.195 kilograms.", "hint"],
    ["Model 195 weighs exactly 42.195 kilograms.", "Model 195 weighs exactly 42.195 kilograms.", "anchored"],
    // A contiguous unary sign belongs to the literal — in both directions.
    ["The reading is -5 degrees.", "The reading is 5 degrees.", "hint"],
    ["The reading is 5 degrees.", "The reading is -5 degrees.", "hint"],
    ["The reading is -5 degrees.", "The reading is −5 degrees.", "anchored"],
    ["The reading is -5 degrees.", "The reading is -5 degrees.", "anchored"],
    ["The reading is +5 degrees.", "The reading is 5 degrees.", "hint"],
    ["The reading is 5 degrees.", "The reading is +5 degrees.", "hint"],
    ["The reading is +5 degrees.", "The reading is +5 degrees.", "anchored"],
    ["The reading is --5 degrees.", "The reading is -5 degrees.", "hint"],
    ["The reading is -5 degrees.", "The reading is --5 degrees.", "hint"],
    ["The reading is --5 degrees.", "The reading is −−5 degrees.", "anchored"],
    // So does a leading dot: ".5" is not "5".
    ["The value is .5 units.", "The value is 5 units.", "hint"],
    ["The value is .5 units.", "The value is .5 units.", "anchored"],
  ]) {
    it(`"${claim}" / "${passage}" → ${match}`, () => {
      const [verdict, negationCues, evidence] = gradeOf(claim, passage);
      assert.deepEqual(evidence, [{ sourceIndex: 0, passageIndex: 0, match }]);
      assert.strictEqual(verdict, match === "anchored" ? "corroborated" : "unresolved");
      assert.strictEqual(negationCues, 0);
    });
  }
});
