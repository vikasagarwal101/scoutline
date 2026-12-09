<h1 align="center">Scoutline</h1>

<p align="center">
  A command-line field kit for investigating web, repository, and visual sources.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/scoutline"><img src="https://img.shields.io/npm/v/scoutline.svg" alt="npm version"></a>
  <a href="#license"><img src="https://img.shields.io/badge/License-MIT%20%2B%20MPL--2.0-blue.svg" alt="Licenses: MIT and MPL-2.0"></a>
</p>

> Independently maintained by Vikas Agarwal. See [CREDITS.md](CREDITS.md) for project attribution.

---

## Features

- **Fetch** — Direct, credential-free evidentiary HTTP retrieval with `--md5`/`--sha256` digests, disk streaming (`--out`), raw REST methods (`-X`), and byte-exact PDF processing (`--pdf`, `--pdf-repair`)
- **Archive** — Temporal intelligence via the Internet Archive: CDX capture indexing, verbatim `id_`-mode snapshot replay, and snapshot-vs-live section diffing (`archive diff`)
- **Watch** — Keyless page monitoring: register pages (`watch add`), run cron ticks (`watch run`), and read the change history as JSONL or RSS (`watch feed`)
- **Search** — Real-time web search with domain, recency, and topic filtering
- **Reader** — Fetch and parse web pages to clean markdown
- **Crawl** — Multi-page website traversal with depth, breadth, and path filters
- **Map** — Discover URL structure without fetching page content
- **Research** — Asynchronous deep research with cited sources
- **Investigation** — Local, transparent, cache-resumable pipeline (`investigate`): fan-out search, Fusion merge, top-K reads, and deterministic passage extraction into an EvidencePack; `--verify` adds per-claim verdicts (cue-heuristic, hint-grade); `--synthesize` attaches an additive Z.AI brief (ADR-0013)
- **Vision** — Analyze images, screenshots, diagrams, charts, and videos
- **Repo** — Search and read GitHub repository code
- **Research journal** — Always-on local memory of every `search`/`read`/`research`/`science` call: thin skeletons (query, provider, url+title identity, content hash) recorded to `~/.scoutline/artifacts/` and re-found offline via `history recall`; opt out per call (`--no-journal`) or globally (`journal: false`)
- **Tools** — MCP tool discovery, schemas, and raw calls
- **Code Mode** — TypeScript tool chaining for agent automation. Two MCP tools that map to one Code Mode name fail discovery with `VALIDATION_ERROR` instead of sharing it
- **Provider selection** — Run shared capabilities through Z.AI, MiniMax, Tavily, Exa, Brave, Firecrawl, Parallel AI, Perplexity, Jina AI, You.com, Linkup, Spider.cloud, Bocha AI, SearchApi.io, Kagi, or DeepSeek

Code Mode interfaces render property names, JSON enum literals and draft-07 tuple positions. Tuple `minItems` and `maxItems` are represented within the listed positions; `additionalItems: false` closes the tuple, while allowed additional items become a rest type. Bounds beyond the listed positions and other JSON Schema constraints are not fully modeled; interfaces are guidance, not validation. TypeScript object types are structural and do not enforce exact JSON object equality.

## Quick Start

```bash
export Z_AI_API_KEY="your-api-key"

npx scoutline --help
npx scoutline search "React 19 new features" --count 5
npx scoutline vision analyze ./screenshot.png "What errors do you see?"
```

Get your Z.AI API key at: https://z.ai/manage-apikey/apikey-list

When no search provider is configured and neither `--provider` nor
`SCOUTLINE_PROVIDER` is set, `search` and the plain, requirements-mode,
caller-assisted (`start`/`continue`), and workflow (`--workflow`
comparison/monitor/resolution) `investigate` paths report a setup hint before provider
dispatch. Request and contract validation still runs first. Run `scoutline
init` or set a provider API key. Under the same conditions, `doctor` shows the
hint and retains its provider matrix, with or without `--no-tools`.

### Interactive setup (`scoutline init`)

Run `npx scoutline init` once to record API keys in
`~/.scoutline/config.json` (mode 0600). The wizard:

- offers to import a key already present in your environment;
- walks a provider checklist covering every registry entry (Z.AI,
  MiniMax, Tavily, Exa, Brave, Firecrawl, Parallel AI, Perplexity,
  Jina AI, You.com, Linkup, Spider.cloud, Bocha AI, SearchApi.io,
  Kagi, DeepSeek, and the five keyless science suppliers — arXiv, OpenAlex,
  Crossref, PubMed, and Europe PMC — none pre-checked);
- validates each key with a single inline probe against an ephemeral
  environment (the candidate never touches disk until the final
  atomic write);
- asks the fallback preference (auto-reroute when the selected
  provider is unavailable);
- supports re-config (edit/add/remove a provider, change fallback,
  re-run full) and corrupt-config repair (backup + rewrite).

Non-interactive terminals are refused — set environment variables
instead, or run the wizard inside a real TTY. Editing a key resets
that provider's verification; `scoutline doctor` re-promotes it after
a successful probe of the same key if it is still stored. A distinct
environment override reports health without verifying the stored key;
`--isolated` skips verification writes.

### Using MiniMax

```bash
export MINIMAX_API_KEY="your-minimax-key"
npx scoutline --provider minimax search "latest LLM benchmarks"
```

### Using Tavily (Search, Reader, Crawl, Map, Research)

```bash
export TAVILY_API_KEY="your-tavily-key"
npx scoutline --provider tavily search "AI funding rounds" --topic news
npx scoutline --provider tavily read https://example.com/
npx scoutline --provider tavily crawl https://docs.example.com --depth 2
npx scoutline --provider tavily research "Compare React vs Svelte for production"
```

Get your Tavily API key at: https://app.tavily.com

### Using Exa (Search, Reader, Research)

```bash
export EXA_API_KEY="your-exa-key"
npx scoutline --provider exa search "latest AI research" --topic news
npx scoutline --provider exa read https://example.com/
npx scoutline --provider exa research "Compare Rust async runtimes"
```

Get your Exa API key at: https://dashboard.exa.ai

### Using Brave (Search — web, news, video)

```bash
export BRAVE_SEARCH_API_KEY="your-brave-key"
npx scoutline --provider brave search "AI policy news" --topic news
npx scoutline --provider brave search "rust async" --type video
npx scoutline --provider brave search "large context topic" --content-size high
```

