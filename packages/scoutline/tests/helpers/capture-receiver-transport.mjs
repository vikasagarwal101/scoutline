/**
 * Synthetic transport for the capture-receiver rows (#357), loaded with
 * `--import` ahead of the compiled CLI. Each request is answered from
 * ROUTES, keyed by host and exact path, so a label can only be logged by
 * the provider operation that owns that endpoint. One line per request is
 * appended to `SCOUTLINE_TEST_TRAFFIC`: `op:<provider>:<operation>` for an
 * operation request, `quota:jina` for Jina's after-command quota probe,
 * `stdout` at the first result write. `SCOUTLINE_TEST_FAIL` names one `op:`
 * label to answer with HTTP 401. Any other request is logged and rejected.
 */
import { appendFileSync } from "node:fs";

const log = (line) => appendFileSync(process.env.SCOUTLINE_TEST_TRAFFIC, line + "\n");
const writeOut = process.stdout.write.bind(process.stdout);
let emitted = false;
process.stdout.write = (chunk, ...rest) => {
  if (!emitted) {
    emitted = true;
    log("stdout");
  }
  return writeOut(chunk, ...rest);
};

const PAGE = "https://example.com/page";
const SOURCE = { title: "source title", url: "https://example.com/source" };
const json = (body, headers) => new Response(JSON.stringify(body), { headers });
const sse = (chunk) => `data: ${JSON.stringify(chunk)}\n\n`;
const hit = (provider) => ({ title: `${provider} title`, url: `https://example.com/${provider}` });

/** [traffic label, response]. The argument is the provider named in the label. */
const ROUTES = {
  "s.jina.ai/scoutline-quota-probe": [
    "quota:jina",
    () => json({}, { "X-RateLimit-Remaining-Requests": "499", "X-RateLimit-Remaining-Tokens": "990000" }),
  ],
  "api.parallel.ai/v1/search": [
    "op:parallel:search",
    (p) => json({ results: [{ ...hit(p), excerpts: [`${p} summary`] }] }),
  ],
  "api.parallel.ai/v1/extract": [
    "op:parallel:read",
    (p) => json({ results: [{ url: PAGE, title: `${p} page`, full_content: `${p} body` }] }),
  ],
  "api.parallel.ai/v1/tasks/runs": [
    "op:parallel:research",
    () => json({ run_id: "run-1", status: "queued" }),
  ],
  "api.parallel.ai/v1/tasks/runs/run-1/result": [
    "op:parallel:research",
    (p) => json({
      run: { status: "completed", processor: "pro" },
      output: { content: `${p} report`, basis: [{ citations: [SOURCE] }] },
    }),
  ],
  [`s.jina.ai/${encodeURIComponent("receiver query")}`]: [
    "op:jina:search",
    (p) => json({ data: [{ ...hit(p), description: `${p} summary` }] }),
  ],
  [`r.jina.ai/${encodeURIComponent(PAGE)}`]: [
    "op:jina:read",
    (p) => json({ data: { url: PAGE, title: `${p} page`, content: `${p} body` } }),
  ],
  "deepsearch.jina.ai/v1/chat/completions": [
    "op:jina:research",
    (p) =>
      new Response(
        sse({ choices: [{ delta: { type: "think", content: "reading" } }] }) +
          sse({
            choices: [
              {
                delta: {
                  type: "text",
                  content: `${p} report`,
                  annotations: [{ type: "url_citation", url_citation: SOURCE }],
                },
                finish_reason: "stop",
              },
            ],
          }),
      ),
  ],
  "api.bochaai.com/v1/web-search": [
    "op:bocha:search",
    (p) => json({
      code: 200,
      data: { webPages: { value: [{ name: `${p} title`, url: hit(p).url, summary: `${p} summary` }] } },
    }),
  ],
  "kagi.com/api/v1/search": [
    "op:kagi:search",
    (p) => json({ data: [{ t: 0, ...hit(p), snippet: `${p} summary` }] }),
  ],
  "api.perplexity.ai/search": [
    "op:perplexity:search",
    (p) => json({ results: [{ ...hit(p), snippet: `${p} summary` }] }),
  ],
  "api.perplexity.ai/v1/agent": [
    "op:perplexity:research",
    (p) =>
      json({
        status: "completed",
        model: "high",
        output: [
          { type: "search_results", results: [SOURCE] },
          { type: "message", content: [{ type: "output_text", text: `${p} report` }] },
        ],
      }),
  ],
};

globalThis.fetch = async (raw) => {
  const url = new URL(String(raw));
  const key = url.host + url.pathname;
  const route = ROUTES[key];
  if (route === undefined) {
    log("unexpected:" + key);
    throw new Error("unexpected synthetic transport request: " + key);
  }
  const [label, respond] = route;
  log(label);
  return label === process.env.SCOUTLINE_TEST_FAIL
    ? new Response("{}", { status: 401 })
    : respond(label.split(":")[1]);
};
