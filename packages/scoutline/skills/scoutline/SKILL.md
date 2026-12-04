---
name: scoutline
description: |
  Z.AI, MiniMax, Tavily, Exa, Brave, Firecrawl, Parallel AI, Perplexity, Jina AI, You.com,
  Linkup, Spider.cloud, Bocha AI, SearchApi, Kagi, and DeepSeek CLI for: web search (multi-provider,
  domain/recency/topic filters), reading pages to markdown, evidentiary HTTP fetch with
  MD5/SHA-256 digests, Wayback archive lookups and snapshot-vs-live diffing, keyless page
  monitoring, image/video vision analysis, multi-page site crawls, URL-set mapping, deep
  research with citations, GitHub repo exploration, and raw MCP tool calls. Select per
  command with --provider <zai|minimax|tavily|exa|brave|firecrawl|parallel|perplexity|
  jina|you|linkup|spider|bocha|searchapi|kagi|deepseek>; always-on provider fallback reroutes to
  the next configured supplier when one is unavailable.
---

# Scoutline

Access Z.AI, MiniMax, Tavily, Exa, Brave, Firecrawl, Parallel AI, Perplexity, Jina AI, You.com,
Linkup, Spider.cloud, Bocha AI, SearchApi, Kagi, and DeepSeek capabilities via `scoutline`. The
CLI is self-documenting — use `--help` at any level.

## Setup

```bash
# Z.AI (default Provider)
export Z_AI_API_KEY="your-api-key"

# OR MiniMax Token Plan
export MINIMAX_API_KEY="your-minimax-key"

# OR Tavily (Search, Reader, Crawl, Map, Research)
export TAVILY_API_KEY="your-tavily-key"

# OR Exa (Search, Reader, Research)
export EXA_API_KEY="your-exa-key"

# OR Brave (Search: web, news, video)
export BRAVE_SEARCH_API_KEY="your-brave-key"

# OR Firecrawl (Search, Reader, Crawl, Map)
export FIRECRAWL_API_KEY="your-firecrawl-key"

# OR Parallel AI (Search, Research, Reader)
export PARALLEL_API_KEY="your-parallel-key"

# OR Perplexity (Search, Research)
export PERPLEXITY_API_KEY="your-perplexity-key"

# OR Jina AI (Search, Reader, Research)
export JINA_API_KEY="your-jina-key"

# OR You.com (Search, Reader, Research)
export YDC_API_KEY="your-you-key"

# OR Linkup (Search, Reader, Research)
export LINKUP_API_KEY="your-linkup-key"

# OR Spider.cloud (Search, Reader, Crawl, Map)
export SPIDER_API_KEY="your-spider-key"

# OR Bocha AI (Search)
export BOCHA_API_KEY="your-bocha-key"

# OR SearchApi (Search, Quota)
export SEARCHAPI_API_KEY="your-searchapi-key"

# OR Kagi (Search)
export KAGI_API_KEY="your-kagi-key"

# OR DeepSeek (Search, Reader)
export DEEPSEEK_API_KEY="your-deepseek-key"
```

Get a Z.AI key at: https://z.ai/manage-apikey/apikey-list
Get a Tavily key at: https://app.tavily.com/home/api-keys
Get an Exa key at: https://dashboard.exa.ai
Get a MiniMax key at: https://platform.minimaxi.com/user-center/basic-information/interface-key
Get a Brave key at: https://api.search.brave.com/app/subscriptions
Get a Firecrawl key at: https://www.firecrawl.dev/signin
Get a Parallel AI key at: https://parallel.ai
Get a Perplexity key at: https://www.perplexity.ai/settings/api
Get a Jina AI key at: https://jina.ai
Get a You.com key at: https://you.com/api
Get a Linkup key at: https://app.linkup.so
Get a Spider.cloud key at: https://spider.cloud
Get a Bocha AI key at: https://open.bochaai.com
Get a SearchApi key at: https://www.searchapi.io
Get a Kagi key at: https://kagi.com/settings/api
Get a DeepSeek key at: https://platform.deepseek.com/api_keys

When no search provider is configured and neither `--provider` nor
`SCOUTLINE_PROVIDER` is set, `search` and plain or requirements-mode
`investigate` report a setup hint before dispatch. Run `scoutline init` or set
a provider API key. Under the same conditions, `doctor` shows the hint and
retains its provider matrix, with or without `--no-tools`.

### Interactive onboarding (`scoutline init`)

Run `scoutline init` once to record API keys in
`~/.scoutline/config.json` (mode 0600) through an interactive wizard.
The wizard validates each key with a single inline probe, supports
re-config (edit/add/remove provider, change fallback, edit the
routing table), and repairs a
corrupt config (backup + rewrite). Non-interactive terminals are
refused — set environment variables instead.

### Settings via `scoutline config` (scriptable, no TTY)

```bash
scoutline config get                        # full config, credentials always masked
scoutline config set routing.search tavily,brave   # strict: typos FAIL, not drop
scoutline config set routing.reader parallel,linkup,jina   # first configured reader supplier wins
scoutline config unset routing.search
scoutline config set fallbackEnabled false
```

The `routing` key sets a standing per-capability provider preference:
with no `--provider` / `SCOUTLINE_PROVIDER` pin, the first
configured-and-capable provider in the list wins (over quota ranking).
Credential paths (`providers.<id>.apiKey`) refuse `set` — use `init`
or env vars; API keys never belong in command arguments.

## Provider Selection

Shared commands (`search`, `vision analyze`, `quota`, `doctor`),
**`repo`**, **`read`**, **`crawl`**, **`map`**, and **`research`**
accept the global `--provider <zai|minimax|tavily|exa|brave|firecrawl|parallel|perplexity|jina|you|linkup|spider|bocha|searchapi|kagi|deepseek>` flag. Precedence
is the flag, then the `SCOUTLINE_PROVIDER` environment variable. With
neither pin, capability commands choose the first configured, capable
provider in `routing.<capability>`, then fall back to quota-ranked
configured providers that support the capability. If none is eligible,
selection returns the compatibility default `zai`. Preflight checks
capability before credentials: capabilities Z.AI does not advertise
(crawl, map, research) produce `UNSUPPORTED_CAPABILITY`; advertised
capabilities without Z.AI credentials produce `CONFIGURATION_ERROR`.
Unknown or empty pins fail fast with `VALIDATION_ERROR`.

`doctor` reports health separately from stored verification: it promotes only
a matching probed key still in config, and `--isolated` skips promotion.
`doctor` lists every provider; unpinned `quota` reports all configured
providers. These observational commands do not use routing or quota
ranking to choose a supplier.

`tools`, `tool`, `call`, and `code` accept the flag but ignore it; they
remain Z.AI-only.

Capability coverage at launch (generated from the production registry
in registry order `[zai, minimax, tavily, exa, brave, firecrawl, parallel, perplexity, jina, you, linkup, spider, bocha, searchapi, kagi, deepseek]`):

- `search` — Z.AI, MiniMax, Tavily, Exa, Brave, Firecrawl, Parallel AI,
  Perplexity, Jina AI, You.com, Linkup, Spider.cloud, Bocha AI, SearchApi,
  Kagi, and DeepSeek. The only search control honored by every Provider
  is `--topic <general|news|finance>` (Firecrawl rejects the `finance`
  value, so option-level fallback retries it on the next candidate).
  Brave is the only Provider that accepts `--type video`; every other
  Provider rejects `controls.type` as `UnsupportedOptionError` so
  option-level fallback continues to Brave.
- `vision.interpret-image` — Z.AI, MiniMax. Specialized Vision ops
  (`ui-artifact`, `extract-text`, `diagnose-error`, `diagram`, `chart`)
  follow the same registry and are mediated by MiniMax's compiled
  conformance registry.
