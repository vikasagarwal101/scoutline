/**
 * Synthetic scholarly-supplier transport for the single-provider science
 * compaction rows (#518), loaded with `--import` ahead of the compiled CLI.
 *
 * Routes are keyed by host and exact pathname. OpenAlex answers with one work
 * carrying a long abstract and Crossref with one work carrying a long author
 * list (Crossref never carries abstracts), so a small `--max-chars` forces a
 * compaction on either supplier. ArXiv, PubMed and Europe PMC are
 * non-participants answered with HTTP 400. One line per request,
 * `op:<supplier>:<search|get>`, is appended to `SCOUTLINE_TEST_TRAFFIC`;
 * `SCOUTLINE_TEST_FAIL` lists the `op:` labels to answer with HTTP 400. Any
 * other request is logged and rejected.
 */
import { appendFileSync } from "node:fs";

const SYNTHETIC_DOI = "10.1000/scoutline-518";

const log = (line) => appendFileSync(process.env.SCOUTLINE_TEST_TRAFFIC, `${line}\n`);

const openalexWork = {
  id: "https://openalex.org/W518",
  doi: `https://doi.org/${SYNTHETIC_DOI}`,
  title: "OpenAlex Synthetic Study",
  publication_year: 2024,
  authorships: [{ author: { display_name: "Alice Researcher" } }],
  primary_location: {
    landing_page_url: "https://example.org/oa-518",
    source: { display_name: "OA Journal" },
  },
  abstract_inverted_index: Object.fromEntries(
    Array.from({ length: 120 }, (_, i) => [`word${i}`, [i]]),
  ),
};

const crossrefWork = {
  DOI: SYNTHETIC_DOI,
  title: ["Crossref Synthetic Study"],
  URL: "https://example.org/cr-518",
  author: Array.from({ length: 40 }, (_, i) => ({ given: "Bob", family: `Scientist ${i}` })),
  "container-title": ["CR Proceedings"],
};

/** [traffic label, response body, HTTP status]. */
const ROUTES = {
  "api.openalex.org/works": ["op:openalex:search", { results: [openalexWork] }],
  [`api.openalex.org/works/doi:${SYNTHETIC_DOI}`]: ["op:openalex:get", openalexWork],
  "api.crossref.org/works": ["op:crossref:search", { message: { items: [crossrefWork] } }],
  [`api.crossref.org/works/${SYNTHETIC_DOI}`]: ["op:crossref:get", { message: crossrefWork }],
  "export.arxiv.org/api/query": ["op:arxiv:request", null, 400],
  "eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi": ["op:pubmed:request", null, 400],
  "www.ebi.ac.uk/europepmc/webservices/rest/search": ["op:europepmc:request", null, 400],
};

globalThis.fetch = async (raw) => {
  const url = new URL(String(raw));
  const route = ROUTES[url.host + url.pathname];
  if (route === undefined) {
    log("unexpected:" + url.host + url.pathname);
    throw new Error("unexpected synthetic transport request: " + url.host + url.pathname);
  }
  const [label, body, status = 200] = route;
  log(label);
  const failing = (process.env.SCOUTLINE_TEST_FAIL ?? "").split(",");
  return new Response(JSON.stringify(body), {
    status: failing.includes(label) ? 400 : status,
    headers: { "content-type": "application/json" },
  });
};
