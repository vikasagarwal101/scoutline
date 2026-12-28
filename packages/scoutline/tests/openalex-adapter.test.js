/**
 * OpenAlex adapter — T4 RED tests (TASKS T4; DESIGN D2/D7/D10; PRD AC-3,
 * AC-6b, AC-7c, AC-7d).
 *
 * GROUND map (per describe below):
 *   - TASKS T4: "JSON client; abstract inverted-index reconstruct" /
 *     DESIGN D2 supplier table (openalex row: wire
 *     `https://api.openalex.org/works`, JSON; abstract reconstruct).
 *   - TASKS T4: "controls: author+year wire-consumed, venue reject
 *     (probe-closed: no name-based filter, D7), type wire-consumed" /
 *     DESIGN D7 table openalex column (`filter=raw_author_name.search:`,
 *     `filter=from_publication_date`+to, `filter=type:`, venue reject) +
 *     D7 venue ruling (display_name.search 400s — honest
 *     UNSUPPORTED_OPTION, PRD AC-3).
 *   - TASKS T4: "type-VALUE mapping pin (D7 translation table column)" /
 *     DESIGN D7 audit round-2 table — openalex column rewrites article /
 *     preprint / book-chapter / dataset / review / other verbatim;
 *     conference-paper is REJECTED v1 (probe-closed: no such type value,
 *     DESIGN D10 type-vocabulary probe).
 *   - TASKS T4: "House `USER_AGENT` + `mailto=` param whenever no api_key
 *     is present (D2 politeness); tests assert the param on the wire" /
 *     DESIGN D2 politeness bullet.
 *   - TASKS T4: "inverted-index determinism pin" / PRD AC-7c
 *     (reconstruction deterministic and unit-pinned).
 *   - TASKS T4: "mapping pins, identity pins" / PRD AC-7d verbatim wire
 *     evidence (openalex works: id/doi/title/publication_year/authorships/
 *     primary_location/cited_by_count/abstract_inverted_index/open_access/
 *     type) and AC-6b (keyless "" fingerprint; keyed upgrade re-partitions
 *     — D4b note: keyed fingerprint = SHA-256 of the key, house method).
 *   - TASKS T4: "`diagnostics.ts` keyless probe (D2 round-3)" / DESIGN D2
 *     round-3 ruling (doctor probes every always-configured supplier; the
 *     probe is ONE minimal keyless wire call).
 *   - Registry flip: the T2 stub seat's create() throws ("not yet
 *     implemented"); T4 wires the real adapter (registry.ts import
 *     pattern — arXiv precedent).
 *
 * Tests import ../dist/... — verification order is build, then test.
 * No real network: transport fetch is injected (house pattern from
 * tests/arxiv-adapter.test.js).
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { Readable } from "node:stream";
import { MAX_BUFFERED_RESPONSE_BYTES } from "../dist/lib/bounded-body.js";
import { createOpenalexDescriptor } from "../dist/providers/openalex/adapter.js";
import { BUILT_IN_PROVIDER_DESCRIPTORS } from "../dist/providers/registry.js";
import { ApiError, AuthError, QuotaError, TimeoutError, UnsupportedOptionError, ValidationError } from "../dist/lib/errors.js";
import { executeProviderOperation } from "../dist/lib/execution.js";

// ---------------------------------------------------------------------------
// Fixture — real-shape OpenAlex works JSON (PRD AC-7d verbatim wire
// evidence column). Traps baked in on purpose: top-level `doi` in URL
// form (https://doi.org/… — bare DOI is the normalized house form),
// abstract_inverted_index with a REPEATED word occupying two positions,
// a null abstract on the second work (AC-7c honesty: absent, not
// fabricated), a null pdf_url on work 1 vs a set one on work 2.
// ---------------------------------------------------------------------------

const WORK_DEEP_LEARNING = {
  id: "https://openalex.org/W2756018616",
  doi: "https://doi.org/10.1038/nature12373",
  title: "Deep learning",
  publication_year: 2015,
  authorships: [
    {
      author_position: "first",
      author: { id: "https://openalex.org/A123", display_name: "Yann LeCun" },
    },
    {
      author_position: "last",
      author: { id: "https://openalex.org/A456", display_name: "Geoffrey Hinton" },
    },
  ],
  primary_location: {
    is_published: true,
    landing_page_url: "https://doi.org/10.1038/nature12373",
    pdf_url: null,
    source: {
      id: "https://openalex.org/S137773608",
      display_name: "Nature",
      type: "journal",
    },
  },
  cited_by_count: 44913,
  // "the cat sat on the mat" — "the" holds positions [0, 4]: the
  // reconstruction must place one word per position, not per token entry.
  abstract_inverted_index: { the: [0, 4], cat: [1], sat: [2], on: [3], mat: [5] },
  open_access: { is_oa: true, oa_status: "green" },
  type: "article",
  language: "en",
};

const WORK_GAT = {
  id: "https://openalex.org/W2100837266",
  doi: null,
  title: "Graph attention networks",
  publication_year: 2018,
  authorships: [
    {
      author_position: "first",
      author: { display_name: "Petar Veličković" },
    },
  ],
  primary_location: {
    landing_page_url: "https://arxiv.org/abs/1710.10903",
    pdf_url: "https://arxiv.org/pdf/1710.10903",
    source: {
      display_name: "arXiv (Cornell University Library)",
      type: "repository",
    },
  },
  cited_by_count: 8234,
  abstract_inverted_index: null,
  open_access: { is_oa: false, oa_status: "closed" },
  type: "preprint",
  language: "en",
};

const OPENALEX_SEARCH_RESPONSE = {
  meta: { count: 2, db_response_time_ms: 12, page: 1, per_page: 25 },
  results: [WORK_DEEP_LEARNING, WORK_GAT],
  group_by: [],
};

const OPENALEX_EMPTY_RESPONSE = { meta: { count: 0 }, results: [], group_by: [] };

/** OpenAlex get-by-PMID record (DESIGN D10 ruling 3: `filter=ids.pmid:` works). */
const WORK_BY_PMID = {
  ...WORK_DEEP_LEARNING,
  ids: {
    openalex: "https://openalex.org/W2756018616",
    doi: "https://doi.org/10.1038/nature12373",
    pmid: "https://pubmed.ncbi.nlm.nih.gov/23903748/",
  },
};

/** Response-like double for a JSON body (house pattern). */
function jsonResponse(obj) {
  const payload = JSON.stringify(obj);
  return {
    ok: true,
    status: 200,
    body: Readable.toWeb(Readable.from([Buffer.from(payload)])),
    json: async () => obj,
    text: async () => payload,
    headers: { get: () => null },
  };
}

/** Decoded full URL — query encoding (`:`→%3A) must not hide wire params. */
function decodedUrl(url) {
  return decodeURIComponent(String(url));
}

/** Build an adapter with an injected fetch that records every wire call. */
function makeAdapter(json = OPENALEX_SEARCH_RESPONSE, env = {}) {
  const calls = [];
  const descriptor = createOpenalexDescriptor({
    transport: {
      fetch: async (url, init) => {
        calls.push({ url: String(url), init });
        return jsonResponse(json);
      },
    },
  });
  return { adapter: descriptor.create({ env }), calls, descriptor };
}

// ---------------------------------------------------------------------------
// Registry flip — the T2 stub seat must become the real adapter
// ---------------------------------------------------------------------------

describe("openalex registry wiring — T2 stub seat flips to the real adapter", () => {
  it("BUILT_IN_PROVIDER_DESCRIPTORS openalex descriptor creates an adapter (stub seat throws)", () => {
    // GROUND: TASKS T4 adapter bullet; registry.ts import pattern
    // (arXiv precedent). The T2 seat's create() throws "not yet
    // implemented"; after T4 the registry must carry the real
    // providers/openalex/adapter.js descriptor.
    const seat = BUILT_IN_PROVIDER_DESCRIPTORS.find((d) => d.id === "openalex");
    assert.ok(seat, "openalex descriptor must be in BUILT_IN_PROVIDER_DESCRIPTORS");
    const adapter = seat.create({ env: {} });
    assert.ok(
      adapter.science,
      "openalex adapter must expose the science slot (ProviderAdapter.science)",
    );
    assert.ok(adapter.science.search, "science.search capability must exist");
    assert.ok(adapter.science.get, "science.get capability must exist");
    assert.ok(adapter.diagnostics, "diagnostics capability must exist (D2 round-3)");
  });

  it('openalex upgrade key model: credentialEnvVars is exactly ["OPENALEX_API_KEY"] (D2)', () => {
    // GROUND: DESIGN D2 credentialEnvVars bullet — openalex carries the
    // optional OPENALEX_API_KEY upgrade; keyless trio carry [].
    const { descriptor } = makeAdapter();
    assert.deepEqual(descriptor.credentialEnvVars, ["OPENALEX_API_KEY"]);
    assert.equal(
      descriptor.isConfigured({}),
      true,
      "keyless-by-default supplier is configured with an empty env",
    );
  });
});

