# Providers & Capability Matrix

Scoutline exposes normalized capabilities across 16 shared providers and 5
keyless scholarly suppliers in registry order:
`[zai, minimax, tavily, exa, brave, firecrawl, parallel, perplexity, jina, you, linkup, spider, bocha, searchapi, kagi, deepseek, arxiv, openalex, crossref, pubmed, europepmc]`.

## Capability Matrix

| Capability | Z.AI | MiniMax | Tavily | Exa | Brave | Firecrawl | Parallel | Perplexity | Jina AI | You.com | Linkup | Spider.cloud | Bocha AI | SearchApi | Kagi | DeepSeek | arXiv | OpenAlex | Crossref | PubMed | Europe PMC | Command |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Search | Yes | Yes (no domain/recency/content-size/location) | Yes (no location) | Yes (no location) | Yes (web/news/video; `--content-size high` → LLM Context) | Yes (no location; `--content-size high` = markdown, +1 credit/result) | Yes (domain, recency, location, content-size via `advanced_settings`; topic via keyword) | Yes (`--domain` → `search_domain_filter`, `--recency` → `search_recency_filter`, content-size; topic via keyword) | Yes (domain, location; rejects recency/content-size; topic via keyword) | Yes | Yes | Yes | Yes (no location/type; domain via `site:` prefix) | Yes (no content-size/type; domain via `site:` prefix) | Yes (no location/recency/content-size/type; domain via `site:` prefix; `--topic news` → `/api/v0/enrich/news`) | Yes | No | No | No | No | No | `scoutline search` |
| General single-image interpretation | Yes | Yes (JPG/JPEG/PNG/WebP ≤50 MiB) | No | No | No | No | No | No | No | No | No | No | No | No | No | No | No | No | No | No | No | `scoutline vision analyze` |
| Specialized Vision (UI-to-code, OCR, error diagnosis, diagram) | Yes (extract-text = glm-ocr engine with exhaustion fallback; PDF ≤50 MB accepted) | Available (live-attested; conformance-gated) | No | No | No | No | No | No | No | No | No | No | No | No | No | No | No | No | No | No | No | `scoutline vision ui-to-code`, `vision extract-text`, `vision diagnose-error`, `vision diagram` |
| Specialized Vision (chart) | Yes | Pending (implemented; fixture image defect blocks live conformance) | No | No | No | No | No | No | No | No | No | No | No | No | No | No | No | No | No | No | No | `scoutline vision chart` |
| Two-image diff, video | Yes | No | No | No | No | No | No | No | No | No | No | No | No | No | No | No | No | No | No | No | No | `scoutline vision diff`, `vision video` |
| Quota (normalized) | Yes | Yes | Yes | **No** (deferred) | Yes (rate-limit window, not spend) | Yes (credits) | **No** | **No** | Yes (rate-limit telemetry, not spend) | **No** | Yes (credit balance, not spend) | Yes (credit balance, not spend) | No | Yes | No | No | No | No | No | No | No | `scoutline quota [--all-providers]` |
| Diagnostics | Yes | Yes | Yes | Yes | Yes | Yes (single-scrape probe) | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Yes (keyless probe) | Yes (keyless probe) | Yes (keyless probe) | Yes (keyless probe) | Yes (keyless probe) | `scoutline doctor [--no-tools] [--available]`; every row carries `availability` (`ok`/`exhausted`/`error`/`unconfigured`), rows sort healthy-first, and `availableProviders` lists the `ok` providers in registry order |
| Reader | Yes | **No** (UNSUPPORTED_CAPABILITY) | Yes (rejects Z.AI-only options) | Yes (rejects Z.AI-only options) | **No** (UNSUPPORTED_CAPABILITY) | Yes (returns page titles) | Yes | **No** (UNSUPPORTED_CAPABILITY) | Yes | Yes (rejects Z.AI-only options plus `--format text`) | Yes (renders JavaScript; rejects `--format text` and `--no-images`) | Yes (rejects Z.AI-only options) | **No** (UNSUPPORTED_CAPABILITY) | **No** (UNSUPPORTED_CAPABILITY) | **No** (UNSUPPORTED_CAPABILITY) | Yes | No | No | No | No | No | `scoutline read` |
| Repository exploration (search/read/tree/brief) | Yes | **No** (UNSUPPORTED_CAPABILITY) | **No** (UNSUPPORTED_CAPABILITY) | **No** (UNSUPPORTED_CAPABILITY) | **No** (UNSUPPORTED_CAPABILITY) | **No** (UNSUPPORTED_CAPABILITY) | **No** (UNSUPPORTED_CAPABILITY) | **No** (UNSUPPORTED_CAPABILITY) | **No** (UNSUPPORTED_CAPABILITY) | **No** (UNSUPPORTED_CAPABILITY) | **No** (UNSUPPORTED_CAPABILITY) | **No** (UNSUPPORTED_CAPABILITY) | **No** (UNSUPPORTED_CAPABILITY) | **No** (UNSUPPORTED_CAPABILITY) | **No** (UNSUPPORTED_CAPABILITY) | No | No | No | No | No | No | `scoutline repo ...` |
| Crawl | **No** | **No** | Yes | **No** | **No** | Yes (async; resumable after Ctrl-C) | **No** | **No** | **No** | **No** | **No** | Yes (sync) | **No** | **No** | **No** | No | No | No | No | No | No | `scoutline crawl` |
| Map | **No** | **No** | Yes | **No** | **No** | Yes | **No** | **No** | **No** | **No** | **No** | Yes | **No** | **No** | **No** | No | No | No | No | No | No | `scoutline map` |
| Research (4-250 credits) | **No** | **No** | Yes | Yes | **No** | **No** (`/deep-research` deprecated) | Yes | Yes | Yes | Yes | Yes | **No** | **No** | **No** | **No** | No | No | No | No | No | No | `scoutline research` |
| Science (scholarly search/get) | No | No | No | No | No | No | No | No | No | No | No | No | No | No | No | No | Yes | Yes | Yes | Yes | Yes | `scoutline science search <query>` / `scoutline science get <identifier>`; keyless — no API key required; controls `--author`/`--year`/`--venue`/`--type` consumed only where the supplier wire supports them |
| Raw tools | Yes | No | No | No | No | No | No | No | No | No | No | No | No | No | No | No | No | No | No | No | No | `scoutline tools`, `tool`, `call` |
| Code Mode | Yes | No | No | No | No | No | No | No | No | No | No | No | No | No | No | No | No | No | No | No | No | `scoutline code ...` |

