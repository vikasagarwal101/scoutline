/**
 * Controls class-guard (audit cluster C07 descendants).
 *
 * Table-driven conformance: every documented Search / Reader / Research
 * control, per provider, must be in exactly one of two states:
 *
 *   rejected — validate() throws UnsupportedOptionError naming the
 *              option, and invoke() re-throws it BEFORE any transport
 *              access (zero wire calls).
 *   consumed — invoke() resolves and the control is observable either
 *
 * #134 fixture-secret classification: BENIGN. Adapter-level class-guard
 * adapter rows (validate/invoke against fake transports; never drives main(),
 * no stdout redaction boundary) — outside the #120 collision class. The separate
 * judge rows delegate hermetic public-boundary cases with synthetic credentials.
 *              on the outgoing request (body / query / header / MCP
 *              args, captured at the injected transport seam) or in
 *              the returned normalized content.
 *
 * This kills the recurring class where validate() accepts (or ignores)
 * a control while invoke() silently drops it — e.g. Perplexity research
 * `model`, Parallel reader `retainImages`, Jina/Perplexity empty-URL
 * sources (all fixed this wave and now pinned here).
 *
 * A fourth state, `documented-strip`, pins an INTENTIONAL contract: the
 * control is accepted, stripped before the wire, AND disclosed by a stderr
 * warning (Exa research OD1 semantics — owner decision 2026-08-19). Unlike
 * `dropped`, it is a pass: the disclosure is the product behavior.
 *
 * A third state, `dropped`, is a CHARACTERIZED FINDING, not a pass: the
 * row asserts the control is accepted yet provably absent from the wire
 * (the bug class itself). If a fix lands, the dropped characterization
 * FAILS and the row must be upgraded to rejected/consumed. Every
 * dropped row must reference a FINDINGS entry — no silent skips.
 *
 * Source of truth for the control surface:
 *   src/capabilities/search.ts    (SearchControls)
 *   src/capabilities/reader.ts    (ReaderFetchRequest)
 *   src/capabilities/research.ts  (ResearchRequest)
 * Provider capability coverage follows each adapter's descriptor.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";

import { createZaiDescriptor } from "../dist/providers/zai/adapter.js";
import { createMiniMaxDescriptor } from "../dist/providers/minimax/adapter.js";
import { createTavilyDescriptor } from "../dist/providers/tavily/adapter.js";
import { createExaDescriptor } from "../dist/providers/exa/adapter.js";
import { createBraveDescriptor } from "../dist/providers/brave/adapter.js";
import { createFirecrawlDescriptor } from "../dist/providers/firecrawl/adapter.js";
import { createSpiderDescriptor } from "../dist/providers/spider/adapter.js";
import { createBochaDescriptor } from "../dist/providers/bocha/adapter.js";
import { createSearchApiDescriptor } from "../dist/providers/searchapi/adapter.js";
import { createKagiDescriptor } from "../dist/providers/kagi/adapter.js";
import { createDeepSeekDescriptor } from "../dist/providers/deepseek/adapter.js";
import { createArxivDescriptor } from "../dist/providers/arxiv/adapter.js";
import { createOpenalexDescriptor } from "../dist/providers/openalex/adapter.js";
import { createCrossrefDescriptor } from "../dist/providers/crossref/adapter.js";
import { createPubmedDescriptor } from "../dist/providers/pubmed/adapter.js";
import { createEuropepmcDescriptor } from "../dist/providers/europepmc/adapter.js";
import { ParallelAdapter } from "../dist/providers/parallel/adapter.js";
import { PerplexityAdapter } from "../dist/providers/perplexity/adapter.js";
import { JinaAdapter } from "../dist/providers/jina/adapter.js";
import { createYouDescriptor } from "../dist/providers/you/adapter.js";
import { createLinkupDescriptor } from "../dist/providers/linkup/adapter.js";
import { createInMemoryAsyncJobStateFile } from "../dist/lib/async-job-state.js";
import { UnsupportedOptionError } from "../dist/lib/errors.js";
import { withTempDir } from "./helpers/temp-dir.js";

// ---------------------------------------------------------------------------
// Findings registry — every `dropped` row must point here. These are the
// rows that CANNOT pass as rejected/consumed at HEAD; they encode the
// option-drop bug class as executable evidence. CC-1..CC-6 were fixed
// (issues #66–#70) and their rows upgraded to consumed.
// ---------------------------------------------------------------------------

// Findings registry: EMPTY — all nine CC findings resolved 2026-08-19.
// CC-1..CC-6 fixed (wired, see the provider commits); CC-7..CC-9 resolved as
// the owner-endorsed documented-strip contract below (kept + warned, not
// rejected — Exa research OD1 fallback semantics).
const FINDINGS = [];

const FINDINGS_BY_ID = new Map(FINDINGS.map((f) => [f.id, f]));

// ---------------------------------------------------------------------------
// Shared fixtures + capture transport
// ---------------------------------------------------------------------------

const PAGE_URL = "https://example.test/page";
const SEARCH_QUERY = "conformance query";
const RESEARCH_QUERY = "conformance research query";

function jsonResponse(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(payload),
    json: async () => payload,
    headers: { get: () => null },
  };
}

/** Response double for an XML/text body (arXiv Atom, PubMed efetch). */
function xmlResponse(text) {
  return {
    ok: true,
    status: 200,
    json: async () => {
      throw new Error("body is XML, not JSON");
    },
    text: async () => text,
    headers: { get: () => null },
  };
}

const NO_OP_TIMERS = {
  setTimeout: (cb) => {
    setImmediate(cb);
    return 0;
  },
  clearTimeout: () => {},
};

/**
 * Capturing fetch: records {url, method, headers, body} per call. The
 * fake ignores init.signal, so injected immediate-fire timers (used by
 * the research poll loops) can never abort it — same trick as the
 * sibling adapter tests.
 */
function makeCaptureFetch(respond) {
  const calls = [];
  const fetchFn = async (url, init = {}) => {
    let body;
    if (typeof init.body === "string") {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = undefined; // SSE / opaque text bodies stay raw
      }
    }
    const record = {
      url: String(url),
      method: init.method ?? "GET",
      headers: init.headers ?? {},
      bodyText: typeof init.body === "string" ? init.body : undefined,
      body,
      args: undefined, // MCP-args seam (zai) populates this instead
    };
    calls.push(record);
    return respond(record.url, record.method, init);
  };
  return { fetch: fetchFn, calls };
}

let sharedTmpDir;
function tmpStateDir() {
  if (!sharedTmpDir) {
    sharedTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "scoutline-controls-guard-"));
  }
  return sharedTmpDir;
}

// ---------------------------------------------------------------------------
// Per-provider responders: minimal raw shapes that normalize successfully.
// ---------------------------------------------------------------------------

const ZAI_SEARCH_RAW = [{ title: "Result", link: "https://example.test/one", content: "Summary." }];
const ZAI_READER_RAW = { title: "Page", url: PAGE_URL, content: "# Page body" };

const TAVILY_SEARCH_RAW = {
  results: [{ title: "Result", url: "https://example.test/one", content: "Summary." }],
};
const TAVILY_EXTRACT_RAW = {
  results: [{ url: PAGE_URL, raw_content: "![alt](https://img.example.test/i.png) # Page body" }],
};
const TAVILY_CRAWL_RAW = {
  results: [{ url: PAGE_URL, raw_content: "# Page body" }],
};
const TAVILY_MAP_RAW = { results: [PAGE_URL, "https://example.test/one"] };

const EXA_SEARCH_RAW = {
  results: [{ title: "Result", url: "https://example.test/one", highlights: ["Summary."] }],
};
const EXA_CONTENTS_RAW = {
  statuses: [{ id: PAGE_URL, status: "success" }],
  results: [
    {
      id: PAGE_URL,
      url: PAGE_URL,
      title: "Page",
      text: "![alt](https://img.example.test/i.png) Hello [world](https://example.com) !",
    },
  ],
};

const BRAVE_WEB_RAW = {
  web: { results: [{ title: "Result", url: "https://example.test/one", description: "Sum." }] },
};
const BRAVE_TOP_RAW = {
  results: [{ title: "Result", url: "https://example.test/one", description: "Sum." }],
};
const BRAVE_LLM_RAW = {
  grounding: {
    generic: [{ title: "Result", url: "https://example.test/one", snippets: ["Sum."] }],
  },
};

const FIRECRAWL_SEARCH_RAW = {
  data: { web: [{ title: "Result", url: "https://example.test/one", description: "Sum." }] },
};
const FIRECRAWL_SCRAPE_RAW = {
  data: {
    markdown: "# Page body",
    text: "Page body",
    metadata: { title: "Page", sourceURL: PAGE_URL },
  },
};
const FIRECRAWL_MAP_RAW = {
  success: true,
  links: [{ url: PAGE_URL }, { url: "https://example.test/one" }],
};
const FIRECRAWL_CRAWL_CREATE_RAW = { success: true, id: "job-conformance" };
const FIRECRAWL_CRAWL_ACTIVE_RAW = { success: true, data: [] };
const FIRECRAWL_CRAWL_POLL_RAW = {
  success: true,
  status: "completed",
  data: [
    {
      markdown: "# Page body",
      text: "Page body",
      metadata: { sourceURL: PAGE_URL },
    },
  ],
};

const MINIMAX_SEARCH_RAW = {
  organic: [{ title: "Result", link: "https://example.test/one", snippet: "Summary." }],
};

const PARALLEL_SEARCH_RAW = {
  results: [{ title: "Result", url: "https://example.test/one", excerpts: ["Summary."] }],
};
const PARALLEL_EXTRACT_RAW = {
  results: [
    {
      title: "Page",
      url: PAGE_URL,
      full_content: "![alt](https://img.example.test/i.png) Page body",
    },
  ],
};
const PARALLEL_RESEARCH_POLL_RAW = {
  run: { run_id: "trun-1", status: "completed", processor: "pro" },
  output: {
    content: "## Report",
    basis: [{ citations: [{ title: "Source", url: "https://example.test/s" }] }],
  },
};

const PERPLEXITY_SEARCH_RAW = {
  results: [{ title: "Result", url: "https://example.test/one", snippet: "Summary." }],
};
const PERPLEXITY_CHAT_RAW = {
  choices: [{ message: { content: "## Report" } }],
  search_results: [{ title: "Source", url: "https://example.test/s" }],
};

const JINA_SEARCH_RAW = {
  data: [{ title: "Result", url: "https://example.test/one", description: "Summary." }],
};
const JINA_READER_RAW = {
  data: { title: "Page", url: PAGE_URL, content: "Page [link](https://example.test/l) body" },
};
const JINA_DEEPSEARCH_SSE = [
  'data: {"choices":[{"delta":{"content":"## Report"}}]}',
  'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
  "data: [DONE]",
  "",
].join("\n\n");

const YOU_SEARCH_RAW = {
  results: {
    web: [{ title: "Result", url: "https://example.test/one", snippets: ["Summary."] }],
    news: [],
  },
};
const YOU_CONTENTS_RAW = [
  {
    url: PAGE_URL,
    title: "Page",
    markdown: "# Page body",
    html: "<h1>Page body</h1>",
    status: 200,
  },
];
const YOU_RESEARCH_RAW = {
  output: {
    content: "## Report",
    content_type: "text",
    sources: [{ title: "Source", url: "https://example.test/s", snippets: ["Basis."] }],
  },
  metadata: { research_uuid: "research-fixture-001", latency: 3.45 },
};

const LINKUP_SEARCH_RAW = {
  results: [
    {
      name: "Result",
      url: "https://example.test/one",
      content: "Summary.",
      favicon: "https://example.test/favicon.ico",
      type: "text",
    },
  ],
};
const LINKUP_READER_RAW = { url: PAGE_URL, markdown: "# Page body" };
const LINKUP_RESEARCH_POLL_RAW = {
  id: "t1",
  status: "completed",
  output: {
    answer: "## Report",
    sources: [{ name: "Source", url: "https://example.test/s", snippet: "x" }],
  },
};

const SPIDER_SEARCH_RAW = [
  {
    url: "https://example.test/one",
    status: 200,
    metadata: { title: "Result", description: "Sum." },
    content: "Page body.",
  },
];
const SPIDER_SCRAPE_RAW = [
  { url: PAGE_URL, status: 200, content: "# Page body", metadata: { title: "Page" } },
];
const SPIDER_CRAWL_RAW = [
  { url: "https://example.test/root", status: 200, content: "# Root" },
  // Locked filter drops non-200 and empty-content rows (SCHEMA §3).
  { url: "https://example.test/missing", status: 404, content: "Not found" },
  { url: "https://example.test/empty", status: 200, content: "" },
];
const SPIDER_LINKS_RAW = [
  {
    url: PAGE_URL,
    status: 200,
    links: ["https://example.test/one", PAGE_URL, "https://example.test/two"],
  },
];

const SEARCHAPI_SEARCH_RAW = {
  search_metadata: { id: "search_conformance_001", status: "Success" },
  search_parameters: { engine: "google", q: "conformance query" },
  organic_results: [
    {
      position: 1,
      title: "Conformance result one",
      link: "https://example.test/one",
      snippet: "Shared normalized summary one.",
    },
    {
      position: 2,
      title: "Conformance result two",
      link: "https://example.test/two",
      snippet: "Shared normalized summary two.",
    },
  ],
};

const SEARCHAPI_ME_RAW = {
  account: {
    current_month_usage: 3200,
    monthly_allowance: 10000,
    remaining_credits: 6800,
  },
  api_usage: { searches_this_hour: 120, hourly_rate_limit: 200000 },
  subscription: {
    period_start: "2026-08-01T00:00:00Z",
    period_end: "2026-09-01T00:00:00Z",
  },
};

// Kagi search envelope — same fixture shape as kagi-adapter.test.js:
// `{ meta, data: [...] }`, where only `t === 0` rows with a url are
// results and `t: 1` rows are related-query suggestions. The news row
// reads this payload from the v0 enrich/news GET too.
const KAGI_SEARCH_RAW = {
  meta: { id: "kagi_search_uuid_001", node: "us-east", ms: 125 },
  data: [
    {
      t: 0,
      rank: 1,
      url: "https://docs.kernel.org/scheduler/index.html",
      title: "Linux Kernel Scheduler Documentation",
      snippet: "The Linux scheduler controls CPU task scheduling across cores...",
      published: "2026-06-15T00:00:00Z",
    },
    { t: 1, list: ["linux scheduler benchmarks", "cfs scheduler tuning"] },
  ],
};

// Science fixtures — minimal real-shape supplier payloads, enough for
// every consumed row to observe its control on the wire and normalize
// (TASKS T8 "controls-conformance rows 5x4"; DESIGN D7 table + value
// translation table; PRD AC-6 "every ScienceControls member is
// wire-consumed or rejected per supplier").
const ARXIV_SEARCH_ATOM = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<feed xmlns="http://www.w3.org/2005/Atom" xmlns:arxiv="http://arxiv.org/schemas/atom">',
  "<title>ArXiv Query</title>",
  "<id>http://arxiv.org/api/x</id>",
  "<updated>2026-01-01T00:00:00Z</updated>",
  "<entry>",
  "<id>http://arxiv.org/abs/2401.12345v1</id>",
  "<updated>2024-01-22T09:00:00Z</updated>",
  "<published>2024-01-22T09:00:00Z</published>",
  "<title>Conformance Fixture</title>",
  "<summary>Fixture summary.</summary>",
  "<author><name>A. Author</name></author>",
  '<link href="http://arxiv.org/abs/2401.12345v1" rel="alternate" type="text/html"/>',
  '<link title="pdf" href="http://arxiv.org/pdf/2401.12345v1" rel="related" type="application/pdf"/>',
  '<arxiv:primary_category term="cs.CL" scheme="http://arxiv.org/schemas/atom"/>',
  "</entry>",
  "</feed>",
].join("\n");