// ---------------------------------------------------------------------------
// Controls — author+year+type wire-consumed, venue rejected (D7)
// ---------------------------------------------------------------------------

describe("openalex search validate/invoke — controls on the wire (TASKS T4; DESIGN D7; PRD AC-3)", () => {
  it("venue is REJECTED at validate with UnsupportedOptionError before any transport call (probe-closed)", () => {
    // GROUND: TASKS T4 "venue reject (probe-closed: no name-based
    // filter, D7)"; DESIGN D7 venue ruling — OpenAlex has NO name-based
    // venue filter (display_name.search 400s on every variant), so the
    // honest v1 behavior is rejection at validation, never
    // accept-and-drop and never post-filter (PRD AC-3).
    const { adapter, calls } = makeAdapter();
    assert.ok(adapter.science);
    assert.throws(
      () => adapter.science.search.validate({ query: "attention", controls: { venue: "Nature" } }),
      (e) =>
        e instanceof UnsupportedOptionError && e.provider === "openalex" && e.option === "venue",
      "controls.venue must be rejected",
    );
    assert.equal(calls.length, 0, "validation must reject before any transport call");
  });

  it("author + year + type are wire-consumed together on the OpenAlex filter param", async () => {
    // GROUND: TASKS T4 "controls: author+year wire-consumed … type
    // wire-consumed"; DESIGN D7 table openalex column:
    // `filter=raw_author_name.search:`, `filter=from_publication_date` +
    // to, `filter=type:`. One search = one logical query = one wire call.
    const { adapter, calls } = makeAdapter();
    await adapter.science.search.invoke({
      query: "attention",
      controls: { author: "Vaswani", year: "2018:2022", type: "article" },
    });
    assert.equal(calls.length, 1, "exactly one wire call per search invoke");
    const wireUrl = new URL(calls[0].url);
    assert.equal(
      wireUrl.origin + wireUrl.pathname,
      "https://api.openalex.org/works",
      "OpenAlex wire base URL (DESIGN D2 supplier table)",
    );
    assert.ok(decodedUrl(calls[0].url).includes("attention"), "query rides the wire");
    const wire = decodedUrl(calls[0].url);
    assert.ok(
      wire.includes("raw_author_name.search:Vaswani"),
      "author control maps to raw_author_name.search (D7)",
    );
    assert.ok(
      wire.includes("from_publication_date:2018") &&
        wire.includes("to_publication_date:2022-12-31"),
      "year range maps to from/to publication date (D7)",
    );
    assert.ok(wire.includes("type:article"), "type control maps to type filter (D7)");
  });

  it("comma inside author value stays in the search text unquoted (#620)", async () => {
    // GROUND: #620 — OpenAlex search filters (incl. raw_author_name.search)
    // are exempt from comma-quoting; asserting the decoded `filter` param
    // accepts either `%2C` or a raw comma while rejecting added quotes.
    const { adapter, calls } = makeAdapter();
    await adapter.science.search.invoke({
      query: "attention",
      controls: { author: "Smith, John" },
    });
    assert.equal(calls.length, 1, "exactly one wire call per search invoke");
    assert.equal(
      new URL(calls[0].url).searchParams.get("filter"),
      "raw_author_name.search:Smith, John",
      "comma stays inside the search text without quotes",
    );
  });

  it("comma inside author value with year and type stays unquoted inside one filter (#620)", async () => {
    // GROUND: #620 — only the year and type boundaries introduce the other
    // filters; the comma inside `author` must remain part of the search text.
    const { adapter, calls } = makeAdapter();
    await adapter.science.search.invoke({
      query: "attention",
      controls: { author: "Smith, John", year: "2020", type: "article" },
    });
    assert.equal(calls.length, 1, "exactly one wire call per search invoke");
    assert.equal(
      new URL(calls[0].url).searchParams.get("filter"),
      "raw_author_name.search:Smith, John,from_publication_date:2020-01-01,to_publication_date:2020-12-31,type:article",
      "only year and type introduce adjacent filters; author comma stays unquoted",
    );
  });

  it("single-year control maps to the same-year from/to pair", async () => {
    // GROUND: DESIGN D7 year row ("filter=from_publication_date + to");
    // PRD AC-7b single year "2020" is one of the two closed forms.
    const { adapter, calls } = makeAdapter();
    await adapter.science.search.invoke({
      query: "attention",
      controls: { year: "2020" },
    });
    const wire = decodedUrl(calls[0].url);
    assert.ok(wire.includes("from_publication_date:2020"), "single year → from");
    assert.ok(
      wire.includes("to_publication_date:2020-12-31"),
      "single year → to (closed form, full year)",
    );
  });

  it("an empty query and a reversed year range throw ValidationError through the adapter's validate", () => {
    // GROUND: DESIGN D1 shared validator (query non-whitespace; year
    // closed forms) reached through the adapter's validate delegation.
    const { adapter } = makeAdapter();
    assert.doesNotThrow(() => adapter.science.search.validate({ query: "attention" }));
    assert.throws(
      () => adapter.science.search.validate({ query: "   " }),
      (e) => e instanceof ValidationError,
    );
    assert.throws(
      () =>
        adapter.science.search.validate({ query: "attention", controls: { year: "2022:2018" } }),
      (e) => e instanceof ValidationError,
      "reversed range is rejected at validate (PRD AC-7b)",
    );
  });
});

// ---------------------------------------------------------------------------
// Type VALUE translation — D7 round-2 table, openalex column
// ---------------------------------------------------------------------------

describe("openalex type-VALUE mapping (TASKS T4; DESIGN D7 translation table; PRD AC-7)", () => {
  it("union vocabulary maps to the openalex wire literals column", async () => {
    // GROUND: TASKS T4 "type-VALUE mapping pin (D7 translation table
    // column)". Unlike the other controls, the type VALUE is rewritten
    // per supplier (AC-7d discipline applied to type VALUES). OpenAlex
    // column: article→article, preprint→preprint, chapter→book-chapter,
    // dataset→dataset, review→review, other→other.
    const cases = [
      ["article", "type:article"],
      ["preprint", "type:preprint"],
      ["chapter", "type:book-chapter"],
      ["dataset", "type:dataset"],
      ["review", "type:review"],
      ["other", "type:other"],
    ];
    for (const [unionValue, wireLiteral] of cases) {
      const { adapter, calls } = makeAdapter();
      await adapter.science.search.invoke({
        query: "attention",
        controls: { type: unionValue },
      });
      assert.ok(
        decodedUrl(calls[0].url).includes(wireLiteral),
        `union type "${unionValue}" must map to wire literal "${wireLiteral}"`,
      );
    }
  });

  it("conference-paper is REJECTED v1 — the openalex type vocabulary carries no such value (probe-closed)", () => {
    // GROUND: DESIGN D7 translation table openalex conference-paper cell
    // + DESIGN D10 type-vocabulary probe ("NO conference-paper, NO
    // proceedings-article → conference-paper rejected by openalex").
    // Honest UNSUPPORTED_OPTION, never silent narrowing (PRD AC-3).
    const { adapter, calls } = makeAdapter();
    assert.throws(
      () =>
        adapter.science.search.validate({
          query: "attention",
          controls: { type: "conference-paper" },
        }),
      (e) =>
        e instanceof UnsupportedOptionError && e.provider === "openalex" && e.option === "type",
      "conference-paper must be rejected for openalex",
    );
    assert.equal(calls.length, 0, "rejection happens at validate, before transport");
  });
});

// ---------------------------------------------------------------------------
// Mapping pins — ScienceWork field-for-field (PRD AC-7d)
// ---------------------------------------------------------------------------