Brave is the only Provider that supports `--type video`. `--content-size high`
maps to Brave's LLM Context endpoint (extracted passages joined into summaries).
`--type` is mutually exclusive with `--topic`. Note: Brave recently shifted from
a pure free tier to $5 monthly metered credits.

### Using Firecrawl (Search, Reader, Crawl, Map)

```bash
export FIRECRAWL_API_KEY="your-firecrawl-key"
npx scoutline --provider firecrawl search "AI funding rounds" --content-size high
npx scoutline --provider firecrawl read https://example.com/
npx scoutline --provider firecrawl crawl https://docs.example.com --limit 10
npx scoutline --provider firecrawl map https://example.com/
```

Get your Firecrawl API key at: https://www.firecrawl.dev/signin

Firecrawl is credit-based. `--content-size high` on search returns richer
(markdown) summaries at +1 credit/result. Crawl is asynchronous and resumes
after Ctrl-C with no double-charge (state-file resume + reclaim-on-miss).
`--provider firecrawl research` is not supported by Firecrawl; with fallback enabled it reroutes to the next eligible configured research provider (stderr notice), and `--no-fallback` restores `UNSUPPORTED_CAPABILITY`.

### Using Parallel AI (Search, Reader, Research)

```bash
export PARALLEL_API_KEY="your-parallel-key"
npx scoutline --provider parallel search "AI funding rounds" --topic news
npx scoutline --provider parallel read https://example.com/
npx scoutline --provider parallel research "Compare React vs Svelte for production"
```

Get your Parallel AI API key at: https://api.parallel.ai

### Using Perplexity (Search, Research)

```bash
export PERPLEXITY_API_KEY="your-perplexity-key"
npx scoutline --provider perplexity search "latest AI research" --topic news
npx scoutline --provider perplexity research "Compare Rust async runtimes"
```

Get your Perplexity API key at: https://www.perplexity.ai/settings/api

### Using Jina AI (Search, Reader, Research)

```bash
export JINA_API_KEY="your-jina-key"  # optional — keyless supported
npx scoutline --provider jina search "AI policy news" --topic news
npx scoutline --provider jina read https://example.com/
npx scoutline --provider jina research "State of carbon capture 2025"
```

Get your Jina AI API key at: https://jina.ai/api-dashboard/

Jina AI's Reader is keyless (no API key required). Search, Research, Quota,
and Diagnostics require `JINA_API_KEY` — which also raises Reader rate limits.
The init wizard omits Jina when no key is entered; keyless Reader still works
without any wizard configuration.

Deep-search streams can legitimately run for minutes; the client budget
defaults to 120 seconds. Raise it with `JINA_DEEPSEARCH_TIMEOUT`
(milliseconds) for long `jina research` runs.

### Using You.com (Search, Reader, Research)

```bash
export YDC_API_KEY="your-you-key"  # YOU_API_KEY also accepted
npx scoutline --provider you search "AI policy news" --topic news
npx scoutline --provider you read https://example.com/
npx scoutline --provider you research "State of carbon capture 2025"
```

Get your You.com API key at: https://you.com/api

`YDC_API_KEY` is preferred; `YOU_API_KEY` is accepted as a lower-priority
alias. The key travels as an `X-API-Key` header and never appears in URLs,
cached files, or error messages. Search and reader hit `ydc-index.io`;
research hits `api.you.com`. The init wizard's You.com probe is billable.
You.com exposes no quota endpoint — `scoutline quota` reports no signal
for it.

### Using Linkup (Search, Reader, Research)

```bash
export LINKUP_API_KEY="your-linkup-key"
npx scoutline --provider linkup search "AI funding rounds" --topic news
npx scoutline --provider linkup read https://example.com/
npx scoutline --provider linkup research "Compare React vs Svelte for production"
```

Get your Linkup API key at: https://app.linkup.so

### Using Spider.cloud (Search, Reader, Crawl, Map)
```bash
export SPIDER_API_KEY="your-spider-key"
npx scoutline --provider spider search "AI funding rounds" --topic news
npx scoutline --provider spider read https://example.com/
npx scoutline --provider spider crawl https://example.com --limit 10
npx scoutline --provider spider map https://example.com
```
Get your Spider.cloud API key at: https://spider.cloud

### Using Kagi (Search)

```bash
export KAGI_API_KEY="your-kagi-key"
npx scoutline --provider kagi search "rust async runtime comparison"
npx scoutline --provider kagi search "AI policy" --topic news
```

Kagi reads the key from `KAGI_API_KEY` (legacy alias `KAGI_TOKEN`).
Search rides `GET /api/v1/search`; `--topic news` routes to
`GET /api/v0/enrich/news`. `doctor` probes the same v1 endpoint with
`limit=1`. Get your Kagi API key at: https://kagi.com/settings/api

### Using DeepSeek (Search and Reader)

```bash
export DEEPSEEK_API_KEY="your-deepseek-key"
npx scoutline search "TypeScript release notes" --provider deepseek --count 5
npx scoutline read https://example.com/article --provider deepseek
```

DeepSeek supports domain and date operators, with a 128-character final
query limit and at most 50 results. Reader returns Markdown. The init
wizard's DeepSeek key probe runs one search that can incur a charge. See the
[DeepSeek guide](docs/deepseek.md) for controls, timeouts, and billing.

## Installation

### As an Agent Skill

**OpenSkills** (universal — works with any AI coding agent):

```bash
npx openskills install vikasagarwal101/scoutline
```

### As a CLI Tool

```bash
npm i -g scoutline
scoutline --help
```

Or use directly with npx:

```bash
npx scoutline --help
```

## Provider Selection

Shared commands accept `--provider <zai|minimax|tavily|exa|brave|firecrawl|parallel|perplexity|jina|you|linkup|spider|bocha|searchapi|kagi|deepseek>`. (Science suppliers accept `--provider` only within `scoutline science ...`.) Resolution precedence:

1. Explicit `--provider` flag
2. `SCOUTLINE_PROVIDER` environment variable
3. For capability commands, the first configured, capable provider in `routing.<capability>`
4. Otherwise, quota-ranked configured providers that support the capability
5. Compatibility default `zai` when no configured provider supports the capability

