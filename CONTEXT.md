# Scoutline Context

Scoutline presents source-investigation capabilities through stable command
meaning while external Providers supply the underlying results.

## Language

**Provider**:
An external product that supplies one or more Scoutline Capabilities. A Provider
does not need to supply every Capability.
_Avoid_: backend, vendor

**Capability**:
A user-visible meaning that can be supplied by more than one Provider, such as
Search or single-image interpretation.
_Avoid_: tool, endpoint

**Normal command**:
A predictable Scoutline command whose meaning is independent of the selected Provider.
_Avoid_: provider command, raw command

**Raw provider tool**:
A provider-qualified operation exposed without provider-neutral normalization,
such as an operation under `scoutline.zai.*`.
_Avoid_: normal command

**Provider fallback**:
The always-on default (0.11.0+) in which Scoutline silently reroutes a
shared-capability command to the next eligible configured Provider
(registry order `[zai, minimax, tavily, exa, brave, firecrawl, parallel, perplexity, jina, you, linkup, spider, bocha, searchapi, kagi, arxiv, openalex, crossref, pubmed, europepmc]`) when
the selected Provider does not advertise the Capability or fails at
runtime. Every Provider switch is announced on stderr; the data
envelope on stdout is unchanged. `--no-fallback` (or
`SCOUTLINE_NO_FALLBACK=1`) restores the previous strict
single-Provider, fail-loud behavior. For `crawl` / `map` / `research`,
fallback after a runtime failure can result in two charges across
Providers because the Providers do not offer idempotency or refunds
— the kill-switch is the documented opt-out for cost-sensitive
workflows.

**Fusion**:
The config-selectable ranking algorithm that orders a merged search
result list: `rrf` (Reciprocal Rank Fusion over the arms × sub-queries
grid — the default) or `occurrence` (the legacy count-then-position
ordering). Selected by the `fusion` config key or `SCOUTLINE_FUSION`,
never by a query flag; it governs every merge the search command
performs, fan-out and multi-sub-query alike. Deterministic and
model-free by contract — model-based re-ranking is excluded.
_Avoid_: ranking, re-ranking, scoring (all erase the config-key contract and the determinism guarantee)

**Fusion Score**:
The additive-optional number a merged result carries under rrf Fusion —
the fixed 3-decimal sum of `1/(k + rank)` across every arm and
sub-query that surfaced the result (k = 60). Present on every rrf
result for inspectability; absent entirely under occurrence Fusion.
_Avoid_: relevance score, provider score (provider-emitted scores are dropped at normalization and never enter Fusion)

**Near-duplicate Cluster**:
The group of search results a fan-out merge collapses into one
representative because they are the same story: identical after URL
canonicalization (including `www.`/apex host collapse) or
title-shingle-similar across different URLs. The representative is the
highest-Fusion-Score member; `mergedFrom` and `occurrences` accumulate
the whole cluster. Deterministic thresholds, fixed by contract.
_Avoid_: dedupe group, similar results (both blur the identity-versus-similarity layering)

**Investigation**:
A Normal command (`scoutline investigate <question>`) that composes Scoutline's own capabilities — fan-out search, Fusion, Reader, deterministic extraction — into a local, transparent, cache-resumable pipeline returning an EvidencePack. No provider-side job runs; distinct from Research, which delegates the whole investigation to a Provider as an opaque billed job.
_Avoid_: deep research, research pipeline (collide with the provider-side Research Capability)

**Agent-synthesis**:
The default output mode of an Investigation: the EvidencePack is the deliverable and the calling agent writes the prose. `--synthesize` is the explicit escape hatch and is additive — a brief attaches to the pack, never replaces it. The pipeline is deterministic and model-free everywhere else.
_Avoid_: auto-summarize, brief generation

**EvidencePack**:
The self-contained deliverable of an Investigation: question, sub-queries, sources (each with url, finalUrl, title, fetchedAt, provider, `contentSha256` over normalized content, and extracted passages), and a coverage block. Hashes cover provider-normalized content, never raw bytes — byte-exact hashing belongs to Evidentiary Fetch.
_Avoid_: report, brief (a brief is synthesized prose; the pack is evidence)

**Match grade**:
The `match` value on every `investigate --verify` evidence pointer emitted under #566 (legacy packs may omit `match`). `anchored`: the passage carries the claim's opening term and capitalized names, every numeric literal of the claim as a whole literal, and a strict majority of the claim's non-copula terms — only anchored passages decide a verdict. `hint`: any lesser term overlap, a citable lead that never does. Both verdicts stay lexical hints, never entailment.
_Avoid_: confidence score, entailment, semantic match

**Direct command**:
A command that communicates directly with a target origin or public index
without an AI provider, provider fallback, or LLM/markdown synthesis
(`scoutline fetch`, `scoutline archive`).
_Avoid_: provider command, reader command

