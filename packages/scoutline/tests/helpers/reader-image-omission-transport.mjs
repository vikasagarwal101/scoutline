/**
 * Synthetic transport for the #365 reader image-omission regression suite,
 * loaded via `--import` ahead of the compiled CLI.
 *
 * Routes are keyed strictly by host + exact pathname so an operation label can
 * only be recorded when that provider's actual endpoint is called. Any
 * unexpected URL fails closed and logs `unexpected:<host><path>`.
 *
 * Traffic log (`SCOUTLINE_TEST_TRAFFIC`):
 *   - `op:<provider>:<operation>` for a provider operation request
 *   - `quota:<provider>` for an after-command quota refresh probe
 *   - `stdout` on the first write to process.stdout
 *
 * When `SCOUTLINE_TEST_HEADERS` is set, Jina reader requests also append a
 * JSON-serialized header snapshot line so tests can assert exact header
 * presence/omission.
 */
import { appendFileSync } from "node:fs";

const log = (line) => appendFileSync(process.env.SCOUTLINE_TEST_TRAFFIC, `${line}\n`);
const writeOut = process.stdout.write.bind(process.stdout);
let emitted = false;
process.stdout.write = (chunk, ...rest) => {
  if (!emitted) {
    emitted = true;
    log("stdout");
  }
  return writeOut(chunk, ...rest);
};

export const TEST_PAGE_URL = "https://example.com/page";

const json = (body, headers) => new Response(JSON.stringify(body), { headers });

const overrideResponse = (prefix) => {
  const status = process.env[`SCOUTLINE_TEST_${prefix}_STATUS`];
  if (status !== undefined) {
    return new Response(`synthetic ${prefix.toLowerCase()} error`, { status: Number(status) });
  }
  const raw = process.env[`SCOUTLINE_TEST_${prefix}_RAW`];
  if (raw !== undefined) {
    return new Response(raw, { status: 200 });
  }
  const body = process.env[`SCOUTLINE_TEST_${prefix}_BODY`];
  if (body !== undefined) {
    return json(JSON.parse(body));
  }
  return undefined;
};

const searchRoute = (provider, defaultBody) => [
  `op:${provider}:search`,
  () => {
    const raw = process.env.SCOUTLINE_TEST_SEARCH_RAW;
    if (raw !== undefined) {
      return new Response(raw, { status: 200 });
    }
    return json(defaultBody);
  },
];