- `vision.extract-text` on Z.AI routes to the GLM-OCR specialist
  (`layout_parsing`, PAYG balance-gated): verbatim markdown extraction,
  PDF input accepted (≤50 MB; images ≤10 MB), content-hash cached for
  24 h (disable for a run with `SCOUTLINE_CACHE=0`). On exhaustion (error 1113) it prints one
  stderr notice and falls back to the plan-covered vision model ONLY for
  sources that arm can accept (URLs, local images ≤5 MiB); PDFs and images
  >5 MiB fail terminal with a 422 naming both engines. `--language` and a custom `[prompt]`
  are warn-and-strip on the OCR arm (stderr notice) and honored
  verbatim on the fallback arm and on MiniMax.
- `quota` — Z.AI, MiniMax, Tavily, Firecrawl (credits), Brave
  (rate-limit window), Jina AI (rate-limit telemetry), Linkup and
  Spider.cloud (credit balance, limit unknown), and SearchApi (credits).
  Exa, Parallel AI, Perplexity, You.com, Bocha AI, Kagi, and DeepSeek do not
  advertise quota.
- `diagnostics` — every built-in Provider (Z.AI, MiniMax, Tavily, Exa,
  Brave, Firecrawl, Parallel AI, Perplexity, Jina AI, You.com, Linkup,
  Spider.cloud, Bocha AI, SearchApi, Kagi, and DeepSeek).
- `read` — Z.AI, Tavily, Exa, Firecrawl, Parallel AI, Jina AI, You.com,
  Linkup, Spider.cloud, and DeepSeek (MiniMax, Brave, Perplexity, Bocha AI,
  SearchApi, and Kagi do not
  advertise it; Tavily/Exa/Firecrawl/Parallel reject Z.AI-only reader
  options: `--with-links`, `--no-gfm`, `--keep-img-data-url`,
  `--with-images-summary`; Jina maps them natively; You.com mirrors the
  Exa rejection list and also rejects `--format text`; Linkup renders
  JavaScript by default and also rejects `--format text` and
  `--no-images`; Spider.cloud rejects the Z.AI-only options).
- `repo` — Z.AI only (repository-exploration is Z.AI-supplied).
- `crawl` — Tavily (sync), Firecrawl (async, resumable after Ctrl-C),
  Spider.cloud (sync).
- `map` — Tavily, Firecrawl, Spider.cloud.
- `research` — Tavily, Exa, Parallel AI, Perplexity, Jina AI, You.com, Linkup.
  Credit-intensive (4-250 credits). `--output-length`, `--citation-format`,
  and `--domain` are honored by Tavily; Exa warn-and-strips them (Agent
  create has no native fields).

Z.AI is the only Provider that supplies `repo search/read/tree` and the
Raw tools (`tools`, `tool`, `call`). Reader is supplied by Z.AI, Tavily,
Exa, Firecrawl, Parallel AI, Jina AI, You.com, Linkup, Spider.cloud,
and DeepSeek; Crawl and Map by Tavily, Firecrawl, and Spider.cloud;
Research by
Tavily, Exa, Parallel AI, Perplexity, Jina AI, You.com, and Linkup;
Vision by Z.AI and MiniMax only. **Provider
fallback is always-on by default**
(0.11.0+): selecting a non-supplier emits a stderr notice and silently
reroutes to the next eligible configured Provider in registry order
`[zai, minimax, tavily, exa, brave, firecrawl, parallel, perplexity, jina, you, linkup, spider, bocha, searchapi, kagi, deepseek]`. Pass
`--no-fallback` (or set `SCOUTLINE_NO_FALLBACK=1`) to restore the
previous strict `UNSUPPORTED_CAPABILITY` behavior — the preflight
still runs capability metadata → configuration → adapter handle in
order on the effective Provider only.

### Search fan-out (multi-provider search, ADR-0012)

`search` alone can run one query across several providers in parallel
and merge the results (dedupe by canonical URL identity with
near-duplicate title clustering, fusion ranking — `rrf` by default,
`config set fusion occurrence` restores the legacy ordering — and
additive `mergedFrom` provenance per result; arms are pinned —
no per-arm fallback, and an arm that rejects a control drops with a
stderr notice instead of failing the invocation). Activation tiers:

1. `--provider tavily,exa` (comma list) or `--provider all` — fan-out
   now, on the listed providers (`all` = every configured search
   provider, registry order).
2. A single `--provider <id>` or `SCOUTLINE_PROVIDER` — single
   provider; fan-out is ignored.
3. `scoutline config set fanout true` (no pin) — standing
   fan-out on `routing.search` when set, else all configured search
   providers. Default off; `config set fanout false` disables.
4. Otherwise the standard single-provider selection.

**Cost is explicit: every fanned-out search bills ALL arms — N arms = N
billable calls.** Use it when recall across providers matters more than
spend; use a single `--provider` pin when it does not.

### Fusion ranking (merged search)

Merged lists (fan-out and `--merge`) rank by `fusion` (config key;
`SCOUTLINE_FUSION` env wins; no `--fusion` flag): `rrf` (default) scores
Σ 1/(60 + rank) over every arm × sub-query occurrence and emits a fixed
3-decimal `fusionScore` on every row; `occurrence` restores the legacy
ordering byte-for-byte. Near-dup clustering (3-word title shingles,
Jaccard ≥ 0.8, ≥ 4 shingles) runs in both modes — absorbed urls travel
verbatim on the representative's `clusterUrls`; `www`/apex hosts
collapse to one identity.

### Local context (`--context` / `--context-stdin`)

`research` and `search` accept a local notes file (markdown headings +
question lines, max 256 KiB) to steer the run. Sources: `--context
<path>` or `--context-stdin` (pipe; the flags are mutually exclusive).

- `research ... --context notes.md` defaults to `--context-mode
  organize`: the returned report is re-presented following the file's
  headings, purely locally — the wire request and the cache key are
  unchanged. `bias`/`both` append a `(focus: ...)` term segment to the
  query; that segment is derived from the file and is what leaves your
  machine, and it changes the cache key (each mode is a separate paid
  job). The resume command carries the context flags; `--context-stdin`
  runs must re-pipe the same content unchanged.
- `search ... --context notes.md` derives up to 8 sub-queries from the
  file's headings and questions, keeps the original query first, and
  merges + dedupes the results. The derived sub-query strings become the
  search queries (the file itself never leaves the machine); under
  fan-out, N sub-queries × M arms = N×M billable searches. Mutually
  exclusive with `--merge`.
- Privacy: only the research focus segment and the search sub-query
  strings ever transmit. Outputs record counts, the source path, and a
  SHA-256 — never file content.

### Saved artifacts (`--save` + `history`) + research journal

Provider-backed commands accept `--save [<path>]` to keep a durable clean
report — content plus a request id, no provider/argv metadata inside — with
stdout unchanged. Masters live under `SCOUTLINE_ARTIFACTS_DIR` (default
`~/.scoutline/artifacts/`) beside an `index.json` metadata log; report
metadata (provider routing, redacted flags, versions) joins by request id.
`--save-format markdown` renders human-readable; overwriting an existing
export target requires `--save-force` (`FILE_ERROR` otherwise). The switch rejects `false` and attached `=0`, `=no`, or `=off`
(case-insensitive); detached `0`, `no`, and `off` remain positional. Reports are
redacted through the same seam as stdout and never touched by cache
operations. `history list|show|stats` is the credential-free, fail-open
inventory over that log.