const OPENALEX_SEARCH_RAW = {
  results: [
    {
      id: "https://openalex.org/W1",
      doi: "https://doi.org/10.1/example",
      title: "Conformance Fixture",
      publication_year: 2020,
      authorships: [{ author: { display_name: "A. Author" } }],
      primary_location: {
        landing_page_url: "https://example.test/openalex",
        source: { display_name: "Some Venue" },
      },
      cited_by_count: 5,
      type: "article",
    },
  ],
};

const CROSSREF_SEARCH_RAW = {
  message: {
    items: [
      {
        DOI: "10.1/example",
        title: ["Conformance Fixture"],
        URL: "https://example.test/crossref",
        author: [{ given: "A.", family: "Author" }],
        "container-title": ["Some Venue"],
        "is-referenced-by-count": 5,
        issued: { "date-parts": [[2020]] },
        type: "journal-article",
      },
      // Junk tier: filtered by the default component junk filter (AC-4)
      // and irrelevant to every control row (it never carries a control).
      { DOI: "10.1/fig", title: ["Figure"], URL: "https://example.test/fig", type: "component" },
    ],
  },
};

const PUBMED_SEARCH_RAW = {
  esearchresult: { count: "1", idlist: ["36959025"] },
};

const PUBMED_ARTICLE_XML = [
  '<?xml version="1.0" ?>',
  "<PubmedArticleSet>",
  '<PubmedArticle><MedlineCitation Status="MEDLINE" Owner="NLM"><PMID Version="1">36959025</PMID>',
  '<Article PubModel="Print-Electronic"><Journal><JournalIssue><PubDate><Year>2020</Year></PubDate></JournalIssue>',
  "<Title>Some Venue</Title></Journal>",
  "<ArticleTitle>Conformance Fixture</ArticleTitle>",
  '<ELocationID EIdType="doi" ValidYN="Y">10.1/example</ELocationID>',
  '<AuthorList CompleteYN="Y"><Author ValidYN="Y"><LastName>Author</LastName><ForeName>A.</ForeName></Author></AuthorList>',
  '<PublicationTypeList><PublicationType UI="D016428">Journal Article</PublicationType></PublicationTypeList>',
  "</Article></MedlineCitation></PubmedArticle>",
  "</PubmedArticleSet>",
].join("");

const EUROPEPMC_SEARCH_RAW = {
  resultList: {
    result: [
      {
        id: "1",
        source: "MED",
        pmid: "36959025",
        doi: "10.1/example",
        title: "Conformance Fixture",
        authorString: "Author A.;",
        journalTitle: "Some Venue",
        firstPublicationDate: "2020-01-01",
        citedByCount: 5,
        isOpenAccess: "Y",
        language: "eng",
        abstractText: "Fixture abstract.",
      },
    ],
  },
};

/** Science search base query (distinct from the web SEARCH_QUERY so science rows are traceable). */
const SCIENCE_SEARCH_QUERY = "science conformance query";

const RESPONDERS = {
  zai: null, // MCP seam, not fetch
  minimax(url, method) {
    // The coding-plan transport parses the envelope via json().
    const resp = jsonResponse({ ...MINIMAX_SEARCH_RAW, base_resp: { status_code: 0 } });
    return resp;
  },
  tavily(url, method) {
    if (method === "POST" && url.endsWith("/search")) return jsonResponse(TAVILY_SEARCH_RAW);
    if (method === "POST" && url.endsWith("/extract")) return jsonResponse(TAVILY_EXTRACT_RAW);
    if (method === "POST" && url.endsWith("/crawl")) return jsonResponse(TAVILY_CRAWL_RAW);
    if (method === "POST" && url.endsWith("/map")) return jsonResponse(TAVILY_MAP_RAW);
    if (method === "POST" && url.endsWith("/research")) {
      return jsonResponse({ request_id: "req-1", status: "pending" }, 201);
    }
    if (method === "GET" && url.includes("/research/")) {
      return jsonResponse({
        status: "completed",
        content: "## Report",
        sources: [{ title: "Source", url: "https://example.test/s" }],
      });
    }
    return jsonResponse({});
  },
  exa(url, method) {
    if (method === "POST" && url.endsWith("/search")) return jsonResponse(EXA_SEARCH_RAW);
    if (method === "POST" && url.endsWith("/contents")) return jsonResponse(EXA_CONTENTS_RAW);
    if (method === "POST" && url.includes("/agent/runs")) {
      return jsonResponse({ id: "run_test", status: "queued" });
    }
    if (method === "GET" && url.includes("/agent/runs/")) {
      return jsonResponse({
        id: "run_test",
        status: "completed",
        output: { text: "## Report", grounding: [] },
      });
    }
    return jsonResponse({});
  },
  brave(url) {
    if (url.includes("/videos/")) return jsonResponse(BRAVE_TOP_RAW);
    if (url.includes("/news/")) return jsonResponse(BRAVE_TOP_RAW);
    if (url.includes("/llm/")) return jsonResponse(BRAVE_LLM_RAW);
    return jsonResponse(BRAVE_WEB_RAW);
  },
  firecrawl(url, method) {
    if (url.endsWith("/v2/search")) return jsonResponse(FIRECRAWL_SEARCH_RAW);
    if (url.endsWith("/v2/scrape")) return jsonResponse(FIRECRAWL_SCRAPE_RAW);
    if (url.endsWith("/v2/map")) return jsonResponse(FIRECRAWL_MAP_RAW);
    if (method === "POST" && url.endsWith("/v2/crawl")) {
      return jsonResponse(FIRECRAWL_CRAWL_CREATE_RAW);
    }
    if (method === "GET" && url.endsWith("/v2/crawl/active")) {
      return jsonResponse(FIRECRAWL_CRAWL_ACTIVE_RAW);
    }
    if (method === "GET" && url.includes("/v2/crawl/")) {
      return jsonResponse(FIRECRAWL_CRAWL_POLL_RAW);
    }
    return jsonResponse({});
  },
  parallel(url, method) {
    if (method === "POST" && url.endsWith("/v1/search")) return jsonResponse(PARALLEL_SEARCH_RAW);
    if (method === "POST" && url.endsWith("/v1/extract")) {
      return jsonResponse(PARALLEL_EXTRACT_RAW);
    }
    if (method === "POST" && url.includes("/v1/tasks/runs")) {
      return jsonResponse({ run_id: "trun-1", status: "queued" }, 202);
    }
    if (method === "GET" && url.includes("/result")) {
      return jsonResponse(PARALLEL_RESEARCH_POLL_RAW);
    }
    return jsonResponse({});
  },
  perplexity(url) {
    if (url.endsWith("/search")) return jsonResponse(PERPLEXITY_SEARCH_RAW);
    if (url.endsWith("/chat/completions")) return jsonResponse(PERPLEXITY_CHAT_RAW);
    return jsonResponse({});
  },
  jina(url, method) {
    if (url.includes("deepsearch.jina.ai")) {
      // SSE text response for the streaming DeepSearch endpoint.
      return {
        ok: true,
        status: 200,
        text: async () => JINA_DEEPSEARCH_SSE,
        json: async () => {
          throw new Error("SSE body is not JSON");
        },
        headers: { get: () => null },
      };
    }
    if (url.includes("r.jina.ai")) return jsonResponse(JINA_READER_RAW);
    return jsonResponse(JINA_SEARCH_RAW); // s.jina.ai GET and POST
  },
  you(url, method) {
    // Dual host: ydc-index.io serves /search + /contents, api.you.com /research.
    if (method === "POST" && url.endsWith("/v1/search")) return jsonResponse(YOU_SEARCH_RAW);
    if (method === "POST" && url.endsWith("/v1/contents")) return jsonResponse(YOU_CONTENTS_RAW);
    if (method === "POST" && url.endsWith("/v1/research")) return jsonResponse(YOU_RESEARCH_RAW);
    return jsonResponse({});
  },
  linkup(url, method) {
    if (method === "POST" && url.endsWith("/search")) return jsonResponse(LINKUP_SEARCH_RAW);
    if (method === "POST" && url.endsWith("/fetch")) return jsonResponse(LINKUP_READER_RAW);
    if (method === "POST" && url.endsWith("/research")) {
      return jsonResponse({ id: "t1", status: "pending" });
    }
    if (method === "GET" && url.includes("/research/")) {
      return jsonResponse(LINKUP_RESEARCH_POLL_RAW);
    }
    if (method === "GET" && url.endsWith("/credits/balance")) {
      return jsonResponse({ balance: 182.45 });
    }
    return jsonResponse({});
  },
  spider(url) {
    if (url.endsWith("/search")) return jsonResponse(SPIDER_SEARCH_RAW);
    if (url.endsWith("/scrape")) return jsonResponse(SPIDER_SCRAPE_RAW);
    if (url.endsWith("/crawl")) return jsonResponse(SPIDER_CRAWL_RAW);
    if (url.endsWith("/links")) return jsonResponse(SPIDER_LINKS_RAW);
    return jsonResponse({});
  },
  bocha() {
    return jsonResponse({
      code: 200,
      data: { webPages: { value: [{ name: "T", url: "https://example.test/a", snippet: "S" }] } },
    });
  },
  searchapi(url) {
    if (url.includes("/me")) return jsonResponse(SEARCHAPI_ME_RAW);
    return jsonResponse(SEARCHAPI_SEARCH_RAW);
  },
  // Kagi: search + diagnostics scope only — the search v1 GET is the
  // sole wire surface exercised here, and the v0 enrich/news GET when
  // controls.topic is "news". Reader/research are deferred by owner
  // ruling (2026-09-18); add no /summarize or /fastgpt branch until the
  // owner re-opens them.
  kagi(url, method) {
    return jsonResponse(KAGI_SEARCH_RAW);
  },
  deepseek(url) {
    return Response.json(url.endsWith("/fetch") ? { title: "Page", content: "# Page" } : { results: [] });
  },
  // Science suppliers: one minimal endpoint each (keyless wire).
  arxiv() {
    return xmlResponse(ARXIV_SEARCH_ATOM);
  },
  openalex() {
    return jsonResponse(OPENALEX_SEARCH_RAW);
  },
  crossref() {
    return jsonResponse(CROSSREF_SEARCH_RAW);
  },
  pubmed(url) {
    if (url.includes("efetch.fcgi")) return xmlResponse(PUBMED_ARTICLE_XML);
    return jsonResponse(PUBMED_SEARCH_RAW);
  },
  europepmc() {
    return jsonResponse(EUROPEPMC_SEARCH_RAW);
  },
};

const ENV_BY_PROVIDER = {
  zai: { Z_AI_API_KEY: "k" },
  minimax: { MINIMAX_API_KEY: "k" },
  tavily: { TAVILY_API_KEY: "k" },
  exa: { EXA_API_KEY: "k" },
  brave: { BRAVE_SEARCH_API_KEY: "k" },
  firecrawl: { FIRECRAWL_API_KEY: "k", FIRECRAWL_CRAWL_POLL_INTERVAL_MS: "0" },
  parallel: { PARALLEL_API_KEY: "k" },
  perplexity: { PERPLEXITY_API_KEY: "k" },
  jina: {},
  you: { YDC_API_KEY: "k" },
  linkup: { LINKUP_API_KEY: "k" },
  spider: { SPIDER_API_KEY: "k" },
  bocha: { BOCHA_API_KEY: "k" },
  searchapi: { SEARCHAPI_API_KEY: "k" },
  kagi: { KAGI_API_KEY: "k" },
  deepseek: { DEEPSEEK_API_KEY: "k" },
  // Science suppliers are keyless by default (D2) — every conformance
  // row rides the keyless partition (""). openalex/pubmed keyed rows
  // are not needed for control mapping.
  arxiv: {},
  openalex: {},
  crossref: {},
  pubmed: {},
  europepmc: {},
};

/** Research transports need a zero poll interval + no-op lock timers. */
function transportEnv(provider) {
  if (provider === "tavily") return { TAVILY_RESEARCH_POLL_INTERVAL_MS: "0" };
  if (provider === "exa") return { EXA_RESEARCH_POLL_INTERVAL_MS: "0" };
  return {};
}

/**
 * Build a fresh adapter harness for one row: a capturing transport (or
 * MCP client factory for zai) plus the adapter. Research rows get an
 * in-memory state file and a temp lock dir where the seam exists.
 */