**Evidentiary Fetch**:
Direct HTTP retrieval (`scoutline fetch <url>`) supporting binary-safe byte
preservation with checksums (`--md5`), browser-like User-Agents, and raw
REST/API interaction (`--method`, `--data`, `--header`).
_Avoid_: scrape, AI reader

**Archival Intelligence**:
Historical web index discovery and snapshot replay through the Internet
Archive Wayback Machine (`scoutline archive cdx`, `scoutline archive get`).
Keyless and deterministic; never routes to AI providers.
_Avoid_: live search, cache replay

**Provider Health Diagnostics**:
An active, concurrent operational probe (`scoutline doctor --health`) evaluating
live reachability, latency, and operational health across all configured
providers prior to pipeline dispatch (quota/credit status remains read from
stored snapshots and is not live-probed).
_Avoid_: providers command, passive diagnostics

**MiniMax Token Plan**:
The second Provider. Its confirmed source-investigation Capabilities
are Search and single-image interpretation through subscription-backed access.
The base release also normalizes its quota reporting and diagnostic probe as
operational Capabilities.
_Avoid_: MiniMax Coding Plan, MiniMax platform

**Tavily**:
The third Provider. Its confirmed Capabilities are Search, Reader
(via the Tavily extract endpoint), Crawl (multi-page website
traversal), Map (URL-set discovery without fetching pages), and
Research (asynchronous deep research with citations). The base release
also normalizes its quota reporting and diagnostic probe as
operational Capabilities. Tavily is the only Provider that advertises
`research`.
_Avoid_: Tavily API, Tavily MCP

**Exa**:
The fourth Provider. Its confirmed Capabilities are Search, Reader
(via the Exa `/contents` endpoint with per-URL status inspection),
and Research (via the Exa Agent API with `Exa-Beta` header and
state-file resume). The base release also normalizes its diagnostic
probe as an operational Capability. Quota is deferred pending
investigation of the team-management API (separate service key and
dollar-unit modeling). Exa advertises neither Crawl nor Map.
_Avoid_: Exa API, Exa AI

**Brave**:
The fifth Provider. Its confirmed Capabilities are Search (web,
news via a dedicated endpoint, and video — Brave is the only Provider
that advertises `--type video`) and the `--content-size high` overload,
which maps to the Brave LLM Context endpoint (extracted passages
joined into summaries). The base release also normalizes its quota
reporting and diagnostic probe as operational Capabilities. Brave does
not supply Reader, Crawl, Map, Research, or Vision. Brave quota is
read from `X-RateLimit-*` response headers on a probe rather than a
spend endpoint, so it reports a rate-limit window, not credits
consumed (Brave uses metered billing).
_Avoid_: Brave Search API, Brave MCP

**Firecrawl**:
The sixth Provider. Its confirmed Capabilities are Search, Reader
(via the /v2/scrape endpoint — returns genuine page titles, unlike
Tavily's null), Crawl (asynchronous multi-page traversal via /v2/crawl
with a create→poll→resume lifecycle), and Map (URL-set discovery via
/v2/map). Firecrawl is credit-based (quota unit `"credits"`, not
`"requests"`); its async crawl resumes after Ctrl-C via a state file and
reclaims an in-flight job on a lost create-POST (cost-safety). The
release also normalizes its quota reporting and diagnostic probe (a
single basic scrape) as operational Capabilities. Firecrawl does NOT
advertise `research` (/deep-research is deprecated).
_Avoid_: Firecrawl API, Firecrawl MCP

**Parallel AI**:
The seventh Provider. Its confirmed Capabilities are Search, Reader,
and Research (asynchronous deep research with citations). Parallel AI
accepts the `--topic` cross-Provider search control (via keyword
append in `applySearchTopic`) and rejects domain, recency,
content-size, location, and type controls. It does not supply Crawl,
Map, Vision, or Quota. The base release normalizes its diagnostic
probe as an operational Capability.
_Avoid_: Parallel API, Parallel AI API

**Perplexity**:
The eighth Provider. Its confirmed Capabilities are Search (via the
dedicated `/search` endpoint, which returns per-result URLs unlike
chat-completions mapping) and Research (via the `sonar-deep-research`
model on the chat-completions endpoint with `search_results[]`
citations). Perplexity accepts domain, recency, content-size, and
topic controls natively; it rejects location and type. It does not
supply Reader, Crawl, Map, Vision, or Quota. The base release
normalizes its diagnostic probe as an operational Capability.
_Avoid_: Perplexity API, Perplexity AI