Every `search` / `read` / `research` / `science` call — batch ops included — also
records a thin journal entry (skeleton: query, provider, url+title
identity, content hash) into the same store, permanently and locally
(0600, never uploaded, secrets redacted). A warm cache hit records a tiny
repeat marker when it has a compatible full entry under the same cache key.
Warm web and science searches append a repeat marker only for a matching
full entry under the same cache key. Fan-out checks the latest such entry for
matching capability, recorded query, fan-out mode, supplier set, and ordered
merged results. A pinned search checks the recorded query and ordered results
of the latest single-provider entry for the same capability and effective
supplier. Without a match, the search records a full entry.
**Prefer `history recall` over re-running a
similar search**: it scores past queries and skeletons offline — no
provider call, no network — and `--as-of <date>` answers "what did the
journal know then". Bodies are never recorded; use `--save` when you need
the full result kept. Escape hatches: `--no-journal` on a single call,
`journal: false` in config (`config set journal false`) to stop entirely.

```bash
scoutline search "x" --save report.md --save-format markdown
scoutline history list --since 7 --command search         # --since N = day count
scoutline history show 20260829T142233Z-7f3a
scoutline history recall "rust async runtimes"            # offline re-find
scoutline history recall "rust" --capability search --as-of 2026-08-01
scoutline history note --capability search "decision: tavily for finance queries"
scoutline history export --since 2026-09-01                # cited markdown dossier (--since = ISO date)
scoutline history clear                                     # journal entries only
scoutline search "x" --no-journal                           # skip this one call
```

## Capability Matrix

| Capability | Z.AI | MiniMax | Tavily | Exa | Brave | Firecrawl | Parallel | Perplexity | Jina AI | You.com | Linkup | Spider.cloud | Bocha AI | SearchApi | Kagi | DeepSeek | arXiv | OpenAlex | Crossref | PubMed | Europe PMC | Command |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Search | Yes | Yes (no domain/recency/content-size/location) | Yes (no location) | Yes (no location) | Yes (web/news/video; `--content-size high` → LLM Context) | Yes (no location; `--content-size high` = markdown, +1 credit/result) | Yes (domain, recency, location, content-size via `advanced_settings`; topic via keyword) | Yes (domain, recency, content-size; topic via keyword) | Yes (domain, location; rejects recency/content-size; topic via keyword) | Yes | Yes | Yes | Yes (no location/type; domain via `site:` prefix) | Yes (no content-size/type; domain via `site:` prefix) | Yes (no location/recency/content-size/type; domain via `site:` prefix; `--topic news` → `/api/v0/enrich/news`) | Yes | No | No | No | No | No | `scoutline search` |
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

Vision results never use the shared response cache — except the Z.AI `vision.extract-text` glm-ocr arm, which keeps its own 24 h content-hash cache. Z.AI vision image limits are JPG/JPEG/PNG ≤5 MiB.
Search result count is applied locally after normalization; for every
Provider except Bocha and DeepSeek it is never sent to the active Provider.
Both forward count (default 10) and partition cache entries by the resolved
wire count; DeepSeek caps it at 50.

DeepSeek search uses `site:` and `after:` query operators, a 128-Unicode-character
final-query limit, and a wire count capped at 50. It rejects location, content-size,
and video controls. Reader returns Markdown and honors `--timeout` in positive whole seconds; text format,
image stripping, summaries, and formatting toggles are unsupported. Fetch reports
no redirect destination, so `finalUrl` preserves the requested URL.

## Science

Keyless scholarly literature search and retrieval across five
suppliers: arXiv, OpenAlex, Crossref, PubMed, and Europe PMC. No API
key is required for any of them — `scoutline science` dispatches
credential-free. Optional `OPENALEX_API_KEY` and `NCBI_API_KEY`
environment variables unlock higher rate limits but are never required.

```bash
scoutline science search "graph transformers" --year 2020:2024
scoutline science search "attention" --author Vaswani --provider crossref
scoutline science get 10.1038/nature12373
```

- `science search <query>` — merged, deduplicated works across the
  suppliers (default fan-out; `--provider <id>` pins one).
  Controls: `--author <name>`, `--year <y|y:y>` (e.g. `2020` or
  `2018:2022`), `--venue <name>`, `--type <article|preprint|
  conference-paper|chapter|dataset|review|other>`. Each control is
  consumed only on suppliers whose wire supports it and rejected with
  `UNSUPPORTED_OPTION` elsewhere (never silently dropped).
- `science get <identifier>` — fetch one work by bare DOI
  (`10.1038/nature12373`), numeric PMID (`31672840`), or arXiv id
  (`2401.12345`); the identifier grammar routes to the suppliers that
  can serve it.

Responses cache locally for 24h per supplier and request (`--no-cache`
bypasses for one invocation); transient failures (timeouts, network
errors, 5xx) retry once with backoff — supplier 429s surface as terminal
quota errors. Warm fan-out repeats use the journal rules above.

`science search` fan-out save entries, including those for full artifacts created by
`--max-chars` compaction, record `provider.mode: "fanout"` and list the
contributing suppliers in `provider.arms`. One surviving supplier still counts
as fan-out.

## Batch (manifest runner)

Run many operations in one process — one summary envelope on stdout,
`results[]` in manifest order:

```bash
scoutline batch manifest.json            # schema v1; allowlist: search, read,
                                          # research, repo, vision, crawl, map
scoutline batch manifest.json --dry-run  # assignment preview; no transport,
                                          # cache reads/writes, or output files
cat manifest.json | scoutline batch -    # manifest on stdin (ops never read stdin)
scoutline vision batch './shots/*.png' --prompt 'describe {filename}' --out out/
```

Provider **distribution is the default**: unpinned ops are assigned
round-robin across configured, capable providers per capability group in
registry order. Pin per op (`provider` field) or globally (`--provider`) to
opt out of distribution. `routing.<capability>` is ignored inside batch (all
eligible providers participate; pin to opt out) and search fan-out is
suppressed — every op is assigned exactly one provider and never fans out.
Fallback is on by default and a pin does not disable it: each op runs the
normal fallback chain with its assignment first, so an assigned provider that
is not configured may be skipped; an error eligible for fallback may also move
the op to the next eligible configured provider. Validation and unexpected
errors do not trigger fallback (the `crawl`/`map`/`research` double-charge
risk applies per op). Pass `--no-fallback`, set `SCOUTLINE_NO_FALLBACK=1`, or
set `config.fallbackEnabled: false` to use only the assigned provider. In every
record `resolvedProvider` is the initial assignment and does not change when
another provider serves the op; the
served provider is named by the `completed via <provider> (fallback)` notice
in that record's `stderr`. Ops run in data mode with
per-op notice/error capture; `--concurrency` 1-8 (default 4; `vision batch`
default 1); `--fail-fast` stops scheduling after the first failure; optional
per-op `output` writes captured stdout (temp + rename); `vision batch` adds
per-input files plus `out/summary.json` (`--out` required for more than one
input).
Every real-run output parent, including the vision summary, must be an owned
Linux ext4 or safely masked VFAT directory with group/other write mode bits
clear and accessible procfs. Ext4 uses a private staging child to retain
inherited ACLs; VFAT requires a file mask blocking group/other writes.
A new vision `--out` directory is created without group/other write bits.
Possible ASCII case collisions use the verified policy: ext4 with trusted e2fsprogs `lsattr`
1.47.2, or supported VFAT mount modes. Unknown policies and non-ASCII groups
fail before provider work. Vision's summary is checked as an output destination.
Same-user and access outside checked mode bits must
be cooperative; output paths and ancestors must remain stable. Real runs
refuse multiple destinations in one VFAT directory because 8.3 aliases cannot
be verified. Even one VFAT output can replace a pre-existing entry reached
through an 8.3 alias; that alias is not detected. Live preflight may create
and remove an empty private directory. Dry runs skip policy probes and
per-operation/summary file writes, but vision `--out` still creates a
missing directory.
Real runs reject VFAT trailing-dot aliases using the mount's case mode.

