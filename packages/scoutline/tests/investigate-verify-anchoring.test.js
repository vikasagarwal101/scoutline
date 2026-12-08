/**
 * GitHub #566 — `investigate --verify` tells anchored evidence from lexical
 * hints. Every row drives the compiled `main()` dispatcher with one synthetic
 * search arm and one synthetic reader (`hermeticMainDeps`): each claim's search
 * surfaces the same fixed page, so only the matcher separates a grounded match
 * from a claim that merely shares generic tokens.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { main } from "../dist/index.js";
import { decodeInvestigationPack } from "../dist/capabilities/investigation.js";
import { measurePayload } from "../dist/lib/output-budget.js";
import { createFakeReaderDescriptor, createFakeSearchDescriptor } from "./helpers/fake-adapter.js";
import { hermeticMainDeps } from "./helpers/hermetic-main.js";

const URL_S1 = "https://e/s1";
const ROW = [{ title: "s1 page", url: URL_S1, summary: "s1" }];

/**
 * One verify run over a fixed page. Returns the pack, the recorded provider
 * calls, and `row(text)` — a claim resolved to its verdict, cue count, and
 * the exact quoted passage behind each pointer, prefixed by its match grade.
 */
async function verifyStatement(statement, content, argv = []) {
  const searches = [];
  const reads = [];
  const search = createFakeSearchDescriptor({
    id: "tavily",
    capabilityOptions: {
      search: {
        result: (request) => {
          searches.push(request.query);
          return ROW;
        },
      },
    },
  });
  const reader = createFakeReaderDescriptor({
    id: "zai",
    capabilityOptions: {
      fetch: {
        result: (request) => {
          reads.push(request.url);
          return { schemaVersion: 1, url: URL_S1, finalUrl: URL_S1, title: "Page s1", content, contentFormat: "markdown" };
        },
      },
    },
  });
  const stdout = [];
  const stderr = [];
  const status = await main(
    ["--provider", "tavily", "investigate", statement, "--verify", "--no-cache", "--no-journal", ...argv],
    hermeticMainDeps({
      invocation: {
        stdoutIsTTY: false,
        stdinIsTTY: false,
        environmentOutputMode: "data",
        readStdin: async () => "",
        writeStdout: (value) => stdout.push(value),
        writeStderr: (value) => stderr.push(value),
        runQuietly: async (operation) => operation(),
        setExitCode: () => {},
      },
      providerDescriptors: [search.descriptor, reader.descriptor],
    }),
  );
  assert.strictEqual(status, 0, `stderr=${JSON.stringify(stderr)}`);
  const pack = JSON.parse(stdout[0]);
  const row = (text) => {
    const claim = pack.verify.claims.find((c) => c.text === text);
    assert.ok(claim, `claim "${text}" is in the verify block`);
    return {
      verdict: claim.verdict,
      negationCues: claim.negationCues,
      quotes: claim.evidence.map(
        (p) => `${p.match}:${pack.sources[p.sourceIndex].passages[p.passageIndex].quote}`,
      ),
    };
  };
  return { pack, row, searches, reads };
}