describe("openalex search invoke — JSON mapping to ScienceWork (TASKS T4; DESIGN D1/D2; PRD AC-7d)", () => {
  it("maps work 1 field-for-field: title, url, bare doi, authors, year, venue, summary, citationCount, openAccess, type, language", async () => {
    const { adapter, calls } = makeAdapter();
    const works = await adapter.science.search.invoke({ query: "deep learning" });
    assert.equal(calls.length, 1, "exactly one wire call per search invoke");
    assert.equal(works.length, 2, "both fixture results parse");

    const w = works[0];
    assert.equal(w.title, "Deep learning");
    // Landing page is the work's url (DESIGN D1 required field).
    assert.equal(w.url, "https://doi.org/10.1038/nature12373");
    // Top-level `doi` arrives in URL form; the normalized house form is
    // the BARE DOI (round-trips parseScienceIdentifier / science get).
    assert.equal(w.identifiers?.doi, "10.1038/nature12373");
    assert.deepEqual(w.authors, ["Yann LeCun", "Geoffrey Hinton"]);
    assert.equal(w.year, 2015, "publication_year → year");
    assert.equal(w.venue, "Nature", "primary_location.source.display_name → venue");
    assert.equal(w.summary, "the cat sat on the mat", "abstract_inverted_index reconstruct");
    assert.equal(w.citationCount, 44913, "cited_by_count → citationCount (AC-7d wire pin)");
    assert.equal(w.openAccess, true, "open_access.is_oa → openAccess");
    assert.equal(w.type, "article");
    assert.equal(w.language, "en");
    // AC-7c honesty teeth: absent supplier fields stay ABSENT, not
    // undefined-valued keys surviving a deepEqual.
    assert.equal(Object.hasOwn(w, "pdfUrl"), false, "pdf_url null → pdfUrl key absent");
    assert.equal(Object.hasOwn(w, "updated"), false, "openalex carries no updated → key absent");
  });

  it("maps work 2: pdfUrl present when pdf_url is set; summary honestly absent on null abstract (AC-7c)", async () => {
    const { adapter } = makeAdapter();
    const works = await adapter.science.search.invoke({ query: "graph attention" });
    const w = works[1];
    assert.equal(w.title, "Graph attention networks");
    assert.equal(w.pdfUrl, "https://arxiv.org/pdf/1710.10903", "primary_location.pdf_url → pdfUrl");
    assert.equal(
      Object.hasOwn(w, "summary"),
      false,
      "abstract_inverted_index null → summary key absent, never fabricated (AC-7c)",
    );
    assert.equal(
      Object.hasOwn(w.identifiers ?? {}, "doi"),
      false,
      "doi null → no phantom identifiers.doi",
    );
    assert.equal(w.openAccess, false);
    assert.deepEqual(w.authors, ["Petar Veličković"], "unicode author names survive");
  });

  it("non-record results[] entries are dropped, never coerced into phantom works (#148)", async () => {
    // GROUND: sibling precedent — crossref `items.filter(isRecord)`,
    // europepmc `.map(...).filter(defined)`. A malformed supplier entry
    // (null / scalar) is not a work: it must be SKIPPED, never mapped
    // through `?? {}` into a phantom {title:"",url:""} row that pollutes
    // every consumer downstream. An EMPTY RECORD `{}` (#148 review) is
    // an object, so the pre-map record check passes it — only a post-map
    // drop of fully-empty rows (a real work always carries `id` → a
    // non-empty url) catches it.
    const { adapter } = makeAdapter({
      meta: { count: 3 },
      results: [null, "scalar", {}, WORK_DEEP_LEARNING],
    });
    const works = await adapter.science.search.invoke({ query: "deep learning" });
    assert.equal(works.length, 1, "only the record entry survives the filter");
    assert.equal(works[0].title, "Deep learning");
    assert.ok(
      !works.some((w) => w.title === "" && w.url === ""),
      "no phantom {title:'',url:''} work (#148)",
    );
  });

  it("a results:[] response maps to an empty array", async () => {
    const { adapter } = makeAdapter(OPENALEX_EMPTY_RESPONSE);
    const works = await adapter.science.search.invoke({ query: "nonexistenttermxyz" });
    assert.deepEqual(works, []);
  });

  it("a top-level ARRAY payload is read as the work list (#165)", async () => {
    // GROUND: #165 — openalexResults bails on !isRecord, so a top-level
    // array payload returned [] and the search yielded zero works.
    // Defensive only (no observed wire shape): the array itself is the
    // work list; each entry flows the normal normalize path.
    const { adapter } = makeAdapter([WORK_DEEP_LEARNING, WORK_GAT]);
    const works = await adapter.science.search.invoke({ query: "attention" });
    assert.equal(works.length, 2, "both array entries normalize into works");
    assert.equal(works[0].title, "Deep learning");
    assert.equal(works[1].title, "Graph attention networks");
  });
});

// ---------------------------------------------------------------------------
// Inverted-index determinism (AC-7c)
// ---------------------------------------------------------------------------

describe("openalex abstract_inverted_index reconstruction — deterministic (TASKS T4; PRD AC-7c)", () => {
  it("repeated words occupy their positions; two independent parses deepEqual", async () => {
    // GROUND: TASKS T4 "inverted-index determinism pin"; PRD AC-7c —
    // "OpenAlex abstract-inverted-index reconstruction is deterministic
    // and unit-pinned". The fixture's "the" occupies [0, 4]: a
    // token-entry-ordered reconstruction would produce "the the cat sat
    // on mat"-class corruption; only position-ordered output yields the
    // exact sentence.
    const { adapter } = makeAdapter();
    const first = await adapter.science.search.invoke({ query: "deep learning" });
    const second = await adapter.science.search.invoke({ query: "deep learning" });
    assert.equal(first[0].summary, "the cat sat on the mat");
    assert.deepEqual(second[0].summary, first[0].summary);
    assert.deepEqual(second, first, "two parses of the same index are identical");
  });
});

// ---------------------------------------------------------------------------
// science get — DOI and PMID (DESIGN D10 ruling 3)
// ---------------------------------------------------------------------------

describe("openalex get — DOI and PMID identifiers (TASKS T4; DESIGN D10 ruling 3; PRD AC-2/AC-4b)", () => {
  it("get by bare DOI: one wire call addressing the DOI, one normalized work", async () => {
    // GROUND: DESIGN D10 ruling 3 — DOI direct get verified live
    // (`works/doi:10.1038/nature12373` returns the record); DOI routes
    // to openalex. One identifier-addressed call, not a search.
    const { adapter, calls } = makeAdapter(WORK_DEEP_LEARNING);
    const work = await adapter.science.get.invoke({ identifier: "10.1038/nature12373" });
    assert.equal(calls.length, 1, "exactly one wire call for get");
    assert.equal(
      new URL(calls[0].url).pathname,
      "/works/doi:10.1038/nature12373",
      "DOI get addresses the entity route works/doi:<doi> (D10 ruling 3), not worksdoi:<doi>",
    );
    assert.equal(work.title, "Deep learning");
    assert.equal(work.identifiers?.doi, "10.1038/nature12373");
  });

  it("an EMPTY abstract_inverted_index leaves summary absent, not empty-string (review)", async () => {
    // GROUND: AC-7c — absent supplier fields stay absent. An empty
    // index reconstructs to "" and must be treated as NO abstract
    // (the old guard only rejected undefined and wrote summary: "").
    const emptyIndex = { ...WORK_DEEP_LEARNING, abstract_inverted_index: {} };
    const { adapter } = makeAdapter({ meta: {}, results: [emptyIndex] });
    const works = await adapter.science.search.invoke({ query: "deep" });
    assert.equal(
      Object.hasOwn(works[0], "summary"),
      false,
      "empty inverted index → summary honestly absent (AC-7c)",
    );
  });

  it("a hostile huge inverted-index position neither hangs nor corrupts the abstract (review round 6)", async () => {
    // Review: positions were used as array indexes — a value like 1e9
    // allocated a billion-slot sparse array and pinned the process.
    // Collection + sort must stay bounded and simply drop unsafe slots.
    const hostile = {
      ...WORK_DEEP_LEARNING,
      abstract_inverted_index: {
        Attention: [0, 1_000_000_000],
        All: [1],
        Beyond: [Number.MAX_SAFE_INTEGER + 1],
      },
    };
    const { adapter } = makeAdapter({ meta: {}, results: [hostile] });
    const works = await adapter.science.search.invoke({ query: "deep" });
    // A huge-but-safe position is kept (sorted, bounded work — no
    // billion-slot array); an unsafe (non-integer-representable)
    // position is dropped outright.
    assert.equal(
      works[0].summary,
      "Attention All Attention",
      "huge-but-safe positions reconstruct in order without hanging",
    );
    assert.ok(
      !works[0].summary.includes("Beyond"),
      "unsafe positions are dropped",
    );
  });

  it("get percent-encodes URL-delimiter characters in the DOI route (review)", async () => {
    // Review: a DOI suffix containing `?` or `#` truncated or rerouted
    // the entity path via `new URL`. The route must carry them
    // percent-encoded; the `doi:` prefix colon stays readable.
    const { adapter, calls } = makeAdapter(WORK_DEEP_LEARNING);
    await adapter.science.get.invoke({ identifier: "10.1038/nature12373?fig#1" });
    assert.equal(calls.length, 1);
    assert.equal(
      new URL(calls[0].url).pathname,
      "/works/doi:10.1038/nature12373%3Ffig%231",
      "DOI route delimiters must ride percent-encoded",
    );
  });

  it("get by numeric PMID: ids.pmid filter on the wire, pmid identifier normalized (D10 ruling 3)", async () => {
    // GROUND: DESIGN D10 ruling 3 — `filter=ids.pmid:23903748` verified
    // live (count=1, correct record); PMID routes to openalex. The
    // pubmed URL form of ids.pmid normalizes to the bare numeric PMID
    // (round-trips the AC-4b grammar).
    // Wrapped in the live response envelope (review): the real API
    // answers a filter query with { meta, results }; the DOI fixture
    // stays bare (the bare-record fallback is itself pinned).
    const { adapter, calls } = makeAdapter({ meta: {}, results: [WORK_BY_PMID] });
    const work = await adapter.science.get.invoke({ identifier: "23903748" });
    assert.equal(calls.length, 1, "exactly one wire call for get");
    const href = decodedUrl(calls[0].url);
    assert.ok(
      href.includes("ids.pmid:23903748"),
      "PMID get addresses the ids.pmid filter (D10 verified wire)",
    );
    assert.equal(work.title, "Deep learning");
    assert.equal(work.identifiers?.pmid, "23903748", "bare numeric pmid, not the pubmed URL form");
  });

  it("validate accepts DOI and PMID; out-of-grammar identifiers throw ValidationError", () => {
    // GROUND: DESIGN D1 shared get validator; D10 ruling 3 id routing.
    const { adapter } = makeAdapter();
    assert.doesNotThrow(() => adapter.science.get.validate({ identifier: "10.1038/nature12373" }));
    assert.doesNotThrow(() => adapter.science.get.validate({ identifier: "23903748" }));
    assert.throws(
      () => adapter.science.get.validate({ identifier: "doi:10.1038/nature12373" }),
      (e) => e instanceof ValidationError,
      "prefixed doi: is outside the bare grammar",
    );
    assert.throws(
      () => adapter.science.get.validate({ identifier: "not-an-identifier" }),
      (e) => e instanceof ValidationError,
    );
  });
});