Preflight checks capability before credentials. If Z.AI does not advertise
the capability (such as crawl, map, or research), the compatibility default
returns `UNSUPPORTED_CAPABILITY`. For advertised capabilities, missing Z.AI
credentials produce `CONFIGURATION_ERROR`.

`doctor` lists every provider; unpinned `quota` reports all configured providers.
These observational commands do not use routing or quota ranking to choose a supplier.

```bash
scoutline --provider minimax search "React 19 features"
scoutline --provider tavily research "Rust async runtime comparison"
SCOUTLINE_PROVIDER=minimax scoutline quota
```

Selecting a provider that doesn't support a capability auto-reroutes to the next eligible configured provider in registry order and emits a stderr notice (the default since 0.11.0). Pass `--no-fallback` (or set `SCOUTLINE_NO_FALLBACK=1`) to restore the previous strict `UNSUPPORTED_CAPABILITY` behavior for scripting or cost-sensitive workflows.

## Investigation (`investigate`)

Requirements investigations produce structured answers to declared fields; caller
investigations retain evidence for explicit follow-up rounds. Both can use a
native SystemOne semantic judge. OpenRouter Jev 1.14 is the default; select direct TypeSafe
with `SCOUTLINE_JUDGE=typesafe`. Explicit consent and the selected route’s own key
are required. Selected Liquid, Baseten, Nace and Perplexity decision models
are also available on OpenRouter. See [judge setup and migration](docs/configuration.md#investigation-judge).

When effective judge transmission is off and an eligible semantic field remains
unresolved for lack of a judge, requirements, caller start/continue, and
judge-backed workflows emit one stderr notice per run. Other partial reasons
keep their existing diagnostics, and stdout keeps its existing format and data.
An unresolved field can report `evidence_oversize` in place of `exhausted`
when at least one scoped URL was attempted and every attempted scoped URL
was rejected for exceeding the per-document byte ceiling. Retained scoped
evidence, evidence judged relevant, a failed read or search in scope, or no
attempted scoped URL keeps the existing reason.

Caller URL acquisition screens local hostname forms and non-public IP literals
before the reader callback; remote Reader Providers retain control of DNS and
redirects. Investigation input modes honor `--help`/`-h` before doing lane work.

Requirements/caller acquisition refuses HTTP redirects from supplier APIs.
The supplier's separate content-URL resolution and redirect handling remain delegated.

An interrupt during the quota-snapshot read of caller `start` or `continue`
reports `USER_CANCELLED` and exits 130 before dispatch.
Pre-dispatch caller cancellation reports an observed ownership-release failure;
state after process exit remains unknown. Interrupted starts can return a retained
reference in error help for intentional deletion.

Caller evidence pages retain known acquisition attribution across rounds. Late
invocation cancellation reports exit 130 while preserving inspectable committed work.

`scoutline investigate <question>` composes Scoutline's own capabilities into a local, transparent, cache-resumable pipeline ([ADR-0013](docs/adr/0013-local-investigation-pipeline.md)): plan sub-queries → fan-out search → Fusion merge → read the top `--sources` (default 5) → deterministic passage extraction → an EvidencePack. No provider-side job runs — distinct from Research, an opaque billed provider job. The pack is data, not prose: agents consume it directly, text output modes fall back to JSON, and `--synthesize` attaches an additive Z.AI brief for humans (Z.AI-only, absent by default). Sources surfaced but unread land in `coverage.unread` with a reason code — never silently dropped. On a fan-out, `coverage.arms` records each planned arm in plan order — `ok` with the rows it returned before fusion, or `dropped` with a closed reason code — so a dropped arm is visible in stdout and the saved pack while `coverage.armsUsed` stays the planned count. A dropped arm is a partial success (exit 0) only while another arm succeeded; if every arm fails, the run fails.

```bash
scoutline investigate "rust async runtime benchmarks"
scoutline investigate "rust async | rust tokio"          # pipes split explicit sub-queries
scoutline investigate "topic" --provider tavily,exa      # fan-out over both arms
scoutline investigate "topic" --context notes.md --synthesize
```

Sub-query planning precedence: explicit pipes (the `--merge` grammar) > `--context <path>` (a local notes file — it never leaves the machine) > deterministic templates of the bare question (original, key terms, overview/evidence/criticism; deduped, capped at 5). Search arm selection reuses search's fan-out activation tiers verbatim; per-source reads walk configured `reader`-capable suppliers in registry order independently of the search `--provider` pin and fall back across them on failure by default. Setting `--no-fallback`, `SCOUTLINE_NO_FALLBACK=1`, or `config.fallbackEnabled: false` keeps only the initial Reader (preserving same-provider retries) and records failed sources in `coverage.unread` (applicable to plain and `--verify` investigations). The cost notice states the arithmetic before any billable work: **N sub-queries × M arms billable searches + up to K sources** (per-source Reader retries and fallback attempts may bill more than one read). Warm re-runs replay the response cache (`coverage.cacheHits` reflects it).

`--verify` turns the positional into a statement: sentence-claims (≤ 8, fail-loud) are searched verbatim and matched to the extracted passages; the pack gains an additive `verify` block — per claim, a verdict (`corroborated` / `contradicted` / `unresolved`), graded evidence pointers, and a negation-cue count. Pointers emitted by `investigate --verify` are graded `anchored` (the passage carries the claim's opening term and capitalized names, every numeric literal of the claim as a whole literal, and a strict majority of the claim's non-copula terms) or `hint` (any lesser term overlap: a citable lead that never decides a verdict; legacy packs may omit `match`). Only anchored passages decide a verdict, so a claim whose evidence is all hints is `unresolved` with the hints kept; generic word overlap, a wrong opening term or capitalized name, or a wrong number cannot corroborate or contradict (a lowercase non-opening term is only weighed by the majority rule). Both verdicts are lexical hints, not entailment — `contradicted` only means an anchored passage carries a negation cue (fixed, versioned list). `--context` + `--verify` is a mode-conflict VALIDATION_ERROR.

## Saved Artifacts (`--save` + `history`)

Any provider-backed command (`search`, `read`, `crawl`, `map`, `research`, `investigate`, `science`, `repo`, `vision`) can save its result as a durable, clean report — content plus a request id, nothing else — while stdout stays exactly what it would be without the flag:

```bash
scoutline search "rust vs go" --save ~/report.json          # master copy + export copy
scoutline search "rust vs go" --save --save-format markdown # master only, human-readable
```

Reports live in the artifact store (`~/.scoutline/artifacts/`, override with `SCOUTLINE_ARTIFACTS_DIR`) and are joined to their run metadata (provider routing, redacted flags, versions) by request id in `index.json`. Saving to an existing path is refused unless `--save-force` is passed (`FILE_ERROR`, detected before any provider call). `--save-force` is a bare switch; `false` (in either form) and attached `=0`, `=no`, or `=off` are rejected case-insensitively. Detached `0`, `no`, and `off` remain positional arguments. `cache clear` and cache TTLs never touch saved artifacts.

```bash
scoutline history list --limit 5                    # newest saves, from the metadata log
scoutline history show 20260829T142233Z-7f3a        # metadata + report, joined
scoutline history stats                             # counts, bytes, span
```

### Search Fan-Out (multi-provider search)

For `search` only, one query can run across several providers in parallel and merge into a single deduplicated list ([ADR-0004](docs/adr/0004-multi-provider-search-fanout.md)). Activation tiers, highest precedence first:

1. `--provider tavily,exa` (comma list) or `--provider all` — fan-out on the listed providers; `all` expands to every configured search provider in registry order.
2. A single `--provider <id>` or `SCOUTLINE_PROVIDER` — single provider; an explicit pin, fan-out is ignored.
3. `scoutline config set fanout true` (no pin) — fan-out on `routing.search` when set, else every configured search provider. Default is **false**.
4. No pin and fan-out off — single provider via the standard selection order.

```bash
scoutline --provider tavily,exa search "rust async runtimes"
scoutline --provider all search "AI policy news"
scoutline config set fanout true    # standing preference (default off)
```

**Cost:** every search will bill ALL configured search providers — N arms = N billable calls (when `routing.search` is set, only the eligible routed providers — configured and search-capable — are billed; `config set fanout true` names exactly those). Arms run in parallel (one client each, pinned — no per-arm fallback); a provider that rejects a search control drops with a stderr notice and never fails the invocation. Results are deduplicated by canonical URL identity (scheme/host lowercased, default ports, fragments, trailing slashes, and `utm_*`/`fbclid` parameters removed — tracking names are matched after percent-decoding, the raw path and userinfo are preserved verbatim, and the original URLs are kept in output) with near-duplicate titles clustered to one representative, ranked by the configured fusion mode (default `rrf` — see Search Fusion below; `config set fusion occurrence` restores the legacy occurrence ordering), and each result carries `mergedFrom` listing the providers that returned it. `--merge` composes with fan-out: every arm runs every sub-query and occurrences span the arms × sub-queries grid. Disable the standing switch with `scoutline config set fanout false`.

**Ranking (fusion):** as of this release, merged lists — from fan-out and from `--merge` — no longer rank by raw occurrence count but by reciprocal rank fusion (Σ 1/(60 + rank) over every arm × sub-query occurrence; each row carries a fixed 3-decimal `fusionScore`, and near-duplicate cluster members travel on `clusterUrls`). If you need the old order back, `scoutline config set fusion occurrence` restores the pre-fusion ordering byte-for-byte (or set `SCOUTLINE_FUSION=occurrence` per invocation; the config key is `fusion`, default `rrf`).

### Batch Manifest Runner (distribution by default)

`scoutline batch` executes a strict schema-v1 JSON manifest of capability
operations (`search`, `read`, `research`, `repo`, `vision`, `crawl`, `map`)
through a bounded worker pool — the same handlers a direct call uses, forced
to data mode, with per-operation notices and errors captured per result.
Stdout carries exactly one write: the summary envelope. `results[]` keeps
manifest order regardless of completion order.

**Provider distribution is the default.** Unpinned operations are assigned
round-robin across configured, capable providers per capability group, in
registry order. `routing.<capability>` preferences are ignored inside batch —
all eligible providers participate; pin an operation (manifest `provider`
field) or the whole batch (`--provider`) to opt out of distribution. Search
fan-out is suppressed inside batch: every operation is assigned exactly one
provider and never fans out.

**Fallback is on by default, and a pin does not disable it.** Each operation
runs the same fallback chain a direct call uses, with its assignment as the
first candidate. An assigned provider that is not configured (possible for a
pin) may be skipped; an error eligible for fallback may also move the operation
to the next eligible configured provider in registry order. Validation and
unexpected errors do not trigger fallback. For `crawl`, `map`, and `research`
operations, the double-charge risk in the
troubleshooting guide applies per operation. Pass `--no-fallback` (or set
`SCOUTLINE_NO_FALLBACK=1`, or `config.fallbackEnabled: false`) to contact only
the assigned provider; its failure then fails the operation.

In every record, `resolvedProvider` is the initial assignment (pin or
distribution), including dry-run records and `--fail-fast` "not run" records.
It does not change when another provider serves the operation: a rescued
operation stays `ok: true`, and the provider that served it is named by the
`✓ <command> completed via <provider> (fallback)` notice in that record's
`stderr`.

```bash
scoutline batch manifest.json                        # distribute across providers
scoutline batch manifest.json --concurrency 2 --fail-fast
scoutline batch manifest.json --dry-run              # preview assignment; no transport
scoutline --provider tavily batch manifest.json      # pin the whole batch
scoutline --no-fallback batch manifest.json          # assigned provider only; no fallback
cat manifest.json | scoutline batch -                # manifest on stdin
```

`--dry-run` resolves every assignment and runs the pre-dispatch gates
(configured + capability-advertised) without contacting any provider,
touching the cache, or writing per-op output files. Optional per-op `output`
paths write captured stdout via temp-file + rename; `--fail-fast` stops
scheduling after the first failure (unscheduled operations are recorded).
Before a real run, every output parent (including the vision summary) must
be an owned Linux ext4 directory or safely masked VFAT directory, with
group/other write mode bits clear and an accessible pinned handle through
procfs. Ext4 stages are written inside a private child directory to retain
inherited ACLs; VFAT requires a file mask that blocks group/other writes.
Unsafe or unverifiable parents reject before provider work. A new vision `--out` directory is created
without group/other write permissions. Potentially case-equivalent ASCII names
are checked against directory policy: ext4 requires trusted e2fsprogs `lsattr` 1.47.2;
verified VFAT mount modes are also supported. Unknown policies and non-ASCII
name groups fail closed. Vision's summary is included in real-run destination
checks. Same-user and access outside the checked mode bits
must be cooperative; output paths and ancestors must remain stable. Because
VFAT 8.3 aliases cannot be verified, real runs refuse multiple destinations
in the same VFAT directory (including a vision summary). Live preflight may create and remove an empty
private directory. Dry runs skip policy probes and per-operation/summary
file writes, but vision `--out` still creates a missing directory.
On VFAT, real runs reject trailing-dot aliases using the mount's case mode.

`scoutline vision batch` runs many media inputs through the same runner: a
single-directory glob (`.jpg .jpeg .png .webp .pdf .mp4 .mov .m4v .avi .webm
.wmv`; the extension infers `video`, `extract-text` (`.pdf`), or `analyze`) or a one-vision-op
manifest, `{filename}`/`{filepath}` prompt substitution, sanitized per-input
result files plus `summary.json` under `--out` (required for more than one
input; the directory is created if missing), and distribution across
eligible vision providers (`--concurrency` default 1). Its records and
`summary.json` follow the same assignment, fallback, and `resolvedProvider`
rules as `scoutline batch`.

### Research Journal (always-on, local-only)

Every `search`, `read`, `research`, and `science` call — batch-driven ops included — appends a thin **journal entry** to the same artifact store as `--save`: query, provider, timestamp, a content hash, and the **skeleton** of the result (search: url+title list; read: url+title; research: citations). Bodies are never recorded — they live in the 24h response cache or in an explicit `--save` artifact — and a warm repeat (cache hit) appends only a tiny **repeat marker** — unless the journal holds no prior full entry under that cache key (journal-cold, e.g. after `history clear`), in which case the hit records a full entry instead. Entries are self-contained forever: `cache clear` never touches them, and nothing is ever re-fetched. Journaling changes no provider-call volume; the savings come from using `history recall` instead of re-running searches.

Warm web and science searches append a repeat marker only for a matching
full entry under the same cache key. Fan-out checks the latest such entry for
matching capability, recorded query, fan-out mode, supplier set, and ordered
merged results. A pinned search checks the recorded query and ordered results
of the latest single-provider entry for the same capability and effective
supplier. Without a match, the search records a full entry.

```bash
scoutline history recall "rust async"              # offline re-find over recorded skeletons
scoutline history recall "rust" --capability search --limit 5
scoutline history recall "state of ai" --as-of 2026-08-01   # what the journal knew then
scoutline history note --capability search "decided on tavily for finance"  # explicit entry
scoutline history note --capability search "chose Postgres" \
  --url https://example.com/report --title "Q3 report" --tags database,decision
scoutline history export                            # markdown dossier, provenance-cited
scoutline history list --kind journal               # journal entries only; --repeats shows markers
scoutline history clear                             # clears journal entries only
scoutline history clear --all                       # also wipes --save artifacts + masters
```

`history note` also accepts repeatable evidence pairs (`--url <url> [--title <title>]`) and `--tags a,b` to attach provenance and tags to the explicit entry.

`history recall --as-of <date>` and `history export --since <date>` accept ISO-8601 dates or digit-only epoch milliseconds from `0` through `8640000000000000`. An out-of-range epoch or an invalid calendar day in an ISO-shaped date returns `VALIDATION_ERROR`.

**Privacy**: the journal is local-only (`~/.scoutline/artifacts/` — the directory is created 0700 and the files inside 0600, never uploaded), and query text passes the configured-secrets redaction seam before it is written. Disclosure is one prompt in `scoutline init` (default: enabled, writing `"journal": true`); users who never run init get the enabled default too. Escape hatches: `--no-journal` on any single `search`/`read`/`research`/`science`/`investigate` call (rejected as `UNSUPPORTED_OPTION` everywhere else), or `config set journal false` / the init re-config menu to switch it off entirely. Science journaling follows the same warm/cold rules as web search.

### Process Isolation (`--isolated`)

`--isolated` runs in process-isolated state: unique artifacts namespace and per-process caches. Several `scoutline` processes sharing one home directory never read each other's caches or artifact stores — built for high-throughput headless concurrency. Pass the flag — `SCOUTLINE_ISOLATED=1` in the environment engages only part of the contract: the artifact store, the MCP client's tool and response caches, and `batch`'s per-op refusals honor the variable, but the capability response caches (main's factory), `watch`/`research`/`crawl`, and the shared-state skip key on the flag alone. Prefer `--isolated`.