## Investigation (`investigate`, ADR-0013)

A local, transparent, cache-resumable pipeline: plans sub-queries, fans
out search, merges by Fusion, reads the top sources, and extracts
deterministic passages into an EvidencePack. No provider-side job runs —
distinct from Research, an opaque billed provider job. Agent-synthesis is
the default: the pack is data, not prose (text output modes fall back to
JSON), and the calling agent writes the brief. `--synthesize` is the
additive-only escape hatch: an optional `brief` attaches to the pack
through Z.AI chat (Z.AI-only; it ignores `--provider`), never replaces
it — absent by default.

```bash
scoutline investigate "rust async runtime benchmarks"
scoutline investigate "rust async | rust tokio"    # explicit pipes split sub-queries
scoutline investigate "topic" --provider tavily,exa --sources 8
scoutline investigate "topic" --synthesize         # attach a Z.AI brief (additive)
```

Sub-query planning precedence: explicit pipes (the `--merge` grammar,
escape a literal pipe with `\|`) > `--context <path>` (local notes file,
never leaves the machine) > deterministic templates of the question
(original, key terms, overview/evidence/criticism; deduped, capped 5).
Cost is pinned before any billable work: N sub-queries × M arms
billable searches + up to K sources (reader retries and fallback
attempts may bill more than one read; default `--sources` 5). `--provider`
governs search arms only; per-source reads walk configured
`reader`-capable suppliers in registry order and fall back across them
on failure by default. `--no-fallback`, `SCOUTLINE_NO_FALLBACK=1`, or
`config.fallbackEnabled: false` keeps only the initial Reader
(preserving same-provider retries) in both plain and `--verify` modes.

Sources surfaced but unread land in `coverage.unread` with a reason code
(`no-reader-supplier`, `reader-failed:<code>`) — never silently dropped.
On a fan-out, `coverage.arms` records each planned arm in plan order:
`ok` with the rows it returned before fusion, or `dropped` with a closed
reason code. A dropped arm is a partial success (exit 0) only while
another arm succeeded; if every arm fails, the run fails. stdout and
the saved pack disclose the drop, `coverage.armsUsed` stays the planned
count, so check `arms` to learn whether the search grid was degraded.
`--max-chars` is the output budget: passages trim first, late sources
drop; the full untrimmed pack is saved and recoverable via
`scoutline history show <ref>` (the `compaction {budget, ref}` stamp
names it). `--depth`, `--arms`, and `--budget-tokens` are rejected
with `VALIDATION_ERROR` by design (no depth axis; the arm set IS the
provider pin; `--max-chars` is the budget).

### Claim verification (`investigate --verify`, ADR-0013 follow-up)