// ---------------------------------------------------------------------------
// Cache identity — keyless "" and keyed SHA-256 re-partition (AC-6b)
// ---------------------------------------------------------------------------

describe('openalex cache identity — keyless "" and keyed re-partition (TASKS T4; DESIGN D1 + D4b note; PRD AC-6b)', () => {
  it('keyless: supplier openalex, capability science.search, fingerprint "", request echoed', () => {
    // GROUND: DESIGN D4b note — keyless `""` fingerprint is the seed-18
    // Q4 ruling (keyless responses are user-independent).
    const { adapter } = makeAdapter();
    const request = { query: "attention", controls: {} };
    const identity = adapter.science.search.cacheIdentity(request);
    assert.equal(identity.supplier, "openalex");
    assert.equal(identity.capability, "science.search");
    assert.equal(identity.credentialFingerprint, "");
    assert.deepEqual(identity.request, request);
  });

  it("keyed: fingerprint is the SHA-256 hex of OPENALEX_API_KEY — keyless and keyed partitions differ (AC-6b)", () => {
    // GROUND: DESIGN D4b note — "When a KEY is present, fingerprint =
    // SHA-256 of the key, house method"; PRD AC-6b — keyed upgrades
    // re-partition. The env key flows through the descriptor's
    // create({ env }) context.
    const key = "test-openalex-key";
    const keyed = makeAdapter(OPENALEX_SEARCH_RESPONSE, { OPENALEX_API_KEY: key }).adapter;
    const keyless = makeAdapter(OPENALEX_SEARCH_RESPONSE, {}).adapter;
    const expected = createHash("sha256").update(key).digest("hex");
    assert.equal(
      keyed.science.search.cacheIdentity({ query: "attention" }).credentialFingerprint,
      expected,
    );
    assert.equal(
      keyless.science.search.cacheIdentity({ query: "attention" }).credentialFingerprint,
      "",
    );
    assert.notEqual(
      keyed.science.search.cacheIdentity({ query: "attention" }).credentialFingerprint,
      keyless.science.search.cacheIdentity({ query: "attention" }).credentialFingerprint,
      "keyed upgrade must re-partition (AC-6b)",
    );
  });

  it('get identity: capability science.get, fingerprint "", identifier echoed', () => {
    const { adapter } = makeAdapter();
    const identity = adapter.science.get.cacheIdentity({ identifier: "10.1038/nature12373" });
    assert.equal(identity.supplier, "openalex");
    assert.equal(identity.capability, "science.get");
    assert.equal(identity.credentialFingerprint, "");
    assert.deepEqual(identity.request, { identifier: "10.1038/nature12373" });
  });
});

// ---------------------------------------------------------------------------
// Politeness — house USER_AGENT always; mailto only when keyless (D2)
// ---------------------------------------------------------------------------

describe("openalex wire politeness — house USER_AGENT + keyless mailto (TASKS T4; DESIGN D2 politeness)", () => {
  it("keyless request: house User-Agent rides and the mailto= param is present on the wire", async () => {
    // GROUND: TASKS T4 "House `USER_AGENT` + `mailto=` param whenever no
    // api_key is present (D2 politeness); tests assert the param on the
    // wire"; DESIGN D2 — every science client sends the house
    // `scoutline/${VERSION}` UA; openalex additionally appends mailto
    // whenever no api_key is present.
    const { adapter, calls } = makeAdapter();
    await adapter.science.search.invoke({ query: "attention" });
    assert.equal(calls.length, 1);
    const headers = calls[0].init?.headers ?? {};
    const ua = headers["User-Agent"];
    assert.ok(
      typeof ua === "string" && ua.startsWith("scoutline/"),
      "house USER_AGENT on the wire",
    );
    const wireUrl = new URL(calls[0].url);
    assert.ok(
      typeof wireUrl.searchParams.get("mailto") === "string" &&
        wireUrl.searchParams.get("mailto") !== "",
      "mailto= param present and non-empty when keyless (D2 politeness)",
    );
    assert.equal(calls[0].init?.method ?? "GET", "GET");
  });

  it("keyed request (OPENALEX_API_KEY): api_key rides the wire and mailto is absent", async () => {
    // GROUND: DESIGN D2 politeness bullet — mailto applies "whenever no
    // api_key is present"; the upgrade key replaces the politeness
    // param. The key must ride the WIRE (query param), not a header
    // invention — OpenAlex consumes api_key as a query param.
    const { adapter, calls } = makeAdapter(OPENALEX_SEARCH_RESPONSE, {
      OPENALEX_API_KEY: "test-openalex-key",
    });
    await adapter.science.search.invoke({ query: "attention" });
    assert.equal(calls.length, 1);
    const wireUrl = new URL(calls[0].url);
    assert.equal(
      wireUrl.searchParams.get("api_key"),
      "test-openalex-key",
      "api_key rides the wire as a query param",
    );
    assert.equal(
      wireUrl.searchParams.get("mailto"),
      null,
      "mailto is the keyless politeness param only",
    );
  });
});

// ---------------------------------------------------------------------------
// Diagnostics — keyless bounded probe smoke (D2 round-3)
// ---------------------------------------------------------------------------

describe("openalex diagnostics — keyless bounded probe (TASKS T4; DESIGN D2 round-3; PRD AC-5)", () => {
  it("probe:false resolves without touching the network", async () => {
    const { adapter, calls } = makeAdapter();
    await adapter.diagnostics.invoke({ probe: false });
    assert.equal(calls.length, 0);
  });

  it("probe:true makes exactly ONE keyless wire call exercising the SEARCH surface, politeness included", async () => {
    // GROUND: DESIGN D2 round-3 — doctor probes every always-configured
    // supplier; the probe is ONE minimal keyless wire call on the
    // supplier's endpoint. #145: that call must ride the SEARCH surface
    // (`search=` + `per-page=1`), because anonymous OpenAlex SEARCH can
    // be 503-paused while the bare works list stays green — a
    // works-list-only probe reports capability health it never tested.
    // On an empty env the probe is keyless, so the politeness posture
    // (house UA + mailto) applies to it too.
    const { adapter, calls } = makeAdapter();
    await adapter.diagnostics.invoke({ probe: true });
    assert.equal(calls.length, 1, "exactly one wire call");
    const wireUrl = new URL(calls[0].url);
    assert.equal(
      wireUrl.origin + wireUrl.pathname,
      "https://api.openalex.org/works",
      "probe targets the works endpoint",
    );
    assert.ok(
      typeof wireUrl.searchParams.get("mailto") === "string" &&
        wireUrl.searchParams.get("mailto") !== "",
      "keyless probe carries the mailto politeness param",
    );
    // #145: the probe must ride the SEARCH surface — a bare works list
    // can stay green while anonymous search is 503-paused.
    assert.equal(
      wireUrl.searchParams.get("search"),
      "scoutline-doctor-probe",
      "probe exercises the search capability (search= is on the wire)",
    );
    // Review: the works API request parameter is `per-page` —
    // `per_page` is response metadata the server ignores.
    assert.equal(
      wireUrl.searchParams.get("per-page"),
      "1",
      "bounded probe rides the per-page request parameter",
    );
    assert.equal(
      wireUrl.searchParams.get("per_page"),
      null,
      "per_page (response-metadata name) must NOT be sent",
    );
  });

  it("#145: an anonymous 503 on the probe rejects the row — the probe rides the SEARCH surface", async () => {
    // GROUND: #145 — anonymous OpenAlex SEARCH may be 503-paused while
    // the bare works list stays green. The probe therefore rides the
    // search surface, and a 503 on THAT call must surface as a failed
    // row (ApiError 503 → the probe normalizer rethrows). Red during an
    // anonymous pause is INTENDED: the row reports capability health,
    // not connectivity.
    const probeCalls = [];
    const descriptor = createOpenalexDescriptor({
      transport: {
        fetch: async (url) => {
          probeCalls.push(String(url));
          return { ok: false, status: 503, text: async () => "" };
        },
      },
    });
    const adapter = descriptor.create({ env: {} });
    await assert.rejects(
      adapter.diagnostics.invoke({ probe: true }),
      (e) => e instanceof ApiError && e.statusCode === 503,
      "503 on the probe call rejects as ApiError(503) — a failed doctor row",
    );
    assert.equal(probeCalls.length, 1, "the probe issued the failing call itself");
    assert.equal(
      new URL(probeCalls[0]).searchParams.get("search"),
      "scoutline-doctor-probe",
      "the failing call was the SEARCH probe, not the bare works list",
    );
  });

  it("a failing probe rejects (never resolves silently)", async () => {
    const descriptor = createOpenalexDescriptor({
      transport: {
        fetch: async () => {
          throw new Error("boom");
        },
      },
    });
    const adapter = descriptor.create({ env: {} });
    await assert.rejects(adapter.diagnostics.invoke({ probe: true }));
  });
});