What isolates: the response cache (`<cache root>/cache/isolated/<pid>-<token>/`), the tool-discovery cache (`<cache root>/tools/isolated/<pid>-<token>/`), and the `--save` artifact store (`<artifacts root>/isolated/<pid>-<token>/`). `<pid>` is an inspection hint; `<token>` is random per process for the CLI and fixed for the run (an embedder may supply its own), so processes that share a numeric PID (separate PID namespaces, or a reused PID) keep separate stores. The two cache subtrees stay inside their parent, so the usual LRU/TTL eviction bounds them while the process lives; isolated `--save` artifacts are durable and stay until removed by hand. A cache injected through the embedding API still wins over the isolated default, and shared-state persistence (usage ledger, quota snapshots, background quota refresh, the env-only `hintShown` marker) is skipped entirely.

Stateful commands refuse at parse time (`VALIDATION_ERROR`, exit 1) rather than run with silently broken state:

| Refused under `--isolated` | Why |
|---|---|
| `watch` (all subcommands) | Persistent snapshot ring plus a never-pruned change log under `SCOUTLINE_WATCH_DIR` |
| `research` | Async-job resume state under `SCOUTLINE_CACHE_DIR/research` |
| `crawl` | Async-job resume state under `SCOUTLINE_CACHE_DIR/crawl` |
| `batch` ops whose `command` is `research`/`crawl` | Rejected per op, naming the operation index |