`--verify` turns the positional into a STATEMENT: sentence-claims
(the extract grammar's terminators; `|` is literal text) capped at 8
— a 9th sentence fails loud with VALIDATION_ERROR naming the cap,
never silent truncation. Each claim is searched verbatim (no
per-claim controls; `--context` + `--verify` is a mode-conflict
VALIDATION_ERROR — verify owns planning), then deterministically
matched to the extracted passages. The pack gains an additive
`verify` block: per claim, a verdict, evidence pointers
`{sourceIndex, passageIndex}`, and a negation-cue count.

```bash
scoutline investigate "X is fast. Y lags." --verify
scoutline investigate "claim one. claim two." --verify --max-chars 4000
```

Verdicts: `corroborated` (matching passages, zero cues) /
`contradicted` (a term-matching passage carries a negation cue from
a fixed, versioned cue list) / `unresolved` (no matching passages).
**Hint-grade disclosure**: `contradicted` is a cue heuristic, NOT
semantic contradiction — semantic judgment stays with you; the
per-claim `negationCues` count exists for exactly that re-judgment.
`--max-chars` never cuts claim text or verdicts (evidence pointers
drop last, whole); cost notices state "N claims × M arms".

### Workflow mode (`investigate --workflow`, EXPERIMENTAL)

`investigate --workflow <file|->` runs ONE reviewed v3 consumer
workflow from a bounded JSON document. Envelope is exactly
`{ "schemaVersion": 1, "kind": "...", "request": {...} }`; kind one of
`comparison`, `monitor`, `extraction`, `audit`, `resolution`. Unknown
keys/kinds reject before any runtime construction; mutually exclusive
with the positional question, requirements/caller modes and plain-mode
controls. Output is one kind-tagged envelope. Verify `resultSha256`
over the UTF-8 bytes of `JSON.stringify` of the delivered redacted
object with its own `resultSha256` field removed. A comparison's
`engine` object has its own digest computed the same way. Exit 0 complete / 1 honest
partial / 2 monitor late commit / 130 interrupted. `monitor` requires
an explicit caller-owned `stateRoot`; `extraction` accepts only the
`Version:`/`License:` release-manifest grammar and never a
caller-supplied judge; `audit` reads pinned objects from an EXISTING
local repository via bounded local Git reads only and reports an
incomplete snapshot if the read deadline is reached. Completed
workflows with provider acquisition can trigger the ordinary due quota
refresh outside the attempt ledger. The default resolution runtime can return partial evidence without selecting a
value because it has no registered extractor.

```bash
scoutline investigate --workflow workflow.json
cat workflow.json | scoutline investigate --workflow -
```

### Requirements mode (`investigate --requirements`, EXPERIMENTAL)

`investigate --requirements <path|->` or `--requirements-json '<json>'`
runs the requirements-driven engine instead of the EvidencePack
pipeline: the document declares the authoritative question, scope
tokens, and named fields (enum classifications or source-bound string
values); unknown declarations reject BEFORE any acquisition. The result
is a distinct envelope (`kind: "requirements-investigation"`):
accepted-only `data`, per-field outcome rows, evidence with
original/display digests, physical HTTP accounting, `resultSha256`.
Exit 0 complete / 1 partial. Mutually exclusive with the positional
question and `--verify/--synthesize/--context/--sources/--max-chars`.
Semantic judging defaults to OpenRouter Jev 1.14; direct TypeSafe is
optional. The selected route needs its own key and explicit consent; a key
alone is inert. Without consent deterministic evaluation remains, with semantic
fields potentially unresolved. No route/model fallback occurs. See the
[configuration guide](https://github.com/vikasagarwal101/scoutline/blob/main/docs/configuration.md#investigation-judge).
Fake-HTTP fixtures do not establish live account access or semantic accuracy.
Executable bounded-transport
suppliers only (tavily, exa, firecrawl, linkup, spider — search AND
reader over an injected transport); provider precedence preserved
(--provider > SCOUTLINE_PROVIDER > configured routing > quota-ranked
pick > the existing zai default — snapshot-sensitive exactly as
everywhere else: undefined snapshot keeps Z.AI, a real snapshot with
only Tavily configured legitimately ranks Tavily; a supplier outside
the subset fails closed, never a silent reroute). One finite physical
ceiling is shared by acquisition, judge and an observing producer
(`SCOUTLINE_REQUIREMENTS_MAX_PHYSICAL` may lower it to 1..48, never
raise); an opaque injected producer reports an unknown count. That
ceiling and count cover the investigation only: once the investigation
returns a complete or partial result, the ordinary due quota refresh
can follow outside the attempt ledger, contacting each configured
quota-capable provider whose snapshot is stale or missing, including
an unused one. That return is the boundary: a subsequent `--save`
failure can still leave the refresh eligible.
`--isolated` suppresses that refresh
([process isolation](https://github.com/vikasagarwal101/scoutline/blob/main/docs/configuration.md#process-isolation---isolated)),
as does a run rejected in preflight or ended by an error or interrupt
inside the investigation.

### Caller-assisted Investigation (`investigate --caller-request`, EXPERIMENTAL)

Pre-dispatch cancellation reports an observed ownership-release failure; it does
not establish ownership state after exit. An interrupted start can retain its
reference in error help, and the record remains until intentionally deleted.

`investigate --caller-request <file|->` or `--caller-request-json '<json>'`
executes one of five closed operations (`schemaVersion: 1`):
`start` and `continue` are explicit bounded rounds over the retained
requirements engine; `inspect`, `readEvidence` and `delete` are offline
and credential-free. Requirements, proposal and supplied
representation payloads are validated before HTTP; public/synthetic
scope must be explicit. The caller gets a versioned handoff with
revision/round identity, accepted values, every outcome row, evidence
with original/display digests and cursors for the seven collection
pages. `start/continue` use the same executable suppliers, provider
precedence, judge consent pair, and shared physical ceiling as
requirements mode. A created investigation keeps complete retained
results locally; caller-supplied representations have unverified provenance; `continue` validates `expectedRevision`; proposals
bind only to current accessible redacted evidence and map to the
original retained quote. Duplicate content requires an exact `evidenceId` to
select its retained event; evidence cursors pin that event. Public responses
use schemaVersion 2; request/cursor versions remain 1. Complete selected
redacted definitions and original per-field proof tokens are paged in
`changes`, with exact retained usage/stop/ledger detail in `assessments`.
New `start` requirement IDs must match `[A-Za-z0-9_-]{1,64}`; continuation
and replacement IDs retain the 128 UTF-8 byte cap. Legacy reads stay available
and a compatible full replacement enables continuation. Mutations refuse
redaction profiles that cannot safely deliver mandatory identities and the
complete recovery diagnostic before record mutation or paid work. If a
result-dependent view fails after commitment, the error says
`Caller round committed; do not repeat the mutation.` Parse the JSON `help`
selector for the exact reference/revision, add request `schemaVersion: 1`,
and inspect that retained record (e.g. `collection: "outcomes"`). Never retry
`start` to recover a committed view or disable credential redaction; some
pages may remain unavailable under a restrictive profile.
Output paging is bounded with
`maxChars` (1024..65536; mutating headers require at least 8192);
whole metadata/body redaction runs before paging, and changed
secret bases invalidate old cursors rather than mixing pages. Offline
`inspect`, `readEvidence` and `delete` read local settings for redaction
without judge activation or HTTP. Unreadable, corrupt or unsafe secret bases
refuse before deletion; correct the basis before retrying. Display redaction
does not encrypt or scrub original private retained source bytes. Caller accounting
retains complete validated stages; partial prefixes from unknown stages are
omitted, so `knownSubtotal` is not a complete HTTP total.
`--provider`/`--no-cache` carry over.

```bash
scoutline investigate --requirements reqs.json
cat reqs.json | scoutline investigate --requirements -
```

## Commands

| Command | Purpose | Help |
|---------|---------|------|
| vision | Analyze images, screenshots, videos (incl. `batch`) | `--help` for 9 subcommands |
| batch | Manifest of operations run across providers (distribution by default) | `--help` for manifest + flags |
| search | Real-time web search | `--help` for filtering options (incl. `--topic`) and local context |
| science | Keyless scholarly search/get across five suppliers | `--help` for search/get and controls |
| read | Fetch web pages as markdown (nine providers) | `--help` for format options |
| fetch | Direct evidentiary HTTP retrieval (credential-free) | `--help` for `--out`/`--md5`/`--sha256`/`--pdf`/`--raw`/`--ua`/`-X`/`--method`/`-H`/`--header`/`--data` |
| archive | Wayback CDX indexing, verbatim snapshot replay, snapshot-vs-live diff (credential-free) | `--help` for `cdx`/`get` (`--at`, `--raw`) and `diff` (`--since`) |
| watch | Keyless page monitoring (credential-free, stateful; rejected under `--isolated`) | `--help` for `add`/`list`/`remove`/`run`/`feed`; `run --timeout <ms>` sets the per-tick fetch timeout; `run` exits 0/1/2 |
| crawl | Multi-page website traversal (Tavily, Firecrawl, or Spider.cloud) | `--help` for depth/breadth/filters |
| map | URL-set discovery without fetching pages (Tavily, Firecrawl, or Spider.cloud) | `--help` for depth/breadth/filters |
| research | Deep research with citations (seven providers; 4-250 credits) | `--timeout` takes positive whole seconds up to 2147483; `--help` for model/citation and local context |
| investigate | Local investigation pipeline returning an EvidencePack (ADR-0013); `--verify` adds claim verdicts (cue-heuristic, hint-grade) | `--help` for planner tiers, controls, and cost |
| repo | GitHub code search and reading (Z.AI) | `--help` for tree/search/read/brief |
| quota | Provider-normalized plan usage dashboard | `--help` for `--all-providers` |
| tools | List available MCP tools (Z.AI) | `--help` for `--filter`/`--full`/`--typescript` |
| tool | Show tool schema | `--help` for `tool <name>` |
| call | Raw MCP tool invocation | `--help` for `--json`/`--file`/`--stdin`/`--dry-run` |
| doctor | Provider-aware diagnostics (schema v2) | `--help` for `--no-tools` |
| cache | Inspect or clear the local cache | `--help` for stats/clear |
| usage | Local call-usage report (90-day `usage.json` ledger) | `--help` for `--days`/`--provider` |
| history | Saved `--save` artifacts + research journal: list/show/stats/recall/export/note; clear MUTATES | `--help` for `--kind`/`--repeats`/`--as-of`/`--all` |
| code | TypeScript tool chaining (Z.AI) | |
| init | Interactive onboarding wizard (writes ~/.scoutline/config.json) | `--help` for the four lifecycle states |

## Quick Start

```bash
# Z.AI (default)
scoutline vision analyze ./screenshot.png "What errors do you see?"
scoutline search "React 19 new features" --count 5
scoutline read https://docs.example.com/api
scoutline read https://docs.example.com/api --with-images-summary --no-gfm
scoutline fetch https://api.github.com/repos/nodejs/node --sha256
scoutline fetch https://example.com/report.pdf --pdf text --out report.txt
scoutline fetch https://example.com/page --raw -A "my-agent/1.0"
scoutline fetch https://example.com/api --method POST --header "Content-Type: application/json" --data @payload.json
scoutline archive cdx https://example.com/ --from 20230101 --to 20231231
scoutline archive get https://example.com/ --at 20230601000000 --raw
scoutline archive diff https://example.com/ --since 30d
scoutline watch add https://example.com/changelog --name example-changelog
scoutline watch run --all        # exit 0/1/2: no-change / change / fetch error
scoutline watch run example-changelog --timeout 60000   # per-tick fetch timeout
scoutline watch feed example-changelog --format rss
scoutline repo search facebook/react "server components"
scoutline repo search openai/codex "config" --language en
scoutline repo tree openai/codex --path codex-rs --depth 2
scoutline quota
scoutline doctor

# MiniMax Token Plan
scoutline --provider minimax search "AI policy news"
scoutline --provider minimax vision analyze ./diagram.png "Explain this"
scoutline --provider minimax quota
scoutline doctor --provider minimax

# Tavily (Search, Reader, Crawl, Map, Research)
scoutline --provider tavily search "AI funding rounds" --topic news
scoutline --provider tavily read https://example.com/
scoutline --provider tavily crawl https://docs.example.com --depth 2
scoutline --provider tavily map https://docs.example.com
scoutline --provider tavily research "Rust async runtime comparison"
scoutline doctor --provider tavily

# Exa (Search, Reader, Research)
scoutline --provider exa search "latest AI research" --topic news
scoutline --provider exa read https://example.com/
scoutline --provider exa research "Compare Rust async runtimes"
scoutline doctor --provider exa

# Brave (Search: web, news, video)
scoutline --provider brave search "AI policy news" --topic news
scoutline --provider brave search "rust async" --type video
scoutline --provider brave search "large context topic" --content-size high
scoutline --provider brave quota
scoutline doctor --provider brave

# Firecrawl (Search, Reader, Crawl, Map)
scoutline --provider firecrawl search "AI funding rounds" --content-size high
scoutline --provider firecrawl read https://example.com/
scoutline --provider firecrawl crawl https://docs.example.com --depth 2
scoutline --provider firecrawl map https://docs.example.com
scoutline --provider firecrawl quota   # remaining credits

# Parallel AI (Search, Reader, Research)
scoutline --provider parallel search "AI funding rounds" --topic news
scoutline --provider parallel read https://example.com/
scoutline --provider parallel research "Compare Rust async runtimes"
scoutline doctor --provider parallel

# Perplexity (Search, Research)
scoutline --provider perplexity search "latest AI research" --topic news
scoutline --provider perplexity research "Compare Rust async runtimes"
scoutline doctor --provider perplexity

# Jina AI (Search, Reader, Research)
scoutline --provider jina search "AI policy news" --topic news
scoutline --provider jina read https://example.com/
scoutline --provider jina research "State of carbon capture 2025"
scoutline --provider jina quota   # rate-limit telemetry, not spend

# You.com (Search, Reader, Research)
scoutline --provider you search "AI policy news" --topic news
scoutline --provider you read https://example.com/
scoutline --provider you research "State of carbon capture 2025"
scoutline doctor --provider you

# Linkup (Search, Reader, Research)
scoutline --provider linkup search "AI funding rounds" --topic news
scoutline --provider linkup read https://example.com/
scoutline --provider linkup research "Compare Rust async runtimes"
scoutline --provider linkup quota   # prepaid USD balance
scoutline doctor --provider linkup

# Spider.cloud (Search, Reader, Crawl, Map)
scoutline --provider spider search "AI funding rounds" --topic news
scoutline --provider spider read https://example.com/
scoutline --provider spider crawl https://docs.example.com --depth 2
scoutline --provider spider map https://docs.example.com
scoutline --provider spider quota   # credit balance

# Bocha AI (Search)
scoutline --provider bocha search "AI policy news" --topic news
scoutline doctor --provider bocha

# SearchApi (Search, Quota)
scoutline --provider searchapi search "AI policy news" --topic news
scoutline --provider searchapi quota
scoutline doctor --provider searchapi

# Kagi (Search)
scoutline --provider kagi search "AI policy news" --topic news
scoutline doctor --provider kagi

# All-Provider quota
scoutline quota --all-providers

# Research journal — recall past work instead of re-searching (offline, no provider call)
scoutline history recall "rust async" --limit 5
scoutline history export --since 2026-09-01

# Local cache inspection, clearing, and pruning
scoutline cache stats                 # inventory both subdirectories
scoutline cache clear                 # best-effort removal from cache/ and tools/
scoutline cache prune --older-than 24h   # delete entries older than 24h (Nh|Nm|Ns|seconds)

# Config (see "Settings via scoutline config" above)
scoutline config get routing
```

## Which provider when

| Provider | Reach for it when |
| --- | --- |
| Z.AI | Default. Vision (image/video/diff), repo exploration, raw MCP tools, Code Mode. |
| MiniMax | Vision via the MiniMax Token Plan (analyze + specialized ops). |
| Tavily | Broadest web coverage (search/read/crawl/map/research); quota breaks usage down per endpoint. |
| Exa | Research with citations; also search/reader. |
| Brave | Web/news/video searches (`--type video` is Brave-only); quota is a rate-limit window, not spend. |
| Firecrawl | Crawl (async, resumable after Ctrl-C) and map; credit-based (`--content-size high` costs +1 credit/result). |
| Parallel AI | Research and reader; search carries the full control set (domain/recency/location/content-size). |
| Perplexity | Search and research (no reader). |
| Jina AI | Keyless reader (works with no key); research; quota is rate-limit telemetry (free tier). |
| You.com | Search/reader/research; no quota endpoint. |
| Linkup | Research priced by reasoning depth ($0.25-$2.50/query); quota reports the prepaid USD balance. |
| Spider.cloud | Crawl/map (sync) plus search/reader; credit-based. |
| Bocha AI | Web search with `--domain` as a `site:` prefix, `--recency` freshness, and `--content-size high` summaries; search + diagnostics only. Key: `BOCHA_API_KEY` — https://open.bochaai.com. |
| SearchApi | Exact Google-SERP search (`--topic news` routes to the google_news engine) plus credit quota via `quota`; search + quota + diagnostics only. Key: `SEARCHAPI_API_KEY` — https://www.searchapi.io. |
| Kagi | Search (and `--topic news` via the enrich/news endpoint) with a diagnostics probe; no reader/research/crawl/map/vision/quota. Key: `KAGI_API_KEY` — https://kagi.com/settings/api. |
| DeepSeek | Search, Markdown reader, and diagnostics. Key: `DEEPSEEK_API_KEY` — https://platform.deepseek.com/api_keys. Search query limit: 128 Unicode characters after controls; count capped at 50; domain/recency via operators; rejects location, content-size, and video. |
| arXiv, OpenAlex, Crossref, PubMed, Europe PMC | `scoutline science search` / `science get` only — keyless scholarly lookups (five suppliers, DOI-deduped merge; `--provider` pins one). |

## Repository Exploration

`scoutline repo search`, `scoutline repo read`, `scoutline repo tree`, and
`scoutline repo brief` participate in Provider selection. Z.AI advertises
and supplies `repository-exploration`; the other built-in Providers do not. By
default (0.11.0+) Provider fallback auto-reroutes to Z.AI with a
stderr notice; under `--no-fallback` (or `SCOUTLINE_NO_FALLBACK=1`)
the preflight surfaces `UNSUPPORTED_CAPABILITY` for the selected
non-supplier.

### v0.2 → v1 schema migration (breaking)

`repo` successes return **schema-version-1 structured values**, not the v0.2
raw ZRead text or depth-dependent raw Tree shape:

| Command | v1 schema |
| --- | --- |
| `repo search` | `{schemaVersion:1, repository, query, language, excerpts:[{text}], truncated, originalTextLength}` |
| `repo read` | `{schemaVersion:1, repository, path, content, truncated, originalContentLength}` |
| `repo tree` | `{schemaVersion:1, repository, path, depth, snapshots:[{repository, path, entries:[{name, path, kind}]}]}` (structured at every depth, including depth 1) |
| `repo brief` | `{schemaVersion:1, repository, focus, coverage:{probes}, tree?, docs?, entryPoints?, files?:[{path, content, truncated, originalContentLength}], detected:{hasReadme, hasManifest, manifestKinds}}` (sections gated by `--focus`; `coverage` and `detected` always present) |

Root Tree path is the empty string `""`. Default Search language is `"en"`
(pass `--language zh` for Chinese). Output modes for `repo` results:
`data` emits the raw schema-version-1 value as plain JSON with no
envelope; `json` and `pretty` emit the standard `{success, data,
timestamp}` envelope (indent 0 for `json`, indent 2 for `pretty`); and
the text-oriented modes (`compact`, `markdown`, `refs`, `tty`) receive
the JSON fallback — the same value as `data` mode — because `repo`
supplies no per-mode prose presentation override.

### `repo brief` (composed envelope)

`scoutline repo brief <owner/repo>` composes the three operations — tree,
search, and read — into one schema-version-1 `RepositoryBrief` envelope.
`--focus` subsets the sealed set `structure, readme, manifest, files`
(default all four; repeatable — repeated flags combine in first-seen
order). Focus gates the optional probes and their envelope sections
together: an excluded README/manifest search or read stage does not run
and is recorded `skipped`/`focus-excluded` in `coverage.probes`; the tree
probe is the exception and always runs, because read-path selection and
`detected` both derive from it. File selection is tree-derived and
deterministic: the shallowest README first, then one manifest per kind
(`package.json`, `pyproject.toml`, `Cargo.toml`, `go.mod`) — capped at 4
reads total. The cap counts the README, so when a README is present only
the first three manifest kinds are read (`go.mod` is the one dropped).
A focus-requested read stage that selects nothing still records a
terminal `read:<files>` probe (`skipped`/`no-selection`). `--max-chars`
is applied once to the assembled brief envelope (never forwarded to the
probes); the tree is never character-limited. A failed probe is recorded in `coverage.probes`
(ok/failed/skipped with a stable code and redacted message) while the
brief continues — `coverage` and `detected` are always present, so
consumers distinguish "not requested", "failed", "dependency failed",
and "nothing selected" from the probe records, never from missing keys.
The brief is never cached as a unit; its probes reuse the per-operation
repository cache entries, and identical responses yield byte-identical
output.

### `--max-chars` is an Output Budget (deterministic and local)

`--max-chars` never invokes a model — it is post-normalization projection:
"fit everything this command prints in ~N characters" (ADR-0007).

- absent / zero / negative → no budget;
- `repo search` → whole-envelope budget; excerpts trim, trailing excerpts
  drop late; URLs are never cut;
- `repo read` → whole-envelope budget; `content` trims first;
  `originalContentLength` and `truncated` describe the pre-truncation state;
- `repo tree` → **rejects** the flag (`UNSUPPORTED_OPTION`); metadata and
  JSON envelopes are never part of the ladder's cut order;
- `repo brief` → applied once to the assembled brief envelope (nothing
  is forwarded to the probes).
- On every ladder surface, a fired budget stamps `compaction {budget, ref}`
  inside the data payload and saves the full untrimmed envelope to the
  artifacts store — recover with `scoutline history show <ref>`.

### Errors and lifecycle

Encoded MCP error strings and malformed ZRead wrappers are mapped
deterministically before success parsing. Exhausted ZRead quota (code
`1310` or explicit exhausted-limit meaning) is terminal `QUOTA_ERROR` 429.
Transient 429/5xx and a malformed envelope retry once; auth 401/403 and other
4xx are terminal. Raw Provider body, reset metadata, and error-text strings
never cross the public interface.

Transport close is best-effort and per attempt: success does not become
failure when close rejects or times out, and a primary failure remains the
outward failure when close also fails. Cache hits construct and close no
transport.

### Cache continuity

New cache entries use the namespace
`v2.repository-exploration-<operation>.<provider>.<credential-hash>.<request-hash>.json`,
where `<credential-hash>` is the full lowercase SHA-256 hex digest of the
Adapter-resolved credential. Legacy v0.2 Z.AI cache entries remain readable
read-only; their key is reconstructed from the same credential using the
exact v0.2 algorithm, and a valid hit is written through to the new key.
Legacy files are never rewritten, migrated, or deleted. `--no-cache`
performs no reads or writes. Injected credentials drive the fingerprint and
legacy-key construction — ambient `process.env` is never reread.

## Reader

`scoutline read` participates in Provider selection. Z.AI, Tavily, Exa,
Firecrawl, Parallel AI, Jina AI, You.com, Linkup, Spider.cloud, and DeepSeek
advertise `reader`; Z.AI supplies it through the Z.AI
Reader Adapter, Tavily through the Tavily `/extract` endpoint, Exa
through `/contents`, and Firecrawl through `/v2/scrape`. MiniMax,
Brave, Perplexity, Bocha AI, SearchApi, and Kagi do not, so by default
(0.11.0+) selecting any of them emits a stderr
notice and Provider fallback auto-reroutes to the next eligible
configured supplier; under `--no-fallback` (or
`SCOUTLINE_NO_FALLBACK=1`) the preflight surfaces
`UNSUPPORTED_CAPABILITY`. Tavily rejects the Z.AI-only options
(`--with-links`, `--no-gfm`, `--keep-img-data-url`,
`--with-images-summary`) with `UNSUPPORTED_OPTION` when set to `true`.

### v0.2 → v1 schema migration (breaking)

`read` successes return **schema-version-1 structured values**, not the v0.2
raw content string or bare extract array:

| Read shape | v1 schema |
| --- | --- |
| Content read (default) | `{schemaVersion:1, url, finalUrl, title, content, contentFormat, truncated, originalContentLength}` |
| Extract read (`--extract code\|links\|tables\|headings`) | `{schemaVersion:1, url, finalUrl, mode, items, truncated, originalItemCount}` |

`url` is exactly what the caller passed; `finalUrl` is the URL the operation
actually fetched (differs only on a Provider-side rewrite, e.g. gist URLs to
their raw form). The four `--extract` modes and their item shapes are
unchanged from v0.2 — only the outer envelope changed (bare array →
schema-versioned object with `items`).

### Output-mode disambiguation

`read` is asymmetric with `repo` on the text-oriented modes. `repo` always
falls back to JSON; `read` emits prose when the result has prose and falls
back to JSON when it does not:

| Mode | Content read | Extract read |
| --- | --- | --- |
| `data` / `json` / `pretty` | The envelope object | The envelope object |
| `compact` / `markdown` / `refs` / `tty` | The `content` string directly | **JSON fallback** (the envelope object) |

A content read supplies one prose form (the page body); an extract read
supplies data, not prose, so the text modes fall back to JSON. Use `-O data`
for the structured extract shape every time.

### `--max-chars` and `--full-envelope`

`--max-chars` is a whole-envelope Output Budget (deterministic, never a
model):

- absent / zero / negative → no budget;
- content read → later paragraphs trim first, bottom sections drop late;
  headings are never cut mid-value, but whole sections (headings
  included) can drop at crush budgets; sets `truncated: true` and
  preserves `originalContentLength`;
- extract read → trims field **values** only; field names and URLs are never
  dropped. Extract reports `originalItemCount`.

`--full-envelope` is silently accepted and ignored — the v1 envelope is
always returned. Scripts that branched on its presence will now always
receive the envelope.

### Errors and lifecycle

Encoded MCP error envelopes are recognized before success parsing. The
taxonomy matches `repo`: exhausted WebReader quota (code `1310` or explicit
exhausted-limit meaning) is terminal `QUOTA_ERROR` 429; transient 429/5xx
and a malformed envelope retry once; auth 401/403 and other 4xx are
terminal. Raw Provider body, reset metadata, and error-text strings never
cross the public interface. Transport close is best-effort and per attempt;
cache hits construct and close no transport.

### Cache continuity

New cache entries use the namespace
`v2.reader-reader-fetch.<provider>.<credential-hash>.<request-hash>.json`,
where `<credential-hash>` is the full lowercase SHA-256 hex digest of the
Adapter-resolved credential. The canonical request URL is the **rewritten**
URL so two requests that normalize to the same fetched URL share one entry.
Legacy v0.2 Z.AI cache entries remain readable read-only; their key is
reconstructed from the same credential using the exact v0.2 args-order
algorithm, and a valid hit is written through to the new key. Legacy files
are never rewritten, migrated, or deleted. `--no-cache` performs no reads or
writes. Injected credentials drive the fingerprint and legacy-key
construction — ambient `process.env` is never reread.

## Watch (page monitoring) + `archive diff`

Keyless and credential-free like `fetch`/`archive`; watch is stateful
(state under `SCOUTLINE_WATCH_DIR`, default `~/.scoutline/watch`) and
therefore rejected under `--isolated`, as are `research` and `crawl`
(async-job resume state; `map` is stateless and allowed). Under
`--isolated` the response cache, tool cache, and `--save` artifact store
each gain an `isolated/<pid>` segment. Page targets only (http(s)) in v1.

`watch run` exit codes are a cron contract:

| Exit | Meaning |
| --- | --- |
| `0` | No change — first run establishes a baseline (also exit 0) |
| `1` | Change, including a permanent move (`moved`) to a new final URL |
| `2` | Fetch error (network/timeout/HTTP >= 400), or output delivery failure. A fetch error does not advance the snapshot ring; an output failure can occur after it advances. |

Pending output drains without a deadline, so a consumer that stays open
without reading can hold the process open.

`--all` ticks every target and exits worst-wins (2 > 1 > 0); every
target's outcome stays in the report array. Plain validation errors
(unknown target, bad flags) remain `VALIDATION_ERROR` (house exit 1) —
do not conflate with the tick contract.

- `watch add <url> [--name <name>] [--keep 1..100]` — names unique
  case-sensitively (default host+path slug); ids never reused
- `watch remove <name-or-id> [--purge]` — change-log evidence survives unless purged
- `watch feed <name-or-id> [--format jsonl|rss]` — stdout IS the document: jsonl
  streams the change log verbatim; rss renders change/moved entries
  with guid `{targetId}:{gen}`
- `archive get <url> [--at <timestamp|best>]` reports the timestamp and archive
  URL of the capture served after redirects. `--raw` replays the decoded text
  with its trailing-newline state preserved when `--raw` selects the output
  mode itself (output redaction still applies, so redacted output can differ
  from the served body; a binary capture reports a status line), while an
  explicit `-O` still wins and keeps its mode's ordinary presentation. Both
  archive replay commands
  return `NETWORK_ERROR` if the final replay cannot identify the served capture.
- `archive diff <url> --since <date|duration>` selects the newest CDX capture
  at or before the instant and reports the served timestamp. Diff returns
  `VALIDATION_ERROR` if Wayback serves a capture after the inclusive cutoff
  or if no eligible CDX capture exists. Both errors point to `archive cdx`
  for coverage. Non-HTML comparisons use hashes, and a permanent live URL
  move sets `moved`.

## Output

Default: **data-only** (raw output for token efficiency).
Use `--output-format json` for `{ success, data, timestamp }` wrapping.

`quota` returns a schema-version-1 `QuotaDashboard` (ADR-0001); `doctor`
returns a **schema-version-2** `DiagnosticsReport` carrying a
`capabilityMatrix` field (per-capability list of supplying Providers)
plus a one-line cache summary under `cache.summary`. Both are
Provider-neutral. In all-provider mode the quota `providers` array sorts
healthy-first (#96): `ok` rows, then `error` rows, then `no-capability`
rows, with registry order preserved within each class. PB-T5 adds
additive optional fields to both schemas
(no version bump): each `quota` success row may carry `quotaSource:
{ source: "snapshot" | "live", observedAt, authoritative }`, the
`providers` union may include a `{ status: "none", reason:
"no-capability" }` row for a configured provider without quota (Exa,
Parallel, Perplexity, You.com, Bocha AI, Kagi, and DeepSeek),
and each `doctor` provider entry may carry `quota: { source:
"snapshot" | "none", observedAt?, authoritative }` plus `verification:
{ status, checkedAt, reason? }`. Each `quota` requests category may
also carry an additive optional `toolUsage` array of per-tool
consumption rows (rendered on the TTY; carried verbatim in json/data;
no version bump). Each doctor row also carries
`availability: "ok" | "exhausted" | "error" | "unconfigured"`
(snapshot-based exhaustion evidence, healthy-first row ordering,
`availableProviders` short list; `--available` filters the rows to
`ok`). Pre-PB-T5 consumers ignore these
fields (handled by fall-through). `repo` returns the schema-version-1 objects documented
above; the standard envelope wraps them in `json`/`pretty` and the
exact object is emitted in `data`. `read` returns the schema-version-1
content-read or extract-read envelope in `data`/`json`/`pretty`;
text-oriented modes emit the `content` string for content reads
(prose) and fall back to JSON for extract reads (data, not prose).
`crawl` and `research` return schema-version-1 structured values
(`{schemaVersion, baseUrl|query, pages|report, ...}`) in `data` mode;
`map` returns `{schemaVersion, baseUrl, urls, totalUrls}`.

`cache stats`, `cache clear`, and `cache prune` return their raw JSON
shape in `data` mode (`{dir, enabled, ttlMs, sizeCapBytes,
responseCache, toolCache}`, `{responsesCleared, toolsCleared,
bytesFreed}`, and `{prunedResponses, prunedTools, bytesFreed}`
respectively) and a multi-line / one-line rendering in every
text-oriented mode. `cache stats` also reports additively:
`responseCache`/`toolCache` carry `live`/`expired` counts (derived from
each entry's stored timestamp — `ts` for response entries, `timestamp`
for tool entries — vs the TTL), and `responseCache` breaks down
into `byProvider`/`byCapability` buckets (each `{entries, totalBytes,
live, expired}`; non-v2 filenames group under `legacy`).

## Local Cache

The local cache lives at `~/.scoutline/` on every platform with two
sibling subdirectories: `cache/` (Provider responses) and `tools/`
(MCP tool discovery). Inspect, clear, or prune it with
`scoutline cache stats`, `scoutline cache clear`, and
`scoutline cache prune`. `cache clear` is best effort: skipped removals can
still exit 0, and counts and bytes include only files removed. Response clearing
waits up to 30 seconds for the write lock. On timeout it removes zero responses
and can still exit 0; tool clearing can still succeed. Prune deletes expired entries by stored
timestamp: `--older-than <D>` (`24h`, `90m`, `30s`, or bare seconds)
replaces the TTL threshold; `--provider`/`--capability` selectors AND
together and match v2 filenames only (legacy files are age-selected,
never selector-selected).

| Variable | Default | Purpose |
| --- | --- | --- |
| `SCOUTLINE_CACHE` | `1` | `0` or `false` disables both caches. |
| `SCOUTLINE_CACHE_TTL_MS` | `86400000` (24h) | TTL for both response and tool entries. |
| `SCOUTLINE_CACHE_SIZE_MB` | `100` | Size cap (MB) for the response cache (LRU eviction). |
| `SCOUTLINE_CACHE_DIR` | `~/.scoutline/` | Overrides the root; `cache/` and `tools/` are created underneath. |

Legacy aliases (`ZAI_CACHE*`, `ZAI_MCP_TOOL_CACHE*`, `ZAI_MCP_CACHE_DIR`)
are accepted silently at lower precedence. `XDG_CACHE_HOME` is no longer
consulted; the orphaned `~/.cache/zai-cli/` directory is never read,
migrated, or deleted.

## Usage Ledger

Every billable invoke (search — fan-out arms and `--merge` sub-queries
each count — read, crawl, map, research, repo, vision) appends counters
to `~/.scoutline/usage.json`, bucketed by UTC calendar day, then
provider, then capability. Retries each count as an attempt; cache hits
record nothing. Retention is 90 days (pruned on day-roll; no config
knob). `SCOUTLINE_CONFIG_DIR` moves the ledger with the config root.

Report it with `scoutline usage [--days N] [--provider <id>]` (default
window 7 days; credential-free, no network). Counts are billable call
attempts — providers do not report credit costs. The ledger stores
counters only: no queries, URLs, prompts, results, or credentials; a
corrupt or missing ledger reports an empty window with exit 0.

## Advanced

For raw MCP tool calls (`tools`, `tool`, `call`), Code Mode, package and
publication gates, MiniMax environment variables, repository cache shape
and legacy continuity, diagnostics inventory derivation, and encoded MCP
error taxonomy, see `references/advanced.md`.