// ---------------------------------------------------------------------------
// 429 pin — keyless rate-limit must surface as QuotaError, not ApiError (D4b)
// ---------------------------------------------------------------------------

describe("OpenAlex non-429 status mapping (deep-review pin — current mapping, as-is)", () => {
  // PENDING (owner ruling): the 429 REMEDY message ("a free key raises
  // the limit") is owner-ruled out of scope here; this describe pins
  // only the honest-class mapping of the OTHER statuses so a future
  // change cannot silently reclassify them.
  function statusDescriptor(status) {
    return createOpenalexDescriptor({
      transport: {
        fetch: async () => ({ ok: false, status, text: async () => "" }),
      },
    });
  }

  it("a 503 response rejects with ApiError and statusCode 503 (5xx → ApiError, not QuotaError)", async () => {
    const adapter = statusDescriptor(503).create({ env: {} });
    await assert.rejects(
      adapter.science.search.invoke({ query: "x" }),
      (e) => e instanceof ApiError && e.statusCode === 503,
      "5xx keeps the documented ApiError class with the real status",
    );
  });

  it("the 503 message carries the ruling remedy text", async () => {
    // Owner ruling: anonymous search may be paused under load — the
    // free API key via `scoutline init` restores it.
    const adapter = statusDescriptor(503).create({ env: {} });
    await assert.rejects(adapter.science.search.invoke({ query: "x" }), (e) => {
      assert.ok(e instanceof ApiError);
      assert.match(
        e.message,
        /anonymous search may be paused under load/,
        "the remedy rides the message",
      );
      assert.match(e.message, /scoutline init/, "the remedy names the init path");
      return true;
    });
  });

  it("a 500 response rejects with ApiError (generic server error, real status preserved)", async () => {
    const adapter = statusDescriptor(500).create({ env: {} });
    await assert.rejects(
      adapter.science.search.invoke({ query: "x" }),
      (e) => e instanceof ApiError && e.statusCode === 500,
    );
  });

  it("401 → AuthError; 504 → TimeoutError — the neighboring documented classes stay put", async () => {
    const auth = statusDescriptor(401).create({ env: {} });
    await assert.rejects(
      auth.science.search.invoke({ query: "x" }),
      (e) => e instanceof AuthError,
    );
    const slow = statusDescriptor(504).create({ env: {} });
    await assert.rejects(
      slow.science.search.invoke({ query: "x" }),
      (e) => e instanceof TimeoutError,
    );
  });
});

describe("OpenAlex 429 — keyless rate limit maps to QuotaError (DESIGN D4b honest class)", () => {
  it("a 429 response rejects with QuotaError and statusCode 429 on search invoke", async () => {
    const descriptor = createOpenalexDescriptor({
      transport: {
        fetch: async () => ({ ok: false, status: 429, text: async () => "" }),
      },
    });
    const adapter = descriptor.create({ env: {} });
    await assert.rejects(
      adapter.science.search.invoke({ query: "x" }),
      (e) => e instanceof QuotaError && e.statusCode === 429,
    );
  });
});

/** Case-insensitive Headers double mirroring the fetch `Headers` contract. */
function headersOf(values = {}) {
  const lower = new Map();
  for (const [key, value] of Object.entries(values)) {
    lower.set(key.toLowerCase(), value);
  }
  return {
    get(name) {
      const hit = lower.get(String(name).toLowerCase());
      return hit === undefined ? null : hit;
    },
  };
}


// ---------------------------------------------------------------------------
// Retry-After / rate-limit header seam — Lane P P2 (#186)
// ---------------------------------------------------------------------------

describe("OpenAlex retry-hint seam — status-map site reads the Response headers (#186 P2)", () => {
  // GROUND: OpenAlex documents `X-RateLimit-Reset` as SECONDS UNTIL RESET
  // (relative, midnight UTC) on every response; it documents no
  // `Retry-After`. The emitter form pinned here is the DOCUMENTED one —
  // `X-RateLimit-Reset` — plus a `Retry-After` variant that proves the
  // parser/transport seam handles the RFC form too. #186 is about the
  // executor honoring hints; these pins are the producer end.
  function hintDescriptor(status, headers) {
    return createOpenalexDescriptor({
      transport: {
        fetch: async () => ({ ok: false, status, headers, text: async () => "" }),
      },
    });
  }

  it("a 503 with X-RateLimit-Reset: 2 surfaces retryAfterMs 2000 on the ApiError", async () => {
    const adapter = hintDescriptor(503, headersOf({ "X-RateLimit-Reset": "2" })).create({ env: {} });
    await assert.rejects(
      adapter.science.search.invoke({ query: "x" }),
      (e) => {
        assert.ok(e instanceof ApiError, "503 keeps the documented ApiError class");
        assert.equal(e.statusCode, 503);
        assert.equal(e.retryAfterMs, 2000, "relative reset seconds convert to ms");
        return true;
      },
    );
  });

  it("a 503 with the RFC Retry-After: 2 form surfaces retryAfterMs 2000 (seam pin — OpenAlex does not document it)", async () => {
    const adapter = hintDescriptor(503, headersOf({ "Retry-After": "2" })).create({ env: {} });
    await assert.rejects(
      adapter.science.search.invoke({ query: "x" }),
      (e) => {
        assert.ok(e instanceof ApiError);
        assert.equal(e.retryAfterMs, 2000, "the RFC delta-seconds form rides the same seam");
        return true;
      },
    );
  });

  it("the hint is ADDITIVE — the pinned 503 remedy message is byte-identical with and without a hint", async () => {
    const withoutHint = hintDescriptor(503, headersOf({})).create({ env: {} });
    const withHint = hintDescriptor(503, headersOf({ "X-RateLimit-Reset": "2" })).create({ env: {} });
    let bare;
    let hinted;
    await assert.rejects(withoutHint.science.search.invoke({ query: "x" }), (e) => {
      bare = e;
      return true;
    });
    await assert.rejects(withHint.science.search.invoke({ query: "x" }), (e) => {
      hinted = e;
      return true;
    });
    assert.equal(hinted.message, bare.message, "the remedy text is unchanged by the hint");
    assert.match(bare.message, /anonymous search may be paused under load/);
  });

  it("a 429 with X-RateLimit-Reset: 3600 surfaces retryAfterMs 3600000 on the QuotaError (informational only)", async () => {
    const adapter = hintDescriptor(429, headersOf({ "X-RateLimit-Reset": "3600" })).create({ env: {} });
    await assert.rejects(
      adapter.science.search.invoke({ query: "x" }),
      (e) => {
        assert.ok(e instanceof QuotaError, "the honest 429 class is unchanged");
        assert.equal(e.statusCode, 429);
        // 3600 SECONDS until reset → 3_600_000 ms; the field is always ms.
        assert.equal(e.retryAfterMs, 3600000, "the hint lands as an informational field");
        assert.equal(e.retryable, false, "the #140 terminal ruling is untouched by the hint");
        return true;
      },
    );
  });

  it("no hint headers → the field stays absent (byte-identical error path)", async () => {
    const adapter = hintDescriptor(503, headersOf({ "Content-Type": "application/json" })).create({ env: {} });
    await assert.rejects(
      adapter.science.search.invoke({ query: "x" }),
      (e) => {
        assert.ok(e instanceof ApiError);
        assert.equal(e.retryAfterMs, undefined, "absent headers contribute no field");
        return true;
      },
    );
  });

  it("a garbage hint value contributes nothing (no invented delay)", async () => {
    const adapter = hintDescriptor(503, headersOf({ "X-RateLimit-Reset": "soon" })).create({ env: {} });
    await assert.rejects(
      adapter.science.search.invoke({ query: "x" }),
      (e) => {
        assert.equal(e.retryAfterMs, undefined, "unparseable header → field omitted");
        return true;
      },
    );
  });
});