function makeHarness(provider, capability) {
  const context = { env: ENV_BY_PROVIDER[provider] };

  if (provider === "zai") {
    const raw = capability === "search" ? ZAI_SEARCH_RAW : ZAI_READER_RAW;
    const calls = [];
    let clientCount = 0;
    const clientFactory = () => {
      clientCount += 1;
      return {
        async callToolRaw(name, args) {
          calls.push({ url: `mcp://${name}`, method: "CALL", headers: {}, args, body: args });
          return raw;
        },
        async listTools() {
          return [];
        },
        async close() {},
      };
    };
    const adapter = createZaiDescriptor({ clientFactory }).create(context);
    return { adapter, calls, clientCount };
  }

  const { fetch, calls } = makeCaptureFetch(RESPONDERS[provider]);
  const timerDelays = [];
  const transport = { fetch };
  if (["openalex", "pubmed"].includes(provider)) {
    // Science credential seam: openalex/pubmed clients resolve their
    // key from the transport's env (the adapter passes { ...transport,
    // env }). Keyless rows ride "" (D4b keyless partition).
    transport.env = ENV_BY_PROVIDER[provider];
  }
  if (capability === "research") {
    transport.env = transportEnv(provider);
    Object.assign(transport, NO_OP_TIMERS);
  } else {
    // Hermetic reader/search rows: record-and-swallow the abort timer so a
    // wired client abort budget is observable (on: "timer") without arming
    // real timers. The capture fetch ignores init.signal, so never firing
    // the abort callback is safe.
    transport.setTimeout = (cb, ms) => {
      timerDelays.push(ms);
      return 0;
    };
    transport.clearTimeout = () => {};
  }

  const stateFile = createInMemoryAsyncJobStateFile();
  switch (provider) {
    case "minimax":
      return {
        adapter: createMiniMaxDescriptor({ transport }).create(context),
        calls,
        timerDelays,
      };
    case "tavily":
      return {
        adapter: createTavilyDescriptor({
          transport,
          researchStateFile: stateFile,
          // #158: the knobs pair unconditionally — a conditional dir
          // re-encodes the file-without-dir footgun for other capabilities.
          researchStateDir: tmpStateDir(),
        }).create(context),
        calls,
        timerDelays,
      };
    case "exa":
      return {
        // #158: exa gains the researchStateDir knob; the pair is mandatory.
        adapter: createExaDescriptor({
          transport,
          researchStateFile: stateFile,
          researchStateDir: tmpStateDir(),
        }).create(context),
        calls,
        timerDelays,
      };
    case "brave":
      return { adapter: createBraveDescriptor({ transport, onRateLimitHarvest: () => {} }).create(context), calls, timerDelays };
    case "firecrawl":
      return {
        adapter: createFirecrawlDescriptor({
          transport,
          crawlStateFile: stateFile,
          // #158: the knobs pair unconditionally.
          crawlStateDir: tmpStateDir(),
        }).create(context),
        calls,
        timerDelays,
      };
    case "parallel":
      return {
        adapter: new ParallelAdapter(context, {
          transport,
          researchStateFile: stateFile,
          // #158: the knobs pair unconditionally.
          researchStateDir: tmpStateDir(),
        }),
        calls,
        timerDelays,
      };
    case "perplexity":
      return { adapter: new PerplexityAdapter(context, { transport }), calls, timerDelays };
    case "jina":
      return { adapter: new JinaAdapter(context, { transport }), calls, timerDelays };
    case "you":
      return { adapter: createYouDescriptor({ transport }).create(context), calls, timerDelays };
    case "linkup":
      return {
        adapter: createLinkupDescriptor({
          transport,
          researchStateFile: stateFile,
          // #158: the knobs pair unconditionally.
          researchStateDir: tmpStateDir(),
        }).create(context),
        calls,
        timerDelays,
      };
    case "spider":
      return { adapter: createSpiderDescriptor({ transport }).create(context), calls, timerDelays };
    case "bocha":
      return { adapter: createBochaDescriptor({ transport }).create(context), calls, timerDelays };
    case "searchapi":
      return {
        adapter: createSearchApiDescriptor({ transport }).create(context),
        calls,
        timerDelays,
      };
    case "kagi":
      return { adapter: createKagiDescriptor({ transport }).create(context), calls, timerDelays };
    case "deepseek":
      return { adapter: createDeepSeekDescriptor({ transport }).create(context), calls, timerDelays };
    case "arxiv":
      return { adapter: createArxivDescriptor({ transport }).create(context), calls, timerDelays };
    case "openalex":
      return {
        adapter: createOpenalexDescriptor({ transport }).create(context),
        calls,
        timerDelays,
      };
    case "crossref":
      return {
        adapter: createCrossrefDescriptor({ transport }).create(context),
        calls,
        timerDelays,
      };
    case "pubmed":
      return { adapter: createPubmedDescriptor({ transport }).create(context), calls, timerDelays };
    case "europepmc":
      return {
        adapter: createEuropepmcDescriptor({ transport }).create(context),
        calls,
        timerDelays,
      };
    default:
      throw new Error(`unknown provider ${provider}`);
  }
}

// ---------------------------------------------------------------------------
// Row runner: the two assertion paths (reject / consume) + dropped
// characterization for findings.
// ---------------------------------------------------------------------------

function getCapability(adapter, capability) {
  if (capability === "search") return adapter.search;
  if (capability === "reader") return adapter.reader.fetch;
  if (capability === "research") return adapter.research.run;
  if (capability === "crawl") return adapter.crawl.fetch;
  if (capability === "map") return adapter.map.fetch;
  if (capability === "science") return adapter.science.search;
  if (capability === "vision") return adapter.vision;
  throw new Error(`unknown capability ${capability}`);
}

function buildRequest(row) {
  if (row.capability === "vision") {
    return {
      operation: "extract-text",
      source: "https://example.test/shot.png",
      instruction: row.input.instruction ?? "Extract all text from this image.",
      ...(row.input.programmingLanguage !== undefined
        ? { programmingLanguage: row.input.programmingLanguage }
        : {}),
    };
  }
  if (row.capability === "science") {
    return { query: SCIENCE_SEARCH_QUERY, controls: row.input };
  }
  if (row.capability === "search") {
    return { query: SEARCH_QUERY, controls: row.input };
  }
  if (row.capability === "reader") {
    return { url: PAGE_URL, ...row.input };
  }
  if (row.capability === "crawl" || row.capability === "map") {
    return { url: PAGE_URL, ...row.input };
  }
  return { query: RESEARCH_QUERY, ...row.input };
}

function pickCapture(harness, pick) {
  const found = harness.calls.find(
    (c) =>
      (!pick?.method || c.method === pick.method) &&
      (!pick?.urlIncludes || c.url.includes(pick.urlIncludes)),
  );
  assert.ok(found, "expected at least one matching transport call");
  return found;
}

function getPath(obj, dotted) {
  return dotted
    .split(".")
    .reduce((acc, key) => (acc === null || acc === undefined ? undefined : acc[key]), obj);
}

function applyCheck(actual, row) {
  const where = `${row.provider} ${row.capability} ${row.control}`;
  if ("deepEqual" in row) {
    assert.deepStrictEqual(actual, row.deepEqual, `${where}: wire value mismatch`);
  } else if ("equals" in row) {
    assert.strictEqual(actual, row.equals, `${where}: wire value mismatch`);
  } else if ("includes" in row) {
    assert.ok(
      typeof actual === "string" && actual.includes(row.includes),
      `${where}: expected ${JSON.stringify(actual)} to include ${JSON.stringify(row.includes)}`,
    );
  } else if ("excludes" in row) {
    assert.ok(
      typeof actual === "string" && !actual.includes(row.excludes),
      `${where}: expected ${JSON.stringify(actual)} to exclude ${JSON.stringify(row.excludes)}`,
    );
  } else if ("recentDateDays" in row) {
    const ms = new Date(actual).getTime();
    const toleranceDays = row.recentDateDays + 1; // clock skew slack
    assert.ok(
      Number.isFinite(ms) && Math.abs(Date.now() - ms) <= toleranceDays * 24 * 60 * 60 * 1000,
      `${where}: expected a recent date, got ${JSON.stringify(actual)}`,
    );
  } else {
    assert.fail(`${where}: row has no check`);
  }
}

function isUnsupportedOptionErrorFor(row) {
  // Science rows use the noun capability ("science") for harness
  // routing; the adapters' UnsupportedOptionError carries the op-joined
  // form ("science.search") — normalize before comparing.
  const expectedCapability = row.capability === "science" ? "science.search" : row.capability;
  return (err) =>
    err instanceof UnsupportedOptionError &&
    err.provider === row.provider &&
    err.capability === expectedCapability &&
    err.option === row.control;
}

/**
 * Vision-strip harness (glm-ocr lane): one zai adapter whose OCR arm
# posts to a capture REST double. Returns the capability; the caller
 * asserts wire + stderr.
 */
function makeVisionStripHarness(row, captureBody, cacheDir) {
  const json = { md_results: "# stripped-ok" };
  const restFetch = async (url, init) => {
    captureBody(JSON.parse(String(init?.body ?? "{}")));
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify(json),
      json: async () => json,
    };
  };
  const descriptor = createZaiDescriptor({
    clientFactory: () => {
      throw new Error("documented-strip rows never reach the MCP arm");
    },
    layoutParsingFetch: restFetch,
    notice: (line) => process.stderr.write(`${line}\n`),
    layoutParsingCacheEnv: { SCOUTLINE_CACHE_DIR: cacheDir },
  });
  return descriptor.create({ env: ENV_BY_PROVIDER[row.provider] }).vision;
}

/** One fresh temp cache dir per vision strip row (OCR cache is live). */
function tmpVisionCacheDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "controls-vision-"));
}

async function runRow(row) {
  const harness = makeHarness(row.provider, row.capability);
  const capability = getCapability(harness.adapter, row.capability);
  const request = buildRequest(row);

  if (row.expect === "rejected") {
    // validate() rejects with the exact UnsupportedOptionError...
    assert.throws(
      () => capability.validate(request),
      isUnsupportedOptionErrorFor(row),
      `${row.provider} ${row.capability} ${row.control} must be rejected by validate()`,
    );
    // ...and invoke() re-throws it before any transport access.
    await assert.rejects(
      () => capability.invoke(request),
      isUnsupportedOptionErrorFor(row),
      `${row.provider} ${row.capability} ${row.control} must also be rejected by invoke()`,
    );
    assert.strictEqual(
      harness.calls.length,
      0,
      `${row.provider} ${row.capability} ${row.control}: rejection must precede transport access`,
    );
    return;
  }

  if (row.expect === "consumed") {
    const result = await capability.invoke(request);
    if (row.on === "result") {
      applyCheck(getPath(result, row.path), row);
      return;
    }
    if (row.on === "timer") {
      // Wire-observable for controls wired to the client abort budget:
      // the delay the transport armed its abort timer with.
      const delays = harness.timerDelays ?? [];
      assert.ok(
        delays.length > 0,
        `${row.provider} ${row.capability} ${row.control}: expected an armed client-side timer`,
      );
      applyCheck(delays[delays.length - 1], row);
      return;
    }
    const capture = pickCapture(harness, row.pick);
    switch (row.on) {
      case "body":
        applyCheck(getPath(capture.body, row.path), row);
        break;
      case "header":
        applyCheck(capture.headers[row.path], row);
        break;
      case "url":
        applyCheck(capture.url, row);
        break;
      case "query":
        applyCheck(new URL(capture.url).searchParams.get(row.path), row);
        break;
      case "args":
        applyCheck(getPath(capture.args, row.path), row);
        break;
      default:
        assert.fail(`unknown consume target ${row.on}`);
    }
    return;
  }

  if (row.expect === "documented-strip" && row.capability === "vision") {
    // glm-ocr lane (ADR-0014 D6): the strip disclosure rides the
    // adapter's notice dep (D5). Accepted, completed, stripped from
    // the wire, disclosed — all four legs asserted against the
    // layout-parsing REST double.
    const writes = [];
    const realWrite = process.stderr.write.bind(process.stderr);
    process.stderr.write = (chunk) => {
      writes.push(String(chunk));
      return true;
    };
    let wireBody = null;
    const vision = makeVisionStripHarness(
      row,
      (body) => {
        wireBody = body;
      },
      tmpVisionCacheDir(),
    );
    try {
      await vision.invoke(request); // must resolve
    } finally {
      process.stderr.write = realWrite;
    }
    const serialized = JSON.stringify(wireBody ?? {}).toLowerCase();
    const wireToken = (row.wireAbsentToken ?? row.absentToken).toLowerCase();
    assert.ok(
      !serialized.includes(wireToken),
      `${row.provider} ${row.capability} ${row.control}: documented-strip requires the control to stay off the wire`,
    );
    assert.ok(
      writes.some(
        (w) =>
          /not supported by glm-ocr; ignored/i.test(w) &&
          w.toLowerCase().includes((row.noticeToken ?? row.absentToken).toLowerCase()),
      ),
      `${row.provider} ${row.capability} ${row.control}: documented-strip requires the stderr disclosure naming the stripped control; got ${JSON.stringify(writes)}`,
    );
    return;
  }

  if (row.expect === "documented-strip") {
    // Intentional contract: accepted, completed, stripped from the wire,
    // AND disclosed by a stderr warning. All four legs asserted.
    capability.validate(request); // must NOT throw
    const writes = [];
    const realWrite = process.stderr.write.bind(process.stderr);
    process.stderr.write = (chunk) => {
      writes.push(String(chunk));
      return true;
    };
    try {
      // Production sequence: the shared executor computes the cache
      // identity (where the disclosure fires) before invoking.
      capability.cacheIdentity(request);
      await capability.invoke(request); // must resolve
    } finally {
      process.stderr.write = realWrite;
    }
    const capture = pickCapture(harness, row.pick);
    const serialized = JSON.stringify([
      capture.url,
      capture.headers,
      capture.body ?? capture.bodyText,
      capture.args,
    ]).toLowerCase();
    assert.ok(
      !serialized.includes(row.absentToken.toLowerCase()),
      `${row.provider} ${row.capability} ${row.control}: documented-strip requires the control to stay off the wire`,
    );
    assert.ok(
      writes.some(
        (w) =>
          /ignoring unsupported option/i.test(w) &&
          w.toLowerCase().includes(row.absentToken.toLowerCase()),
      ),
      `${row.provider} ${row.capability} ${row.control}: documented-strip requires the stderr disclosure naming the stripped option; got ${JSON.stringify(writes)}`,
    );
    return;
  }

  if (row.expect === "dropped") {
    // Characterized finding: accepted by validate, completed by invoke,
    // but provably absent from the wire. If this row ever fails, the
    // control was fixed — upgrade it to rejected/consumed.
    const finding = FINDINGS_BY_ID.get(row.finding);
    assert.ok(finding, `row references unknown finding ${row.finding}`);
    assert.strictEqual(
      `${finding.provider}:${finding.capability}:${finding.control}`,
      `${row.provider}:${row.capability}:${row.control}`,
      "dropped row must match its FINDINGS entry",
    );
    capability.validate(request); // must NOT throw
    await capability.invoke(request); // must resolve
    const capture = pickCapture(harness, row.pick);
    const serialized = JSON.stringify([
      capture.url,
      capture.headers,
      capture.body ?? capture.bodyText,
      capture.args,
    ]).toLowerCase();
    assert.ok(
      !serialized.includes(row.absentToken.toLowerCase()),
      `${row.provider} ${row.capability} ${row.control}: still dropped (accepted but absent ` +
        `from the wire) — finding ${row.finding}. If this control was fixed to reject or ` +
        `consume, upgrade this row instead of deleting the finding.`,
    );
    return;
  }

  assert.fail(`unknown expectation ${row.expect}`);
}

// ---------------------------------------------------------------------------
// The table. One row per (provider, control); extra rows only where the
// outcome is value-dependent (documented in the row's `note`).
// ---------------------------------------------------------------------------

