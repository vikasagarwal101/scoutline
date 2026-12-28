/**
 * EuropePMC adapter — T5 RED tests (TASKS T5; DESIGN D2/D4b/D7/D10; PRD AC-2,
 * AC-3, AC-4b, AC-5, AC-6b, AC-7c, AC-7d).
 *
 * GROUND map (per describe below):
 *   - TASKS T5: "JSON client" / DESIGN D2 supplier table (europepmc row:
 *     wire `https://www.ebi.ac.uk/europepmc/webservices/rest/search` JSON,
 *     "none exists" key model, "richest fields" note).
 *   - TASKS T5: "author `AUTH:`, year `PUB_YEAR:`, type `PUB_TYPE:`, venue
 *     reject" / DESIGN D7 table europepmc column (`AUTH:"…"`, `PUB_YEAR:`
 *     range, `PUB_TYPE:`, venue reject) + PRD AC-3 (venue rejected with
 *     UNSUPPORTED_OPTION at validation — never accept-and-drop).
 *   - TASKS T5: "authorString split" + "firstPublicationDate→year" /
 *     PRD AC-7d ("Wire shapes verbatim-pinned: … EuropePMC
 *     `authorString`/`firstPublicationDate`") against the PRD verbatim
 *     EuropePMC core evidence column (id/pmid/doi/title/authorString/
 *     journalTitle/pubYear/firstPublicationDate/citedByCount/
 *     isOpenAccess/language).
 *   - TASKS T5: "type-VALUE mapping pin (D7 translation table column —
 *     e.g. article→`"Journal Article"`)" / DESIGN D7 round-2 translation
 *     table europepmc `PUB_TYPE:` column: "Journal Article" / "Preprint" /
 *     "Conference Paper" / "Book Chapter" / "Dataset" / "Review" /
 *     "Other". EuropePMC consumes ALL seven union values — no rejection
 *     row for it.
 *   - TASKS T5: "`diagnostics.ts` keyless probe (D2 round-3)" / DESIGN
 *     D2 round-3 ruling (doctor probes every always-configured supplier;
 *     the probe is ONE minimal keyless wire call, arXiv max_results=1
 *     precedent).
 *   - Registry flip: the T2 stub seat's create() throws ("not yet
 *     implemented"); T5 wires the real adapter (registry.ts import
 *     pattern — arXiv/OpenAlex/Crossref/PubMed precedent).
 *   - DESIGN D10 ruling 3 (identifier routing): PMID routes to openalex +
 *     europepmc + pubmed (EuropePMC `EXT_ID:… AND SRC:MED` works,
 *     hits=1); DOI routes to all suppliers except arxiv (europepmc
 *     included); arXiv ids do NOT route to europepmc —
 *     UnsupportedOptionError at validate.
 *   - Credential model (DESIGN D2 + D4b note): keyless — no credential
 *     model exists for europepmc, so credentialEnvVars is `[]` and the
 *     cache fingerprint is ALWAYS `""` (keyless responses are
 *     user-independent; no keyed partition exists to re-partition into —
 *     crossref precedent).
 *   - Politeness (DESIGN D2 politeness bullet): every science client
 *     sends the house `USER_AGENT` (`scoutline/${VERSION}`). The
 *     mailto-bearing variants are openalex (query param) and crossref
 *     (UA-carried) specifics; europepmc carries the plain house UA.
 *   - format=json is LOAD-BEARING on the europepmc REST wire: the search
 *     endpoint defaults to XML, so the JSON client must request JSON
 *     explicitly (format=json). Pinned here as a corruption guard.
 *
 * Tests import ../dist/... — verification order is build, then test.
 * No real network: transport fetch is injected (house pattern from
 * tests/openalex-adapter.test.js / crossref-adapter.test.js).
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";

import { MAX_BUFFERED_RESPONSE_BYTES } from "../dist/lib/bounded-body.js";

import { createEuropepmcDescriptor } from "../dist/providers/europepmc/adapter.js";
import { BUILT_IN_PROVIDER_DESCRIPTORS } from "../dist/providers/registry.js";
import {
  ApiError,
  QuotaError,
  TimeoutError,
  UnsupportedOptionError,
  ValidationError,
} from "../dist/lib/errors.js";
import { executeProviderOperation } from "../dist/lib/execution.js";

// ---------------------------------------------------------------------------
// Fixtures — real-shape EuropePMC search JSON. Core fields are the PRD
// verbatim wire evidence column (id/pmid/doi/title/authorString/
// journalTitle/pubYear/firstPublicationDate/citedByCount/isOpenAccess/
// language) plus abstractText (the richest-fields supplier carries
// abstracts). Traps baked in on purpose: a second record with NO
// abstractText and NO journalTitle (absent supplier fields stay absent —
// AC-7c honesty), and no pmid on it (identifiers carry doi only).
// ---------------------------------------------------------------------------

/** Full journal-article record: PMID + DOI + abstract + venue + language. */
const WORK_FULL = {
  id: "36959025",
  source: "MED",
  pmid: "36959025",
  doi: "10.1016/j.jid.2023.02.002",
  title: "T Cells Remember SARS-CoV-2 in Rituximab-Treated Pemphigus Vulgaris.",
  authorString: "Croitoru DO, Piguet V;",
  journalTitle: "The Journal of investigative dermatology",
  journalVolume: "143",
  pubYear: "2023",
  firstPublicationDate: "2023-03-16",
  citedByCount: 12,
  isOpenAccess: "Y",
  language: "eng",
  pubType: "Journal Article",
  abstractText:
    "Rituximab-treated pemphigus vulgaris patients mount SARS-CoV-2-specific T cell responses.",
};