`map` is allowed (synchronous, stateless). `research` and `crawl` are credit-intensive and resume an interrupted job instead of paying for a second one; that resume works by finding the job's state file under the shared cache root — exactly the shared state an isolated run must not touch. Bringing it under the per-pid contract would hide it from the next run and silently break the double-charge guard, so the rejection names the store and the remedy (`Drop --isolated to keep resume state.`) instead.

`cache stats` / `cache clear` / `cache prune` are non-isolated views — they skip the `isolated/` subdirectories, so a cleanup in one process never deletes another's in-flight entries. Nothing reclaims an isolated directory after its process exits: each isolated run leaves one directory per store behind until removed by hand. Isolated directories that earlier releases wrote under the bare `isolated/<pid>` name are not migrated, reopened, or deleted. See [docs/configuration.md](docs/configuration.md#process-isolation---isolated) for the full contract, including how to read a retained artifact store and remove old directories.

### Capability Matrix

| Capability | Z.AI | MiniMax | Tavily | Exa | Brave | Firecrawl | Parallel | Perplexity | Jina AI | You.com | Linkup | Spider.cloud | Bocha AI | SearchApi | Kagi | DeepSeek | Command |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---| --- |---|
| Search | Yes | Yes | Yes | Yes | Yes (web/news/video) | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Yes | `scoutline search` |
| Reader | Yes | No | Yes | Yes | No | Yes | Yes | No | Yes | Yes | Yes | Yes | No | No | No | Yes | `scoutline read` |
| Crawl | No | No | Yes | No | No | Yes (async) | No | No | No | No | No | Yes (sync) | No | No | No | No | `scoutline crawl` |
| Map | No | No | Yes | No | No | Yes | No | No | No | No | No | Yes | No | No | No | No | `scoutline map` |
| Research | No | No | Yes | Yes | No | No | Yes | Yes | Yes | Yes | Yes | No | No | No | No | No | `scoutline research` |
| Investigation | Yes | No | Yes | Yes | No | Yes | Yes | No | Yes | Yes | Yes | Yes | No | No | No | Yes | `scoutline investigate` (`--synthesize` Z.AI-only) |
| Vision (interpret-image) | Yes | Yes | No | No | No | No | No | No | No | No | No | No | No | No | No | No | `scoutline vision analyze` |
| Vision extract-text (GLM-OCR, PDF ≤50MB; exhaustion falls back to the vision model) | Yes | Yes (vision model) | No | No | No | No | No | No | No | No | No | No | No | No | No | No | `scoutline vision extract-text` |
| Quota | Yes | Yes | Yes | No | Yes (rate-limit window) | Yes (credits) | No | No | Yes (rate-limit telemetry, not spend) | No | Yes (credits) | Yes (credits) | No | Yes (credits) | No | No | `scoutline quota` |
| Diagnostics | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Yes | `scoutline doctor` |
| Repo exploration | Yes | No | No | No | No | No | No | No | No | No | No | No | No | No | No | No | `scoutline repo` |
| Raw tools | Yes | No | No | No | No | No | No | No | No | No | No | No | No | No | No | No | `scoutline tools` |
| Code Mode | Yes | No | No | No | No | No | No | No | No | No | No | No | No | No | No | No | `scoutline code` |