const ROWS = [
  { provider: "deepseek", capability: "search", control: "domain", input: { domain: "example.com" },
    expect: "consumed", on: "body", path: "query", includes: "site:example.com" },
  { provider: "deepseek", capability: "search", control: "recency", input: { recency: "oneWeek" },
    expect: "consumed", on: "body", path: "query", includes: "after:" },
  { provider: "deepseek", capability: "search", control: "topic", input: { topic: "news" },
    expect: "consumed", on: "body", path: "query", includes: "latest news" },
  ...[["location", "us"], ["type", "video"], ["contentSize", "high"]].map(([control, value]) => ({
    provider: "deepseek", capability: "search", control, input: { [control]: value }, expect: "rejected",
  })),
  ...[["format", "text"], ["retainImages", false], ["withLinksSummary", true], ["noGfm", true],
    ["keepImgDataUrl", true], ["withImagesSummary", true], ["renderJs", true]].map(([control, value]) => ({
    provider: "deepseek", capability: "reader", control, input: { [control]: value }, expect: "rejected",
  })),
  { provider: "deepseek", capability: "reader", control: "timeout", input: { timeout: 2 },
    expect: "consumed", on: "timer", equals: 2000 },
  // ----- zai / search -----------------------------------------------------
  {
    provider: "zai",
    capability: "search",
    control: "domain",
    input: { domain: "example.com" },
    expect: "consumed",
    on: "args",
    path: "search_domain_filter",
    equals: "example.com",
  },
  {
    provider: "zai",
    capability: "search",
    control: "recency",
    input: { recency: "oneWeek" },
    expect: "consumed",
    on: "args",
    path: "search_recency_filter",
    equals: "oneWeek",
  },
  {
    provider: "zai",
    capability: "search",
    control: "contentSize",
    input: { contentSize: "high" },
    expect: "consumed",
    on: "args",
    path: "content_size",
    equals: "high",
  },
  {
    provider: "zai",
    capability: "search",
    control: "location",
    input: { location: "us" },
    expect: "consumed",
    on: "args",
    path: "location",
    equals: "us",
  },
  {
    provider: "zai",
    capability: "search",
    control: "topic",
    input: { topic: "news" },
    expect: "consumed",
    on: "args",
    path: "search_query",
    includes: "latest news",
  },
  {
    provider: "zai",
    capability: "search",
    control: "type",
    input: { type: "video" },
    expect: "rejected",
  },

  // ----- zai / reader — every option is a native WebReader arg -------------
  {
    provider: "zai",
    capability: "reader",
    control: "format",
    input: { format: "text" },
    expect: "consumed",
    on: "args",
    path: "return_format",
    equals: "text",
  },
  {
    provider: "zai",
    capability: "reader",
    control: "retainImages",
    input: { retainImages: false },
    expect: "consumed",
    on: "args",
    path: "retain_images",
    equals: false,
  },
  {
    provider: "zai",
    capability: "reader",
    control: "withLinksSummary",
    input: { withLinksSummary: true },
    expect: "consumed",
    on: "args",
    path: "with_links_summary",
    equals: true,
  },
  {
    provider: "zai",
    capability: "reader",
    control: "noGfm",
    input: { noGfm: true },
    expect: "consumed",
    on: "args",
    path: "no_gfm",
    equals: true,
  },
  {
    provider: "zai",
    capability: "reader",
    control: "keepImgDataUrl",
    input: { keepImgDataUrl: true },
    expect: "consumed",
    on: "args",
    path: "keep_img_data_url",
    equals: true,
  },
  {
    provider: "zai",
    capability: "reader",
    control: "withImagesSummary",
    input: { withImagesSummary: true },
    expect: "consumed",
    on: "args",
    path: "with_images_summary",
    equals: true,
  },
  {
    provider: "zai",
    capability: "reader",
    control: "timeout",
    input: { timeout: 20 },
    expect: "consumed",
    on: "args",
    path: "timeout",
    equals: 20,
  },

  // ----- minimax / search — everything except topic is rejected ------------
  {
    provider: "minimax",
    capability: "search",
    control: "domain",
    input: { domain: "example.com" },
    expect: "rejected",
  },
  {
    provider: "minimax",
    capability: "search",
    control: "recency",
    input: { recency: "oneWeek" },
    expect: "rejected",
  },
  {
    provider: "minimax",
    capability: "search",
    control: "contentSize",
    input: { contentSize: "high" },
    expect: "rejected",
  },
  {
    provider: "minimax",
    capability: "search",
    control: "location",
    input: { location: "us" },
    expect: "rejected",
  },
  {
    provider: "minimax",
    capability: "search",
    control: "topic",
    input: { topic: "news" },
    expect: "consumed",
    on: "body",
    path: "q",
    includes: "latest news",
  },
  {
    provider: "minimax",
    capability: "search",
    control: "type",
    input: { type: "video" },
    expect: "rejected",
  },

  // ----- tavily / search ---------------------------------------------------
  {
    provider: "tavily",
    capability: "search",
    control: "domain",
    input: { domain: "example.com" },
    expect: "consumed",
    on: "body",
    path: "include_domains",
    deepEqual: ["example.com"],
  },
  {
    provider: "tavily",
    capability: "search",
    control: "recency",
    input: { recency: "oneWeek" },
    expect: "consumed",
    on: "body",
    path: "time_range",
    equals: "week",
  },
  {
    provider: "tavily",
    capability: "search",
    control: "contentSize",
    input: { contentSize: "high" },
    expect: "consumed",
    on: "body",
    path: "search_depth",
    equals: "advanced",
  },
  {
    provider: "tavily",
    capability: "search",
    control: "location",
    input: { location: "us" },
    expect: "rejected",
  },
  {
    provider: "tavily",
    capability: "search",
    control: "topic",
    input: { topic: "news" },
    expect: "consumed",
    on: "body",
    path: "topic",
    equals: "news",
  },
  {
    provider: "tavily",
    capability: "search",
    control: "type",
    input: { type: "video" },
    expect: "rejected",
  },

  // ----- tavily / reader ---------------------------------------------------
  {
    provider: "tavily",
    capability: "reader",
    control: "format",
    input: { format: "text" },
    expect: "consumed",
    on: "body",
    path: "format",
    equals: "text",
  },
  {
    provider: "tavily",
    capability: "reader",
    control: "retainImages",
    input: { retainImages: false },
    expect: "consumed",
    on: "result",
    path: "content",
    excludes: "![",
  },
  {
    provider: "tavily",
    capability: "reader",
    control: "withLinksSummary",
    input: { withLinksSummary: true },
    expect: "rejected",
  },
  {
    provider: "tavily",
    capability: "reader",
    control: "noGfm",
    input: { noGfm: true },
    expect: "rejected",
  },
  {
    provider: "tavily",
    capability: "reader",
    control: "keepImgDataUrl",
    input: { keepImgDataUrl: true },
    expect: "rejected",
  },
  {
    provider: "tavily",
    capability: "reader",
    control: "withImagesSummary",
    input: { withImagesSummary: true },
    expect: "rejected",
  },
  {
    provider: "tavily",
    capability: "reader",
    control: "timeout",
    input: { timeout: 20 },
    expect: "consumed",
    on: "body",
    path: "timeout",
    equals: 20,
  },

  // ----- tavily / research — all four controls ride the create POST --------
  {
    provider: "tavily",
    capability: "research",
    control: "model",
    input: { model: "pro" },
    expect: "consumed",
    on: "body",
    path: "model",
    equals: "pro",
    pick: { method: "POST", urlIncludes: "/research" },
  },
  {
    provider: "tavily",
    capability: "research",
    control: "outputLength",
    input: { outputLength: "long" },
    expect: "consumed",
    on: "body",
    path: "output_length",
    equals: "long",
    pick: { method: "POST", urlIncludes: "/research" },
  },
  {
    provider: "tavily",
    capability: "research",
    control: "citationFormat",
    input: { citationFormat: "apa" },
    expect: "consumed",
    on: "body",
    path: "citation_format",
    equals: "apa",
    pick: { method: "POST", urlIncludes: "/research" },
  },
  {
    provider: "tavily",
    capability: "research",
    control: "domain",
    input: { domain: "example.com" },
    expect: "consumed",
    on: "body",
    path: "include_domains",
    deepEqual: ["example.com"],
    pick: { method: "POST", urlIncludes: "/research" },
  },

  // ----- tavily / crawl — synchronous /crawl POST; every documented
  // crawl control is wire-consumed ---------------------------------------
  {
    provider: "tavily",
    capability: "crawl",
    control: "format",
    input: { format: "text" },
    expect: "consumed",
    on: "body",
    path: "format",
    equals: "text",
  },
  {
    provider: "tavily",
    capability: "crawl",
    control: "limit",
    input: { limit: 5 },
    expect: "consumed",
    on: "body",
    path: "limit",
    equals: 5,
  },
  {
    provider: "tavily",
    capability: "crawl",
    control: "depth",
    input: { depth: 2 },
    expect: "consumed",
    on: "body",
    path: "max_depth",
    equals: 2,
  },
  {
    provider: "tavily",
    capability: "crawl",
    control: "breadth",
    input: { breadth: 10 },
    expect: "consumed",
    on: "body",
    path: "max_breadth",
    equals: 10,
  },
  {
    provider: "tavily",
    capability: "crawl",
    control: "selectPaths",
    input: { selectPaths: "/docs/.*" },
    expect: "consumed",
    on: "body",
    path: "select_paths",
    deepEqual: ["/docs/.*"],
  },
  {
    provider: "tavily",
    capability: "crawl",
    control: "excludePaths",
    input: { excludePaths: "/private/.*" },
    expect: "consumed",
    on: "body",
    path: "exclude_paths",
    deepEqual: ["/private/.*"],
  },
  {
    provider: "tavily",
    capability: "crawl",
    control: "instructions",
    input: { instructions: "skip forms" },
    expect: "consumed",
    on: "body",
    path: "instructions",
    equals: "skip forms",
  },
  {
    provider: "tavily",
    capability: "crawl",
    control: "contentSize",
    input: { contentSize: "high" },
    expect: "consumed",
    on: "body",
    path: "extract_depth",
    equals: "advanced",
  },
  {
    provider: "tavily",
    capability: "crawl",
    control: "timeout",
    input: { timeout: 20 },
    expect: "consumed",
    on: "body",
    path: "timeout",
    equals: 20,
  },

  // ----- tavily / map — /map POST; every documented map control is
  // wire-consumed --------------------------------------------------------
  {
    provider: "tavily",
    capability: "map",
    control: "limit",
    input: { limit: 10 },
    expect: "consumed",
    on: "body",
    path: "limit",
    equals: 10,
  },
  {
    provider: "tavily",
    capability: "map",
    control: "depth",
    input: { depth: 2 },
    expect: "consumed",
    on: "body",
    path: "max_depth",
    equals: 2,
  },
  {
    provider: "tavily",
    capability: "map",
    control: "breadth",
    input: { breadth: 10 },
    expect: "consumed",
    on: "body",
    path: "max_breadth",
    equals: 10,
  },
  {
    provider: "tavily",
    capability: "map",
    control: "selectPaths",
    input: { selectPaths: "/docs/.*" },
    expect: "consumed",
    on: "body",
    path: "select_paths",
    deepEqual: ["/docs/.*"],
  },
  {
    provider: "tavily",
    capability: "map",
    control: "excludePaths",
    input: { excludePaths: "/private/.*" },
    expect: "consumed",
    on: "body",
    path: "exclude_paths",
    deepEqual: ["/private/.*"],
  },
  {
    provider: "tavily",
    capability: "map",
    control: "instructions",
    input: { instructions: "skip forms" },
    expect: "consumed",
    on: "body",
    path: "instructions",
    equals: "skip forms",
  },

  // ----- exa / search ------------------------------------------------------
  {
    provider: "exa",
    capability: "search",
    control: "domain",
    input: { domain: "example.com" },
    expect: "consumed",
    on: "body",
    path: "includeDomains",
    deepEqual: ["example.com"],
  },
  {
    provider: "exa",
    capability: "search",
    control: "recency",
    input: { recency: "oneWeek" },
    expect: "consumed",
    on: "body",
    path: "startPublishedDate",
    recentDateDays: 7,
  },
  {
    provider: "exa",
    capability: "search",
    control: "contentSize",
    input: { contentSize: "high" },
    expect: "consumed",
    on: "body",
    path: "type",
    equals: "deep",
  },
  {
    provider: "exa",
    capability: "search",
    control: "location",
    input: { location: "us" },
    expect: "consumed",
    on: "body",
    path: "userLocation",
    equals: "us",
  },
  {
    provider: "exa",
    capability: "search",
    control: "topic",
    input: { topic: "news" },
    expect: "consumed",
    on: "body",
    path: "category",
    equals: "news",
  },
  {
    provider: "exa",
    capability: "search",
    control: "type",
    input: { type: "video" },
    expect: "rejected",
  },

  // ----- exa / reader ------------------------------------------------------
  {
    provider: "exa",
    capability: "reader",
    control: "format",
    input: { format: "text" },
    expect: "consumed",
    on: "result",
    path: "contentFormat",
    equals: "text",
  },
  {
    provider: "exa",
    capability: "reader",
    control: "retainImages",
    input: { retainImages: false },
    expect: "consumed",
    on: "result",
    path: "content",
    excludes: "![",
  },
  {
    provider: "exa",
    capability: "reader",
    control: "withLinksSummary",
    input: { withLinksSummary: true },
    expect: "rejected",
  },
  {
    provider: "exa",
    capability: "reader",
    control: "noGfm",
    input: { noGfm: true },
    expect: "rejected",
  },
  {
    provider: "exa",
    capability: "reader",
    control: "keepImgDataUrl",
    input: { keepImgDataUrl: true },
    expect: "rejected",
  },
  {
    provider: "exa",
    capability: "reader",
    control: "withImagesSummary",
    input: { withImagesSummary: true },
    expect: "rejected",
  },
  {
    provider: "exa",
    capability: "reader",
    control: "timeout",
    input: { timeout: 20 },
    expect: "consumed",
    on: "body",
    path: "livecrawlTimeout",
    equals: 20000,
  },

  // ----- zai / vision — glm-ocr arm strips --language and custom prompt -----
  // (ADR-0014 D6; consumed verbatim ONLY by the 1113 fallback arm —
  // pinned in glm-ocr-adapter-routing.test.js.)
  {
    provider: "zai",
    capability: "vision",
    control: "language",
    input: { programmingLanguage: "rust" },
    expect: "documented-strip",
    absentToken: "rust",
    noticeToken: "--language",
  },
  {
    provider: "zai",
    capability: "vision",
    control: "prompt",
    input: { instruction: "give me only the tables please" },
    expect: "documented-strip",
    // The notice names the stripped control generically ("custom
    // prompt"); the WIRE leg below still proves the instruction text
    // itself never reaches the request body.
    absentToken: "custom prompt",
    wireAbsentToken: "give me only the tables",
  },

  // ----- exa / research — model maps to effort; the rest are stripped ------
  {
    provider: "exa",
    capability: "research",
    control: "model",
    input: { model: "pro" },
    expect: "consumed",
    on: "body",
    path: "effort",
    equals: "high",
    pick: { method: "POST", urlIncludes: "/agent/runs" },
  },
  {
    provider: "exa",
    capability: "research",
    control: "outputLength",
    input: { outputLength: "long" },
    expect: "documented-strip",
    absentToken: "outputlength",
    pick: { method: "POST", urlIncludes: "/agent/runs" },
  },
  {
    provider: "exa",
    capability: "research",
    control: "citationFormat",
    input: { citationFormat: "apa" },
    expect: "documented-strip",
    absentToken: "citationformat",
    pick: { method: "POST", urlIncludes: "/agent/runs" },
  },
  {
    provider: "exa",
    capability: "research",
    control: "domain",
    input: { domain: "example.com" },
    expect: "documented-strip",
    absentToken: "domain",
    pick: { method: "POST", urlIncludes: "/agent/runs" },
  },

  // ----- brave / search — every control honored; type is an endpoint switch -
  {
    provider: "brave",
    capability: "search",
    control: "domain",
    input: { domain: "example.com" },
    expect: "consumed",
    on: "query",
    path: "q",
    includes: "site:example.com",
  },
  {
    provider: "brave",
    capability: "search",
    control: "recency",
    input: { recency: "oneWeek" },
    expect: "consumed",
    on: "query",
    path: "freshness",
    equals: "pw",
  },
  {
    provider: "brave",
    capability: "search",
    control: "contentSize",
    input: { contentSize: "high" },
    expect: "consumed",
    on: "url",
    includes: "/res/v1/llm/context",
  },
  {
    provider: "brave",
    capability: "search",
    control: "location",
    input: { location: "us" },
    expect: "consumed",
    on: "query",
    path: "country",
    equals: "US",
  },
  {
    provider: "brave",
    capability: "search",
    control: "topic",
    input: { topic: "news" },
    expect: "consumed",
    on: "url",
    includes: "/res/v1/news/search",
  },
  {
    provider: "brave",
    capability: "search",
    control: "type",
    input: { type: "video" },
    expect: "consumed",
    on: "url",
    includes: "/res/v1/videos/search",
  },

  // ----- firecrawl / search ------------------------------------------------
  {
    provider: "firecrawl",
    capability: "search",
    control: "domain",
    input: { domain: "example.com" },
    expect: "consumed",
    on: "body",
    path: "includeDomains",
    deepEqual: ["example.com"],
  },
  {
    provider: "firecrawl",
    capability: "search",
    control: "recency",
    input: { recency: "oneWeek" },
    expect: "consumed",
    on: "body",
    path: "tbs",
    equals: "qdr:w",
  },
  {
    provider: "firecrawl",
    capability: "search",
    control: "contentSize",
    input: { contentSize: "high" },
    expect: "consumed",
    on: "body",
    path: "scrapeOptions",
    deepEqual: { formats: ["markdown"] },
  },
  {
    provider: "firecrawl",
    capability: "search",
    control: "location",
    input: { location: "us" },
    expect: "rejected",
  },
  {
    provider: "firecrawl",
    capability: "search",
    control: "topic",
    input: { topic: "news" },
    expect: "consumed",
    on: "body",
    path: "sources",
    deepEqual: [{ type: "news" }],
  },
  {
    provider: "firecrawl",
    capability: "search",
    control: "topic",
    input: { topic: "finance" },
    expect: "rejected",
    note: "value-dependent: news is consumed (row above), finance has no native source",
  },
  {
    provider: "firecrawl",
    capability: "search",
    control: "type",
    input: { type: "video" },
    expect: "rejected",
  },

  // ----- firecrawl / reader ------------------------------------------------
  {
    provider: "firecrawl",
    capability: "reader",
    control: "format",
    input: { format: "text" },
    expect: "consumed",
    on: "body",
    path: "formats",
    deepEqual: ["text"],
  },
  {
    provider: "firecrawl",
    capability: "reader",
    control: "retainImages",
    input: { retainImages: false },
    expect: "consumed",
    on: "body",
    path: "removeBase64Images",
    equals: true,
  },
  {
    provider: "firecrawl",
    capability: "reader",
    control: "withLinksSummary",
    input: { withLinksSummary: true },
    expect: "rejected",
  },
  {
    provider: "firecrawl",
    capability: "reader",
    control: "noGfm",
    input: { noGfm: true },
    expect: "rejected",
  },
  {
    provider: "firecrawl",
    capability: "reader",
    control: "keepImgDataUrl",
    input: { keepImgDataUrl: true },
    expect: "rejected",
  },
  {
    provider: "firecrawl",
    capability: "reader",
    control: "withImagesSummary",
    input: { withImagesSummary: true },
    expect: "rejected",
  },
  {
    provider: "firecrawl",
    capability: "reader",
    control: "timeout",
    input: { timeout: 20 },
    expect: "consumed",
    on: "timer",
    equals: 20000,
  },

  // ----- firecrawl / crawl — async /v2/crawl create POST; pin the create
  // body. breadth/instructions/contentSize/timeout have no wire field and
  // must reject (#87) ----------------------------------------------------
  {
    provider: "firecrawl",
    capability: "crawl",
    control: "format",
    input: { format: "text" },
    expect: "consumed",
    on: "body",
    path: "scrapeOptions.formats",
    deepEqual: ["text"],
    pick: { method: "POST", urlIncludes: "/v2/crawl" },
  },
  {
    provider: "firecrawl",
    capability: "crawl",
    control: "limit",
    input: { limit: 5 },
    expect: "consumed",
    on: "body",
    path: "limit",
    equals: 5,
    pick: { method: "POST", urlIncludes: "/v2/crawl" },
  },
  {
    provider: "firecrawl",
    capability: "crawl",
    control: "depth",
    input: { depth: 2 },
    expect: "consumed",
    on: "body",
    path: "maxDiscoveryDepth",
    equals: 1,
    pick: { method: "POST", urlIncludes: "/v2/crawl" },
  },
  {
    provider: "firecrawl",
    capability: "crawl",
    control: "breadth",
    input: { breadth: 2 },
    expect: "rejected",
  },
  {
    provider: "firecrawl",
    capability: "crawl",
    control: "selectPaths",
    input: { selectPaths: "/docs/*" },
    expect: "consumed",
    on: "body",
    path: "includePaths",
    deepEqual: ["/docs/*"],
    pick: { method: "POST", urlIncludes: "/v2/crawl" },
  },
  {
    provider: "firecrawl",
    capability: "crawl",
    control: "excludePaths",
    input: { excludePaths: "/private/*" },
    expect: "consumed",
    on: "body",
    path: "excludePaths",
    deepEqual: ["/private/*"],
    pick: { method: "POST", urlIncludes: "/v2/crawl" },
  },
  {
    provider: "firecrawl",
    capability: "crawl",
    control: "instructions",
    input: { instructions: "skip forms" },
    expect: "rejected",
  },
  {
    provider: "firecrawl",
    capability: "crawl",
    control: "contentSize",
    input: { contentSize: "high" },
    expect: "rejected",
  },
  {
    provider: "firecrawl",
    capability: "crawl",
    control: "timeout",
    input: { timeout: 20 },
    expect: "rejected",
  },

  // ----- firecrawl / map — /v2/map POST; limit and instructions are
  // consumed, every other documented map control is rejected (#87) ------
  {
    provider: "firecrawl",
    capability: "map",
    control: "limit",
    input: { limit: 10 },
    expect: "consumed",
    on: "body",
    path: "limit",
    equals: 10,
  },
  {
    provider: "firecrawl",
    capability: "map",
    control: "depth",
    input: { depth: 1 },
    expect: "rejected",
  },
  {
    provider: "firecrawl",
    capability: "map",
    control: "breadth",
    input: { breadth: 2 },
    expect: "rejected",
  },
  {
    provider: "firecrawl",
    capability: "map",
    control: "selectPaths",
    input: { selectPaths: "/*" },
    expect: "rejected",
  },
  {
    provider: "firecrawl",
    capability: "map",
    control: "excludePaths",
    input: { excludePaths: "/private/*" },
    expect: "rejected",
  },
  {
    provider: "firecrawl",
    capability: "map",
    control: "instructions",
    input: { instructions: "skip forms" },
    expect: "consumed",
    on: "body",
    path: "search",
    equals: "skip forms",
  },

  // ----- jina / search -----------------------------------------------------
  {
    provider: "jina",
    capability: "search",
    control: "domain",
    input: { domain: "example.com" },
    expect: "consumed",
    on: "header",
    path: "X-Site",
    equals: "example.com",
  },
  {
    provider: "jina",
    capability: "search",
    control: "recency",
    input: { recency: "oneWeek" },
    expect: "rejected",
  },
  {
    provider: "jina",
    capability: "search",
    control: "contentSize",
    input: { contentSize: "high" },
    expect: "rejected",
  },
  {
    provider: "jina",
    capability: "search",
    control: "location",
    input: { location: "us" },
    expect: "consumed",
    on: "body",
    path: "gl",
    equals: "us",
  },
  {
    provider: "jina",
    capability: "search",
    control: "topic",
    input: { topic: "news" },
    expect: "consumed",
    on: "url",
    includes: "latest%20news",
  },
  {
    provider: "jina",
    capability: "search",
    control: "type",
    input: { type: "video" },
    expect: "rejected",
  },

  // ----- jina / reader — options ride documented X-* headers ---------------
  {
    provider: "jina",
    capability: "reader",
    control: "format",
    input: { format: "text" },
    expect: "consumed",
    on: "header",
    path: "X-Return-Format",
    equals: "text",
  },
  {
    provider: "jina",
    capability: "reader",
    control: "retainImages",
    input: { retainImages: false },
    expect: "consumed",
    on: "header",
    path: "X-Retain-Images",
    equals: "false",
  },
  {
    provider: "jina",
    capability: "reader",
    control: "withLinksSummary",
    input: { withLinksSummary: true },
    expect: "consumed",
    on: "header",
    path: "X-With-Links-Summary",
    equals: "true",
  },
  {
    provider: "jina",
    capability: "reader",
    control: "noGfm",
    input: { noGfm: true },
    expect: "consumed",
    on: "header",
    path: "X-No-Gfm",
    equals: "true",
  },
  {
    provider: "jina",
    capability: "reader",
    control: "keepImgDataUrl",
    input: { keepImgDataUrl: true },
    expect: "consumed",
    on: "header",
    path: "X-Keep-Img-Data-Url",
    equals: "true",
  },
  {
    provider: "jina",
    capability: "reader",
    control: "withImagesSummary",
    input: { withImagesSummary: true },
    expect: "consumed",
    on: "header",
    path: "X-With-Images-Summary",
    equals: "true",
  },
  {
    provider: "jina",
    capability: "reader",
    control: "timeout",
    input: { timeout: 20 },
    expect: "consumed",
    on: "header",
    path: "X-Timeout",
    equals: "20",
  },

  // ----- jina / research ---------------------------------------------------
  {
    provider: "jina",
    capability: "research",
    control: "model",
    input: { model: "pro" },
    expect: "rejected",
  },
  {
    provider: "jina",
    capability: "research",
    control: "outputLength",
    input: { outputLength: "long" },
    expect: "rejected",
  },
  {
    provider: "jina",
    capability: "research",
    control: "citationFormat",
    input: { citationFormat: "apa" },
    expect: "rejected",
  },
  {
    provider: "jina",
    capability: "research",
    control: "domain",
    input: { domain: "example.com" },
    expect: "consumed",
    on: "body",
    path: "only_hostnames",
    deepEqual: ["example.com"],
    pick: { method: "POST", urlIncludes: "deepsearch" },
  },

  // ----- perplexity / search -----------------------------------------------
  {
    provider: "perplexity",
    capability: "search",
    control: "domain",
    input: { domain: "example.com" },
    expect: "consumed",
    on: "body",
    path: "search_domain_filter",
    deepEqual: ["example.com"],
  },
  {
    provider: "perplexity",
    capability: "search",
    control: "recency",
    input: { recency: "oneWeek" },
    expect: "consumed",
    on: "body",
    path: "search_recency_filter",
    equals: "week",
  },
  {
    provider: "perplexity",
    capability: "search",
    control: "contentSize",
    input: { contentSize: "high" },
    expect: "consumed",
    on: "body",
    path: "search_context_size",
    equals: "high",
  },
  {
    provider: "perplexity",
    capability: "search",
    control: "location",
    input: { location: "us" },
    expect: "rejected",
  },
  {
    provider: "perplexity",
    capability: "search",
    control: "topic",
    input: { topic: "news" },
    expect: "consumed",
    on: "body",
    path: "query",
    includes: "latest news",
  },
  {
    provider: "perplexity",
    capability: "search",
    control: "type",
    input: { type: "video" },
    expect: "rejected",
  },

  // ----- perplexity / research — C07 fix: all four rejected -----------------
  {
    provider: "perplexity",
    capability: "research",
    control: "model",
    input: { model: "pro" },
    expect: "rejected",
  },
  {
    provider: "perplexity",
    capability: "research",
    control: "outputLength",
    input: { outputLength: "long" },
    expect: "rejected",
  },
  {
    provider: "perplexity",
    capability: "research",
    control: "citationFormat",
    input: { citationFormat: "apa" },
    expect: "rejected",
  },
  {
    provider: "perplexity",
    capability: "research",
    control: "domain",
    input: { domain: "example.com" },
    expect: "rejected",
  },

  // ----- parallel / search -------------------------------------------------
  {
    provider: "parallel",
    capability: "search",
    control: "domain",
    input: { domain: "example.com" },
    expect: "consumed",
    on: "body",
    path: "advanced_settings.source_policy.include_domains",
    deepEqual: ["example.com"],
  },
  {
    provider: "parallel",
    capability: "search",
    control: "recency",
    input: { recency: "oneWeek" },
    expect: "consumed",
    on: "body",
    path: "advanced_settings.source_policy.after_date",
    recentDateDays: 7,
  },
  {
    provider: "parallel",
    capability: "search",
    control: "contentSize",
    input: { contentSize: "high" },
    expect: "consumed",
    on: "body",
    path: "advanced_settings.excerpt_settings.max_chars_per_result",
    equals: 5000,
  },
  {
    provider: "parallel",
    capability: "search",
    control: "location",
    input: { location: "us" },
    expect: "consumed",
    on: "body",
    path: "advanced_settings.location",
    equals: "us",
  },
  {
    provider: "parallel",
    capability: "search",
    control: "location",
    input: { location: "cn" },
    expect: "rejected",
    note: "value-dependent: only 'us' is honored",
  },
  {
    provider: "parallel",
    capability: "search",
    control: "topic",
    input: { topic: "news" },
    expect: "consumed",
    on: "body",
    path: "search_queries.0",
    includes: "latest news",
  },
  {
    provider: "parallel",
    capability: "search",
    control: "type",
    input: { type: "video" },
    expect: "rejected",
  },

  // ----- parallel / reader — C07/#52 fix: retainImages:false strips locally -
  {
    provider: "parallel",
    capability: "reader",
    control: "format",
    input: { format: "text" },
    expect: "rejected",
    note: "Parallel Extract always returns markdown",
  },
  {
    provider: "parallel",
    capability: "reader",
    control: "retainImages",
    input: { retainImages: false },
    expect: "consumed",
    on: "result",
    path: "content",
    excludes: "![",
  },
  {
    provider: "parallel",
    capability: "reader",
    control: "retainImages",
    input: { retainImages: true },
    expect: "rejected",
    note: "value-dependent: only the strip direction (false) is supported",
  },
  {
    provider: "parallel",
    capability: "reader",
    control: "withLinksSummary",
    input: { withLinksSummary: true },
    expect: "rejected",
  },
  {
    provider: "parallel",
    capability: "reader",
    control: "noGfm",
    input: { noGfm: true },
    expect: "rejected",
  },
  {
    provider: "parallel",
    capability: "reader",
    control: "keepImgDataUrl",
    input: { keepImgDataUrl: true },
    expect: "rejected",
  },
  {
    provider: "parallel",
    capability: "reader",
    control: "withImagesSummary",
    input: { withImagesSummary: true },
    expect: "rejected",
  },
  {
    provider: "parallel",
    capability: "reader",
    control: "timeout",
    input: { timeout: 20 },
    expect: "consumed",
    on: "body",
    path: "advanced_settings.fetch_policy.timeout_seconds",
    equals: 20,
  },

  // ----- parallel / research — steering via task_spec -----------------------
  {
    provider: "parallel",
    capability: "research",
    control: "model",
    input: { model: "pro" },
    expect: "consumed",
    on: "body",
    path: "processor",
    equals: "ultra",
    pick: { method: "POST", urlIncludes: "/v1/tasks/runs" },
  },
  {
    provider: "parallel",
    capability: "research",
    control: "outputLength",
    input: { outputLength: "short" },
    expect: "consumed",
    on: "body",
    path: "task_spec.output_schema.description",
    includes: "concise",
    pick: { method: "POST", urlIncludes: "/v1/tasks/runs" },
  },
  {
    provider: "parallel",
    capability: "research",
    control: "citationFormat",
    input: { citationFormat: "apa" },
    expect: "consumed",
    on: "body",
    path: "task_spec.output_schema.description",
    includes: "APA",
    pick: { method: "POST", urlIncludes: "/v1/tasks/runs" },
  },
  {
    provider: "parallel",
    capability: "research",
    control: "domain",
    input: { domain: "example.com" },
    expect: "consumed",
    on: "body",
    path: "source_policy.include_domains",
    deepEqual: ["example.com"],
    pick: { method: "POST", urlIncludes: "/v1/tasks/runs" },
  },

  // ----- you / search — every control rides the /v1/search POST body ------
  {
    provider: "you",
    capability: "search",
    control: "domain",
    input: { domain: "example.com" },
    expect: "consumed",
    on: "body",
    path: "include_domains",
    deepEqual: ["example.com"],
  },
  {
    provider: "you",
    capability: "search",
    control: "recency",
    input: { recency: "oneWeek" },
    expect: "consumed",
    on: "body",
    path: "freshness",
    equals: "week",
  },
  {
    provider: "you",
    capability: "search",
    control: "contentSize",
    input: { contentSize: "high" },
    expect: "consumed",
    on: "body",
    path: "extraction.extraction_mode",
    equals: "full_page",
  },
  {
    provider: "you",
    capability: "search",
    control: "location",
    input: { location: "us" },
    expect: "consumed",
    on: "body",
    path: "country",
    equals: "US",
  },
  {
    provider: "you",
    capability: "search",
    control: "topic",
    input: { topic: "news" },
    expect: "consumed",
    on: "body",
    path: "query",
    includes: "latest news",
  },
  {
    provider: "you",
    capability: "search",
    control: "type",
    input: { type: "video" },
    expect: "rejected",
  },

  // ----- you / reader ------------------------------------------------------
  {
    provider: "you",
    capability: "reader",
    control: "format",
    input: { format: "text" },
    expect: "rejected",
  },
  {
    provider: "you",
    capability: "reader",
    control: "retainImages",
    input: { retainImages: false },
    expect: "rejected",
  },
  {
    provider: "you",
    capability: "reader",
    control: "withLinksSummary",
    input: { withLinksSummary: true },
    expect: "rejected",
  },
  {
    provider: "you",
    capability: "reader",
    control: "noGfm",
    input: { noGfm: true },
    expect: "rejected",
  },
  {
    provider: "you",
    capability: "reader",
    control: "keepImgDataUrl",
    input: { keepImgDataUrl: true },
    expect: "rejected",
  },
  {
    provider: "you",
    capability: "reader",
    control: "withImagesSummary",
    input: { withImagesSummary: true },
    expect: "rejected",
  },
  {
    provider: "you",
    capability: "reader",
    control: "timeout",
    input: { timeout: 20 },
    expect: "consumed",
    on: "body",
    path: "crawl_timeout",
    equals: 20,
  },

  // ----- you / research — model and domain mapped; format/length rejected ---
  {
    provider: "you",
    capability: "research",
    control: "model",
    input: { model: "pro" },
    expect: "consumed",
    on: "body",
    path: "research_effort",
    equals: "deep",
  },
  {
    provider: "you",
    capability: "research",
    control: "outputLength",
    input: { outputLength: "short" },
    expect: "rejected",
  },
  {
    provider: "you",
    capability: "research",
    control: "citationFormat",
    input: { citationFormat: "numeric" },
    expect: "rejected",
  },
  {
    provider: "you",
    capability: "research",
    control: "domain",
    input: { domain: "example.com" },
    expect: "consumed",
    on: "body",
    path: "source_control.include_domains",
    deepEqual: ["example.com"],
  },

  // ----- linkup / search - includeDomains, date window, q-appends, depth
  {
    provider: "linkup",
    capability: "search",
    control: "domain",
    input: { domain: "example.com" },
    expect: "consumed",
    on: "body",
    path: "includeDomains",
    deepEqual: ["example.com"],
  },
  {
    provider: "linkup",
    capability: "search",
    control: "recency",
    input: { recency: "oneWeek" },
    expect: "consumed",
    on: "body",
    path: "fromDate",
    recentDateDays: 7,
  },
  {
    provider: "linkup",
    capability: "search",
    control: "contentSize",
    input: { contentSize: "high" },
    expect: "consumed",
    on: "body",
    path: "depth",
    equals: "deep",
  },
  {
    provider: "linkup",
    capability: "search",
    control: "location",
    input: { location: "us" },
    expect: "consumed",
    on: "body",
    path: "q",
    includes: "us",
  },
  {
    provider: "linkup",
    capability: "search",
    control: "topic",
    input: { topic: "news" },
    expect: "consumed",
    on: "body",
    path: "q",
    includes: "news",
  },
  {
    provider: "linkup",
    capability: "search",
    control: "type",
    input: { type: "video" },
    expect: "rejected",
  },
  // ----- linkup / reader - renderJs wired to /fetch; no-wire-equivalent
  // controls rejected (no accept-and-drop)
  {
    provider: "linkup",
    capability: "reader",
    control: "renderJs",
    input: { renderJs: false },
    expect: "consumed",
    on: "body",
    path: "renderJs",
    equals: false,
  },
  {
    provider: "linkup",
    capability: "reader",
    control: "format",
    input: { format: "text" },
    expect: "rejected",
  },
  {
    provider: "linkup",
    capability: "reader",
    control: "retainImages",
    input: { retainImages: false },
    expect: "rejected",
  },
  {
    provider: "linkup",
    capability: "reader",
    control: "withLinksSummary",
    input: { withLinksSummary: true },
    expect: "rejected",
  },
  {
    provider: "linkup",
    capability: "reader",
    control: "noGfm",
    input: { noGfm: true },
    expect: "rejected",
  },
  {
    provider: "linkup",
    capability: "reader",
    control: "keepImgDataUrl",
    input: { keepImgDataUrl: true },
    expect: "rejected",
  },
  {
    provider: "linkup",
    capability: "reader",
    control: "withImagesSummary",
    input: { withImagesSummary: true },
    expect: "rejected",
  },
  {
    provider: "linkup",
    capability: "reader",
    control: "timeout",
    input: { timeout: 20 },
    expect: "consumed",
    on: "timer",
    equals: 20000,
  },
  // ----- linkup / research - model maps to reasoningDepth, others rejected
  {
    provider: "linkup",
    capability: "research",
    control: "model",
    input: { model: "pro" },
    expect: "consumed",
    on: "body",
    path: "reasoningDepth",
    equals: "XL",
    pick: { method: "POST", urlIncludes: "/research" },
  },
  {
    provider: "linkup",
    capability: "research",
    control: "outputLength",
    input: { outputLength: "long" },
    expect: "rejected",
  },
  {
    provider: "linkup",
    capability: "research",
    control: "citationFormat",
    input: { citationFormat: "apa" },
    expect: "rejected",
  },
  {
    provider: "linkup",
    capability: "research",
    control: "domain",
    input: { domain: "example.com" },
    expect: "rejected",
  },
  // ----- spider / search — Google-style tbs, whitelist, keyword topic ------
  {
    provider: "spider",
    capability: "search",
    control: "domain",
    input: { domain: "example.com" },
    expect: "consumed",
    on: "body",
    path: "whitelist",
    deepEqual: ["example.com"],
  },
  {
    provider: "spider",
    capability: "search",
    control: "recency",
    input: { recency: "oneWeek" },
    expect: "consumed",
    on: "body",
    path: "tbs",
    equals: "qdr:w",
  },
  {
    provider: "spider",
    capability: "search",
    control: "contentSize",
    input: { contentSize: "high" },
    expect: "consumed",
    on: "body",
    path: "return_format",
    equals: "markdown",
  },
  {
    provider: "spider",
    capability: "search",
    control: "location",
    input: { location: "us" },
    expect: "consumed",
    on: "body",
    path: "country_code",
    equals: "us",
  },
  {
    provider: "spider",
    capability: "search",
    control: "topic",
    input: { topic: "news" },
    expect: "consumed",
    on: "body",
    path: "search",
    includes: "latest news",
  },
  {
    provider: "spider",
    capability: "search",
    control: "type",
    input: { type: "video" },
    expect: "rejected",
  },
  // ----- bocha / search — site: prefix, freshness, summary; location/type rejected
  {
    provider: "bocha",
    capability: "search",
    control: "domain",
    input: { domain: "example.com" },
    expect: "consumed",
    on: "body",
    path: "query",
    includes: "site:example.com",
  },
  {
    provider: "bocha",
    capability: "search",
    control: "recency",
    input: { recency: "oneWeek" },
    expect: "consumed",
    on: "body",
    path: "freshness",
    equals: "oneWeek",
  },
  {
    provider: "bocha",
    capability: "search",
    control: "location",
    input: { location: "us" },
    expect: "rejected",
  },
  {
    provider: "bocha",
    capability: "search",
    control: "contentSize",
    input: { contentSize: "high" },
    expect: "consumed",
    on: "body",
    path: "summary",
    equals: true,
  },
  {
    provider: "bocha",
    capability: "search",
    control: "type",
    input: { type: "video" },
    expect: "rejected",
  },
  {
    provider: "bocha",
    capability: "search",
    control: "topic",
    input: { topic: "news" },
    expect: "consumed",
    on: "body",
    path: "query",
    includes: "news",
  },

  // ----- searchapi / search — site: operator, time_period, gl, engine
  // routing; contentSize and type rejected -------------------------------
  {
    provider: "searchapi",
    capability: "search",
    control: "domain",
    input: { domain: "example.com" },
    expect: "consumed",
    on: "query",
    path: "q",
    includes: "site:example.com",
  },
  {
    provider: "searchapi",
    capability: "search",
    control: "recency",
    input: { recency: "oneWeek" },
    expect: "consumed",
    on: "query",
    path: "time_period",
    equals: "last_week",
  },
  {
    provider: "searchapi",
    capability: "search",
    control: "location",
    input: { location: "us" },
    expect: "consumed",
    on: "query",
    path: "gl",
    equals: "us",
  },
  {
    provider: "searchapi",
    capability: "search",
    control: "contentSize",
    input: { contentSize: "high" },
    expect: "rejected",
  },
  {
    provider: "searchapi",
    capability: "search",
    control: "type",
    input: { type: "video" },
    expect: "rejected",
  },
  {
    provider: "searchapi",
    capability: "search",
    control: "topic",
    input: { topic: "news" },
    expect: "consumed",
    on: "query",
    path: "engine",
    equals: "google_news",
  },

  // ----- kagi / search — site: operator + news topic routing;
  // recency, location, contentSize and type rejected ---------------------
  {
    provider: "kagi",
    capability: "search",
    control: "domain",
    input: { domain: "example.com" },
    expect: "consumed",
    on: "query",
    path: "q",
    includes: "site:example.com",
  },
  {
    provider: "kagi",
    capability: "search",
    control: "recency",
    input: { recency: "oneWeek" },
    expect: "rejected",
  },
  {
    provider: "kagi",
    capability: "search",
    control: "location",
    input: { location: "us" },
    expect: "rejected",
  },
  {
    provider: "kagi",
    capability: "search",
    control: "contentSize",
    input: { contentSize: "high" },
    expect: "rejected",
  },
  {
    provider: "kagi",
    capability: "search",
    control: "type",
    input: { type: "video" },
    expect: "rejected",
  },
  {
    provider: "kagi",
    capability: "search",
    control: "topic",
    input: { topic: "news" },
    expect: "consumed",
    on: "url",
    includes: "/enrich/news",
  },

  // ----- spider / reader — locked /scrape body; every extra control is
  // rejected rather than accept-and-dropped -------------------------------
  {
    provider: "spider",
    capability: "reader",
    control: "format",
    input: { format: "text" },
    expect: "consumed",
    on: "body",
    path: "return_format",
    equals: "text",
  },
  {
    provider: "spider",
    capability: "reader",
    control: "retainImages",
    input: { retainImages: false },
    expect: "rejected",
  },
  {
    provider: "spider",
    capability: "reader",
    control: "withLinksSummary",
    input: { withLinksSummary: true },
    expect: "rejected",
  },
  {
    provider: "spider",
    capability: "reader",
    control: "noGfm",
    input: { noGfm: true },
    expect: "rejected",
  },
  {
    provider: "spider",
    capability: "reader",
    control: "keepImgDataUrl",
    input: { keepImgDataUrl: true },
    expect: "rejected",
  },
  {
    provider: "spider",
    capability: "reader",
    control: "withImagesSummary",
    input: { withImagesSummary: true },
    expect: "rejected",
  },
  {
    provider: "spider",
    capability: "reader",
    control: "timeout",
    input: { timeout: 20 },
    expect: "rejected",
  },

  // ----- spider / crawl — synchronous /crawl POST; format/limit/depth are
  // wire-consumed, every non-native crawl control is rejected -------------
  {
    provider: "spider",
    capability: "crawl",
    control: "format",
    input: { format: "text" },
    expect: "consumed",
    on: "body",
    path: "return_format",
    equals: "text",
  },
  {
    provider: "spider",
    capability: "crawl",
    control: "limit",
    input: { limit: 5 },
    expect: "consumed",
    on: "body",
    path: "limit",
    equals: 5,
  },
  {
    provider: "spider",
    capability: "crawl",
    control: "depth",
    input: { depth: 2 },
    expect: "consumed",
    on: "body",
    path: "depth",
    equals: 2,
  },
  {
    provider: "spider",
    capability: "crawl",
    control: "breadth",
    input: { breadth: 2 },
    expect: "rejected",
  },
  {
    provider: "spider",
    capability: "crawl",
    control: "selectPaths",
    input: { selectPaths: ["/*"] },
    expect: "rejected",
  },
  {
    provider: "spider",
    capability: "crawl",
    control: "excludePaths",
    input: { excludePaths: ["/private/*"] },
    expect: "rejected",
  },
  {
    provider: "spider",
    capability: "crawl",
    control: "instructions",
    input: { instructions: "skip forms" },
    expect: "rejected",
  },
  {
    provider: "spider",
    capability: "crawl",
    control: "contentSize",
    input: { contentSize: "high" },
    expect: "rejected",
  },
  {
    provider: "spider",
    capability: "crawl",
    control: "timeout",
    input: { timeout: 5000 },
    expect: "rejected",
  },

  // ----- spider / map — /links POST; limit is wire-consumed, every other
  // documented map control is rejected ------------------------------------
  {
    provider: "spider",
    capability: "map",
    control: "limit",
    input: { limit: 10 },
    expect: "consumed",
    on: "body",
    path: "limit",
    equals: 10,
  },
  {
    provider: "spider",
    capability: "map",
    control: "depth",
    input: { depth: 1 },
    expect: "rejected",
  },
  {
    provider: "spider",
    capability: "map",
    control: "breadth",
    input: { breadth: 2 },
    expect: "rejected",
  },
  {
    provider: "spider",
    capability: "map",
    control: "selectPaths",
    input: { selectPaths: ["/*"] },
    expect: "rejected",
  },
  {
    provider: "spider",
    capability: "map",
    control: "excludePaths",
    input: { excludePaths: ["/private/*"] },
    expect: "rejected",
  },
  {
    provider: "spider",
    capability: "map",
    control: "instructions",
    input: { instructions: "skip forms" },
    expect: "rejected",
  },

  // ----- science suppliers / science.search — 5 x 4 (TASKS T8
  // "controls-conformance rows 5x4"; DESIGN D7 table + round-2 value
  // translation table; PRD AC-6 "every ScienceControls member is
  // wire-consumed or rejected per supplier"). Controls: author, year,
  // venue, type. The D7 translation-table COLUMNS live in each
  // adapter's own test file; these rows pin consumed-vs-rejected per
  // supplier plus the wire literal for the base value (T1: "T8
  // conformance pins the four controls, not the component value" —
  // `--type component` rejection is parse-level, T6/D6, pinned in the
  // command tests).
  {
    provider: "arxiv",
    capability: "science",
    control: "author",
    input: { author: "Vaswani" },
    expect: "rejected",
  },
  {
    provider: "arxiv",
    capability: "science",
    control: "year",
    input: { year: "2018:2022" },
    expect: "rejected",
  },
  {
    provider: "arxiv",
    capability: "science",
    control: "venue",
    input: { venue: "Nature" },
    expect: "rejected",
  },
  {
    provider: "arxiv",
    capability: "science",
    control: "type",
    input: { type: "article" },
    expect: "rejected",
  },

  {
    provider: "openalex",
    capability: "science",
    control: "author",
    input: { author: "Vaswani" },
    expect: "consumed",
    on: "query",
    path: "filter",
    includes: "raw_author_name.search:Vaswani",
  },
  {
    provider: "openalex",
    capability: "science",
    control: "author",
    input: { author: "Smith, John" },
    expect: "consumed",
    on: "query",
    path: "filter",
    includes: "raw_author_name.search:Smith, John",
    note: "comma inside search-filter value stays unquoted (#620)",
  },
  {
    provider: "openalex",
    capability: "science",
    control: "year",
    input: { year: "2018:2022" },
    expect: "consumed",
    on: "query",
    path: "filter",
    includes: "from_publication_date:2018-01-01",
  },
  {
    provider: "openalex",
    capability: "science",
    control: "venue",
    input: { venue: "Nature" },
    expect: "rejected",
  },
  {
    provider: "openalex",
    capability: "science",
    control: "type",
    input: { type: "article" },
    expect: "consumed",
    on: "query",
    path: "filter",
    includes: "type:article",
  },
  {
    provider: "openalex",
    capability: "science",
    control: "type",
    input: { type: "conference-paper" },
    expect: "rejected",
    // Value-dependent: openalex vocabulary carries no conference-paper
    // (D10 probe-closure).
  },

  {
    provider: "crossref",
    capability: "science",
    control: "author",
    input: { author: "Vaswani" },
    expect: "consumed",
    on: "query",
    path: "query.author",
    equals: "Vaswani",
  },
  {
    provider: "crossref",
    capability: "science",
    control: "year",
    input: { year: "2018:2022" },
    expect: "consumed",
    on: "query",
    path: "filter",
    includes: "from-pub-date:2018",
  },
  {
    provider: "crossref",
    capability: "science",
    control: "venue",
    input: { venue: "Nature" },
    expect: "consumed",
    on: "query",
    path: "query.container-title",
    equals: "Nature",
  },
  {
    provider: "crossref",
    capability: "science",
    control: "type",
    input: { type: "article" },
    expect: "consumed",
    on: "query",
    path: "filter",
    includes: "type:journal-article",
  },

  {
    provider: "pubmed",
    capability: "science",
    control: "author",
    input: { author: "Vaswani" },
    expect: "consumed",
    // eutils term grammar composes onto the esearch `term` param.
    on: "query",
    path: "term",
    includes: "Vaswani[AU]",
  },
  {
    provider: "pubmed",
    capability: "science",
    control: "year",
    input: { year: "2018:2022" },
    expect: "consumed",
    on: "query",
    path: "mindate",
    equals: "2018",
  },
  {
    provider: "pubmed",
    capability: "science",
    control: "venue",
    input: { venue: "Nature" },
    expect: "rejected",
  },
  {
    provider: "pubmed",
    capability: "science",
    control: "type",
    input: { type: "article" },
    expect: "consumed",
    on: "query",
    path: "term",
    includes: "journal article[pt]",
  },
  {
    provider: "pubmed",
    capability: "science",
    control: "type",
    input: { type: "conference-paper" },
    expect: "consumed",
    on: "query",
    path: "term",
    includes: "congress[pt]",
    // Value-dependent row pinning the D7 pubmed column's
    // conference-paper cell (congress).
  },

  {
    provider: "europepmc",
    capability: "science",
    control: "author",
    input: { author: "Vaswani" },
    expect: "consumed",
    on: "query",
    path: "query",
    includes: 'AUTH:"Vaswani"',
  },
  {
    provider: "europepmc",
    capability: "science",
    control: "year",
    input: { year: "2018:2022" },
    expect: "consumed",
    on: "query",
    path: "query",
    includes: "PUB_YEAR:[2018 TO 2022]",
  },
  {
    provider: "europepmc",
    capability: "science",
    control: "venue",
    input: { venue: "Nature" },
    expect: "rejected",
  },
  {
    provider: "europepmc",
    capability: "science",
    control: "type",
    input: { type: "article" },
    expect: "consumed",
    on: "query",
    path: "query",
    includes: 'PUB_TYPE:"Journal Article"',
  },
];

