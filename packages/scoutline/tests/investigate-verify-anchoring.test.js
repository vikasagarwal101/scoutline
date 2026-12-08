/**
 * GitHub #566 — `investigate --verify` tells anchored evidence from lexical
 * hints. Every case drives `main()` with one synthetic search arm and one
 * synthetic reader (`hermeticMainDeps`), surfacing one fixed page.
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
      quotes: claim.evidence.map((p) => `${p.match}:${pack.sources[p.sourceIndex].passages[p.passageIndex].quote}`),
    };
  };
  return { pack, row, searches, reads };
}

describe("investigate --verify: anchored evidence vs lexical hints (#566)", () => {
  it("Jupiter vs Mars: corroborates only the anchored claim across order and wording", async () => {
    for (const [statement, trueClaim, wrongClaim] of [
      ["Jupiter is the largest planet. Mars is the largest planet.", "Jupiter is the largest planet.", "Mars is the largest planet."],
      ["Mars is the largest planet. Jupiter is the largest planet.", "Jupiter is the largest planet.", "Mars is the largest planet."],
      ["The largest planet is Mars. The largest planet is Jupiter.", "The largest planet is Jupiter.", "The largest planet is Mars."],
    ]) {
      const { row, searches, reads, pack } = await verifyStatement(statement, "Jupiter is the largest planet. Filler sentence.");
      assert.deepStrictEqual(row(trueClaim), { verdict: "corroborated", negationCues: 0, quotes: ["anchored:Jupiter is the largest planet."] });
      assert.deepStrictEqual(row(wrongClaim), { verdict: "unresolved", negationCues: 0, quotes: ["hint:Jupiter is the largest planet."] });
      assert.deepStrictEqual(searches, pack.verify.claims.map((c) => c.text));
      assert.deepStrictEqual(reads, [URL_S1]);
      assert.strictEqual(pack.brief, undefined);
      assert.deepStrictEqual(decodeInvestigationPack(pack), pack);
    }
  });

  it("42.195 vs 93.728: corroborates only the matching decimal in either claim order", async () => {
    for (const statement of [
      "A marathon is 42.195 kilometres. A marathon is 93.728 kilometres.",
      "A marathon is 93.728 kilometres. A marathon is 42.195 kilometres.",
    ]) {
      const { row } = await verifyStatement(statement, "A marathon is 42.195 kilometres.");
      assert.deepStrictEqual(row("A marathon is 42.195 kilometres."), { verdict: "corroborated", negationCues: 0, quotes: ["anchored:A marathon is 42.195 kilometres."] });
      assert.deepStrictEqual(row("A marathon is 93.728 kilometres."), { verdict: "unresolved", negationCues: 0, quotes: ["hint:A marathon is 42.195 kilometres."] });
    }
  });

  it("negation cue yields contradicted only when carried by an anchored passage", async () => {
    const hintCue = (await verifyStatement("Jupiter is the largest planet.", "Jupiter is the largest planet. Not everyone agrees about Jupiter.")).row("Jupiter is the largest planet.");
    assert.deepStrictEqual(hintCue, { verdict: "corroborated", negationCues: 0, quotes: ["anchored:Jupiter is the largest planet.", "hint:Not everyone agrees about Jupiter."] });

    const anchoredCue = (await verifyStatement("Jupiter is the largest planet.", "Jupiter is not the largest planet.")).row("Jupiter is the largest planet.");
    assert.deepStrictEqual(anchoredCue, { verdict: "contradicted", negationCues: 1, quotes: ["anchored:Jupiter is not the largest planet."] });
  });

  it("--max-chars trims passages without losing pointer grades", async () => {
    const statement = "Jupiter is the largest planet. Mars is the largest planet.";
    const LONG = `Jupiter notes follow ${"detail ".repeat(30)}`;
    const content = `Jupiter is the largest planet. ${LONG}`;
    const full = (await verifyStatement(statement, content)).pack;
    const { pack, row } = await verifyStatement(statement, content, ["--max-chars", String(measurePayload(full) - 20)]);
    assert.ok(pack.compaction, "budget fired");
    assert.deepStrictEqual(pack.sources[0].passages.map((p) => p.quote), ["Jupiter is the ", LONG.slice(0, Math.floor(LONG.length / 2))]);
    assert.deepStrictEqual(row("Mars is the largest planet."), { verdict: "unresolved", negationCues: 0, quotes: ["hint:Jupiter is the "] });
    assert.deepStrictEqual(row("Jupiter is the largest planet."), { verdict: "corroborated", negationCues: 0, quotes: ["anchored:Jupiter is the ", `hint:${LONG.slice(0, Math.floor(LONG.length / 2))}`] });
    const { compaction, ...canonical } = pack;
    assert.ok(compaction.ref);
    assert.deepStrictEqual(decodeInvestigationPack(pack), canonical);
  });
});