**Jina AI**:
The ninth Provider. Its confirmed Capabilities are Search (via
`s.jina.ai`), Reader (via `r.jina.ai`), and Research (via
`deepsearch.jina.ai`). Jina AI is keyless-capable — `JINA_API_KEY`
is optional and enables higher rate limits but is not required.
Jina accepts the `--topic` cross-Provider search control (via keyword
append in `applySearchTopic`) and rejects domain, recency,
content-size, location, and type controls. It does not supply Crawl,
Map, Vision, or Quota. The base release normalizes its diagnostic
probe as an operational Capability.
_Avoid_: Jina API, Jina Reader API

**Output Budget**:
_PLANNED (ADR 0007; implementation pending — today `--max-chars` is
still a per-field truncation cap)._ The whole-envelope output size
limit expressed through `--max-chars`:
"fit everything this command prints in ~N characters," applied by a
deterministic priority ladder that never cuts URLs, titles, or
citations, flags that shrinking occurred, and persists the full
untrimmed envelope so everything trimmed stays recoverable by
reference. Distinct from per-field caps (`--max-summary`) and from
result-count semantics (`--count`), which are not sizing.
_Avoid_: token budget, truncation, compaction (the mechanism, not the concept)

**Section Diff**:
A structural, section-level comparison of two page captures, both
sides raw bytes (`archive get` snapshot vs `fetch` live) passed
through ONE deterministic headings-and-paragraph extractor. The
extractor is diff tooling only — it produces no reader envelope and
impersonates no Provider normalization.
_Avoid_: byte diff, provider diff, summarization

**Watch Target**:
A registered URL monitored by `watch` — a bounded ring of raw
snapshot generations plus a never-pruned change log. The log is the
durable history; snapshots are just inputs. Page targets are keyless
and provider-free in v1.
_Avoid_: watcher, monitor job, cron job

**Change Log**:
The append-only record of watch observations (change, baseline,
moved, error) that survives snapshot rotation and feeds both the
JSONL and RSS surfaces.
_Avoid_: history (that is the `--save` artifacts inventory), feed

**Science Capability**:
The credential-free scholarly vertical (`scoutline science search` /
`scoutline science get`) served by five keyless suppliers — arXiv,
OpenAlex, Crossref, PubMed, and Europe PMC. It is distinct from the
shared Search Capability: no Provider fallback, no quota-ranked
selection, and no required credential (optional `OPENALEX_API_KEY` /
`NCBI_API_KEY` are rate-limit tiers, not billing).
_Avoid_: academic search, paper search (those describe the domain, not the Capability)

**ScienceWork**:
The normalized scholarly result record a science supplier's search or get
returns — title, authors, venue, year, persistent identifiers
(DOI/PMID/arXiv id), and optional links/abstract. One ScienceWork is one
scholarly work, not one supplier hit: the fan-out deduplicates by
identity across suppliers.
_Avoid_: paper, search result (both erase the identity-based dedupe contract)

## Flagged Ambiguities

**Vision**:
The current command family contains six single-image operations, two-image
comparison, and video analysis. The shared Capability currently proven across
Z.AI and MiniMax Token Plan is only single-image interpretation; broader Vision
parity remains unresolved.

**Crawl, Map**:
These two Capabilities are multi-provider (Tavily + Firecrawl). The
other Providers (Z.AI, MiniMax Token Plan, Exa, Brave) do not supply
them. By default (0.11.0+), selecting a non-supplier emits a stderr
notice and Provider fallback silently reroutes to the next eligible
configured supplier; the data envelope on stdout is unchanged. Under
`--no-fallback` the previous strict behavior applies and the command
returns `UNSUPPORTED_CAPABILITY`. Firecrawl's crawl is asynchronous
(credit-based, resumable after Ctrl-C); Tavily's is synchronous.

**Research**:
The `research` Capability is shared between Tavily and Exa. Firecrawl's
`/deep-research` endpoint is deprecated. By default (0.11.0+),
selecting Z.AI, MiniMax, Brave, or Firecrawl for `scoutline research`
emits a stderr notice and Provider fallback silently reroutes to the
next eligible configured supplier (Tavily or Exa). Under
`--no-fallback` the previous strict behavior applies and the command
returns `UNSUPPORTED_CAPABILITY`.

The cross-Provider search control `--topic <general|news|finance>` is NOT
a Crawl/Map/Research control; those Capabilities do not currently accept
a topic.

**fetch vs read**:
`scoutline read` is a Normal command that routes through configured AI reader
providers (Jina, Firecrawl, Tavily, etc.) to convert HTML web pages into Markdown
or extracted structured fields. `scoutline fetch` is a Direct command that
executes direct HTTP requests against target origins without AI mediation,
preserving byte-exact data (e.g. PDFs, CSVs) with `--md5` verification or
querying raw JSON REST endpoints without markdown corruption.