## Provider Selection & Fallback

Shared commands (`search`, `vision analyze`, `quota`, `doctor`, `repo`, `read`,
`crawl`, `map`, `research`) accept
`--provider <zai|minimax|tavily|exa|brave|firecrawl|parallel|perplexity|jina|you|linkup|spider|bocha|searchapi|kagi|deepseek>`.
Science suppliers (`arxiv|openalex|crossref|pubmed|europepmc`) pin only inside
`scoutline science`.

Precedence:

1. `--provider <id>` on the command line
2. `SCOUTLINE_PROVIDER` environment variable
3. For capability commands, first configured, capable provider in `routing.<capability>`
4. Otherwise, quota-ranked configured providers that support the capability
5. Compatibility default `zai` when no configured provider supports the capability

Unknown or empty pins fail fast with `VALIDATION_ERROR`. Preflight checks
capability metadata → configuration → adapter handle in order on the effective
provider: capabilities Z.AI does not advertise (`crawl`, `map`, `research`)
yield `UNSUPPORTED_CAPABILITY`; advertised capabilities without Z.AI
credentials yield `CONFIGURATION_ERROR`.

- `doctor` lists every provider (health separate from stored verification; promotes only a matching probed key still in config unless `--isolated`); unpinned `quota` reports all configured providers. Neither uses routing or quota ranking to select a supplier.
- `tools`, `tool`, `call`, and `code` accept `--provider` but ignore it; they remain Z.AI-only.
- **Provider fallback is always-on by default** (`0.11.0+`): selecting a non-supplier emits a stderr notice and silently reroutes to the next eligible configured provider in shared registry order. Pass `--no-fallback`, set `SCOUTLINE_NO_FALLBACK=1`, or run `scoutline config set fallbackEnabled false` to restore strict `UNSUPPORTED_CAPABILITY` failures. For `crawl`/`map`/`research`, fallback after a runtime failure can bill two providers because providers do not offer idempotency or refunds.

## Capability Coverage & Notes

- `search` — All 16 shared providers. `--topic <general|news|finance>` is supported broadly (Firecrawl rejects `finance`, so option-level fallback retries on the next candidate). Brave is the only provider accepting `--type video`; others reject `controls.type` as `UnsupportedOptionError` so option-level fallback continues to Brave. Search `--count` is applied locally after normalization except on Bocha and DeepSeek (both forward wire count, default 10, and partition cache entries by resolved count; DeepSeek caps wire count at 50).
- `read` — Z.AI, Tavily, Exa, Firecrawl, Parallel AI, Jina AI, You.com, Linkup, Spider.cloud, DeepSeek. Tavily/Exa/Firecrawl/Parallel/Spider.cloud reject Z.AI-only options (`--with-links`, `--no-gfm`, `--keep-img-data-url`, `--with-images-summary`); Jina maps them natively; You.com also rejects `--format text`; Linkup renders JavaScript by default and rejects `--format text` and `--no-images`; DeepSeek returns Markdown and honors `--timeout` in positive whole seconds while rejecting text format, image stripping, summaries, and formatting toggles.
- `vision` — Z.AI and MiniMax only. `vision.extract-text` on Z.AI routes to GLM-OCR (`layout_parsing`, PAYG balance-gated, PDF ≤50 MB / images ≤10 MB, 24h content-hash cache disabled by `SCOUTLINE_CACHE=0`); on quota exhaustion (error 1113) it emits one stderr notice and falls back to the plan-covered vision model only for URLs or images ≤5 MiB (PDFs and >5 MiB images fail 422). `--language` and custom `[prompt]` warn-and-strip on OCR and run verbatim on fallback/MiniMax. Other vision results never use the shared response cache.
- `repo` — Z.AI only.
- `crawl` — Tavily (sync; accepts `--timeout` 10–150 s), Firecrawl (async, resumable after Ctrl-C; rejects `--timeout`), Spider.cloud (sync; rejects `--timeout`). The shared CLI validates the whole raw `--timeout` token before dispatch (truncating syntactically valid decimal fractions like `12.5` → `12`).
- `map` — Tavily, Firecrawl, Spider.cloud.
- `research` — Tavily, Exa, Parallel AI, Perplexity, Jina AI, You.com, Linkup (4–250 credits). Tavily honors `--output-length`, `--citation-format`, `--domain`; Exa warn-and-strips them.
- `quota` — Z.AI, MiniMax, Tavily, Firecrawl (credits), Brave (rate-limit window), Jina AI (rate-limit telemetry), Linkup & Spider.cloud (credit balance, limit unknown), SearchApi (credits). Exa, Parallel, Perplexity, You.com, Bocha, Kagi, DeepSeek do not advertise quota.