// ---------------------------------------------------------------------------
// Bounded response execution hardening (#150)
// ---------------------------------------------------------------------------

describe("openalex bounded response execution hardening (#150)", () => {
  it("pre-read rejection: content-length > 50MB ceiling rejects with terminal 413 ApiError and cancels body without reading", async () => {
    let cancelCalled = false;
    let readCalled = false;
    const mockBody = {
      cancel: async () => {
        cancelCalled = true;
      },
      getReader: () => {
        readCalled = true;
        throw new Error("getReader must not be called when content-length exceeds ceiling");
      },
    };
    const descriptor = createOpenalexDescriptor({
      transport: {
        fetch: async () => ({
          ok: true,
          status: 200,
          headers: {
            get: (name) => (name.toLowerCase() === "content-length" ? "55000000" : null),
          },
          body: mockBody,
          json: async () => {
            readCalled = true;
            return {};
          },
          text: async () => {
            readCalled = true;
            return "{}";
          },
        }),
      },
    });
    const adapter = descriptor.create({ env: {} });
    await assert.rejects(
      () => adapter.science.search.invoke({ query: "attention" }),
      (err) => {
        assert.equal(err.code, "API_ERROR");
        assert.equal(err.statusCode, 413);
        assert.match(err.message, /openalex response exceeds.*50MB.*refusing to buffer/i);
        return true;
      },
    );
    assert.equal(cancelCalled, true, "body.cancel() must be called before throwing");
    assert.equal(readCalled, false, "body must never be read when declared size exceeds ceiling");
  });

  it("chunked mid-stream rejection: stream exceeding 50MB ceiling cancels reader and rejects with size error", async () => {
    const totalChunks = 55;
    let chunksYielded = 0;
    let cancelCalled = false;
    async function* generateChunks() {
      try {
        const chunk = Buffer.alloc(1024 * 1024, "x");
        for (let i = 0; i < totalChunks; i++) {
          chunksYielded++;
          yield chunk;
        }
      } finally {
        cancelCalled = true;
      }
    }
    const stream = Readable.toWeb(Readable.from(generateChunks()));
    const descriptor = createOpenalexDescriptor({
      transport: {
        fetch: async () => ({
          ok: true,
          status: 200,
          headers: {
            get: () => null,
          },
          body: stream,
        }),
      },
    });
    const adapter = descriptor.create({ env: {} });
    await assert.rejects(
      () => adapter.science.search.invoke({ query: "attention" }),
      (err) => {
        assert.equal(err.code, "API_ERROR");
        assert.equal(err.statusCode, 413);
        assert.match(err.message, /openalex response exceeds.*50MB.*refusing to buffer/i);
        return true;
      },
    );
    assert.ok(chunksYielded > 50, "should have read past 50MB before rejecting");
    assert.ok(chunksYielded < totalChunks, "stream should stop yielding chunks once cancelled");
    assert.ok(chunksYielded <= 53, "stream should stop yielding chunks once cancelled");
    assert.equal(cancelCalled, true, "body stream must be cancelled");
  });

  it("headerless test double seam: minimal {ok, status, json()} double succeeds (pin a)", async () => {
    const descriptor = createOpenalexDescriptor({
      transport: {
        fetch: async () => ({
          ok: true,
          status: 200,
          json: async () => ({ results: [] }),
        }),
      },
    });
    const adapter = descriptor.create({ env: {} });
    const works = await adapter.science.search.invoke({ query: "attention" });
    assert.deepEqual(works, []);
  });

  it("parity: content-length declares small size but streamed body exceeds ceiling rejects with terminal 413 ApiError (pin b)", async () => {
    const totalChunks = 55;
    let cancelCalled = false;
    async function* generateChunks() {
      try {
        const chunk = Buffer.alloc(1024 * 1024, "x");
        for (let i = 0; i < totalChunks; i++) {
          yield chunk;
        }
      } finally {
        cancelCalled = true;
      }
    }
    const stream = Readable.toWeb(Readable.from(generateChunks()));
    const descriptor = createOpenalexDescriptor({
      transport: {
        fetch: async () => ({
          ok: true,
          status: 200,
          headers: {
            get: (name) => (name.toLowerCase() === "content-length" ? "1024" : null),
          },
          body: stream,
        }),
      },
    });
    const adapter = descriptor.create({ env: {} });
    await assert.rejects(
      () => adapter.science.search.invoke({ query: "attention" }),
      (err) => {
        assert.equal(err.code, "API_ERROR");
        assert.equal(err.statusCode, 413);
        assert.notEqual(err.code, "VALIDATION_ERROR");
        assert.match(err.message, /openalex response exceeds.*50MB.*refusing to buffer/i);
        assert.doesNotMatch(err.message, /--out/);
        return true;
      },
    );
    assert.equal(cancelCalled, true, "body stream must be cancelled");
  });

  it("BOM-safe JSON parse: leading U+FEFF is stripped and parses successfully (pin c)", async () => {
    const payload = "\uFEFF" + JSON.stringify({
      results: [WORK_DEEP_LEARNING],
    });
    const descriptor = createOpenalexDescriptor({
      transport: {
        fetch: async () => ({
          ok: true,
          status: 200,
          headers: {
            get: (name) => (name.toLowerCase() === "content-length" ? String(Buffer.byteLength(payload)) : null),
          },
          body: Readable.toWeb(Readable.from([Buffer.from(payload)])),
        }),
      },
    });
    const adapter = descriptor.create({ env: {} });
    const works = await adapter.science.search.invoke({ query: "attention" });
    assert.equal(works.length, 1);
    assert.equal(works[0].title, "Deep learning");
  });

  it("BOM fallback-path parse: text() double returning U+FEFF strips BOM and parses (pin a)", async () => {
    const payload = "\uFEFF" + JSON.stringify({
      results: [WORK_DEEP_LEARNING],
    });
    const descriptor = createOpenalexDescriptor({
      transport: {
        fetch: async () => ({
          ok: true,
          status: 200,
          headers: {
            get: (name) => (name.toLowerCase() === "content-length" ? String(Buffer.byteLength(payload)) : null),
          },
          text: async () => payload,
        }),
      },
    });
    const adapter = descriptor.create({ env: {} });
    const works = await adapter.science.search.invoke({ query: "attention" });
    assert.equal(works.length, 1);
    assert.equal(works[0].title, "Deep learning");
  });

  it("content-length boundary: declared length exactly equal to 50MB ceiling is allowed (strict >)", async () => {
    const payload = JSON.stringify({
      results: [],
    });
    const descriptor = createOpenalexDescriptor({
      transport: {
        fetch: async () => ({
          ok: true,
          status: 200,
          headers: {
            get: (h) => (h.toLowerCase() === "content-length" ? String(MAX_BUFFERED_RESPONSE_BYTES) : null),
          },
          body: Readable.toWeb(Readable.from([Buffer.from(payload, "utf8")])),
        }),
      },
    });
    const adapter = descriptor.create({ env: {} });
    const result = await adapter.science.search.invoke({ query: "attention" });
    assert.ok(result);
    assert.deepEqual(result, []);
  });

  it("drain replacement: non-ok response cancels body and never buffers via text() or json()", async () => {
    let cancelCalled = false;
    let textCalled = false;
    let jsonCalled = false;
    let readerCalled = false;
    const mockBody = {
      cancel: async () => {
        cancelCalled = true;
      },
      getReader: () => {
        readerCalled = true;
        throw new Error("getReader must not be called on non-ok response");
      },
    };
    const descriptor = createOpenalexDescriptor({
      transport: {
        fetch: async () => ({
          ok: false,
          status: 500,
          headers: { get: () => null },
          body: mockBody,
          text: async () => {
            textCalled = true;
            return "error body";
          },
          json: async () => {
            jsonCalled = true;
            return {};
          },
        }),
      },
    });
    const adapter = descriptor.create({ env: {} });
    await assert.rejects(
      () => adapter.science.search.invoke({ query: "attention" }),
      (err) => {
        assert.equal(err.code, "API_ERROR");
        assert.equal(err.statusCode, 500);
        return true;
      },
    );
    assert.equal(cancelCalled, true, "body.cancel() must be called on non-ok response");
    assert.equal(textCalled, false, "text() must never be called on non-ok response");
    assert.equal(jsonCalled, false, "json() must never be called on non-ok response");
    assert.equal(readerCalled, false, "body stream must not be read on non-ok response");
  });
});