**archive vs read/search**:
`scoutline archive` communicates exclusively with the Internet Archive Wayback
Machine (CDX API for historical capture enumeration and `id_` raw replay). It
is a Direct command, keyless, and never routes to AI search/reader providers.

## Example Dialogue

Developer: "Does the MiniMax Token Plan Provider support every Normal command?"

Domain expert: "No. A Provider can supply only some Capabilities. MiniMax Token
Plan currently proves Search and single-image interpretation, while its Raw
provider tools remain distinct from Scoutline's Normal commands."

Developer: "Can I run a deep-research task with the Z.AI Provider?"

Domain expert: "By default (0.11.0+), yes. Scoutline emits a stderr notice
that Z.AI does not advertise `research` and silently reroutes to the
next eligible configured supplier (Tavily or Exa). If you want strict
behavior, pass `--no-fallback` (or set `SCOUTLINE_NO_FALLBACK=1`); the
command then returns `UNSUPPORTED_CAPABILITY` for Z.AI. The same
applies to `scoutline crawl` and `scoutline map` — those two are
Tavily + Firecrawl under the default, and Exa does not advertise them
either."

Developer: "Is `--topic` available on every Provider?"

Domain expert: "Yes. `--topic <general|news|finance>` is accepted by every
Provider, but its implementation differs: Tavily passes the topic natively to
its API; Z.AI, MiniMax, Parallel AI, Perplexity, and Jina AI lack a native
topic parameter, so the Adapter appends a small keyword to the query string
inside `invoke()` (see `lib/search-topic.ts`); Exa maps it to a `category`
parameter; Brave routes `news` to a dedicated news endpoint."

Developer: "Can I search for videos with the Brave Provider?"

Domain expert: "Yes. Brave is the only Provider that advertises `--type video`,
which routes to a dedicated videos endpoint. `--type` is mutually exclusive
with `--topic`. Brave also maps `--content-size high` to its LLM Context
endpoint (extracted passages joined into summaries)."

Developer: "When should I use `scoutline fetch` instead of `scoutline read`?"

Domain expert: "Use `scoutline read` when you want an AI-cleaned Markdown article
or extracted structure from a webpage across our reader providers (Jina,
Firecrawl, etc.). Use `scoutline fetch` when you need byte-exact downloads (PDFs,
datasets, archives) with cryptographic hashes (`--md5`), or when you need to
issue raw HTTP POST/JSON requests to an API without AI translation."

Developer: "Does `scoutline archive` trigger provider fallback?"

Domain expert: "No. `archive` is a Direct command targeting the Internet
Archive Wayback Machine directly. It does not use AI providers, does not
consume provider tokens, and does not fall back."

**Journal**:
The always-on record of research work: every `search` / `read` /
`research` call appends a permanent, local-only Journal entry (a
skeleton — query, provider, timestamp, content hash, url+title
identity) into the shared artifacts store. Journaling is recording,
not retention: full content survives only via an explicit `--save`
artifact, and the Journal never re-fetches. Consumed through
`history recall` / `history export`. Escape hatches: `--no-journal`
per call, config off.
_Avoid_: research log, diary, auto-save

**Skeleton**:
The thin, self-contained identity of a result carried inside a
Journal entry (search: url+title list; read: url+title; research:
citations). Deliberately not the content — permanent and tiny, so
the record of work stays cheap while bodies live in the ephemeral
cache or a `--save` artifact.
_Avoid_: summary, snippet cache, result copy

**Recall**:
Local recollection over the Journal (`history recall "<text>"`): scored
matching against recorded queries and skeletons — never network, never
re-fetch, never cache reads. The provider-call-saving alternative to
re-running a search.
_Avoid_: journal search, re-query

**Generation**:
One cache-miss recording of a query — the skeleton as returned at that
moment. Repeat asks over time create multiple generations, so recall and
`--as-of` can answer "what did I know when" as results drift.
_Avoid_: version, snapshot

**Science Supplier**:
A keyless scholarly API (arXiv, OpenAlex, Crossref, PubMed, Europe PMC) that
serves the science capability — distinct from both Providers (credentialed,
quota-ranked, shared-capability) and direct commands (single-source,
deterministic). Has its own selection grammar, fan-out merge, and D5-order
fallback. No quota surface, no exhaustion ranking.
_Avoid_: provider, direct command, academic provider

**Agent Registration**:
The init-wizard flow that deploys scoutline into an agent tool's native homes
— native rules/context wiring plus the full agent skill (on-demand depth).
Per-tool wiring follows each tool's documented discovery convention. The saved
`gemini` ID spans Gemini CLI context/rules and one Antigravity App/IDE/CLI
skill copy at `~/.gemini/config/skills/scoutline`; it does not imply Gemini CLI
skill delivery or Antigravity modular-rules delivery. Reversible via
`init --unregister`.
_Avoid_: installation, agent setup, skill sync