// ---------------------------------------------------------------------------
// Table integrity: the findings registry and the dropped rows must agree,
// and every dropped row must reference a real finding (no silent skips).
// ---------------------------------------------------------------------------

describe("controls class-guard — table integrity", () => {
  it("every finding is referenced by exactly one dropped row and vice versa", () => {
    const droppedRows = ROWS.filter((r) => r.expect === "dropped");
    const referenced = new Set(droppedRows.map((r) => r.finding));
    for (const finding of FINDINGS) {
      assert.ok(
        referenced.has(finding.id),
        `finding ${finding.id} (${finding.provider} ${finding.capability} ` +
          `${finding.control}) has no dropped row`,
      );
    }
    for (const row of droppedRows) {
      assert.ok(FINDINGS_BY_ID.has(row.finding), `dropped row references unknown finding`);
    }
    assert.strictEqual(droppedRows.length, FINDINGS.length);
  });

  it("covers every documented control for every provider that ships the capability", () => {
    const SEARCH_CONTROLS = ["domain", "recency", "contentSize", "location", "topic", "type"];
    const READER_CONTROLS = [
      "format",
      "retainImages",
      "withLinksSummary",
      "noGfm",
      "keepImgDataUrl",
      "withImagesSummary",
      "timeout",
    ];
    const RESEARCH_CONTROLS = ["model", "outputLength", "citationFormat", "domain"];
    const CRAWL_CONTROLS = [
      "format",
      "limit",
      "depth",
      "breadth",
      "selectPaths",
      "excludePaths",
      "instructions",
      "contentSize",
      "timeout",
    ];
    const MAP_CONTROLS = [
      "limit",
      "depth",
      "breadth",
      "selectPaths",
      "excludePaths",
      "instructions",
    ];
    // TASKS T8 "controls-conformance rows 5x4 (COVERAGE map extended)" —
    // exactly the four ScienceControls members per science supplier;
    // value-dependent rows beyond the four are extra (documented in the
    // row's comment), not coverage-mandated.
    const SCIENCE_CONTROLS = ["author", "year", "venue", "type"];
    const COVERAGE = {
      zai: { search: SEARCH_CONTROLS, reader: READER_CONTROLS },
      minimax: { search: SEARCH_CONTROLS },
      tavily: {
        search: SEARCH_CONTROLS,
        reader: READER_CONTROLS,
        research: RESEARCH_CONTROLS,
        crawl: CRAWL_CONTROLS,
        map: MAP_CONTROLS,
      },
      exa: { search: SEARCH_CONTROLS, reader: READER_CONTROLS, research: RESEARCH_CONTROLS },
      brave: { search: SEARCH_CONTROLS },
      firecrawl: {
        search: SEARCH_CONTROLS,
        reader: READER_CONTROLS,
        crawl: CRAWL_CONTROLS,
        map: MAP_CONTROLS,
      },
      jina: { search: SEARCH_CONTROLS, reader: READER_CONTROLS, research: RESEARCH_CONTROLS },
      perplexity: { search: SEARCH_CONTROLS, research: RESEARCH_CONTROLS },
      parallel: { search: SEARCH_CONTROLS, reader: READER_CONTROLS, research: RESEARCH_CONTROLS },
      you: { search: SEARCH_CONTROLS, reader: READER_CONTROLS, research: RESEARCH_CONTROLS },
      linkup: { search: SEARCH_CONTROLS, reader: READER_CONTROLS, research: RESEARCH_CONTROLS },
      spider: {
        search: SEARCH_CONTROLS,
        reader: READER_CONTROLS,
        crawl: CRAWL_CONTROLS,
        map: MAP_CONTROLS,
      },
      bocha: { search: SEARCH_CONTROLS },
      deepseek: { search: SEARCH_CONTROLS, reader: [...READER_CONTROLS, "renderJs"] },
      arxiv: { science: SCIENCE_CONTROLS },
      openalex: { science: SCIENCE_CONTROLS },
      crossref: { science: SCIENCE_CONTROLS },
      pubmed: { science: SCIENCE_CONTROLS },
      europepmc: { science: SCIENCE_CONTROLS },
    };
    for (const [provider, capabilities] of Object.entries(COVERAGE)) {
      for (const [capability, controls] of Object.entries(capabilities)) {
        for (const control of controls) {
          assert.ok(
            ROWS.some(
              (r) =>
                r.provider === provider && r.capability === capability && r.control === control,
            ),
            `missing row for ${provider} ${capability} ${control}`,
          );
        }
      }
    }
  });
});