/** Abstractless preprint record: no abstractText, no journalTitle, no pmid. */
const WORK_PREPRINT = {
  id: "PPR426789",
  source: "PPR",
  doi: "10.1101/2020.11.30.402601",
  title: "Graph attention networks: a survey.",
  authorString: "Kim S;",
  pubYear: "2021",
  firstPublicationDate: "2020-11-30",
  citedByCount: 0,
  isOpenAccess: "N",
  language: "eng",
  pubType: "Preprint",
};

const EPMC_SEARCH_RESPONSE = {
  version: "6.9",
  hitCount: 2,
  request: { query: "attention", page: "1", pageSize: "25", format: "json" },
  resultList: { result: [WORK_FULL, WORK_PREPRINT] },
};

const EPMC_EMPTY_RESPONSE = {
  version: "6.9",
  hitCount: 0,
  request: { query: "nonexistenttermxyz", format: "json" },
  resultList: { result: [] },
};

/** Response-like double for a JSON body. */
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

/** Decoded full URL — query encoding (+ and %22) must not hide wire terms. */
function decodedUrl(url) {
  return decodeURIComponent(String(url).replace(/\+/g, " "));
}

/** Build an adapter with an injected fetch that records every wire call. */
function makeAdapter(json = EPMC_SEARCH_RESPONSE, env = {}) {
  const calls = [];
  const descriptor = createEuropepmcDescriptor({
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

describe("europepmc registry wiring — T2 stub seat flips to the real adapter", () => {
  it("BUILT_IN_PROVIDER_DESCRIPTORS europepmc descriptor creates an adapter (stub seat throws)", () => {
    // GROUND: TASKS T5 adapter bullet; registry.ts import pattern
    // (arXiv/OpenAlex/Crossref/PubMed precedent). The T2 seat's create()
    // throws "not yet implemented" and registry.ts still imports
    // createEuropepmcDescriptor from ./types.js; after T5 the registry must
    // carry the real providers/europepmc/adapter.js descriptor.
    const seat = BUILT_IN_PROVIDER_DESCRIPTORS.find((d) => d.id === "europepmc");
    assert.ok(seat, "europepmc descriptor must be in BUILT_IN_PROVIDER_DESCRIPTORS");
    const adapter = seat.create({ env: {} });
    assert.ok(adapter.science, "europepmc adapter must expose the science slot");
    assert.ok(adapter.science.search, "science.search capability must exist");
    assert.ok(adapter.science.get, "science.get capability must exist");
    assert.ok(adapter.diagnostics, "diagnostics capability must exist (D2 round-3)");
  });

  it("europepmc has NO key model: credentialEnvVars is exactly [], keyless configured, quota never listed", () => {
    // GROUND: DESIGN D2 supplier table (europepmc key model "none exists")
    // + D2 credentialEnvVars bullet ("[]" for arxiv/europepmc/crossref) +
    // PRD AC-5 round-5 scope pin (isConfigured keyless-true ONLY for the
    // no-capability form and the science set + diagnostics — never
    // `quota`, so the quota dashboard filter never lists it).
    const { descriptor } = makeAdapter();
    assert.deepEqual(descriptor.credentialEnvVars, []);
    assert.equal(
      descriptor.isConfigured({}),
      true,
      "keyless supplier is configured with an empty env",
    );
    assert.equal(
      descriptor.isConfigured({}, "quota"),
      false,
      "quota dashboard filter must never list science suppliers (AC-5)",
    );
    assert.equal(descriptor.isConfigured({}, "science.search"), true);
    assert.equal(descriptor.isConfigured({}, "science.get"), true);
    assert.equal(descriptor.isConfigured({}, "diagnostics"), true);
  });
});

// ---------------------------------------------------------------------------
// Controls — author AUTH:, year PUB_YEAR:, type PUB_TYPE:, venue REJECT (D7)
// ---------------------------------------------------------------------------

describe("europepmc controls — D7 europepmc column (TASKS T5; DESIGN D7; PRD AC-3)", () => {
  it("author + year + type are wire-consumed together on ONE search call; format=json rides the wire", async () => {
    // GROUND: TASKS T5 "author `AUTH:`, year `PUB_YEAR:`, type `PUB_TYPE:`";
    // DESIGN D7 table europepmc column — author `AUTH:"…"`, year `PUB_YEAR:`
    // range, type `PUB_TYPE:`. One search = one logical query = one wire
    // call (no two-step here — europepmc is a single JSON endpoint, D2).
    // format=json is pinned because the europepmc REST search endpoint
    // defaults to XML; a client that forgets it parses XML at runtime.
    const { adapter, calls } = makeAdapter();
    await adapter.science.search.invoke({
      query: "attention",
      controls: { author: "Vaswani", year: "2018:2022", type: "article" },
    });
    assert.equal(calls.length, 1, "exactly one wire call per search invoke");
    const wireUrl = new URL(calls[0].url);
    assert.equal(
      wireUrl.origin + wireUrl.pathname,
      "https://www.ebi.ac.uk/europepmc/webservices/rest/search",
      "EuropePMC wire base URL (DESIGN D2 supplier table)",
    );
    assert.equal(
      wireUrl.searchParams.get("format"),
      "json",
      "JSON requested explicitly — the search endpoint defaults to XML",
    );
    const wire = decodedUrl(calls[0].url);
    assert.ok(wire.includes("attention"), "query rides the wire");
    assert.ok(
      wire.includes('AUTH:"Vaswani"'),
      'author control maps to AUTH:"…" (D7 europepmc column)',
    );
    assert.ok(
      wire.includes("PUB_YEAR:[2018 TO 2022]"),
      "year range maps to PUB_YEAR:[from TO to] (D7 europepmc range)",
    );
    assert.ok(
      wire.includes('PUB_TYPE:"Journal Article"'),
      'type control maps to PUB_TYPE:"…" with the D7 round-2 wire literal',
    );
  });

  it("single-year control maps to the closed single-year PUB_YEAR form", async () => {
    // GROUND: DESIGN D7 year row + PRD AC-7b single year "2020" is one of
    // the two closed forms.
    const { adapter, calls } = makeAdapter();
    await adapter.science.search.invoke({
      query: "attention",
      controls: { year: "2020" },
    });
    const wire = decodedUrl(calls[0].url);
    assert.ok(wire.includes("PUB_YEAR:2020"), "single year → PUB_YEAR:2020 (closed form)");
  });

  it("venue is REJECTED at validate with UnsupportedOptionError, before any transport call", async () => {
    // GROUND: DESIGN D7 venue row (europepmc column: reject) + PRD AC-3 —
    // UNSUPPORTED_OPTION at validation, never accept-and-drop, never
    // silent post-filtering. D5/D7 venue ruling: `--venue` is
    // crossref-only in v1.
    const { adapter, calls } = makeAdapter();
    assert.throws(
      () => adapter.science.search.validate({ query: "attention", controls: { venue: "Nature" } }),
      (e) =>
        e instanceof UnsupportedOptionError && e.provider === "europepmc" && e.option === "venue",
    );
    await assert.rejects(
      adapter.science.search.invoke({ query: "attention", controls: { venue: "Nature" } }),
    );
    assert.equal(calls.length, 0, "rejection before any transport call");
  });

  it("empty query and reversed year range throw ValidationError through the adapter's validate", () => {
    // GROUND: DESIGN D1 shared validator (query non-whitespace; year
    // closed forms, reversed rejected — PRD AC-7b) reached through the
    // adapter's validate delegation (openalex/crossref/pubmed precedent).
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
// Type VALUE translation — D7 round-2 table, europepmc PUB_TYPE column
// ---------------------------------------------------------------------------

describe("europepmc type-VALUE mapping (TASKS T5; DESIGN D7 translation table; PRD AC-7)", () => {
  it("union vocabulary maps to the europepmc PUB_TYPE wire literals column — all seven values consumed", async () => {
    // GROUND: TASKS T5 — "type-VALUE mapping pin (D7 translation table
    // column — e.g. article→`"Journal Article"`)". The type VALUE is
    // rewritten per supplier (AC-7d discipline applied to type VALUES).
    // EuropePMC column (quoted literals): article→"Journal Article",
    // preprint→"Preprint", conference-paper→"Conference Paper",
    // chapter→"Book Chapter", dataset→"Dataset", review→"Review",
    // other→"Other".
    const cases = [
      ["article", 'PUB_TYPE:"Journal Article"'],
      ["preprint", 'PUB_TYPE:"Preprint"'],
      ["conference-paper", 'PUB_TYPE:"Conference Paper"'],
      ["chapter", 'PUB_TYPE:"Book Chapter"'],
      ["dataset", 'PUB_TYPE:"Dataset"'],
      ["review", 'PUB_TYPE:"Review"'],
      ["other", 'PUB_TYPE:"Other"'],
    ];
    for (const [unionValue, wireLiteral] of cases) {
      const { adapter, calls } = makeAdapter();
      await adapter.science.search.invoke({
        query: "attention",
        controls: { type: unionValue },
      });
      assert.equal(calls.length, 1, "one wire call per type mapping probe");
      assert.ok(
        decodedUrl(calls[0].url).includes(wireLiteral),
        `union type "${unionValue}" must map to wire literal "${wireLiteral}"`,
      );
    }
  });

  it("unknown type value is rejected at validate, before any transport call (no accept-and-drop)", async () => {
    const { adapter, calls } = makeAdapter();
    assert.throws(
      () => adapter.science.search.validate({ query: "x", controls: { type: "bogus" } }),
      (e) =>
        e instanceof UnsupportedOptionError && e.provider === "europepmc" && e.option === "type",
    );
    await assert.rejects(
      adapter.science.search.invoke({ query: "x", controls: { type: "bogus" } }),
    );
    assert.equal(calls.length, 0, "rejection before any transport call");
  });
});

// ---------------------------------------------------------------------------
// Mapping pins — authorString/firstPublicationDate and the core fields (AC-7d)
// ---------------------------------------------------------------------------

describe("europepmc search invoke — JSON mapping to ScienceWork (TASKS T5; PRD AC-7d/AC-7c)", () => {
  it("maps the full record field-for-field: title, url, identifiers (pmid+doi), authorString, firstPublicationDate, journalTitle, abstractText, citedByCount, language, openAccess", async () => {
    // GROUND: PRD AC-7d — "Wire shapes verbatim-pinned: … EuropePMC
    // `authorString`/`firstPublicationDate`" plus the verbatim core
    // evidence column (id/pmid/doi/title/authorString/journalTitle/
    // citedByCount/isOpenAccess/language). TASKS T5 names the two tricky
    // pins: authorString → authors[] (split), firstPublicationDate → year.
    const { adapter, calls } = makeAdapter();
    const works = await adapter.science.search.invoke({ query: "attention" });
    assert.equal(calls.length, 1, "exactly one wire call per search invoke");
    assert.equal(works.length, 2, "both records mapped");

    const w = works[0];
    assert.equal(w.title, "T Cells Remember SARS-CoV-2 in Rituximab-Treated Pemphigus Vulgaris.");
    assert.equal(w.identifiers?.pmid, "36959025", "pmid → identifiers.pmid");
    assert.equal(w.identifiers?.doi, "10.1016/j.jid.2023.02.002", "doi → identifiers.doi");
    assert.deepEqual(
      w.authors,
      ["Croitoru DO", "Piguet V"],
      "authorString split: comma-separated, trailing semicolon stripped (TASKS T5)",
    );
    assert.equal(
      w.year,
      2023,
      'firstPublicationDate "2023-03-16" → year 2023 (TASKS T5 pin; NOT the pubYear string)',
    );
    assert.equal(w.venue, "The Journal of investigative dermatology", "journalTitle → venue");
    assert.equal(
      w.summary,
      "Rituximab-treated pemphigus vulgaris patients mount SARS-CoV-2-specific T cell responses.",
      "abstractText → summary (richest-fields supplier carries abstracts)",
    );
    assert.equal(w.citationCount, 12, "citedByCount → citationCount (AC-7d)");
    assert.equal(w.language, "eng", "language → language");
    assert.equal(w.openAccess, true, 'isOpenAccess "Y" → openAccess true');
    assert.ok(
      typeof w.url === "string" && w.url.includes("36959025"),
      "url is PMID-addressed (the europepmc landing identity for a MED record)",
    );
  });

  it("absent abstractText and absent journalTitle stay honestly absent — never undefined-valued, never fabricated", async () => {
    // GROUND: PRD AC-7c honesty teeth applied to the preprint record: no
    // abstractText, no journalTitle, and NO pmid (identifiers carry doi
    // only).
    const { adapter } = makeAdapter();
    const works = await adapter.science.search.invoke({ query: "graph attention" });
    const w = works.find((x) => x.title === "Graph attention networks: a survey.");
    assert.ok(w, "abstractless preprint record present");
    assert.equal(
      Object.hasOwn(w, "summary"),
      false,
      "no abstractText → summary honestly absent (AC-7c)",
    );
    assert.equal(Object.hasOwn(w, "venue"), false, "no journalTitle → venue key absent");
    assert.equal(
      w.identifiers?.pmid,
      undefined,
      "no pmid on the preprint → identifiers.pmid absent",
    );
    assert.equal(w.identifiers?.doi, "10.1101/2020.11.30.402601");
    assert.deepEqual(w.authors, ["Kim S"], "single-author authorString splits to one entry");
    assert.equal(w.year, 2020, 'firstPublicationDate "2020-11-30" → year 2020');
  });

  it("an empty result list maps to an empty array", async () => {
    const { adapter } = makeAdapter(EPMC_EMPTY_RESPONSE);
    const works = await adapter.science.search.invoke({ query: "nonexistenttermxyz" });
    assert.deepEqual(works, []);
  });
});

// ---------------------------------------------------------------------------
// science get — DOI and PMID, never arXiv (DESIGN D10 ruling 3)
// ---------------------------------------------------------------------------

describe("europepmc get — DOI and PMID identifiers, never arXiv (TASKS T5; DESIGN D10 ruling 3; PRD AC-2/AC-4b)", () => {
  it("get by bare PMID: one wire call with EXT_ID:… AND SRC:MED, one normalized work", async () => {
    // GROUND: DESIGN D10 ruling 3 — PMID routes to openalex + europepmc +
    // pubmed; "EuropePMC `EXT_ID:… AND SRC:MED` works (hits=1)" is the
    // probed wire. Identifier-addressed get = ONE search call carrying
    // the id term, then the first record maps.
    const { adapter, calls } = makeAdapter();
    const work = await adapter.science.get.invoke({ identifier: "36959025" });
    assert.equal(calls.length, 1, "exactly one wire call for get");
    const wire = decodedUrl(calls[0].url);
    const wireUrl = new URL(calls[0].url);
    assert.equal(
      wireUrl.origin + wireUrl.pathname,
      "https://www.ebi.ac.uk/europepmc/webservices/rest/search",
      "get rides the same search endpoint (D2 europepmc row)",
    );
    assert.ok(
      wire.includes("EXT_ID:36959025"),
      "PMID addresses the get through the probed EXT_ID term (D10 ruling 3)",
    );
    assert.ok(wire.includes("SRC:MED"), "MED source term present (D10 ruling 3 probe shape)");
    assert.equal(work.identifiers?.pmid, "36959025");
    assert.equal(
      work.title,
      "T Cells Remember SARS-CoV-2 in Rituximab-Treated Pemphigus Vulgaris.",
    );
  });

  it("get by bare DOI: one wire call addressing the DOI, one normalized work", async () => {
    // GROUND: DESIGN D10 ruling 3 — DOI routes to all suppliers except
    // arxiv (europepmc included).
    const { adapter, calls } = makeAdapter();
    const work = await adapter.science.get.invoke({
      identifier: "10.1016/j.jid.2023.02.002",
    });
    assert.equal(calls.length, 1, "exactly one wire call for get");
    assert.ok(
      decodedUrl(calls[0].url).includes("10.1016/j.jid.2023.02.002"),
      "the DOI rides the get call's wire",
    );
    assert.equal(work.identifiers?.doi, "10.1016/j.jid.2023.02.002");
  });

  it("validate rejects arXiv ids (UnsupportedOptionError); out-of-grammar throws ValidationError; DOI and PMID pass", () => {
    // GROUND: DESIGN D10 ruling 3 — arXiv ids route to the arxiv adapter
    // only; DOI routes to all except arxiv, PMID to openalex + europepmc +
    // pubmed. A bare arXiv id passes the shared grammar but is not
    // servable by europepmc → UnsupportedOptionError (crossref/pubmed
    // precedent for the identifier option); out-of-grammar strings throw
    // the shared ValidationError (D1).
    const { adapter } = makeAdapter();
    assert.doesNotThrow(() =>
      adapter.science.get.validate({ identifier: "10.1016/j.jid.2023.02.002" }),
    );
    assert.doesNotThrow(() => adapter.science.get.validate({ identifier: "36959025" }));
    assert.throws(
      () => adapter.science.get.validate({ identifier: "2401.12345" }),
      (e) =>
        e instanceof UnsupportedOptionError &&
        e.provider === "europepmc" &&
        e.option === "identifier",
      "arXiv id does not route to europepmc (D10 ruling 3)",
    );
    assert.throws(
      () => adapter.science.get.validate({ identifier: "pmcid:PMC1234567" }),
      (e) => e instanceof ValidationError,
      "prefixed pmcid: is outside the bare grammar",
    );
  });

  it("get with an unresolvable id (hitCount 0) fails loud, never an empty result", async () => {
    // GROUND: PRD AC-2 — science get returns ONE work or fails; a
    // zero-record lookup is a 404-class error, not an empty array.
    // Review: pin the ApiError + status, not any rejection — a
    // NetworkError would have satisfied the old instanceof-Error match.
    const { adapter } = makeAdapter(EPMC_EMPTY_RESPONSE);
    await assert.rejects(
      adapter.science.get.invoke({ identifier: "10.9999/nonexistent.doi" }),
      (e) => e instanceof ApiError && e.statusCode === 404,
      "zero-record lookup must be ApiError 404",
    );
  });

  it('isOpenAccess "N" maps to openAccess false — a known false is preserved, not dropped (review)', async () => {
    // Review: omitting the "N" case loses a real supplier value; only a
    // genuinely absent isOpenAccess may leave openAccess unset.
    const { adapter } = makeAdapter(EPMC_SEARCH_RESPONSE);
    const works = await adapter.science.search.invoke({ query: "attention" });
    const preprint = works.find((w) => w.identifiers?.doi === WORK_PREPRINT.doi);
    assert.ok(preprint, "preprint record must be present");
    assert.equal(
      Object.hasOwn(preprint, "openAccess"),
      true,
      'isOpenAccess "N" must produce an openAccess key',
    );
    assert.equal(preprint.openAccess, false, 'isOpenAccess "N" → openAccess false');
  });

  it("a record with neither DOI nor PMID keeps its source/id landing URL (review)", async () => {
    // Review: workUrl dropped the valid source/id identity and returned
    // "" — the Europe PMC article URL is still constructible.
    const bare = {
      id: "PPR426789",
      source: "PPR",
      title: "No doi, no pmid.",
      authorString: "Kim S;",
      firstPublicationDate: "2020-11-30",
    };
    const { adapter } = makeAdapter({
      ...EPMC_SEARCH_RESPONSE,
      resultList: { result: [bare] },
    });
    const works = await adapter.science.search.invoke({ query: "attention" });
    assert.equal(works[0].url, "https://europepmc.org/article/PPR/PPR426789");
  });

  it("control values are escaped inside quoted query terms (review)", async () => {
    // Review: a literal `"` or `\\` in --author previously broke out of
    // the `AUTH:"…"` phrase and corrupted the composed query.
    const { adapter, calls } = makeAdapter(EPMC_SEARCH_RESPONSE);
    await adapter.science.search.invoke({
      query: "attention",
      controls: { author: 'O"Brien \\ Witt' },
    });
    assert.equal(calls.length, 1);
    const decoded = decodedUrl(calls[0].url);
    assert.ok(
      decoded.includes('AUTH:"O\\"Brien \\\\ Witt"'),
      `quote and backslash must be backslash-escaped inside the quoted term; got ${decoded}`,
    );
  });

  it("every wire call requests resultType=core so abstractText rides the response (review)", async () => {
    // Review: the default lite result set omits abstractText, so the
    // adapter could never populate ScienceWork.summary on live calls.
    const { adapter, calls } = makeAdapter(EPMC_SEARCH_RESPONSE);
    await adapter.science.search.invoke({ query: "attention" });
    assert.equal(calls.length, 1);
    const decoded = decodedUrl(calls[0].url);
    assert.match(decoded, /resultType=core/, "search wire must carry resultType=core");
  });
});

// ---------------------------------------------------------------------------
// Cache identity — always keyless "" (no key model exists, D2)
// ---------------------------------------------------------------------------

describe('europepmc cache identity — always keyless "" (TASKS T5; DESIGN D1 + D4b note; PRD AC-6b)', () => {
  it('search identity: supplier europepmc, capability science.search, fingerprint "", request echoed', () => {
    // GROUND: DESIGN D4b note — keyless `""` fingerprint is the seed-18
    // Q4 ruling (keyless responses are user-independent). EuropePMC has
    // no key model at all (D2 table), so the fingerprint is ALWAYS "" —
    // there is no keyed partition to re-partition into (crossref
    // precedent).
    const { adapter } = makeAdapter();
    const request = { query: "attention", controls: {} };
    const identity = adapter.science.search.cacheIdentity(request);
    assert.equal(identity.supplier, "europepmc");
    assert.equal(identity.capability, "science.search");
    assert.equal(identity.credentialFingerprint, "");
    assert.deepEqual(identity.request, request);
  });

  it('get identity: capability science.get, fingerprint "", identifier echoed', () => {
    const { adapter } = makeAdapter();
    const identity = adapter.science.get.cacheIdentity({ identifier: "36959025" });
    assert.equal(identity.supplier, "europepmc");
    assert.equal(identity.capability, "science.get");
    assert.equal(identity.credentialFingerprint, "");
    assert.deepEqual(identity.request, { identifier: "36959025" });
  });
});

// ---------------------------------------------------------------------------
// Politeness — plain house USER_AGENT (D2 politeness bullet)
// ---------------------------------------------------------------------------

describe("europepmc wire politeness — house USER_AGENT (TASKS T5; DESIGN D2 politeness)", () => {
  it("every request sends the house UA; no key model means no conditional posture", async () => {
    // GROUND: DESIGN D2 politeness bullet — "every science client sends
    // the house `USER_AGENT` (`scoutline/${VERSION}`)". The mailto
    // variants are openalex (query param) and crossref (UA-carried)
    // specifics; europepmc carries the plain house UA on every request.
    const { adapter, calls } = makeAdapter();
    await adapter.science.search.invoke({ query: "attention" });
    assert.equal(calls.length, 1);
    const headers = calls[0].init?.headers ?? {};
    const ua = headers["User-Agent"];
    assert.ok(
      typeof ua === "string" && ua.startsWith("scoutline/"),
      "house USER_AGENT on the wire",
    );
    assert.equal(calls[0].init?.method ?? "GET", "GET");
  });
});

// ---------------------------------------------------------------------------
// Diagnostics — keyless bounded probe smoke (D2 round-3)
// ---------------------------------------------------------------------------

describe("europepmc diagnostics — keyless bounded probe (TASKS T5; DESIGN D2 round-3; PRD AC-5)", () => {
  it("probe:false resolves without touching the network", async () => {
    const { adapter, calls } = makeAdapter();
    await adapter.diagnostics.invoke({ probe: false });
    assert.equal(calls.length, 0);
  });

  it("probe:true makes exactly ONE bounded keyless wire call on the search endpoint, pageSize bounded", async () => {
    // GROUND: DESIGN D2 round-3 — doctor probes every always-configured
    // science supplier; the probe is ONE minimal keyless wire call
    // (arXiv max_results=1 precedent). On the europepmc wire the cheapest
    // bounded call is the search endpoint with pageSize=1.
    const { adapter, calls } = makeAdapter();
    await adapter.diagnostics.invoke({ probe: true });
    assert.equal(calls.length, 1, "exactly one wire call");
    const wireUrl = new URL(calls[0].url);
    assert.equal(
      wireUrl.origin + wireUrl.pathname,
      "https://www.ebi.ac.uk/europepmc/webservices/rest/search",
      "probe targets the search endpoint",
    );
    assert.equal(
      wireUrl.searchParams.get("pageSize"),
      "1",
      "probe is bounded — pageSize=1, never a full search",
    );
    assert.equal(wireUrl.searchParams.get("query"), "*", "probe carries a valid search criterion");
  });

  it("a failing probe rejects (never resolves silently)", async () => {
    const descriptor = createEuropepmcDescriptor({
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

describe("Europe PMC 429 — keyless rate limit maps to QuotaError (DESIGN D4b honest class)", () => {
  it("a 429 response rejects with QuotaError and statusCode 429 on search invoke", async () => {
    const descriptor = createEuropepmcDescriptor({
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
// Retry-After header seam — Lane P P2 no-op pin (#186)
// ---------------------------------------------------------------------------

describe("Europe PMC retry-hint seam — no documented emitter; no-op pin (#186 P2)", () => {
  // GROUND: Europe PMC documents NO delay-hint headers. NO-OP pin: the status-map site now consults the parser; with no hint headers the error path stays byte-identical (field absent).
  //
  // The SEAM is still exercised: the Response headers are consulted at
  // the status-map site, and the no-op observable truth is that no
  // header value means no field.
  function hintDescriptor(status, headers) {
    return createEuropepmcDescriptor({
      transport: {
        fetch: async () => ({ ok: false, status, headers, text: async () => "" }),
      },
    });
  }

  it("a 429 with no hint headers still rejects as QuotaError with retryAfterMs absent", async () => {
    const adapter = hintDescriptor(429, headersOf({})).create({ env: {} });
    await assert.rejects(
      adapter.science.search.invoke({ query: "x" }),
      (e) => {
        assert.ok(e instanceof QuotaError, "the honest 429 class is unchanged");
        assert.equal(e.statusCode, 429);
        assert.equal(e.retryAfterMs, undefined, "no documented emitter → no field");
        return true;
      },
    );
  });

  it("a 500 with no hint headers still rejects as ApiError with retryAfterMs absent", async () => {
    const adapter = hintDescriptor(500, headersOf({})).create({ env: {} });
    await assert.rejects(
      adapter.science.search.invoke({ query: "x" }),
      (e) => {
        assert.ok(e instanceof ApiError, "the 5xx class is unchanged");
        assert.equal(e.statusCode, 500);
        assert.equal(e.retryAfterMs, undefined, "field stays absent on the 5xx path");
        return true;
      },
    );
  });

  it("headers that carry no hint are inert — the error is byte-identical", async () => {
    const bare = hintDescriptor(500, headersOf({})).create({ env: {} });
    const withOtherHeaders = hintDescriptor(
      500,
      headersOf({ "Content-Type": "text/plain", "Retry-After-Not": "5" }),
    ).create({ env: {} });
    let bareErr;
    let otherErr;
    await assert.rejects(bare.science.search.invoke({ query: "x" }), (e) => {
      bareErr = e;
      return true;
    });
    await assert.rejects(withOtherHeaders.science.search.invoke({ query: "x" }), (e) => {
      otherErr = e;
      return true;
    });
    assert.equal(otherErr.message, bareErr.message, "unrelated headers change nothing");
    assert.equal(otherErr.retryAfterMs, undefined);
  });
});

// ---------------------------------------------------------------------------
// Bounded response execution hardening (#150)
// ---------------------------------------------------------------------------

describe("europepmc bounded response execution hardening (#150)", () => {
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
    const descriptor = createEuropepmcDescriptor({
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
        assert.match(err.message, /europe pmc response exceeds.*50MB.*refusing to buffer/i);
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
    const descriptor = createEuropepmcDescriptor({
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
        assert.match(err.message, /europe pmc response exceeds.*50MB.*refusing to buffer/i);
        return true;
      },
    );
    assert.ok(chunksYielded > 50, "should have read past 50MB before rejecting");
    assert.ok(chunksYielded < totalChunks, "stream should stop yielding chunks once cancelled");
    assert.ok(chunksYielded <= 53, "stream should stop yielding chunks once cancelled");
    assert.equal(cancelCalled, true, "body stream must be cancelled");
  });

  it("headerless test double seam: minimal {ok, status, json()} double succeeds (pin a)", async () => {
    const descriptor = createEuropepmcDescriptor({
      transport: {
        fetch: async () => ({
          ok: true,
          status: 200,
          json: async () => ({ hitCount: 0, resultList: { result: [] } }),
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
    const descriptor = createEuropepmcDescriptor({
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
        assert.match(err.message, /europe pmc response exceeds.*50MB.*refusing to buffer/i);
        assert.doesNotMatch(err.message, /--out/);
        return true;
      },
    );
    assert.equal(cancelCalled, true, "body stream must be cancelled");
  });

  it("BOM-safe JSON parse: leading U+FEFF is stripped and parses successfully (pin c)", async () => {
    const payload = "\uFEFF" + JSON.stringify({
      hitCount: 1,
      resultList: {
        result: [WORK_FULL],
      },
    });
    const descriptor = createEuropepmcDescriptor({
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
    assert.equal(works[0].title, WORK_FULL.title);
  });

  it("BOM fallback-path parse: text() double returning U+FEFF strips BOM and parses (pin a)", async () => {
    const payload = "\uFEFF" + JSON.stringify({
      hitCount: 1,
      resultList: {
        result: [WORK_FULL],
      },
    });
    const descriptor = createEuropepmcDescriptor({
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
    assert.equal(works[0].title, WORK_FULL.title);
  });

  it("content-length boundary: declared length exactly equal to 50MB ceiling is allowed (strict >)", async () => {
    const payload = JSON.stringify({
      hitCount: 0,
      resultList: { result: [] },
    });
    const descriptor = createEuropepmcDescriptor({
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
    const descriptor = createEuropepmcDescriptor({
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

describe("europepmc abort signal threading and honest cancellation (#151)", () => {
  it("a pre-aborted caller signal rejects before transport is invoked", async () => {
    let fetchCalls = 0;
    const descriptor = createEuropepmcDescriptor({
      transport: {
        fetch: async () => {
          fetchCalls += 1;
          return { ok: true, status: 200, json: async () => ({}) };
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
        assert.match(e.message, /Europe PMC request was aborted by the caller/);
        assert.doesNotMatch(e.message, /timed out/i);
        return true;
      },
    );
    assert.equal(fetchCalls, 0, "transport fetch must never be invoked");
  });

  it("external abort mid-flight rejects with honest abort ApiError(499), not TimeoutError", async () => {
    const ac = new AbortController();
    const descriptor = createEuropepmcDescriptor({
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
        assert.match(e.message, /Europe PMC request was aborted by the caller/);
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
    const descriptor = createEuropepmcDescriptor({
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
        assert.match(e.message, /Europe PMC request was aborted by the caller/);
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
    const descriptor = createEuropepmcDescriptor({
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
    const descriptor = createEuropepmcDescriptor({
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
// Env seam — injected env must reach the client (#257). Sibling science
// capabilities (pubmed/openalex/searchapi) destructure `env` into their
// deps; europepmc dropped it, so the client's `deps.env ?? process.env`
// fallback read ambient env and an injected env value was silently bypassed.
// ---------------------------------------------------------------------------

describe("europepmc env seam — injected env reaches the client (#257)", () => {
  it("science.search arms its timeout from the INJECTED env's EUROPEPMC_TIMEOUT, not ambient", async () => {
    let armedDelayMs;
    const descriptor = createEuropepmcDescriptor({
      transport: {
        fetch: (_url, init) =>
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
        setTimeout: (cb, delayMs) => {
          armedDelayMs = delayMs;
          setImmediate(cb);
          return 123;
        },
        clearTimeout: () => {},
      },
    });
    const adapter = descriptor.create({ env: { EUROPEPMC_TIMEOUT: "12345" } });
    const promise = adapter.science.search.invoke({ query: "x" });
    await assert.rejects(promise, (e) => e instanceof TimeoutError);
    assert.equal(
      armedDelayMs,
      12345,
      "timeout must be armed from the injected env's EUROPEPMC_TIMEOUT (12345), not the ambient environment (default 30000)",
    );
  });
});

// ---------------------------------------------------------------------------
// Wrong-typed HTTP 200 fields (#642)
//
// GROUND: issue #642 — a numeric `firstPublicationDate` crashed `.slice`
// with a raw TypeError (UNKNOWN_ERROR) and a wrong-typed `title` was emitted
// as a non-string title. Same contract as the openalex block: the sibling
// malformed-response ApiError, terminal. See tests/openalex-adapter.test.js
// for the full rationale.
// ---------------------------------------------------------------------------

/** The sanitized rejection every wrong-typed field produces. */
function isMalformedEuropepmcResponse(error) {
  return (
    error instanceof ApiError &&
    error.code === "API_ERROR" &&
    error.statusCode === 500 &&
    error.retryable === false &&
    error.retryableExplicit === true &&
    error.message === "Europe PMC returned a malformed response"
  );
}

/** A deep copy of the valid fixture work with `mutate` applied. */
function workWith(mutate) {
  const work = structuredClone(WORK_FULL);
  mutate(work);
  return work;
}

/** Search and get share one response shape (the search envelope). */
const epmcResponse = (work) => ({
  version: "6.9",
  hitCount: 1,
  resultList: { result: [work] },
});

/** Entry points: [name, invoke, response carrying one work]. */
const EUROPEPMC_ENTRY_POINTS = [
  [
    "europepmc search",
    (adapter) => adapter.science.search.invoke({ query: "attention" }),
    epmcResponse,
  ],
  [
    "europepmc get by PMID",
    (adapter) => adapter.science.get.invoke({ identifier: "36959025" }),
    epmcResponse,
  ],
];

/** [label, mutate] — every wrong-typed field rejected nothing on the base. */
const EUROPEPMC_WRONG_TYPED_FIELDS = [
  ["firstPublicationDate as a number", (w) => { w.firstPublicationDate = 20230316; }],
  ["title as a number", (w) => { w.title = 123; }],
  ["title as an object", (w) => { w.title = {}; }],
];

describe("europepmc wrong-typed HTTP 200 fields reject with a sanitized ApiError (#642)", () => {
  for (const [entry, invoke, response] of EUROPEPMC_ENTRY_POINTS) {
    for (const [label, mutate] of EUROPEPMC_WRONG_TYPED_FIELDS) {
      it(`${entry}: ${label} rejects with the malformed-response ApiError — never a raw TypeError or a non-string title`, async () => {
        const { adapter, calls } = makeAdapter(response(workWith(mutate)));
        await assert.rejects(invoke(adapter), isMalformedEuropepmcResponse);
        assert.equal(calls.length, 1, "one wire call — the rejection is the normalizer's, after the single request");
      });
    }

    it(`${entry}: a null and an empty firstPublicationDate are valid wire shapes — year stays absent`, async () => {
      for (const firstPublicationDate of [null, ""]) {
        const { adapter } = makeAdapter(response(workWith((w) => { w.firstPublicationDate = firstPublicationDate; })));
        const result = await invoke(adapter);
        const work = Array.isArray(result) ? result[0] : result;
        assert.equal(Object.hasOwn(work, "year"), false, `firstPublicationDate ${JSON.stringify(firstPublicationDate)}`);
      }
    });

    it(`${entry}: a null title is a valid wire shape — the work still maps with title ""`, async () => {
      const { adapter } = makeAdapter(response(workWith((w) => { w.title = null; })));
      const result = await invoke(adapter);
      const work = Array.isArray(result) ? result[0] : result;
      assert.equal(work.title, "");
      assert.equal(work.url, "https://europepmc.org/article/MED/36959025");
    });
  }

  it("europepmc: a wrong-typed HTTP 200 costs exactly one wire call through the shared retry seam — terminal, never retried", async () => {
    const { adapter, calls } = makeAdapter(
      epmcResponse(workWith((w) => { w.firstPublicationDate = 20230316; })),
    );
    let sleeps = 0;
    await assert.rejects(
      executeProviderOperation(
        "science-search",
        () => adapter.science.search.invoke({ query: "attention" }),
        {
          sleep: async () => { sleeps += 1; },
          random: () => 0,
        },
      ),
      // The error class only — the wire count below is this row's own assertion.
      (error) =>
        error instanceof ApiError &&
        error.statusCode === 500 &&
        error.message === "Europe PMC returned a malformed response",
    );
    assert.equal(calls.length, 1, "a deterministic wrong-typed body is not requested twice");
    assert.equal(sleeps, 0, "no backoff before the rejection surfaces");
  });
});