Code Mode `code run` and `code eval` return `CODE_EXECUTION_ERROR` with exit 1 for script syntax errors, uncaught errors, worker failures, and execution deadlines. The error uses the standard redacted stderr envelope in both normal and `--logs` modes; successful `--logs` output contains the result and captured console logs. Logs have a per-run limit and may be truncated without a marker.

`code run` accepts erasable TypeScript syntax in `.ts` files (for example, type annotations and interfaces); other files and `code eval` use JavaScript. It does not type-check, read tsconfig, transform enums, support JSX, or add import or module semantics. Use `code interfaces` to discover guest tool names.

In `.ts` files, code valid as JavaScript keeps JavaScript semantics. Code requiring type erasure must parse with Node's TypeScript parser; combinations it rejects, such as type annotations with legacy octal literals or `with`, are unsupported.

`scoutline code prompt` prints the guest prompt template. `--timeout <ms>` sets the execution budget for `code run` and `code eval` (default 30000; maximum 2147483647).

### Search Controls

`--topic <general|news|finance>` is accepted by every provider except Firecrawl, which rejects `finance` with `UNSUPPORTED_OPTION`. Tavily passes it natively; Z.AI, MiniMax, Bocha AI, Parallel AI, Perplexity, Jina AI, You.com, Linkup, Spider.cloud, and DeepSeek append a keyword to the query; Exa maps it to a category; Firecrawl maps `news` to a news source type; Brave routes `news` to a dedicated news endpoint; SearchApi.io routes `news` to the `google_news` engine; Kagi routes `news` natively to its enrich/news endpoint and appends a keyword for `finance`.

`--type <video>` is Brave-only (mutually exclusive with `--topic`).

`--domain` and `--recency` are honored by Z.AI, Tavily, Exa, Brave, Firecrawl, Parallel AI, Perplexity, and You.com (Brave maps `--domain` → `site:`, `--recency` → `freshness`; Parallel forwards both through `advanced_settings`; Perplexity forwards both as native search filters). Jina honors `--domain` (`X-Site`) but not `--recency`; Linkup honors both (`includeDomains`, `fromDate` date window); Spider.cloud honors both (`whitelist`, Google-style `tbs` filter). `--location` is honored by Z.AI, Brave (`country`), Parallel AI (`us` only), Jina (`gl`), You.com (`country`), Linkup (locale keyword appended to the query), and Spider.cloud (`country_code`); MiniMax rejects these controls. SearchApi.io honors `--domain` (a `site:` operator appended to the query), `--recency` (`time_period`), and `--location` (`gl`), and routes `--topic news` to the `google_news` engine (every other topic stays on the default `google` engine — no keyword appendage). Bocha AI honors `--domain` (`site:` prefix) and `--recency` (`freshness`) but rejects `--location`; Kagi honors `--domain` (`site:` prefix) but rejects `--recency` and `--location`. DeepSeek honors `--domain` (`site:` prefix) and `--recency` (`after:` UTC date) and rejects `--location`.