describe("openalex abort signal threading and honest cancellation (#151)", () => {
  it("a pre-aborted caller signal rejects before transport is invoked", async () => {
    let fetchCalls = 0;
    const descriptor = createOpenalexDescriptor({
      transport: {
        fetch: async () => {
          fetchCalls += 1;
          return { ok: true, status: 200, json: async () => ({ results: [] }) };
        },
      },
    });
    const adapter = descriptor.create({ env: {} });
    const ac = new AbortController();
    ac.abort();
    await assert.rejects(
      adapter.science.search.invoke({ query: "x" }, ac.signal),
      (e) => {
        assert.ok(e instanceof ApiError, `expected ApiError, got ${e?.constructor?.name}`);
        assert.equal(e.statusCode, 499);
        assert.match(e.message, /OpenAlex request was aborted by the caller/);
        assert.doesNotMatch(e.message, /timed out/i);
        return true;
      },
    );
    assert.equal(fetchCalls, 0, "transport fetch must never be invoked");
  });

  it("external abort mid-flight rejects with honest abort ApiError(499), not TimeoutError", async () => {
    const ac = new AbortController();
    const descriptor = createOpenalexDescriptor({
      transport: {
        fetch: async (_url, init) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => {
              const err = new Error("aborted");
              err.name = "AbortError";
              reject(err);
            });
          }),
      },
    });
    const adapter = descriptor.create({ env: {} });
    const promise = adapter.science.search.invoke({ query: "x" }, ac.signal);
    ac.abort();
    await assert.rejects(
      promise,
      (e) => {
        assert.ok(e instanceof ApiError, `expected ApiError, got ${e?.constructor?.name}`);
        assert.equal(e.statusCode, 499);
        assert.match(e.message, /OpenAlex request was aborted by the caller/);
        assert.doesNotMatch(e.message, /timed out/i);
        return true;
      },
    );
  });

  it("external abort during body consumption classifies by abort source, not error shape (review)", async () => {
    // undici may reject an in-flight body read with a raw non-AbortError
    // (`TypeError: terminated`) when the connection is torn down by an
    // abort. The abort SOURCE decides the class — a caller cancel is
    // never a retryable network failure.
    const ac = new AbortController();
    let readStarted = false;
    const descriptor = createOpenalexDescriptor({
      transport: {
        fetch: async () => ({
          ok: true,
          status: 200,
          headers: { get: () => null },
          body: {
            getReader: () => ({
              read: () => {
                readStarted = true;
                return Promise.reject(new TypeError("terminated"));
              },
              cancel: async () => {},
            }),
            cancel: async () => {},
          },
        }),
      },
    });
    const adapter = descriptor.create({ env: {} });
    const promise = adapter.science.search.invoke({ query: "x" }, ac.signal);
    ac.abort();
    await assert.rejects(
      promise,
      (e) => {
        assert.ok(e instanceof ApiError, `expected ApiError, got ${e?.constructor?.name}`);
        assert.equal(e.statusCode, 499);
        assert.equal(e.code, "API_ERROR");
        assert.match(e.message, /OpenAlex request was aborted by the caller/);
        assert.doesNotMatch(e.message, /timed out/i);
        assert.doesNotMatch(e.message, /network error/i);
        return true;
      },
      "a caller cancel during body consumption is never a NetworkError",
    );
    assert.equal(readStarted, true, "the body read must have been attempted");
  });

  it("a fired timeout during body consumption is never rewritten to a caller cancel (review)", async () => {
    // Guard teeth for the abort-source branch: with the timeout fired,
    // the same raw body-read rejection must NOT wear caller-cancel
    // wording — the abort source decides.
    let timerCallback;
    let rejectRead;
    const readPromise = new Promise((_res, rej) => {
      rejectRead = rej;
    });
    const descriptor = createOpenalexDescriptor({
      transport: {
        fetch: async () => ({
          ok: true,
          status: 200,
          headers: { get: () => null },
          body: {
            getReader: () => ({ read: () => readPromise, cancel: async () => {} }),
            cancel: async () => {},
          },
        }),
        setTimeout: (cb) => {
          timerCallback = cb;
          return 123;
        },
        clearTimeout: () => {},
      },
    });
    const adapter = descriptor.create({ env: {} });
    const promise = adapter.science.search.invoke({ query: "x" });
    assert.ok(timerCallback, "the timeout must be armed before the body read");
    timerCallback();
    rejectRead(new TypeError("terminated"));
    await assert.rejects(
      promise,
      (e) => {
        assert.notEqual(
          e?.statusCode,
          499,
          "a fired timeout is not a caller cancel — the abort source decides",
        );
        assert.doesNotMatch(
          e?.message ?? "",
          /aborted by the caller/i,
          "timeout-abort must not wear caller-cancel wording",
        );
        return true;
      },
    );
  });

  it("internal timer timeout rejects with TimeoutError", async () => {
    let timerCallback;
    const descriptor = createOpenalexDescriptor({
      transport: {
        fetch: async (_url, init) =>
          new Promise((_res, rej) => {
            if (init?.signal?.aborted) {
              const err = new Error("aborted");
              err.name = "AbortError";
              rej(err);
              return;
            }
            init?.signal?.addEventListener("abort", () => {
              const err = new Error("aborted");
              err.name = "AbortError";
              rej(err);
            });
          }),
        setTimeout: (cb) => {
          timerCallback = cb;
          return 123;
        },
        clearTimeout: () => {},
      },
    });
    const adapter = descriptor.create({ env: {} });
    const promise = adapter.science.search.invoke({ query: "x" });
    assert.ok(timerCallback);
    timerCallback();
    await assert.rejects(
      promise,
      (e) => {
        assert.ok(e instanceof TimeoutError, `expected TimeoutError, got ${e?.constructor?.name}`);
        assert.match(e.message, /Request timed out/i);
        return true;
      },
    );
  });
});

// ---------------------------------------------------------------------------
// Wrong-typed HTTP 200 fields (#642)
//
// GROUND: issue #642 — the normalizer trusted the declared wire types, so a
// wrong-typed HTTP 200 field either crashed with a raw TypeError (surfacing
// as UNKNOWN_ERROR) or emitted a contract-violating ScienceWork (a
// non-string title/url, a fabricated identifier). Required identity fields
// and containers reject with the established sibling malformed-response
// ApiError — the shared science transport boundary's wording — and the
// rejection is terminal: a wrong-typed body does not change on retry. An
// OPTIONAL field with a wrong wire type is omitted; the rest of the work is
// still emitted.
// ---------------------------------------------------------------------------

/** The sanitized rejection every wrong-typed required field produces. */
function isMalformedOpenalexResponse(error) {
  return (
    error instanceof ApiError &&
    error.code === "API_ERROR" &&
    error.statusCode === 500 &&
    error.retryable === false &&
    error.retryableExplicit === true &&
    error.message === "OpenAlex returned a malformed response"
  );
}

/** A deep copy of the valid fixture work with `mutate` applied. */
function workWith(mutate) {
  const work = structuredClone(WORK_DEEP_LEARNING);
  mutate(work);
  return work;
}

/** One OpenAlex search carrying `work`; returns the single mapped work. */
async function searchWork(work) {
  const { adapter } = makeAdapter({ meta: { count: 1 }, results: [work] });
  const [first] = await adapter.science.search.invoke({ query: "deep learning" });
  return first;
}

/** Entry points: [name, invoke, response carrying one work]. */
const OPENALEX_ENTRY_POINTS = [
  [
    "openalex search",
    (adapter) => adapter.science.search.invoke({ query: "deep learning" }),
    (work) => ({ meta: { count: 1 }, results: [work] }),
  ],
  [
    "openalex get by DOI",
    (adapter) => adapter.science.get.invoke({ identifier: "10.1038/nature12373" }),
    (work) => work,
  ],
];

/** Required identity, identifier and container fields: [label, mutate]. */
const OPENALEX_WRONG_TYPED_FIELDS = [
  ["authorships as a string", (w) => { w.authorships = "Ada Lovelace"; }],
  [
    "authorships as an object",
    (w) => { w.authorships = { author: { display_name: "Ada Lovelace" } }; },
  ],
  ["title as a number", (w) => { w.title = 123; }],
  ["title as an object", (w) => { w.title = { display_name: "Deep learning" }; }],
  ["id as a number (the url fallback)", (w) => { w.id = 123; w.primary_location = null; }],
  [
    "landing_page_url as a number (the url source)",
    (w) => { w.primary_location.landing_page_url = 123; },
  ],
  ["doi as a number", (w) => { w.doi = 123; }],
  ["ids.doi as a number", (w) => { w.doi = null; w.ids = { doi: 123, pmid: null }; }],
  ["ids.pmid as a number", (w) => { w.ids = { pmid: 23903748 }; }],
  ["ids.pmid as an object", (w) => { w.ids = { pmid: { id: 23903748 } }; }],
  [
    "abstract_inverted_index holding non-array positions",
    (w) => { w.abstract_inverted_index = { Attention: 5 }; },
  ],
  ["abstract_inverted_index as an array", (w) => { w.abstract_inverted_index = [0, 1]; }],
  ["abstract_inverted_index as a number", (w) => { w.abstract_inverted_index = 2024; }],
];