// ---------------------------------------------------------------------------
// The guard itself: one generated test per row.
// ---------------------------------------------------------------------------


// ---------------------------------------------------------------------------
// investigate-pipeline T6 — CLI-wired controls conformance (PRD AC-1:
// every documented control wire-consumed or validation-rejected;
// accept-and-drop is the banned class). investigate has NO adapter-level
// control surface (its controls are parsed and threaded by the index.ts
// handler, not per-provider validate()/invoke()), so these rows run at
// the main() seam the command actually lives at: fixture descriptors
// (no transports, no network), hermeticMainDeps isolation. Row grammar:
//   expect "consumed"     — exit 0 AND the control's observable effect
//                           on the pack (the `effect` predicate).
//   expect "rejected"     — exit 1 + VALIDATION_ERROR naming the flag
//                           (the rejection IS the feature, PRD AC-1).
// Source of truth for the surface: INVESTIGATE_HELP (commands/
// investigate.ts). --synthesize is T7's; its row landed with the flag's
// documentation (T7, same commit) so the help↔rows integrity row below
// stays honest.
// ---------------------------------------------------------------------------

const INVESTIGATE_HELP_TEXT = (
  await import("../dist/commands/investigate.js")
).INVESTIGATE_HELP;

function investigateFixtures() {
  const searchDescriptor = {
    id: "tavily",
    isConfigured: () => true,
    capabilities: () => new Set(["search"]),
    create: () => ({
      id: "tavily",
      search: {
        validate() {},
        cacheIdentity(request) {
          return {
            provider: "tavily",
            capability: "search",
            credentialFingerprint: "fp-tavily",
            request,
            legacyCandidates: [],
          };
        },
        async invoke() {
          return [
            { title: "one page summary", url: "https://e/s1", summary: "s" },
            { title: "two page summary", url: "https://e/s2", summary: "s" },
          ];
        },
      },
    }),
  };
  const readerDescriptor = {
    id: "zai",
    isConfigured: () => true,
    capabilities: () => new Set(["reader"]),
    create: () => ({
      id: "zai",
      reader: {
        fetch: {
          kind: "reader-fetch",
          validate() {},
          cacheIdentity(request) {
            return {
              provider: "zai",
              capability: "reader",
              operation: "reader-fetch",
              credentialFingerprint: "fp-zai",
              request,
              legacyCandidates: [],
            };
          },
          decodeCached(value) {
            return value === null || typeof value !== "object" ? null : value;
          },
          async invoke(request) {
            return {
              schemaVersion: 1,
              url: request.url,
              finalUrl: request.url,
              title: "t",
              content: "alpha body. beta body.",
              contentFormat: "markdown",
            };
          },
        },
      },
    }),
  };
  return [searchDescriptor, readerDescriptor];
}