`--content-size` is a deliberate per-provider overload: `high` maps to Z.AI `content_size`, Tavily `search_depth=advanced`, Brave's LLM Context endpoint (extracted passages joined into summaries), and Parallel AI's per-result excerpt budget; Exa accepts it; Perplexity maps it to `search_context_size` (`high`→`high`, `medium`→`medium`); You.com maps it to an extraction mode (`full_page`/`highlights`); Firecrawl returns scraped markdown summaries (+1 credit/result); Linkup maps it to a `depth` search parameter (`high` -> `deep`); Spider.cloud pins the markdown `return_format` (the canonical payload is the observation); Bocha AI always pins a `summary: true` body flag (AI summaries in place of plain snippets); MiniMax, Jina, SearchApi.io, Kagi, and DeepSeek reject it (`UNSUPPORTED_OPTION`).

`--fields <a,b,c>` filters each JSON result object to an allowlist: only the named keys are emitted (for example `title,url`). It is applied after merge/fusion.

## Science

Keyless scholarly literature search and retrieval across five suppliers —
arXiv, OpenAlex, Crossref, PubMed, and Europe PMC. No API key is required:
the command dispatches credential-free (optional `OPENALEX_API_KEY` /
`NCBI_API_KEY` unlock higher rate limits).

Science supplier IDs in `--provider` and `SCOUTLINE_PROVIDER` are
case-insensitive and ignore surrounding whitespace. An explicit flag takes
precedence over the environment.
Supplier HTTP deadlines apply through response body reads.

```bash
scoutline science search "graph transformers" --year 2020:2024
scoutline science search "attention" --author Vaswani --provider crossref
scoutline science get 10.1038/nature12373
```

`science search <query>` fans out across all five suppliers by default
(`--provider <id>` pins one) and merges a deduplicated work list, with
`--author`, `--year`, `--venue`, and `--type` filters consumed only where
the supplier wire supports them. `science get <identifier>` fetches one
work by bare DOI, numeric PMID, or arXiv id. Both consult a 24h local
response cache keyed per supplier and request; `--no-cache` bypasses the
cache for one invocation. `science` is save-capable: `--save`,
`--save-format`, and `--save-force` work exactly as for the other
provider-backed commands.

`science search` fan-out save entries, including those for full artifacts created by
`--max-chars` compaction, record `provider.mode: "fanout"` and list the
contributing suppliers in `provider.arms`. One surviving supplier still counts
as fan-out.

Transient failures (timeouts, network errors,
5xx) retry once with jittered backoff that honors a supplier-sent
`Retry-After` / `X-RateLimit-Retry-After` / `X-RateLimit-Reset`
hint as a floor (capped at 8s);
supplier 429s surface as terminal quota errors (any retry hint is
informational), and cache-served runs still record journal warm-repeat
markers in `history`. Cache filenames admit dotted capability ids and
empty keyless credential fingerprints (ADR-0011), so `cache stats` and
`cache prune --provider/--capability` see science entries.

## Usage

The CLI is self-documenting. Use `--help` at any level:

```bash
scoutline --help              # All commands
scoutline fetch --help        # Direct HTTP retrieval (GET/POST, @file, --md5, --out)
scoutline archive --help      # Wayback index (cdx), replay (get), diff vs live (diff)
scoutline watch --help        # Keyless page monitoring (add / list / remove / run / feed)
scoutline search --help       # Search options
scoutline read --help         # Reader options
scoutline crawl --help        # Crawl options
scoutline map --help          # Map options
scoutline research --help     # Research options
scoutline vision --help       # Vision commands
scoutline batch --help        # Batch manifest runner (distribution by default)
scoutline repo --help         # GitHub repo commands
scoutline doctor --help       # Provider diagnostics (--health for live probe)
scoutline quota --help        # Plan usage
scoutline cache --help        # Local cache inspection, clearing, and pruning
```

### Examples

```bash
# Evidentiary Direct Retrieval (no AI credentials required)
scoutline fetch https://api.github.com/repos/nodejs/node --md5
scoutline fetch https://example.com/api -X POST --data @payload.json -H "Content-Type: application/json"
scoutline fetch https://example.com/api --method POST --header "Content-Type: application/json" --data @payload.json
scoutline fetch https://example.com/page --raw -A "my-agent/1.0"   # raw body, custom User-Agent
scoutline fetch https://example.com/doc.pdf --pdf text --out extracted.txt

# Temporal Archival (Wayback Machine)
scoutline archive cdx https://example.com/ --from 20200101 --limit 5
scoutline archive cdx https://example.com/ --status 200 --limit 5   # filter by HTTP status
scoutline archive get https://example.com/ --at 20210601000000 --raw
scoutline archive diff https://example.com/docs --since 30d   # snapshot vs live sections

```

`archive get` reports the timestamp and archive URL of the capture Wayback
serves after redirects. `--at` selects the requested replay. `--raw` replays
the decoded text with the capture's own trailing-newline state preserved when
`--raw` selects the output mode itself (no explicit `-O`); output redaction
still applies, so redacted output can differ from the served body, and a binary
capture reports a status line. An explicit `-O` still wins and keeps that
mode's ordinary presentation.
`archive diff` requires the served capture to be at or before `--since`,
including the exact boundary. Both commands fail when the final replay cannot
identify the capture.

```bash
# Page Monitoring (keyless, cron-friendly)
scoutline watch add https://example.com/changelog --name example-changelog
scoutline watch run example-changelog     # exit 0/1/2 — see table below
scoutline watch run example-changelog --timeout 60000   # per-tick live-fetch timeout (default 30000 ms)
scoutline watch run --all                 # worst result wins (2 > 1 > 0)
scoutline watch feed example-changelog --format rss
scoutline watch remove example-changelog --purge
```

### `watch run` exit codes (cron contract)

`watch run` is new public surface: its exit codes are the signal a cron
job or script consumes.

| Exit | Meaning |
|---|---|
| `0` | No change — the first run against a target establishes a baseline and also exits 0 |
| `1` | Change detected — including a permanent move (`moved`) to a new final URL |
| `2` | Fetch error (network failure, timeout, or HTTP >= 400), or output delivery failure. A fetch error does not advance the snapshot ring; output can fail after a snapshot advances, so a retry may not report the same change. |

Pending output drains without a deadline. A consumer that stays open without reading can hold the process open, so no exit code is reported until output drains or the stream fails.

`watch run --all` ticks every target concurrently (one shared `now`) and exits with the worst result
(`2 > 1 > 0`); each target's outcome is still in the report array. Plain
validation errors (unknown target, invalid flag values) keep the house
`VALIDATION_ERROR` behavior — exit 1 via the standard error contract,
not the tick-contract exit 1.