/** Optional output fields: [label, mutate, mapped key that must stay absent]. */
const OPENALEX_WRONG_TYPED_OPTIONAL_FIELDS = [
  ["publication_year as a string", (w) => { w.publication_year = "2015"; }, "year"],
  ["cited_by_count as a string", (w) => { w.cited_by_count = "44913"; }, "citationCount"],
  ["open_access.is_oa as a string", (w) => { w.open_access.is_oa = "true"; }, "openAccess"],
  ["type as a number", (w) => { w.type = 123; }, "type"],
  ["language as a number", (w) => { w.language = 123; }, "language"],
  ["pdf_url as a number", (w) => { w.primary_location.pdf_url = 123; }, "pdfUrl"],
  [
    "primary_location.source.display_name as a number",
    (w) => { w.primary_location.source.display_name = 123; },
    "venue",
  ],
];

/** Valid wire shapes the type guards must keep accepting: [label, mutate, title, url]. */
const OPENALEX_VALID_SHAPES = [
  ["a null title", (w) => { w.title = null; }, "", "https://doi.org/10.1038/nature12373"],
  ["an absent title", (w) => { delete w.title; }, "", "https://doi.org/10.1038/nature12373"],
  [
    "a titled work without landing identity",
    (w) => { delete w.id; w.primary_location = null; },
    "Deep learning",
    "",
  ],
];

/** Non-work documents the base mapped into a phantom `{title:"",url:""}` work. */
const OPENALEX_NON_WORK_ENVELOPES = [
  ["an empty object", {}],
  ["an error envelope", { error: "Not found", message: "Work not found", status: 404 }],
];

describe("openalex wrong-typed HTTP 200 fields reject with a sanitized ApiError (#642)", () => {
  for (const [entry, invoke, response] of OPENALEX_ENTRY_POINTS) {
    for (const [label, mutate] of OPENALEX_WRONG_TYPED_FIELDS) {
      it(`${entry}: ${label} rejects with the malformed-response ApiError — never a raw TypeError or a non-string field`, async () => {
        const { adapter, calls } = makeAdapter(response(workWith(mutate)));
        await assert.rejects(invoke(adapter), isMalformedOpenalexResponse);
        assert.equal(calls.length, 1, "one wire call — the rejection is the normalizer's, after the single request");
      });
    }

    for (const [label, mutate, title, url] of OPENALEX_VALID_SHAPES) {
      it(`${entry}: ${label} is a valid wire shape — the work still maps (title ${JSON.stringify(title)}, url ${JSON.stringify(url)})`, async () => {
        const { adapter } = makeAdapter(response(workWith(mutate)));
        const result = await invoke(adapter);
        const work = Array.isArray(result) ? result[0] : result;
        assert.equal(work.title, title);
        assert.equal(work.url, url);
      });
    }

    it(`${entry}: null and empty authorships are valid wire shapes — authors stay absent`, async () => {
      for (const authorships of [null, []]) {
        const { adapter } = makeAdapter(response(workWith((w) => { w.authorships = authorships; })));
        const result = await invoke(adapter);
        const work = Array.isArray(result) ? result[0] : result;
        assert.equal(Object.hasOwn(work, "authors"), false, `authorships ${JSON.stringify(authorships)}`);
      }
    });
  }

  for (const [label, mutate, omitted] of OPENALEX_WRONG_TYPED_OPTIONAL_FIELDS) {
    it(`openalex search: a wrong-typed optional field is omitted while the valid work is still emitted — ${label}`, async () => {
      const valid = await searchWork(workWith(() => {}));
      const { adapter, calls } = makeAdapter({ meta: { count: 1 }, results: [workWith(mutate)] });
      const [work] = await adapter.science.search.invoke({ query: "deep learning" });
      assert.equal(calls.length, 1, "one wire call — the work is returned, not rejected");
      // Everything but the wrong-typed field maps exactly as on the valid work.
      const expected = structuredClone(valid);
      delete expected[omitted];
      assert.deepEqual(work, expected);
      assert.equal(Object.hasOwn(work, omitted), false, `${label} → ${omitted} stays absent`);
    });
  }

  it("openalex search: empty-string type and language map to \"\" exactly as before (valid wire values are untouched)", async () => {
    const work = await searchWork(workWith((w) => { w.type = ""; w.language = ""; }));
    assert.equal(work.type, "");
    assert.equal(work.language, "");
  });

  // The guards validate the value the mapper reads: `id` supplies the url only
  // without a landing page, and `ids.doi` the DOI only without a top-level
  // `doi`. A wrong-typed value hidden behind a valid one is never read, so the
  // work stays accepted exactly as before (#642 AC4).
  for (const [field, source, mutate] of [
    ["id", "landing_page_url", (w) => { w.id = 123; }],
    ["ids.doi", "top-level doi", (w) => { w.ids = { doi: 123, pmid: null }; }],
  ]) {
    it(`openalex search: a wrong-typed ${field} shadowed by a valid ${source} is never read — the work maps exactly as the valid one`, async () => {
      const valid = await searchWork(workWith(() => {}));
      assert.deepEqual(await searchWork(workWith(mutate)), valid);
    });
  }

  it("openalex search: one wrong-typed record among valid ones rejects the whole response — never silently dropped, never partially served", async () => {
    const { adapter } = makeAdapter({
      meta: { count: 2 },
      results: [WORK_DEEP_LEARNING, workWith((w) => { w.title = 123; })],
    });
    await assert.rejects(
      adapter.science.search.invoke({ query: "deep learning" }),
      isMalformedOpenalexResponse,
    );
  });

  it("openalex search: a top-level array payload carrying one wrong-typed entry rejects with the malformed-response ApiError", async () => {
    // The 165 top-level-array shape: valid arrays still parse (pinned above);
    // a wrong-typed entry takes the same rejection as a `results[]` entry.
    const { adapter } = makeAdapter([
      WORK_DEEP_LEARNING,
      workWith((w) => { w.authorships = "Ada Lovelace"; }),
    ]);
    await assert.rejects(
      adapter.science.search.invoke({ query: "deep learning" }),
      isMalformedOpenalexResponse,
    );
  });

  it("openalex search: a non-work envelope yields no work — never a phantom {title:\"\",url:\"\"} row", async () => {
    const { adapter } = makeAdapter({ error: "Not found", message: "Work not found" });
    const works = await adapter.science.search.invoke({ query: "deep learning" });
    assert.deepEqual(works, []);
  });

  for (const [route, identifier] of [
    ["openalex get by DOI", "10.1038/nature12373"],
    ["openalex get by PMID", "23903748"],
  ]) {
    const isNoWork = (error) => error instanceof ApiError && error.statusCode === 404;

    for (const [label, doc] of OPENALEX_NON_WORK_ENVELOPES) {
      it(`${route}: ${label} is no work — the 404 ApiError, never a phantom {title:"",url:""} work`, async () => {
        const { adapter } = makeAdapter(doc);
        await assert.rejects(adapter.science.get.invoke({ identifier }), isNoWork);
      });
    }

    it(`${route}: a null payload and a scalar payload stay the 404 no-work ApiError`, async () => {
      for (const doc of [null, "scalar"]) {
        const { adapter } = makeAdapter(doc);
        await assert.rejects(adapter.science.get.invoke({ identifier }), isNoWork);
      }
    });
  }

  it("openalex get by PMID: an identity-less first record (results:[{}]) is no work — the 404 ApiError, never a phantom work", async () => {
    const { adapter } = makeAdapter({ meta: { count: 1 }, results: [{}] });
    await assert.rejects(
      adapter.science.get.invoke({ identifier: "23903748" }),
      (error) => error instanceof ApiError && error.statusCode === 404,
    );
  });

  it("openalex: a wrong-typed HTTP 200 costs exactly one wire call through the shared retry seam — terminal, never retried", async () => {
    const { adapter, calls } = makeAdapter({
      meta: { count: 1 },
      results: [workWith((w) => { w.authorships = "Ada Lovelace"; })],
    });
    let sleeps = 0;
    await assert.rejects(
      executeProviderOperation(
        "science-search",
        () => adapter.science.search.invoke({ query: "deep learning" }),
        {
          sleep: async () => { sleeps += 1; },
          random: () => 0,
        },
      ),
      // The error class only — the wire count below is this row's own assertion.
      (error) =>
        error instanceof ApiError &&
        error.statusCode === 500 &&
        error.message === "OpenAlex returned a malformed response",
    );
    assert.equal(calls.length, 1, "a deterministic wrong-typed body is not requested twice");
    assert.equal(sleeps, 0, "no backoff before the rejection surfaces");
  });
});
