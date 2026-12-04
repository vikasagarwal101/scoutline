/**
 * Registry-derived doc-completeness pin (#88).
 *
 * #79's lopsided doc syncs happened because no gate tied architecture.md
 * and SKILL.md provider tables to PROVIDER_IDS. you-docs.test.js pins a
 * hardcoded --provider enumeration; this file derives the expected set
 * from the registry so a provider that lands without its table/matrix
 * cell fails the gate.
 *
 * Cell-level capability derivation is out of scope: table presence is
 * the class #79 demonstrated.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import { PROVIDER_IDS } from "../dist/providers/types.js";
import {
  PROVIDER_LABELS as PROVIDER_MATRIX_LABELS,
  SHARED_PROVIDER_IDS,
  SHARED_PROVIDER_FLAG_IDS,
} from "../dist/providers/catalog.js";

const architecture = fs.readFile(new URL("../../../docs/architecture.md", import.meta.url), "utf8");
const skillProvidersRef = fs.readFile(
  new URL("../skills/scoutline/references/providers.md", import.meta.url),
  "utf8",
);

function expectedMatrixHeader() {
  const labels = PROVIDER_IDS.map((id) => {
    const label = PROVIDER_MATRIX_LABELS[id];
    assert.ok(label, `PROVIDER_MATRIX_LABELS is missing ${id}`);
    return label;
  });
  return `| Capability | ${labels.join(" | ")} | Command |`;
}

function backtickIdsIn(text) {
  const ids = [];
  for (const match of text.matchAll(/\| `([a-z][a-z0-9-]*)` \|/g)) {
    ids.push(match[1]);
  }
  return ids;
}

describe("doc completeness — architecture.md and SKILL.md follow PROVIDER_IDS (#88)", () => {
  it("every registry id has a matrix label and no extra labels exist", () => {
    assert.deepEqual(
      Object.keys(PROVIDER_MATRIX_LABELS).sort(),
      [...PROVIDER_IDS].sort(),
      "PROVIDER_MATRIX_LABELS must be exactly the registry",
    );
  });

  it("architecture.md Built-in Providers table lists every registry id and no extras", async () => {
    const text = await architecture;
    const start = text.indexOf("### Built-in Providers");
    assert.ok(start >= 0, "architecture.md must have ### Built-in Providers");
    const next = text.indexOf("\n### ", start + 1);
    const section = text.slice(start, next > start ? next : undefined);
    const ids = backtickIdsIn(section);
    assert.deepEqual(
      ids,
      [...PROVIDER_IDS],
      "Built-in Providers table ids must match PROVIDER_IDS in registry order",
    );
  });

  it("architecture.md capability matrix header lists every registry display name", async () => {
    const text = await architecture;
    assert.ok(
      text.includes(expectedMatrixHeader()),
      `architecture.md capability matrix must include: ${expectedMatrixHeader()}`,
    );
  });

  it("skills/scoutline/references/providers.md capability matrix header lists every registry display name", async () => {
    const text = await skillProvidersRef;
    assert.ok(
      text.includes(expectedMatrixHeader()),
      `references/providers.md capability matrix must include: ${expectedMatrixHeader()}`,
    );
  });

  it("architecture.md capability matrix delimiter row has exactly one --- per column", async () => {
    const text = await architecture;
    const idx = text.indexOf(expectedMatrixHeader());
    assert.ok(idx >= 0, "architecture.md capability matrix header not found");
    const delimiter = text.slice(idx).split("\n")[1] ?? "";
    const cells = delimiter.split("|").map((c) => c).filter((c) => c !== "");
    assert.equal(
      cells.length,
      expectedMatrixHeader().split("|").length - 2,
      "delimiter row must have one cell per header column",
    );
    assert.ok(
      cells.every((c) => c === "---"),
      `architecture.md delimiter row cells must be exactly --- (no spaces): ${delimiter}`,
    );
  });
});

const troubleshooting = fs.readFile(
  new URL("../../../docs/troubleshooting.md", import.meta.url),
  "utf8",
);

describe("doc completeness — troubleshooting.md unknown-provider surfaces (#166 review)", () => {
  async function unknownProviderSection() {
    const text = await troubleshooting;
    const start = text.indexOf("## Unknown Provider ID");
    assert.ok(start >= 0, "troubleshooting.md must have ## Unknown Provider ID");
    const next = text.indexOf("\n## ", start + 1);
    return text.slice(start, next > start ? next : undefined);
  }

  it("fenced error example matches the built enumeration verbatim", async () => {
    const section = await unknownProviderSection();
    const expected = `Unknown provider "<value>". Accepted provider IDs: ${PROVIDER_IDS.join(", ")}.`;
    assert.ok(
      section.includes(expected),
      `troubleshooting.md fenced example must equal the built enumeration verbatim:\n${expected}`,
    );
  });

  it("prose acceptance sentence covers exactly the registry ids, in order", async () => {
    const section = await unknownProviderSection();
    // Extract the id sequence from the prose sentence (backticked ids
    // between "accept" and its closing period) — punctuation/backtick
    // wording may differ, the ID SET and ORDER may not.
    const sentence = section.match(/ accept ([^.]*?)\./);
    assert.ok(sentence, "prose acceptance sentence not found");
    const ids = [...sentence[1].matchAll(/`([a-z][a-z0-9-]*)`/g)].map((m) => m[1]);
    assert.deepEqual(
      ids,
      [...PROVIDER_IDS],
      "prose id sequence must equal PROVIDER_IDS in registry order",
    );
  });
});
const rootReadme = fs.readFile(new URL("../../../README.md", import.meta.url), "utf8");
const packageReadme = fs.readFile(new URL("../README.md", import.meta.url), "utf8");
const configuration = fs.readFile(
  new URL("../../../docs/configuration.md", import.meta.url),
  "utf8",
);

describe("doc completeness — README + configuration.md follow the shared provider set (#238)", () => {
  function sharedMatrixLabels() {
    return SHARED_PROVIDER_IDS.map((id) => {
      const label = PROVIDER_MATRIX_LABELS[id];
      assert.ok(label, `PROVIDER_MATRIX_LABELS is missing ${id}`);
      return label;
    });
  }

  function providerSelection(text, what) {
    const start = text.indexOf("## Provider Selection");
    assert.ok(start >= 0, `${what} must have ## Provider Selection`);
    const next = text.indexOf("\n## ", start + 1);
    return text.slice(start, next > start ? next : undefined);
  }

  function delimiterRow(text, header, what) {
    const idx = text.indexOf(header);
    assert.ok(idx >= 0, `${what} capability matrix must include header: ${header}`);
    return text.slice(idx).split("\n")[1] ?? "";
  }

  function assertDelimiterMatchesHeader(delimiter, header, what) {
    const headerCells = header.split("|").map((c) => c.trim()).filter((c) => c !== "");
    const cells = delimiter.split("|").map((c) => c.trim()).filter((c) => c !== "");
    assert.equal(
      cells.length,
      headerCells.length,
      `${what} capability matrix delimiter row must have one cell per header column`,
    );
    assert.ok(
      cells.every((c) => /^:?-+:?$/.test(c)),
      `${what} capability matrix delimiter row cells must all be delimiters: ${delimiter}`,
    );
  }

  it("root README Provider Selection enum matches the shared flag set", async () => {
    const section = providerSelection(await rootReadme, "root README");
    const expected = `--provider <${SHARED_PROVIDER_FLAG_IDS}>`;
    assert.ok(
      section.includes(expected),
      `root README Provider Selection must include ${expected}`,
    );
  });

  it("root README capability matrix header and delimiter match the shared registry", async () => {
    const text = await rootReadme;
    const header = `| Capability | ${sharedMatrixLabels().join(" | ")} | Command |`;
    assertDelimiterMatchesHeader(delimiterRow(text, header, "root README"), header, "root README");
  });

  it("package README Provider Selection enum matches the shared flag set", async () => {
    const section = providerSelection(await packageReadme, "package README");
    const expected = `--provider <${SHARED_PROVIDER_FLAG_IDS}>`;
    assert.ok(
      section.includes(expected),
      `package README Provider Selection must include ${expected}`,
    );
  });

  it("package README capability matrix header and delimiter match the shared registry", async () => {
    const text = await packageReadme;
    const header = `| Capability | ${sharedMatrixLabels().join(" | ")} | Notes |`;
    assertDelimiterMatchesHeader(
      delimiterRow(text, header, "package README"),
      header,
      "package README",
    );
  });

  it("configuration.md bracket enumerations equal SHARED_PROVIDER_IDS exactly (2 occurrences)", async () => {
    const text = await configuration;
    const matches = [...text.matchAll(/\[zai, [^\]]*\]/g)];
    const expected = `[${SHARED_PROVIDER_IDS.join(", ")}]`;
    assert.equal(
      matches.length,
      2,
      `configuration.md must have exactly 2 bracket enumerations, found ${matches.length}`,
    );
    for (const match of matches) {
      assert.equal(
        match[0],
        expected,
        "configuration.md bracket enumeration must equal SHARED_PROVIDER_IDS in registry order",
      );
    }
  });
});