const ROUTES = {
  "api.parallel.ai/v1/extract": [
    "op:parallel:extract",
    () => {
      if (process.env.SCOUTLINE_TEST_FAIL_PARALLEL) {
        return new Response("synthetic reader failure", { status: 503 });
      }
      if (process.env.SCOUTLINE_TEST_PARALLEL_BODY !== undefined) {
        return json(JSON.parse(process.env.SCOUTLINE_TEST_PARALLEL_BODY));
      }
      return json({
        results: [
          {
            url: TEST_PAGE_URL,
            title: "Parallel Synthetic Page",
            full_content:
              "Parallel intro.\n\n![parallel-diagram](https://img.example.test/parallel.png)\n\nParallel outro.",
          },
        ],
      });
    },
  ],
  "api.deepseek.com/v1/tools/fetch": [
    "op:deepseek:read",
    () => {
      if (process.env.SCOUTLINE_TEST_DEEPSEEK_RAW !== undefined) {
        return new Response(process.env.SCOUTLINE_TEST_DEEPSEEK_RAW, { status: 200 });
      }
      if (process.env.SCOUTLINE_TEST_DEEPSEEK_BODY !== undefined) {
        return json(JSON.parse(process.env.SCOUTLINE_TEST_DEEPSEEK_BODY));
      }
      return json({
        title: "DeepSeek Synthetic Page",
        content: "DeepSeek intro.\n\nDeepSeek outro.",
      });
    },
  ],
  "api.spider.cloud/scrape": [
    "op:spider:scrape",
    () =>
      overrideResponse("SPIDER") ??
      json([
        {
          url: TEST_PAGE_URL,
          metadata: { title: "Spider Synthetic Page" },
          content:
            "Spider intro.\n\n![spider-photo](https://img.example.test/spider.png)\n\nSpider outro.",
        },
      ]),
  ],
  "api.spider.cloud/search": searchRoute("spider", [
    { url: TEST_PAGE_URL, metadata: { title: "Spider Search" }, content: "Spider snippet" },
  ]),
  "api.spider.cloud/data/credits": [
    "quota:spider",
    () => json({ data: { credits: 100 } }),
  ],
  "ydc-index.io/v1/contents": [
    "op:you:contents",
    () =>
      overrideResponse("YOU") ??
      json([
        {
          url: TEST_PAGE_URL,
          title: "You Synthetic Page",
          markdown: "You intro.\n\nYou outro.",
        },
      ]),
  ],
  "ydc-index.io/v1/search": searchRoute("you", {
    results: { web: [{ url: TEST_PAGE_URL, title: "You Search", snippets: ["You snippet"] }] },
  }),
  "api.exa.ai/contents": [
    "op:exa:contents",
    () =>
      overrideResponse("EXA") ??
      json({
        statuses: [{ id: TEST_PAGE_URL, status: "success" }],
        results: [
          {
            id: TEST_PAGE_URL,
            url: TEST_PAGE_URL,
            title: "Exa Synthetic Page",
            text: "Exa intro.\n\nExa outro.",
          },
        ],
      }),
  ],
  "api.exa.ai/search": searchRoute("exa", {
    results: [{ title: "Exa Search", url: TEST_PAGE_URL, highlights: ["Exa snippet"] }],
  }),
  "api.firecrawl.dev/v2/scrape": [
    "op:firecrawl:scrape",
    () =>
      overrideResponse("FIRECRAWL") ??
      json({
        success: true,
        data: {
          markdown: "Firecrawl intro.\n\nFirecrawl outro.",
          metadata: { title: "Firecrawl Synthetic Page", sourceURL: TEST_PAGE_URL },
        },
      }),
  ],
  "api.firecrawl.dev/v2/search": searchRoute("firecrawl", {
    success: true,
    data: { web: [{ title: "Firecrawl Search", url: TEST_PAGE_URL, description: "FC snippet" }] },
  }),
  "api.firecrawl.dev/v2/team/credit-usage": [
    "quota:firecrawl",
    () => json({ success: true, data: { remainingCredits: 100, planCredits: 1000 } }),
  ],
  "api.tavily.com/extract": [
    "op:tavily:extract",
    () =>
      overrideResponse("TAVILY") ??
      json({
        results: [{ url: TEST_PAGE_URL, raw_content: "Tavily intro.\n\nTavily outro." }],
        failed_results: [],
      }),
  ],
  "api.tavily.com/search": searchRoute("tavily", {
    results: [{ title: "Tavily Search", url: TEST_PAGE_URL, content: "Tavily snippet" }],
  }),
  "api.tavily.com/usage": [
    "quota:tavily",
    () =>
      json({
        key: { usage: 1, limit: 100 },
        account: { plan_usage: 1, plan_limit: 1000, current_plan: "free" },
      }),
  ],
  [`r.jina.ai/${encodeURIComponent(TEST_PAGE_URL)}`]: [
    "op:jina:read",
    (_provider, init) => {
      if (process.env.SCOUTLINE_TEST_HEADERS) {
        if (Object.entries(init?.headers ?? {}).some(([k, v]) =>
          k.toLowerCase() === "authorization" && v === "Bearer synthetic-jina")) {
          log("synthetic-jina-authorization-present");
        }
        const RECORDED_OPTION_HEADERS = new Set([
          "x-retain-images",
          "x-with-links-summary",
          "x-no-gfm",
          "x-keep-img-data-url",
          "x-with-images-summary",
        ]);
        const headers = Object.fromEntries(
          Object.entries(init?.headers ?? {})
            .map(([k, v]) => [k.toLowerCase(), v])
            .filter(([k]) => RECORDED_OPTION_HEADERS.has(k)),
        );
        appendFileSync(process.env.SCOUTLINE_TEST_HEADERS, `${JSON.stringify(headers)}\n`);
      }
      if (process.env.SCOUTLINE_TEST_JINA_STATUS !== undefined) {
        return new Response("synthetic jina error", { status: Number(process.env.SCOUTLINE_TEST_JINA_STATUS) });
      }
      if (process.env.SCOUTLINE_TEST_JINA_RAW !== undefined) {
        return new Response(process.env.SCOUTLINE_TEST_JINA_RAW, { status: 200 });
      }
      if (process.env.SCOUTLINE_TEST_JINA_BODY !== undefined) {
        return json(JSON.parse(process.env.SCOUTLINE_TEST_JINA_BODY));
      }
      return json({
        data: {
          url: TEST_PAGE_URL,
          title: "Jina Synthetic Page",
          content:
            "Jina intro.\n\n![jina-chart](https://img.example.test/jina.png)\n\nJina outro.",
        },
      });
    },
  ],
  "s.jina.ai/scoutline-quota-probe": [
    "quota:jina",
    () => json({}, { "X-RateLimit-Remaining-Requests": "499", "X-RateLimit-Remaining-Tokens": "990000" }),
  ],
  "api.linkup.so/v1/fetch": [
    "op:linkup:fetch",
    () =>
      overrideResponse("LINKUP") ??
      json({
        url: TEST_PAGE_URL,
        markdown:
          "Linkup intro.\n\n![linkup-img](https://img.example.test/linkup.png)\n\nLinkup outro.",
      }),
  ],
  "api.linkup.so/v1/search": searchRoute("linkup", {
    results: [{ name: "Linkup Search", url: TEST_PAGE_URL, content: "Linkup snippet" }],
  }),
  "api.linkup.so/v1/credits/balance": [
    "quota:linkup",
    () => json({ balance: 100 }),
  ],
};

globalThis.fetch = async (raw, init) => {
  const url = new URL(String(raw));
  const key = `${url.host}${url.pathname}`;
  const route = ROUTES[key];
  if (route === undefined) {
    log(`unexpected:${key}`);
    throw new Error(`unexpected synthetic transport request: ${key}`);
  }
  const [label, respond] = route;
  log(label);
  return respond(label.split(":")[1], init);
};