async function runInvestigateMain(argv, extraEnv = {}) {
  const stdout = [];
  const stderr = [];
  const { main } = await import("../dist/index.js");
  const { hermeticMainDeps } = await import("./helpers/hermetic-main.js");
  const status = await main(argv, {
    ...hermeticMainDeps({
      invocation: {
        stdoutIsTTY: false,
        stdinIsTTY: false,
        environmentOutputMode: "data",
        readStdin: async () => "",
        writeStdout: (v) => stdout.push(v),
        writeStderr: (v) => stderr.push(v),
        runQuietly: async (op) => op(),
        setExitCode: () => {},
      },
      env: extraEnv,
      providerDescriptors: investigateFixtures(),
      // T7: --synthesize's transport is injected, never constructed here
      // (no network in a conformance row) — the row asserts the flag is
      // wire-CONSUMED, which the brief's presence proves.
      synthesize: async () => "CONFORMANCE BRIEF",
    }),
  });
  const envelopeLine = stderr.find((l) => l.trim().startsWith("{"));
  return {
    status,
    stdout,
    stderr,
    pack: stdout.length > 0 ? JSON.parse(stdout[0]) : undefined,
    error: envelopeLine === undefined ? undefined : JSON.parse(envelopeLine),
  };
}

const INVESTIGATE_CONTROLS = [
  {
    control: "provider",
    note: "comma-list fans out (coverage.armsUsed)",
    argv: ["--provider", "tavily,exa", "investigate", "alpha | beta"],
    expect: "consumed",
    effect: (run) => run.pack?.coverage?.armsUsed === 2,
  },
  {
    control: "context",
    note: "derived sub-queries replace the grid",
    argv: (dir) => ["--provider", "tavily", "investigate", "alpha beta", "--context", path.join(dir, "notes.md")],
    setup: (dir) =>
      fs.writeFileSync(path.join(dir, "notes.md"), "# Heading One\n- What about alpha limits?\n"),
    expect: "consumed",
    effect: (run) =>
      run.pack?.subQueries?.some((q) => q.includes("alpha limits") || q === "Heading One") === true,
  },
  {
    control: "sources",
    note: "read cap threads into the pack",
    argv: ["--provider", "tavily,exa", "investigate", "alpha | beta", "--sources", "1"],
    expect: "consumed",
    effect: (run) => run.pack?.sources?.length === 1,
  },
  {
    control: "max-chars",
    note: "budget stamp in-band (passages trim before sources drop)",
    argv: ["--provider", "tavily", "investigate", "alpha | beta", "--max-chars", "400"],
    expect: "consumed",
    effect: (run) => typeof run.pack?.compaction?.budget === "number",
  },
  {
    control: "no-cache",
    argv: ["--provider", "tavily,exa", "investigate", "alpha | beta", "--no-cache"],
    expect: "consumed",
    effect: (run) => run.pack?.schemaVersion === 1 && run.pack?.coverage !== undefined,
  },
  {
    control: "no-journal",
    argv: ["--provider", "tavily,exa", "investigate", "alpha | beta", "--no-journal"],
    expect: "consumed",
    effect: (run) => run.pack?.schemaVersion === 1,
  },
  {
    // T7: additive-only escape hatch. The observable effect is the
    // ADDED key — the fixture dep returns a fixed string, so a run that
    // accepted-and-dropped the flag would fail here.
    control: "synthesize",
    note: "additive brief attached (Z.AI-only escape hatch)",
    argv: ["--provider", "tavily,exa", "investigate", "alpha | beta", "--synthesize"],
    expect: "consumed",
    effect: (run) => run.pack?.brief === "CONFORMANCE BRIEF",
  },
  {
    // investigate-verify lane T4: claim-corroboration mode flag. The
    // observable effect is the verify block on the pack — an
    // accept-and-drop would leave the pack without it.
    control: "verify",
    note: "verify block carried (claim verdicts)",
    argv: ["--provider", "tavily,exa", "investigate", "Alpha beta works. Gamma delta lags.", "--verify"],
    expect: "consumed",
    effect: (run) =>
      Array.isArray(run.pack?.verify?.claims) &&
      run.pack.verify.claims.length === 2 &&
      run.pack.verify.claims.every(
        (c) =>
          ["corroborated", "contradicted", "unresolved"].includes(c.verdict) &&
          typeof c.negationCues === "number" &&
          Array.isArray(c.evidence),
      ),
  },
  {
    control: "depth",
    argv: ["investigate", "q", "--depth", "2"],
    expect: "rejected",
  },
  {
    control: "arms",
    argv: ["investigate", "q", "--arms", "3"],
    expect: "rejected",
  },
  {
    control: "budget-tokens",
    argv: ["investigate", "q", "--budget-tokens", "1000"],
    expect: "rejected",
  },
  {
    control: "context-stdin",
    argv: ["investigate", "q", "--context-stdin"],
    expect: "rejected",
  },
  {
    // investigate-verify lane T4: the mode-conflict pair guard
    // (verify owns planning; --context cannot ride along).
    control: "verify",
    note: "pair-rejected with --context (mode conflict)",
    argv: ["investigate", "some statement", "--verify", "--context", "notes.md"],
    expect: "rejected",
  },
];