```bash
# Search
scoutline search "TypeScript best practices" --count 10
scoutline --provider tavily search "earnings call" --topic finance

# Reader
scoutline read https://docs.example.com/api
scoutline read https://example.com/long-article --max-chars 2000
scoutline --provider tavily read https://example.com/

# Crawl
scoutline crawl https://docs.example.com --depth 2 --breadth 10 --limit 20
scoutline crawl https://example.com --select-paths "/api/.*,/guide/.*" --exclude-paths "/blog/.*"
scoutline crawl https://docs.example.com --instructions "API reference pages only"
scoutline --provider tavily crawl https://docs.example.com --timeout 60  # shared CLI validates whole --timeout token (10-150s on Tavily; fractional values truncate to whole seconds)

# Map
scoutline map https://docs.example.com --depth 2 --breadth 10

# Research (credit-intensive — 4-250 credits per request)
scoutline research "Compare React vs Svelte for enterprise apps"
scoutline research "State of carbon capture 2025" --model pro

# Vision
scoutline vision analyze ./image.png "Describe this"
scoutline vision extract-text ./doc.pdf     # GLM-OCR (PDF <=50MB); PAYG exhaustion falls back to the vision model
scoutline vision diagnose-error ./error.png

# Repo
scoutline repo tree facebook/react
scoutline repo search vercel/next.js "app router"
scoutline repo brief facebook/react

# Diagnostics
scoutline doctor                      # full diagnostics
scoutline quota --all-providers       # every configured provider
scoutline cache stats                 # cache inventory
scoutline cache prune --older-than 24h   # delete cache entries older than 24h
```

## Output Format

Default output is **data-only JSON** for token efficiency. Use `--output-format` (`-O`) to switch:

| Mode | Behavior |
|---|---|
| `data` (default) | Raw JSON — no envelope |
| `json` | Envelope-wrapped: `{success, data, timestamp}` |
| `pretty` | Same as `json` with 2-space indent |
| `compact` | Condensed text (varies per command) |
| `markdown` | Formatted text for human reading |
| `refs` | Citation-style URLs only |
| `tty` | Terminal presentation (auto-selected on a TTY; also selectable via `-O tty`) |

The CLI waits without a deadline for pending output to drain. A consumer that stays open without reading can therefore hold the process open.

## JSON Error Envelope

When a command fails, Scoutline writes a JSON error envelope to stderr (data-only stdout is preserved). The shape is:

```json
{
  "success": false,
  "error": "Provider \"minimax\" does not support capability \"research\"",
  "code": "UNSUPPORTED_CAPABILITY",
  "help": "Use --provider <id> to select a Provider that supports this Capability, or remove --no-fallback to enable cross-Provider rerouting."
}
```

| Field | Type | Description |
|---|---|---|
| `success` | `false` | Always `false` on errors |
| `error` | `string` | Human-readable error message |
| `code` | `string` | Stable error code (see table below) |
| `help` | `string?` | Actionable next-step suggestion. Present for `UNSUPPORTED_CAPABILITY` and other typed errors that carry guidance. |
| `statusCode` | `number?` | HTTP status code when applicable (e.g. `401` for `AUTH_ERROR`, `429` for `QUOTA_ERROR`) |

**Stable error codes:**

| Code | Meaning |
|---|---|
| `AUTH_ERROR` | Credential missing, invalid, or expired |
| `API_ERROR` | Provider API returned an error status |
| `CONFIGURATION_ERROR` | Configuration issue (exit code 3) |
| `QUOTA_ERROR` | Provider quota exhausted |
| `UNSUPPORTED_CAPABILITY` | Provider does not advertise the requested capability |
| `UNSUPPORTED_OPTION` | Provider does not support a specific option for a capability |
| `VALIDATION_ERROR` | Invalid command-line input |
| `TIMEOUT_ERROR` | Request timed out |
| `NETWORK_ERROR` | Network connectivity failure |
| `USER_CANCELLED` | Explicit interruption (exit 130); the interrupted operation may still carry a reference |
| `UNKNOWN_ERROR` | Generic catch-all for unclassified errors (plain `Error` instances, unknown values passed through `formatErrorOutput`) |
| `FILE_ERROR` | File or media I/O error |

**Backwards compatibility:** the `help` field is additive (added in 0.14.0). Scripts that parse the JSON envelope and ignore unknown fields are unaffected. The `code` field remains stable across releases.

## Notes

- **Research** is credit-intensive (4-250 credits). Ctrl-C preserves the in-flight task — re-running the same command resumes polling instead of creating a new one. No double charge.
- **Doctor** output is at `schemaVersion: 2` with a `capabilityMatrix` field listing which providers support each capability.
- **Cache** lives at `~/.scoutline/` (`cache/` for responses, `tools/` for tool discovery). Research state files live at `~/.scoutline/research/`. Inspect, clear, or prune with `scoutline cache stats` / `scoutline cache clear` / `scoutline cache prune`. Clear is best effort: skipped removals can still exit 0, and counts and bytes include only files removed.
- `repo search` defaults to English. Use `--language zh` for Chinese.
- **Brave quota** reports a monthly rate-limit window (used/limit/remaining/%/reset) read from response headers, not spend or credits consumed. Brave uses metered billing, so it is **not** a budget signal — a prominent caveat prints to stderr.

## Repository Layout

```
├── docs/                   # User, contributor, and maintainer guides
├── packages/scoutline/     # npm package source
│   └── skills/scoutline/   # packages/scoutline/skills/scoutline — agent skill (SKILL.md), shipped in the package
└── .claude-plugin/         # Claude Code marketplace config
```

## Documentation

Detailed guides in [docs/](docs/README.md):

- [Architecture](docs/architecture.md) — Provider boundaries, capability contracts, execution model
- [Configuration](docs/configuration.md) — Environment variables, cache settings
- [Development](docs/development.md) — Build, test, contribute
- [Troubleshooting](docs/troubleshooting.md)

## Development

```bash
cd packages/scoutline
npm install
npm run build
npm test
```

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

Scoutline is licensed under [MIT](LICENSE). The [Code Mode prompt and interface formatter](packages/scoutline/src/lib/code-mode-interfaces.ts) are covered by [MPL-2.0](packages/scoutline/LICENSE-MPL-2.0).