### Provider-Specific Limits

| Area | Rule |
| --- | --- |
| DeepSeek search | `site:` / `after:` query operators, 128-Unicode-char final-query limit, wire count ≤50; rejects location, content-size, video. |
| DeepSeek fetch | Reports no redirect destination, so `finalUrl` preserves the requested URL. |
| Z.AI `vision analyze` | JPG, JPEG, PNG ≤5 MiB. |
| MiniMax `vision analyze` | JPG, JPEG, PNG, WebP ≤50 MiB. |

## Which Provider When

| Provider | Reach for it when |
| --- | --- |
| Z.AI | Compatibility fallback when no configured provider supports the capability. Vision (image/video/diff), repo exploration, raw MCP tools, Code Mode. |
| MiniMax | Vision via MiniMax Token Plan (analyze + specialized ops). |
| Tavily | Broadest web coverage (search/read/crawl/map/research); quota breaks usage down per endpoint. |
| Exa | Research with citations; also search/reader. |
| Brave | Web/news/video searches (`--type video` is Brave-only); quota is a rate-limit window, not spend. |
| Firecrawl | Crawl (async, resumable after Ctrl-C) and map; credit-based (`--content-size high` costs +1 credit/result). |
| Parallel AI | Research and reader; search carries domain/recency/location/content-size controls. |
| Perplexity | Search and research (no reader). |
| Jina AI | Keyless reader (works with no key); research; quota is rate-limit telemetry (free tier). |
| You.com | Search/reader/research; no quota endpoint. |
| Linkup | Research priced by reasoning depth ($0.25–$2.50/query); quota reports prepaid USD balance. |
| Spider.cloud | Crawl/map (sync) plus search/reader; credit-based. |
| Bocha AI | Web search (`site:` domain, `--recency`, `--content-size high` summaries); search + diagnostics only. |
| SearchApi | Google-SERP search (`--topic news` → `google_news`) + credit quota; search + quota + diagnostics only. |
| Kagi | Search (`--topic news` → `/api/v0/enrich/news`) + diagnostics; no reader/research/crawl/map/vision/quota. |
| DeepSeek | Search, Markdown reader, and diagnostics (`DEEPSEEK_API_KEY`). |
| arXiv, OpenAlex, Crossref, PubMed, Europe PMC | `scoutline science search` / `science get` only — keyless scholarly lookups (DOI-deduped merge). |

## Search Fan-Out & Fusion Ranking (ADR-0012)

`search` can run one query across several providers in parallel and merge results
(dedupe by canonical URL identity + near-dup clustering, Fusion ranking,
additive `mergedFrom` provenance; arms are pinned with no per-arm fallback, and
an arm rejecting a control drops with a stderr notice instead of failing the run).

Activation tiers:

1. `--provider tavily,exa` (comma list) or `--provider all` (every configured search provider in registry order).
2. A single `--provider <id>` or `SCOUTLINE_PROVIDER` — single provider; standing fan-out ignored.
3. `scoutline config set fanout true` (no pin) — fans out on `routing.search` if set, else all configured search providers (`config set fanout false` disables).
4. Otherwise standard single-provider selection.

**Cost is explicit: N arms = N billable calls.**

Merged lists (fan-out and `--merge`) rank by `fusion` (`scoutline config set fusion <rrf|occurrence>`; `SCOUTLINE_FUSION` env wins; no `--fusion` flag):

- `rrf` (default): scores `Σ 1/(60 + rank)` over every arm × sub-query occurrence, emitting a 3-decimal `fusionScore` on every row.
- `occurrence`: restores legacy count-then-position ordering byte-for-byte.
- Near-dup clustering (3-word title shingles, Jaccard ≥ 0.8, ≥ 4 shingles) runs in both modes: absorbed URLs travel on `clusterUrls`, and `www`/apex hosts collapse to one identity.