describe("investigate --verify: anchored evidence vs lexical hints (#566)", () => {
  const ANCHORED_JUPITER = {
    verdict: "corroborated",
    negationCues: 0,
    quotes: ["anchored:Jupiter is the largest planet."],
  };
  // [statement, true claim, wrong claim] — claim order and wording reversed.
  const JUPITER_STATEMENTS = [
    ["Jupiter is the largest planet. Mars is the largest planet.", "Jupiter is the largest planet.", "Mars is the largest planet."],
    ["Mars is the largest planet. Jupiter is the largest planet.", "Jupiter is the largest planet.", "Mars is the largest planet."],
    ["The largest planet is Mars. The largest planet is Jupiter.", "The largest planet is Jupiter.", "The largest planet is Mars."],
  ];

  for (const [statement, trueClaim, wrongClaim] of JUPITER_STATEMENTS) {
    it(`a passage naming Jupiter corroborates only the Jupiter claim: "${statement}"`, async () => {
      const { row, searches, reads, pack } = await verifyStatement(
        statement,
        "Jupiter is the largest planet. Filler sentence.",
      );
      assert.deepStrictEqual(row(trueClaim), ANCHORED_JUPITER);
      // The wrong claim shares only generic tokens: the passage stays a citable
      // hint, and no verdict is drawn from it.
      assert.deepStrictEqual(row(wrongClaim), {
        verdict: "unresolved",
        negationCues: 0,
        quotes: ["hint:Jupiter is the largest planet."],
      });
      // No extra work: one verbatim search per claim, one read, no synthesis.
      assert.deepStrictEqual(searches, pack.verify.claims.map((c) => c.text));
      assert.deepStrictEqual(reads, [URL_S1]);
      assert.strictEqual(pack.brief, undefined);
      assert.deepStrictEqual(decodeInvestigationPack(pack), pack);
    });
  }

  const MARATHON_STATEMENTS = [
    ["A marathon is 42.195 kilometres. A marathon is 93.728 kilometres."],
    ["A marathon is 93.728 kilometres. A marathon is 42.195 kilometres."],
  ];

  for (const [statement] of MARATHON_STATEMENTS) {
    it(`a passage stating 42.195 corroborates only the 42.195 claim: "${statement}"`, async () => {
      const { row } = await verifyStatement(statement, "A marathon is 42.195 kilometres.");
      assert.deepStrictEqual(row("A marathon is 42.195 kilometres."), {
        verdict: "corroborated",
        negationCues: 0,
        quotes: ["anchored:A marathon is 42.195 kilometres."],
      });
      assert.deepStrictEqual(row("A marathon is 93.728 kilometres."), {
        verdict: "unresolved",
        negationCues: 0,
        quotes: ["hint:A marathon is 42.195 kilometres."],
      });
    });
  }

  it("a number matches only whole: 142.195 does not ride the digits of 42.195", async () => {
    const { row } = await verifyStatement(
      "A marathon is 142.195 kilometres.",
      "A marathon is 42.195 kilometres.",
    );
    assert.deepStrictEqual(row("A marathon is 142.195 kilometres."), {
      verdict: "unresolved",
      negationCues: 0,
      quotes: ["hint:A marathon is 42.195 kilometres."],
    });
  });

  // [claim, wrong passage, exact counterpart passage] — the wrong passage
  // stays a hint; the counterpart passage anchors the claim it states verbatim.
  const COUNTERPARTS = [
    ["Mars is habitable.", "Mars is cold.", "Mars is habitable."],
    [
      "A marathon is exactly 42 kilometres.",
      "A marathon is exactly 42.195 kilometres.",
      "A marathon is exactly 42.195 kilometres.",
    ],
    [
      "Model 195 weighs exactly 42.195 kilograms.",
      "Model 196 weighs exactly 42.195 kilograms.",
      "Model 195 weighs exactly 42.195 kilograms.",
    ],
    // A sign flip is a different quantity; the Unicode minus is the same one.
    ["The reading is -5 degrees.", "The reading is 5 degrees.", "The reading is −5 degrees."],
    ["The reading is 5 degrees.", "The reading is -5 degrees.", "The reading is 5 degrees."],
    // A leading-dot decimal is its own literal, not its digits.
    ["The value is .5 units.", "The value is 5 units.", "The value is .5 units."],
  ];

  for (const [claim, wrong, counterpart] of COUNTERPARTS) {
    it(`only the exact counterpart anchors: "${claim}"`, async () => {
      const hint = (await verifyStatement(claim, wrong)).row(claim);
      assert.deepStrictEqual(hint, {
        verdict: "unresolved",
        negationCues: 0,
        quotes: [`hint:${wrong}`],
      });
      const anchored = (await verifyStatement(counterpart, counterpart)).row(counterpart);
      assert.deepStrictEqual(anchored, {
        verdict: "corroborated",
        negationCues: 0,
        quotes: [`anchored:${counterpart}`],
      });
    });
  }

  it("a negated hint cannot flip an anchored positive result to contradicted", async () => {
    const { row } = await verifyStatement(
      "Jupiter is the largest planet.",
      "Jupiter is the largest planet. Not everyone agrees about Jupiter.",
    );
    assert.deepStrictEqual(row("Jupiter is the largest planet."), {
      verdict: "corroborated",
      negationCues: 0,
      quotes: ["anchored:Jupiter is the largest planet.", "hint:Not everyone agrees about Jupiter."],
    });
  });

  it("a negation cue on an ANCHORED passage still reports contradicted", async () => {
    const { row } = await verifyStatement(
      "Jupiter is the largest planet.",
      "Jupiter is not the largest planet.",
    );
    assert.deepStrictEqual(row("Jupiter is the largest planet."), {
      verdict: "contradicted",
      negationCues: 1,
      quotes: ["anchored:Jupiter is not the largest planet."],
    });
  });

  it("--max-chars trims passages without losing a pointer's grade", async () => {
    const statement = "Jupiter is the largest planet. Mars is the largest planet.";
    const LONG = `Jupiter notes follow ${"detail ".repeat(30)}`;
    const content = `Jupiter is the largest planet. ${LONG}`;
    const full = (await verifyStatement(statement, content)).pack;
    // Below the full pack by less than one trim pass saves: passages halve
    // once and every pointer survives, still addressing its slice.
    const budget = measurePayload(full) - 20;
    const { pack, row } = await verifyStatement(statement, content, ["--max-chars", String(budget)]);
    assert.ok(pack.compaction, "budget fired");
    assert.deepStrictEqual(
      pack.sources[0].passages.map((p) => p.quote),
      ["Jupiter is the ", LONG.slice(0, Math.floor(LONG.length / 2))],
    );
    // Verdict and grade ride the ORIGINAL match over the untrimmed quotes:
    // the Mars claim shares only generic tokens with the first passage and
    // none with the second; the Jupiter claim anchors on the first and gets
    // a hint from the second (it names Jupiter, nothing else).
    assert.deepStrictEqual(row("Mars is the largest planet."), {
      verdict: "unresolved",
      negationCues: 0,
      quotes: ["hint:Jupiter is the "],
    });
    assert.deepStrictEqual(row("Jupiter is the largest planet."), {
      verdict: "corroborated",
      negationCues: 0,
      quotes: ["anchored:Jupiter is the ", `hint:${LONG.slice(0, Math.floor(LONG.length / 2))}`],
    });
    // The compacted pack decodes with both grades kept (the decoder returns
    // the canonical pack; `compaction` is the budget seam's own stamp).
    const { compaction, ...canonical } = pack;
    assert.ok(compaction.ref);
    assert.deepStrictEqual(decodeInvestigationPack(pack), canonical);
  });
});