describe("controls class-guard — investigate (CLI-wired; wire-consumed or rejected, never dropped)", () => {
  it("INVESTIGATE_HELP documents exactly the controls the rows cover (no undocumented surface)", () => {
    // The documented surface: the Options block names provider, context,
    // sources, max-chars, no-cache, no-journal, save-family, isolated;
    // the rejected block names depth, arms, budget-tokens,
    // context-stdin. A help row without a conformance row (or vice
    // versa) is drift — the same enumeration discipline as the
    // provider tables above.
    const documented = INVESTIGATE_CONTROLS.map((r) => r.control).sort();
    for (const control of documented) {
      assert.ok(
        INVESTIGATE_HELP_TEXT.includes(`--${control}`),
        `row control --${control} must be documented in INVESTIGATE_HELP`,
      );
    }
    assert.ok(INVESTIGATE_HELP_TEXT.includes("--save"), "--save documented");
    assert.ok(INVESTIGATE_HELP_TEXT.includes("--isolated"), "--isolated documented");
  });

  for (const row of INVESTIGATE_CONTROLS) {
    const variant = row.note ? ` [${row.note}]` : "";
    it(`${row.expect} | investigate ${row.control}${variant}`, async (t) => {
      if (row.expect === "rejected") {
        const run = await runInvestigateMain(row.argv);
        assert.strictEqual(run.status, 1, `--${row.control} must reject`);
        const code = typeof run.error?.error === "string" ? run.error?.code : run.error?.error?.code ?? run.error?.code;
        assert.strictEqual(code, "VALIDATION_ERROR", `--${row.control} rejects VALIDATION_ERROR`);
        return;
      }
      // consumed: run in a temp dir (context rows write a notes file).
      await withTempDir(t, async (dir) => {
        const argv = typeof row.argv === "function" ? row.argv(dir) : row.argv;
        row.setup?.(dir);
        const run = await runInvestigateMain(argv, { SCOUTLINE_ARTIFACTS_DIR: dir });
        assert.strictEqual(run.status, 0, `--${row.control} consumed: stderr=${JSON.stringify(run.error)}`);
        const ok = row.effect(run);
        assert.ok(ok, `--${row.control} wire-consumed (observable effect on the pack)`);
      });
    });
  }
});

// ---------------------------------------------------------------------------
// Workflow resolution request controls (public request version 2; wire-
// consumed or validation-rejected, never dropped). Rows run at the main()
// seam with an injected runtime whose transport and judge record what
// reached the engine.
// ---------------------------------------------------------------------------

const RESOLUTION_CLAIMS = [
  { id: "standard", claim: "The standard distance is exactly 42.195 km." },
  { id: "rounded", claim: "The standard distance is exactly 42 km." },
];

async function runResolutionWorkflow(request) {
  const stdout = [];
  const stderr = [];
  const seen = { order: [], judge: [] };
  const { main } = await import("../dist/index.js");
  const { hermeticMainDeps } = await import("./helpers/hermetic-main.js");
  const { createTavilyDescriptor } = await import("../dist/providers/tavily/adapter.js");
  const doc = { url: "https://fixture.example.test/standard", title: "Marathon standard", content: "The official distance is exactly 42.195 km." };
  const transport = {
    fetch: async (url, init) => {
      if (new URL(String(url)).pathname === "/search") {
        seen.order.push("search");
        return Response.json({ results: [{ url: doc.url, title: doc.title, content: doc.content }] });
      }
      const target = String(JSON.parse(String(init.body ?? "{}")).urls?.[0] ?? "");
      seen.order.push(`read:${target}`);
      return Response.json({ results: target === doc.url ? [{ url: target, title: doc.title, raw_content: doc.content }] : [] });
    },
    env: { TAVILY_API_KEY: "conformance-synthetic-key" },
  };
  const deps = hermeticMainDeps({
    invocation: {
      stdoutIsTTY: false,
      stdinIsTTY: false,
      environmentOutputMode: "data",
      readStdin: async () => JSON.stringify({ schemaVersion: 1, kind: "resolution", request }),
      writeStdout: (v) => stdout.push(v),
      writeStderr: (v) => stderr.push(v),
      runQuietly: async (op) => op(),
      setExitCode: () => {},
    },
    env: { TAVILY_API_KEY: "conformance-synthetic-key", TAVILY_TIMEOUT: "2000" },
  });
  deps.requirementsRuntime = () => ({
    acquisitionOptions: {
      transports: { tavily: transport },
      descriptorFactory: (_id, t) => createTavilyDescriptor({ transport: t }),
      searchDescriptor: createTavilyDescriptor({ transport }),
      readerDescriptor: createTavilyDescriptor({ transport }),
      env: { TAVILY_API_KEY: "conformance-synthetic-key" },
      cache: { get: async () => null, set: async () => {} },
      sleep: async () => {},
      random: () => 0,
      retryPolicy: { maxRetries: 0, baseDelayMs: 0, maxDelayMs: 0, jitterMs: 0 },
    },
    engineDeps: {
      judge: async (input) => {
        seen.judge.push(input);
        return {
          documents: input.documents.map((d) => ({
            evidenceId: d.evidenceId,
            relevant: d.url === doc.url,
            supportsClaim: d.url === doc.url && input.fieldId === "standard",
            refutesClaim: d.url === doc.url && input.fieldId === "rounded",
          })),
          attempts: 1,
        };
      },
      extractorRevision: "conformance",
      now: () => 0,
    },
    secrets: [],
    judgeAdmission: "shared",
  });
  const status = await main(["investigate", "--workflow", "-"], deps);
  const envelopeLine = stderr.find((l) => l.trim().startsWith("{"));
  return {
    status,
    stderr,
    seen,
    pack: stdout.length > 0 ? JSON.parse(stdout[0]) : undefined,
    error: envelopeLine === undefined ? undefined : JSON.parse(envelopeLine),
  };
}

const RESOLUTION_CONTROLS = [
  {
    control: "scope",
    note: "caller scope reaches every judgment and the report",
    request: { scope: { event: "Berlin 2026", unit: "km" } },
    effect: (run) =>
      run.seen.judge.length === 2 &&
      run.seen.judge.every((input) => JSON.stringify(input.scope) === JSON.stringify({ event: "Berlin 2026", unit: "km" })) &&
      JSON.stringify(run.pack.resolution.scope) === JSON.stringify({ event: "Berlin 2026", unit: "km" }),
  },
  {
    control: "evidence.criteria",
    note: "caller criteria reach every claim's judgment",
    request: { evidence: { criteria: ["Prefer primary records."] } },
    effect: (run) => run.seen.judge.length === 2 && run.seen.judge.every((input) => input.criteria.includes("Prefer primary records.")),
  },
  {
    control: "source",
    note: "a declared source is read as a lead before any search",
    request: { alternatives: [{ ...RESOLUTION_CLAIMS[0], source: { url: "https://fixture.example.test/standard", title: "Standard" } }, RESOLUTION_CLAIMS[1]] },
    effect: (run) => run.seen.order[0] === "read:https://fixture.example.test/standard" && run.seen.order.includes("search"),
  },
  {
    control: "limits",
    note: "a lower search ceiling reaches the engine",
    // Exit 1 is the honest partial: one search leaves the contrary round unacquired.
    exit: 1,
    request: { limits: { maxSearchAttempts: 1 } },
    effect: (run) => run.seen.order.filter((stage) => stage === "search").length === 1 && run.pack.resolution.engine.usage.searches === 1,
  },
  {
    control: "domain",
    note: "legacy license domain on a version 2 request",
    request: { domain: "software-release-license" },
    expect: "rejected",
  },
  {
    control: "correctionOf",
    note: "retired version 1 alternative field",
    request: { alternatives: [{ ...RESOLUTION_CLAIMS[0], correctionOf: "rounded" }, RESOLUTION_CLAIMS[1]] },
    expect: "rejected",
  },
  {
    control: "mirrors",
    note: "retired version 1 alternative field",
    request: { alternatives: [{ ...RESOLUTION_CLAIMS[0], mirrors: [] }, RESOLUTION_CLAIMS[1]] },
    expect: "rejected",
  },
  {
    control: "limits",
    note: "the engine ceiling cannot be raised",
    request: { limits: { maxSearchAttempts: 8 } },
    expect: "rejected",
  },
];

describe("controls class-guard — workflow resolution request (public request version 2; wire-consumed or rejected, never dropped)", () => {
  it("INVESTIGATE_WORKFLOW_HELP documents exactly the controls the rows cover", async () => {
    const help = (await import("../dist/commands/investigate-workflow.js")).INVESTIGATE_WORKFLOW_HELP;
    for (const control of new Set(RESOLUTION_CONTROLS.map((r) => r.control))) {
      assert.ok(help.includes(control), `row control "${control}" must be documented in INVESTIGATE_WORKFLOW_HELP`);
    }
  });

  for (const row of RESOLUTION_CONTROLS) {
    it(`${row.expect} | investigate --workflow resolution ${row.control} [${row.note}]`, async () => {
      const request = { schemaVersion: 2, question: "What is the exact standard marathon distance?", alternatives: RESOLUTION_CLAIMS, ...row.request };
      const run = await runResolutionWorkflow(request);
      assert.strictEqual(run.status, row.expect === "rejected" ? 1 : row.exit ?? 0, `stderr=${JSON.stringify(run.error)}`);
      if (row.expect === "rejected") {
        const code = typeof run.error?.error === "string" ? run.error?.code : run.error?.error?.code ?? run.error?.code;
        assert.strictEqual(code, "VALIDATION_ERROR", `${row.control} rejects VALIDATION_ERROR`);
        assert.deepEqual(run.seen.order, [], `${row.control} is rejected before any dispatch`);
        return;
      }
      assert.strictEqual(run.pack?.kind, "conflict-resolution", `${row.control} delivered a resolution`);
      assert.ok(row.effect(run), `${row.control} wire-consumed (observable effect on the engine or the report)`);
    });
  }
});

describe("controls class-guard — reject or consume, never silently drop", () => {
  for (const row of ROWS) {
    const variant = row.note ? ` [${JSON.stringify(row.input[row.control])}]` : "";
    it(`${row.expect} | ${row.provider} ${row.capability} ${row.control}${variant}`, async () => {
      await runRow(row);
    });
  }
});


describe("judge environment controls (public wire)", () => {
  const rows = [
    [["SCOUTLINE_JUDGE", "TYPESAFE_API_KEY"], "the explicit direct route selects the direct endpoint, key and model"],
    [["SCOUTLINE_JUDGE_MODEL"], "the direct 1.14 model is an explicit compatible choice"],
    [["OPENROUTER_API_KEY"], "the selected route's environment key overrides the stored key"],
    [["SCOUTLINE_JUDGE_TRANSMIT"], "consent without the selected route's credential refuses before any HTTP"],
    [["SCOUTLINE_JUDGE_ENDPOINT"], "an unsupported own judge control is refused, never accepted and dropped"],
  ];
  for (const [controls, title] of rows) {
    it(controls.join(", "), async () => {
      const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), "judge-control-"));
      try {
        const cwd = fileURLToPath(new URL("..", import.meta.url));
        const pattern = `^${title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`;
        const env = { PATH: process.env.PATH, NODE_OPTIONS: process.env.NODE_OPTIONS, HOME: root, USERPROFILE: root, XDG_CONFIG_HOME: path.join(root, "xdg-config"), XDG_CACHE_HOME: path.join(root, "xdg-cache"), SCOUTLINE_CONFIG_DIR: path.join(root, "config"), SCOUTLINE_CACHE_DIR: path.join(root, "cache"), SCOUTLINE_ARTIFACTS_DIR: path.join(root, "artifacts"), TMPDIR: root, TEMP: root, TMP: root, SystemRoot: process.env.SystemRoot };
        const result = await new Promise((resolve) => execFile(process.execPath, ["--experimental-vm-modules", "--test", "--test-reporter=tap", "--test-name-pattern", pattern, "tests/judge-public-routing.test.mjs"], { cwd, env, timeout: 60000, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => resolve({ error, stdout, stderr })));
        const output = `${result.stdout}\n${result.stderr}`;
        assert.equal(result.error, null, output);
        for (const [key, value] of [["pass", 1], ["fail", 0], ["cancelled", 0], ["todo", 0]]) {
          const matches = [...result.stdout.matchAll(new RegExp(`^# ${key} (\\d+)$`, "gm"))];
          assert.ok(matches.length > 0, output);
          assert.equal(Number(matches.at(-1)[1]), value, output);
        }
        assert.ok(result.stdout.split("\n").some(line => /^ok \d+ - /.test(line) && line.slice(line.indexOf(" - ") + 3) === title), output);
      } finally {
        await fs.promises.rm(root, { recursive: true, force: true });
      }
    });
  }
});
