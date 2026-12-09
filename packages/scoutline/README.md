<h1 align="center">Scoutline</h1>

<p align="center">
  A command-line field kit for investigating web, repository, and visual sources.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/scoutline"><img src="https://img.shields.io/npm/v/scoutline.svg" alt="npm version"></a>
  <a href="#license"><img src="https://img.shields.io/badge/License-MIT%20%2B%20MPL--2.0-blue.svg" alt="Licenses: MIT and MPL-2.0"></a>
</p>

> Independently maintained by Vikas Agarwal. See [CREDITS.md](https://github.com/vikasagarwal101/scoutline/blob/main/CREDITS.md) for project attribution.

---

## Features

- **Vision** - Analyze images, screenshots, diagrams, charts, videos using GLM-5.3-Flash
- **Search** - Real-time web search with domain and recency filtering
- **Reader** - Fetch and parse web pages to markdown
- **Repo** - Search and read GitHub repository code via ZRead
- **Tools** - MCP tool discovery, schemas, and raw calls
- **Code Mode** - TypeScript tool chaining for agent automation. Two MCP tools that map to one Code Mode name fail discovery with `VALIDATION_ERROR` instead of sharing it
- **Provider selection** - Run shared capabilities through Z.AI, MiniMax, Tavily, Exa, Brave, Firecrawl, Parallel AI, Perplexity, Jina AI, You.com, Linkup, Spider.cloud, Bocha AI, SearchApi.io, Kagi, or DeepSeek
- **Usage ledger** - Local 90-day call-usage history per provider and capability (`scoutline usage`), counters only
- **Saved artifacts** - Durable clean reports from any provider-backed run (`--save`), content + request id only, plus a credential-free `scoutline history` inventory (list/show/stats/recall/export/note/clear)
- **Research journal** - Always-on local memory of every `search`/`read`/`research` call: thin skeletons (query, provider, url+title identity, content hash) recorded under `~/.scoutline/artifacts/` and re-found offline via `history recall`; opt out per call (`--no-journal`) or globally (`journal: false`)

Code Mode interfaces render property names, JSON enum literals and draft-07 tuple positions. Tuple `minItems` and `maxItems` are represented within the listed positions; `additionalItems: false` closes the tuple, while allowed additional items become a rest type. Bounds beyond the listed positions and other JSON Schema constraints are not fully modeled; interfaces are guidance, not validation. TypeScript object types are structural and do not enforce exact JSON object equality.

## Quick Start

```bash
export Z_AI_API_KEY="your-api-key"

npx scoutline --help
npx scoutline vision analyze ./screenshot.png "What errors do you see?"
npx scoutline search "React 19 new features" --count 5
```

Get your Z.AI API key at: https://z.ai/manage-apikey/apikey-list

To use MiniMax instead:

```bash
export MINIMAX_API_KEY="your-minimax-key"
npx scoutline --provider minimax search "latest LLM benchmarks"
```

To use Brave (Search: web, news, video):

```bash
export BRAVE_SEARCH_API_KEY="your-brave-key"
npx scoutline --provider brave search "AI policy news" --topic news
npx scoutline --provider brave search "rust async" --type video
```

To use Bocha AI (Search and Diagnostics):

```bash
export BOCHA_API_KEY="your-bocha-key"
npx scoutline --provider bocha search "AI policy news"
```

Get your Bocha AI API key at: https://open.bochaai.com/

To use Kagi (Search and Diagnostics):

```bash
export KAGI_API_KEY="your-kagi-key"
npx scoutline --provider kagi search "AI policy news"
npx scoutline --provider kagi search "AI policy" --topic news
npx scoutline doctor --provider kagi
```

Kagi reads the key from `KAGI_API_KEY` (legacy alias `KAGI_TOKEN`).
Search rides `GET /api/v1/search` (`Authorization: Bot <key>`);
`--topic news` routes to `GET /api/v0/enrich/news`.

Get your Kagi API key at: https://kagi.com/settings/api

To use DeepSeek (Search, Reader, and Diagnostics):

```bash
export DEEPSEEK_API_KEY="your-deepseek-key"
npx scoutline search "TypeScript release notes" --provider deepseek --count 5
npx scoutline read https://example.com/article --provider deepseek
```

DeepSeek limits the final search query to 128 Unicode characters and count
to 50. Domain and recency use query operators; location, content-size, and
video are unsupported. Reader returns Markdown. See the
[DeepSeek guide](https://github.com/vikasagarwal101/scoutline/blob/main/docs/deepseek.md).

When no search provider is configured and neither `--provider` nor
`SCOUTLINE_PROVIDER` is set, `search` and the plain, requirements-mode,
caller-assisted (`start`/`continue`), and workflow (`--workflow`
comparison/monitor/resolution) `investigate` paths report a setup hint before provider
dispatch. Request and contract validation still runs first. Run `scoutline
init` or set a provider API key. Under the same conditions, `doctor` shows the
hint and retains its provider matrix, with or without `--no-tools`.

### Interactive Onboarding (`scoutline init`)

Instead of exporting environment variables, run the interactive wizard to
record API keys in `~/.scoutline/config.json` (mode 0600):

```bash
scoutline init
```

The wizard walks you through a registry-derived provider checklist
(all 21 built-in registry entries — 16 Providers plus the five science
suppliers — rendered in registry order — equal
weight, none pre-checked), takes each key via
hidden input, and performs a single inline validation probe against an
ephemeral in-memory environment (the candidate key is never persisted or
written to `process.env` until the final atomic write). It also asks your
fallback preference and discloses credit costs before any paid probe.

If you already have a config, `init` opens a re-config menu (edit a key, add
or remove a provider, change the fallback preference, re-run the full
wizard, or cancel). For a corrupt `config.json`, `init` offers to back up
the live file and rewrite a fresh one — it is the recovery path.

Environment variables always take precedence over file keys at runtime
(`Z_AI_API_KEY` > `ZAI_API_KEY` > file key), so the wizard notes when an
imported env key will keep overriding the saved key.

Run `scoutline init --help` for the full lifecycle and exit-code reference.

### Agent Registration

During `scoutline init`, every supported agent tool detected under your home
directory (claude, opencode, codex, gemini, qwen, copilot) gets a confirm
prompt (default yes) to register scoutline. A detected `.cursor` home is
detected but unsupported — it is never prompted and never mentioned.
Registration combines a thin rules/context layer with a real-copy full agent
skill in each row's native locations.

The saved `gemini` target is an explicit compatibility choice spanning two
harnesses:

- **Gemini CLI:** Scoutline keeps the existing thin rule at
  `~/.gemini/rules/scoutline.md` and its import in `~/.gemini/GEMINI.md`, the
  documented global context file.
- **Antigravity App, IDE, and CLI:** Scoutline copies the full skill to
  `~/.gemini/config/skills/scoutline`, their documented shared global skill
  location. It does not claim Antigravity modular-rules delivery; those rules
  live under `~/.gemini/config/rules/`, not the existing Gemini CLI rule path.

Gemini CLI instead documents user skills at `~/.gemini/skills/` and
`~/.agents/skills/`; this target does not write a Gemini CLI skill copy to
either location. When Gemini CLI and Antigravity share one home, selecting
`gemini` therefore writes **one skill copy**, with no duplicate or conflicting
writes. Interactive detection probes `~/.gemini`; a fresh Antigravity
installation without that directory is not detectable by this home probe, so
run `scoutline init --register gemini` explicitly.

Choices persist to the additive `agentRules` config key; undetected tools
never prompt, and a version or rule-text drift triggers a silent lazy
refresh on the next CLI run (no re-prompt). Every shared-file mutation is
idempotent, atomic, and byte-preserving outside the managed region.

To register named agents without a TTY (for example in scripts or containers),
pass `--register <agents>` (comma-separated or repeated) for any supported
target (`claude`, `opencode`, `codex`, `gemini`, `qwen`, `copilot`):

```bash
scoutline init --register claude,codex
```

It reuses the same atomic/idempotent deploy engine and ownership rules, and
preserves existing providers, judge settings/consent, and unrelated `agentRules`
choices (while bare `scoutline init` remains the interactive TTY wizard).

Reversal is first-class:

```bash
scoutline init --unregister
```

It removes owned rule files and skill copies, strips pointer lines, marker
blocks, and JSON array entries in place, clears the stamp and `agentRules`
config key, and deletes the per-file `.scoutline-bak` backups. Those
backups are a **disaster recovery** escape hatch only — minted once on the
first mutation of a pre-existing file so you can manually recover if an
engine bug ever corrupts a file. Unregister never restores from them: your
own edits to shared files are preserved byte-for-byte by region stripping.

## Installation

### As an Agent Skill

**OpenSkills** (universal - works with any AI coding agent):

```bash
npx openskills install vikasagarwal101/scoutline
```

**Claude Code** (native skill marketplace):

```bash
claude skill install vikasagarwal101/scoutline --skill scoutline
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

Shared commands (`search`, `vision`, `quota`, `doctor`, `repo`) accept a global
`--provider <zai|minimax|tavily|exa|brave|firecrawl|parallel|perplexity|jina|you|linkup|spider|bocha|searchapi|kagi|deepseek>` flag. Resolution precedence:

1. Explicit `--provider <zai|minimax|tavily|exa|brave|firecrawl|parallel|perplexity|jina|you|linkup|spider|bocha|searchapi|kagi|deepseek>` on the command line
2. `SCOUTLINE_PROVIDER` environment variable
3. Per-capability **routing table** (`config.json` `routing` key; the first
   configured, capable provider in the list wins — over quota ranking)
4. Quota-ranked pick among configured, capable providers (registry-order tiebreak)

Set a standing preference once and skip per-command flags:

```bash
scoutline config set routing.search tavily,brave   # search prefers Tavily, then Brave
scoutline config set routing.crawl firecrawl
scoutline config get routing                       # view the effective table
```

Examples:

```bash
# 1. Flag wins over everything
scoutline --provider minimax search "React 19 features"

# 2. Environment variable when no flag is supplied
export SCOUTLINE_PROVIDER=minimax
scoutline quota

# 3/4. Routing table, then quota-ranked pick, when nothing is supplied
scoutline search "TypeScript best practices"
```

Provider selection is **never** inferred from which credentials are present;
empty credentials leave the Provider unconfigured and shared capabilities will
fail with `AUTH_ERROR` or `CONFIGURATION_ERROR`. Unknown Provider IDs fail
fast with `VALIDATION_ERROR`.

`scoutline search`, `scoutline vision`, `scoutline quota`, `scoutline doctor`,
**`scoutline repo`**, and **`scoutline read`** participate in Provider
selection. `scoutline tools`, `scoutline tool`, `scoutline call`, and
`scoutline code` accept the flag but ignore it; they remain Z.AI-only.

**Provider fallback is always-on by default** (0.11.0+). When the
selected provider does not advertise the capability (for example,
MiniMax does not advertise `repository-exploration` or `reader`) or
fails at runtime, Scoutline emits a stderr notice and silently
reroutes to the next eligible configured provider in registry order
`[zai, minimax, tavily, exa, brave, firecrawl, parallel, perplexity, jina, you, linkup, spider, bocha, searchapi, kagi, deepseek, arxiv, openalex, crossref, pubmed, europepmc]`. Pass `--no-fallback`
(or set `SCOUTLINE_NO_FALLBACK=1`) to restore the previous strict
single-provider, fail-loud behavior for scripting or cost-sensitive
workflows. See
[`docs/adr/0002-provider-fallback.md`](https://github.com/vikasagarwal101/scoutline/blob/main/docs/adr/0002-provider-fallback.md)
for the rationale
and the accepted async double-charge risk on `crawl` / `map` /
`research`.

### Search Fan-Out (multi-provider search)

For `search` only, one query can run across several providers in parallel
and merge into a single deduplicated list
([ADR-0004](https://github.com/vikasagarwal101/scoutline/blob/main/docs/adr/0004-multi-provider-search-fanout.md)).
Activation tiers, highest precedence first:

1. `--provider tavily,exa` (comma list) or `--provider all` — fan-out on
   the listed providers; `all` expands to every configured search
   provider in registry order.
2. A single `--provider <id>` or `SCOUTLINE_PROVIDER` — single provider;
   an explicit pin, fan-out is ignored.
3. `scoutline config set fanout true` (no pin) — fan-out on
   `routing.search` when set, else every configured search provider.
   Default is **false**; remove the standing switch with
   `scoutline config unset fanout`.
4. No pin and fan-out off — single provider via the standard selection
   order.

```bash
scoutline --provider tavily,exa search "rust async runtimes"
scoutline --provider all search "AI policy news"
scoutline config set fanout true    # standing preference (default off)
scoutline config unset fanout       # remove the standing switch
```

**Cost:** every search will bill ALL configured search providers — N arms
= N billable calls (when `routing.search` is set, only the eligible
routed providers — configured and search-capable — are billed;
`config set fanout true` names exactly those). Arms run in parallel (one client each,
pinned — no per-arm fallback); a provider that rejects a search control
drops with a stderr notice and never fails the invocation. Results are
deduplicated by canonical URL identity (scheme/host lowercased, default
ports, fragments, trailing slashes, and `utm_*`/`fbclid` parameters
removed — tracking names are matched after percent-decoding, the raw path
and userinfo are preserved, and the original URLs are kept in output),
ranked by cross-provider occurrences, and each result carries `mergedFrom`
listing the providers that returned it. `--merge` composes with fan-out:
every arm runs every sub-query and occurrences span the arms ×
sub-queries grid. Disable the standing switch with
`scoutline config set fanout false`.

**Ranking (fusion):** as of this release, merged lists — from fan-out
and from `--merge` — no longer rank by raw occurrence count but by
reciprocal rank fusion (Σ 1/(60 + rank) over every arm × sub-query
occurrence; each row carries a fixed 3-decimal `fusionScore`, and
near-duplicate cluster members travel on `clusterUrls`). If you need
the old order back, `scoutline config set fusion occurrence` restores
the pre-fusion ordering byte-for-byte (or set `SCOUTLINE_FUSION=occurrence`
per invocation; the config key is `fusion`, default `rrf`).

### Local Context (`--context` / `--context-stdin`)

Steer `research` and `search` with a local notes file (markdown headings and
question lines; max 256 KiB, text only — NUL-byte detection rejects binary
input). `--context <path>` reads a file; `--context-stdin` reads the same
content from standard input. The two flags are mutually exclusive.

```bash
scoutline research "quokka conservation" --context notes.md             # organize (default)
scoutline research "quokka conservation" --context notes.md --context-mode bias
cat notes.md | scoutline research "quokka conservation" --context-stdin
scoutline search "rust async" --context notes.md
```

**Research modes** (`--context-mode organize | bias | both`): `organize`
(the default) re-presents the provider's report following your file's
headings — a purely local reordering, so the wire request and the response
cache key are untouched. `bias` (and `both`) append a capped
`(focus: ...)` term segment to the query before it is sent: that segment is
derived from your file and is what leaves your machine under those modes —
and it changes the cache key, so each mode is a separate (paid) job. The
resume command printed after an interrupt carries your context flags; with
`--context-stdin` you must re-pipe the same content unchanged.

**Search derivation**: `search --context` derives up to 8 sub-queries from
the file's headings and questions, always keeps your original query first,
and merges and dedupes all results. What leaves your machine under
`search --context`: the derived sub-query strings themselves become the
search queries — the file is never sent. Under fan-out this multiplies
cost (N sub-queries × M arms = N×M billable searches, disclosed once on
stderr). `--context` and `--context-stdin` are mutually exclusive with `--merge`.

**Privacy boundary**: parsed file content crosses the network in exactly
two shapes — the research `bias`/`both` focus segment and the
search-derived sub-query strings. Everything else stays local: `organize`
sends nothing derived, JSON outputs record only counts, the source path,
and a SHA-256 of the content, and no heading, question, term, or file byte
appears in notices or logs. Without these flags, `research` and `search`
output is byte-identical to previous releases.

### Saved Artifacts (`--save` + `history`)

Any provider-backed command (`search`, `read`, `crawl`, `map`, `research`, `repo`, `vision`, `science`, `investigate`) accepts `--save [<path>]`: after a successful run it writes a durable **clean report** — content plus a request id, nothing else — while stdout stays byte-identical. The master copy always lands in the artifact store (`~/.scoutline/artifacts/`, override `SCOUTLINE_ARTIFACTS_DIR`); `--save <path>` additionally writes an export copy (refused on an existing target unless `--save-force`). `--save-force` is a bare switch; `false` (in either form) and attached `=0`, `=no`, or `=off` are rejected case-insensitively. Detached `0`, `no`, and `off` remain positional arguments. Reports are redacted through the same seam as stdout and never touched by `cache clear` or TTLs. `scoutline history list/show/stats` is the credential-free, fail-open inventory over the store's `index.json` metadata log, joined to reports by request id.

### Exa research recovery

Exa research leaves unreadable, malformed, or mismatched resume records in
place and stops the Exa attempt before sending a new create request. If this
happens, stop other runs of the same request, restore read access or a known-good
copy of the matching record, and keep any adjacent Exa recovery receipts.
Use `--no-fallback` to surface the Exa `API_ERROR` without a request to another
provider. If the saved state cannot be repaired, keep a backup and use a known
run ID to retrieve that run from Exa before deciding whether to start fresh.
Exa's resume-state directory requires a filesystem with hard links and atomic
rename. Exa cannot save an accepted ID if publication fails before it becomes
visible, for example on an unsupported filesystem or if the process exits
before recording the response. If directory sync fails after publication,
Exa warns and continues
with the visible record. A power loss can still lose that record.
Obsolete receipts can remain until a later admission successfully
reconciles the same request and credential. Rotating the Exa key changes the
identity, so runs with the new key leave receipts from the previous key in place.

A replacement admitted during 404 recovery can publish only into the exact
predecessor's active intent. If terminal cleanup retires that intent before the
accepted ID is recorded, that late response may be polled by its original
invocation but is not saved for resume. Existing flat receipts remain readable
when their predecessor is still saved. Older concurrent writers using the flat
receipt format do not participate in the intent retirement protocol.

A crash can leave a staging file behind. Staging files are ignored during
recovery. The runner does not sweep them by suffix because another live process
can still be writing one.

### Research Journal (always-on, local-only)

Every `search`, `read`, and `research` call — batch-driven ops included —
appends a thin **journal entry** to the same store: query, provider,
timestamp, a content hash, and the **skeleton** of the result (search:
url+title list; read: url+title; research: citations). Result bodies are
never recorded — they live in the 24h response cache or in an explicit
`--save` artifact — and a warm repeat (cache hit) appends only a tiny
**repeat marker**, unless the journal holds no prior full entry under
that cache key (journal-cold, e.g. after `history clear`), in which case
the hit records a full entry instead. Entries are self-contained forever:
`cache clear` never
touches them and nothing is ever re-fetched. Journaling changes no
provider-call volume; savings come from using `history recall` instead of
re-running searches.

Warm web and science searches append a repeat marker only for a matching
full entry under the same cache key. Fan-out checks the latest such entry for
matching capability, recorded query, fan-out mode, supplier set, and ordered
merged results. A pinned search checks the recorded query and ordered results
of the latest single-provider entry for the same capability and effective
supplier. Without a match, the search records a full entry.

```bash
scoutline history recall "rust async"              # offline re-find over skeletons
scoutline history recall "rust" --capability search --limit 5
scoutline history recall "state of ai" --as-of 2026-08-01   # what the journal knew then
scoutline history note --capability search "decided on tavily for finance"  # explicit entry
scoutline history export                            # markdown dossier, provenance-cited
scoutline history list --kind journal               # journal entries only; --repeats shows markers
scoutline history clear                             # clears journal entries only
scoutline history clear --all                       # also wipes --save artifacts + masters
```

`history recall --as-of <date>` and `history export --since <date>` accept ISO-8601 dates or digit-only epoch milliseconds from `0` through `8640000000000000`. An out-of-range epoch or an invalid calendar day in an ISO-shaped date returns `VALIDATION_ERROR`.

**Privacy**: the journal is local-only (`~/.scoutline/artifacts/` — the
directory is created 0700 and the files inside 0600, never uploaded), and
query text passes the configured-secrets redaction seam before it is written. Disclosure is one prompt in
`scoutline init` (default: enabled, writing `"journal": true`); users who
never run init get the enabled default too. Escape hatches: `--no-journal`
on any single `search`/`read`/`research` call, and on `science`/`investigate`
(which journal their underlying ops), rejected as `UNSUPPORTED_OPTION` on
every other command; `scoutline config set journal false` (or the init
re-config menu) stops it entirely.

Scale note: the journal shares `index.json` with `--save` and appends
rewrite the whole log under a write lock. Measured appends stay well under
100ms through ~20k entries; segmented-log/compaction is the named future
policy for larger journals.

### Process Isolation (`--isolated`)

`--isolated` runs in process-isolated state: unique artifacts namespace
and per-process caches. Several `scoutline` processes sharing one home
directory never read each other's caches or artifact stores — built for
high-throughput headless concurrency. Pass the flag — `SCOUTLINE_ISOLATED=1`
in the environment engages only part of the contract: the artifact
store, the MCP client's tool and response caches, and `batch`'s per-op
refusals honor the variable,
but the capability response caches (main's factory) and `watch`/
`research`/`crawl` do not. Prefer `--isolated`.

| Refused under `--isolated` | Why |
| --- | --- |
| `watch` (all subcommands) | Persistent snapshot ring + never-pruned change log |
| `research` | Async-job resume state under `SCOUTLINE_CACHE_DIR/research` |
| `crawl` | Async-job resume state under `SCOUTLINE_CACHE_DIR/crawl` |
| `batch` ops whose `command` is `research`/`crawl` | Rejected per op, naming the index |

`map` is allowed (synchronous, stateless). `research` and `crawl` are
credit-intensive and resume an interrupted job instead of paying for a
second one; that resume works by finding the job's state file under the
shared cache root — exactly the shared state an isolated run must not
touch. Bringing it under the per-pid contract would hide it from the next
run and silently break the double-charge guard, so the rejections name the
store and the remedy (`drop --isolated to keep resume state`) instead of
running with silently broken state.

What isolates: the response cache
(`<cache root>/cache/isolated/<pid>-<token>/`), the tool-discovery cache
(`<cache root>/tools/isolated/<pid>-<token>/`), and the `--save` artifact
store (`<artifacts root>/isolated/<pid>-<token>/`). `<pid>` is an
inspection hint; `<token>` is random per process for the CLI and fixed for
the run (an embedder may supply its own), so processes that share a
numeric PID (separate PID namespaces, or a reused PID) keep separate
stores. The two cache subtrees stay inside their parent so the usual
LRU/TTL eviction bounds them while the process lives; isolated `--save`
artifacts are durable and stay until removed by hand. A cache injected
through the embedding API still wins over the isolated default, and
shared-state persistence (usage ledger, quota snapshots, background
quota refresh) is skipped entirely.

`cache stats`/`clear`/`prune` are non-isolated views — they skip the
`isolated/` subdirectories, so a cleanup in one process never deletes
another's in-flight entries. Nothing reclaims an isolated directory after
its process exits: each isolated run leaves one directory per store behind
until removed by hand. Isolated directories that earlier releases wrote
under the bare `isolated/<pid>` name are not migrated, reopened, or
deleted. See
[docs/configuration.md](https://github.com/vikasagarwal101/scoutline/blob/main/docs/configuration.md#process-isolation---isolated)
for the full contract.

## Capability Matrix

The matrix below is generated from the production provider registry
(`packages/scoutline/src/providers/registry.ts`) and reflects the
release-shipped capability advertisements; the registry order is
`[zai, minimax, tavily, exa, brave, firecrawl, parallel, perplexity, jina, you, linkup, spider, bocha, searchapi, kagi, deepseek, arxiv, openalex, crossref, pubmed, europepmc]`.
The matrix columns cover the shared-capability providers — the five
keyless science suppliers (arXiv, OpenAlex, Crossref, PubMed, Europe
PMC) serve only `scoutline science ...` and `doctor` (see the Science
section). The exact same `descriptor.capabilities()` set drives
executor preflight, Provider selection, and `doctor`.

| Capability | Z.AI | MiniMax | Tavily | Exa | Brave | Firecrawl | Parallel | Perplexity | Jina AI | You.com | Linkup | Spider.cloud | Bocha AI | SearchApi | Kagi | DeepSeek | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `search` | Yes | Yes | Yes | Yes | Yes (incl. `type: "video"`) | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Parallel (declarative semantic), Jina (neural web search) |
| `vision.interpret-image` (analyze) | Yes | Yes | No | No | No | No | No | No | No | No | No | No | No | No | No | No | Provider-specific media limits; uncached |
| `vision.ui-artifact` (ui-to-code) | Yes | Available | No | No | No | No | No | No | No | No | No | No | No | No | No | No | Live-attested; conformance-gated |
| `vision.extract-text` | Yes (GLM-OCR engine: PDF ≤50MB, images ≤10MB, content-hash cached; exhaustion falls back to the vision model) | Pending | No | No | No | No | No | No | No | No | No | No | No | No | No | No | Implemented, pending live conformance |
| `vision.diagnose-error` | Yes | Available | No | No | No | No | No | No | No | No | No | No | No | No | No | No | Live-attested; conformance-gated |
| `vision.diagram` | Yes | Pending | No | No | No | No | No | No | No | No | No | No | No | No | No | No | Implemented, pending live conformance |
| `vision.chart` | Yes | Pending | No | No | No | No | No | No | No | No | No | No | No | No | No | No | Implemented, pending live conformance |
| `vision.diff` (image diff) | Yes | No | No | No | No | No | No | No | No | No | No | No | No | No | No | No | Z.AI-only (never MiniMax-claimable) |
| `vision.video` | Yes | No | No | No | No | No | No | No | No | No | No | No | No | No | No | No | Z.AI-only (never MiniMax-claimable) |
| `quota` | Yes | Yes | Yes | No | Yes | Yes (USD balance) | No | No | Yes (rate-limit telemetry, not spend) | No | Yes (credits) | Yes (credits) | No | Yes (credits) | No | No | Normalized `QuotaDashboard` (ADR-0001) |
| `diagnostics` (`doctor`) | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Lists every Provider; probes configured |
| `read` (Reader) | Yes | **No** | Yes | Yes | No | Yes | Yes | No | Yes | Yes | Yes | Yes | No | **No** | No | Yes | Parallel (Extract API), Jina, You.com, Linkup, and Spider.cloud add Reader support |
| `crawl` | **No** | **No** | Yes | No | No | Yes (async) | No | No | No | No | No | Yes (sync) | No | **No** | No | No | Tavily sync; Firecrawl async (resumable after Ctrl-C) |
| `map` | **No** | **No** | Yes | No | No | Yes | No | No | No | No | No | Yes | No | **No** | No | No | URL-set discovery; no per-page content |
| `research` | **No** | **No** | Yes | Yes | **No** | **No** | Yes | Yes | Yes | Yes | Yes | No | No | **No** | No | No | Tavily, Exa, Parallel, Perplexity (Agent API `high` preset), Jina DeepSearch, You.com, and Linkup research report synthesis |
| `investigation` (EvidencePack) | Yes | **No** (no reader) | Yes | Yes | **No** (no reader) | Yes | Yes | **No** (no reader) | Yes | Yes | Yes | Yes | **No** (no reader) | **No** (no reader) | **No** (no reader) | Yes | Provider-composed — supplied by the search+reader supplier union (Z.AI, Tavily, Exa, Firecrawl, Parallel, Jina AI, You.com, Linkup, Spider.cloud, DeepSeek); `--synthesize` is Z.AI-only |
| `repo search` / `repo read` / `repo tree` / `repo brief` | Yes | **No** | **No** | **No** | **No** | **No** | **No** | **No** | **No** | No | No | No | No | No | No | No | Participates in selection; only Z.AI supplies `repository-exploration` |
| `tools`, `tool`, `call` (Raw tools) | Yes | No | No | No | No | No | No | No | No | No | No | No | No | No | No | No | Z.AI-only; accepts but ignores `--provider` |
| `code` (Code Mode) | Yes | No | No | No | No | No | No | No | No | No | No | No | No | No | No | No | Z.AI-only; accepts but ignores `--provider` |

Code Mode `code run` and `code eval` return `CODE_EXECUTION_ERROR` with exit 1 for script syntax errors, uncaught errors, worker failures, and execution deadlines. The error uses the standard redacted stderr envelope in both normal and `--logs` modes; successful `--logs` output contains the result and captured console logs. Logs have a per-run limit and may be truncated without a marker.

`code run` accepts erasable TypeScript syntax in `.ts` files (for example, type annotations and interfaces); other files and `code eval` use JavaScript. It does not type-check, read tsconfig, transform enums, support JSX, or add import or module semantics. Use `code interfaces` to discover guest tool names.

In `.ts` files, code valid as JavaScript keeps JavaScript semantics. Code requiring type erasure must parse with Node's TypeScript parser; combinations it rejects, such as type annotations with legacy octal literals or `with`, are unsupported.

Media limits for general single-image interpretation:

| Provider | Formats | Maximum |
| --- | --- | --- |
| Z.AI | JPG, JPEG, PNG | 5 MiB |
| MiniMax | JPG, JPEG, PNG, WebP | 50 MiB |

Vision analyze-family results are never written to the shared response cache. Exception: `extract-text`'s GLM-OCR arm is adapter-side content-hash cached for 24 h.

### Specialized MiniMax Vision Mappings

The five specialized MiniMax Vision operations (`ui-artifact`,
`extract-text`, `diagnose-error`, `diagram`, `chart`) are **implemented**
in this release. Each operation has a dedicated prompt-composition Module
under `packages/scoutline/src/providers/minimax/vision-mappings/` and a
generated mapping revision committed to source.

Runtime support for these operations is gated by the compiled conformance
registry (`src/providers/minimax/vision-conformance.ts`). A specialized
operation is only routable through MiniMax when **every** condition holds:

- offline conformance state is `pass`,
- live conformance state is `pass`,
- a sanitized compiled attestation matches the operation, fixture version,
  Implementation identity, and generated mapping revision.

In the current release, `ui-artifact`, `extract-text`, `diagnose-error`, and
`diagram` have offline `pass`, live `pass`, and compiled attestations —
they are **supported at runtime** through MiniMax. The remaining operation
(`chart`) has offline `pass` and live `pending`; it is **unsupported at
runtime** through MiniMax (its fixture image has a rotated, low-resolution
Y-axis label that VLMs read inconsistently — a fixture-image-quality
blocker, not an evaluator issue). By default (0.11.0+), an explicit
MiniMax selection for `chart` emits a stderr notice and auto-reroutes
to Z.AI, which supports every specialized operation. Under
`--no-fallback` the preflight surfaces `UNSUPPORTED_CAPABILITY` for
MiniMax before credentials, media, transport, cache, or any other
Provider is touched (FR-023, FR-024). Pass `--no-fallback` to restore
the previous strict single-provider behavior.

No environment variable, flag, or configuration value can promote a
mapping to supported. Support is driven exclusively by the compiled
registry state.

#### Enabling live support

Live support is gated on a per-operation live attestation. The
attestation script requires explicit opt-in and `MINIMAX_API_KEY`:

```bash
SCOUTLINE_LIVE_TESTS=1 node scripts/attest-minimax-vision.mjs --operation chart
```

Replace `chart` with `ui-artifact`, `extract-text`, `diagnose-error`,
or `diagram`. The script runs one fixture against the live Provider,
evaluates the semantic assertions in memory, and either:

- writes a sanitized attestation entry to
  `src/providers/minimax/vision-attestations.ts`, flips the registry's
  `live` state to `pass`, and verifies runtime support becomes `true`;
  OR
- sets the registry's `live` state to `fail` if the semantics do not
  hold. No success attestation is written and the mapping remains
  unsupported.

The next `npm run build` recompiles the registry with the new
attestation and the operation becomes routable through MiniMax.

Help text, `doctor`, and the Adapter's descriptor metadata all derive
from the same registry, so once a mapping is promoted it appears on
every runtime surface automatically — there is no second support list
to update.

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
the supplier wire supports them (rejected with `UNSUPPORTED_OPTION`
elsewhere — never silently dropped). `science get <identifier>` fetches
one work by bare DOI, numeric PMID, or arXiv id.

`science search` fan-out save entries, including those for full artifacts created by
`--max-chars` compaction, record `provider.mode: "fanout"` and list the
contributing suppliers in `provider.arms`. One surviving supplier still counts
as fan-out.

### Investigation (`investigate`)

`scoutline investigate <question>` runs a local, transparent,
cache-resumable pipeline ([ADR-0013](https://github.com/vikasagarwal101/scoutline/blob/main/docs/adr/0013-local-investigation-pipeline.md)):
plan sub-queries → fan-out search → Fusion merge → read the top
`--sources` (default 5) → deterministic passage extraction → an
EvidencePack (`schemaVersion` 1). No provider-side job runs — distinct
from Research, an opaque billed provider job. The pack is data, not
prose: agents consume it directly and text output modes fall back to
JSON (agent-synthesis is the default; you write the prose). Warm re-runs
replay the response cache (`coverage.cacheHits` reflects it).

```bash
scoutline investigate "rust async runtime benchmarks"
scoutline investigate "rust async | rust tokio"    # pipes split explicit sub-queries
scoutline investigate "topic" --provider tavily,exa --sources 8
scoutline investigate "topic" --max-chars 20000 --synthesize
```

Sub-query planning precedence: explicit pipes (the `--merge` grammar) >
`--context <path>` (a local notes file — it never leaves the machine,
only the derived sub-query strings are searched) > deterministic
templates of the bare question (original, key terms,
overview/evidence/criticism; deduped, capped at 5). Search arm selection
reuses search's fan-out activation tiers verbatim (comma-list/`all`
fan-out, single pin, `config set fanout true`). Per-source reads walk
configured `reader`-capable suppliers in registry order independently of
the search `--provider` pin and fall back across them on failure by
default; `--no-fallback`, `SCOUTLINE_NO_FALLBACK=1`, or
`config.fallbackEnabled: false` restricts each read to the initial
Reader (preserving same-provider retries) and records failures in
`coverage.unread` for both plain and `--verify` runs. Cost is stated in
one stderr notice before any billable work: N sub-queries × M arms
billable searches + up to K sources (per-source Reader retries and
fallback attempts may bill more than one read).

Controls: `--sources <n>`, `--max-chars <n>` (passages trim first, late
sources drop; once one source or none is left, whole passages take over as far as
the budget allows while preserving at least as much quoted text. This
applies to plain packs. `--verify` keeps the ladder's trimmed passages; the full untrimmed pack is
saved and recoverable via `scoutline history show <ref>`), `--no-cache`,
`--no-journal`,
`--no-fallback`, `--save`, `--isolated`. Sources surfaced but unread land
in `coverage.unread` with a reason code — never silently dropped. On a fan-out, `coverage.arms`
records each planned arm in plan order — `ok` with the rows it returned
before fusion, or `dropped` with a closed reason code — so a dropped arm
is visible in stdout and the saved pack while `coverage.armsUsed` stays
the planned count. A dropped arm is a partial success (exit 0) only
while another arm succeeded; if every arm fails, the run fails.
`--synthesize` attaches an
additive `brief` via Z.AI chat (Z.AI-only; absent by default; a
synthesis failure is the run's terminal error, never a degraded pack).
`--depth`, `--arms`, and `--budget-tokens` are rejected with
`VALIDATION_ERROR` by design.

`--verify` turns the positional into a statement: sentence-claims
(≤ 8, fail-loud) are searched verbatim and matched to the extracted
passages; the pack gains an additive `verify` block — per claim, a
verdict (`corroborated` / `contradicted` / `unresolved`), graded
evidence pointers, and a negation-cue count. Pointers emitted by
`investigate --verify` are graded `anchored` (the passage carries the
claim's opening term and capitalized names, every numeric literal of
the claim as a whole literal, and a strict majority of the claim's
non-copula terms) or `hint` (any lesser term overlap: a citable lead
that never decides a verdict; legacy packs may omit `match`). Only
anchored passages decide a verdict, so a claim whose evidence is all
hints is `unresolved` with the hints kept; generic word overlap, a
wrong opening term or capitalized name, or a wrong number cannot
corroborate or contradict (a lowercase non-opening term is only weighed
by the majority rule). Both verdicts are lexical hints, not entailment
— `contradicted` only means an anchored passage carries a negation cue
(fixed, versioned list). `--context` + `--verify` is a mode-conflict
VALIDATION_ERROR.

#### Requirements mode (EXPERIMENTAL)

`investigate --requirements <path|->` (or `--requirements-json
'<json>'`) runs the requirements-driven investigation engine instead of
the EvidencePack pipeline: the document declares the authoritative
question, scope tokens, and named fields (enum classifications or
source-bound string values); a strict compiler rejects unknown
keys/declarations BEFORE any acquisition; a bounded acquisition loop
over the selected provider produces an accepted-only structured answer
(`kind: "requirements-investigation"`) with per-field outcomes,
evidence identity digests, and physical HTTP accounting. Exit 0
complete / 1 partial. Mutually exclusive with the positional question
and plain-mode controls. Semantic judging defaults to OpenRouter Jev 1.14;
direct TypeSafe is optional. OpenRouter also offers the explicit Liquid, Baseten,
Nace and Perplexity decision profiles listed in judge configuration. These new
profiles are metadata-pinned and offline-tested; live compatibility is unverified.
The selected route needs its own credential
and explicit transmission consent; keys alone are inert. Without consent,
deterministic evaluation remains and semantic fields may remain unresolved.
When effective judge transmission is off and an eligible semantic field remains
unresolved for lack of a judge, requirements, caller start/continue, and
judge-backed workflows emit one stderr notice per run. Other partial reasons
keep their existing diagnostics. Stdout and saved results stay unchanged.

An unresolved classification field reports `judge_budget_exhausted` when
the shared `limits.maxJudgeAttempts` cap prevents judgment on its
current retained evidence. Specific reasons such as a judge failure,
deadline, unresolved dependency, or unmet counterevidence round take precedence.

An unresolved field can report `evidence_oversize` in place of `exhausted`
when at least one scoped URL was attempted and every attempted scoped URL
was rejected for exceeding the per-document byte ceiling. Retained scoped
evidence, evidence judged relevant, a failed read or search in scope, or no
attempted scoped URL keeps the existing reason.
Shared queries and URLs with no recorded origin count for every field.
Field-specific queries count for their own field. `coverageNotes` lists
rejected URLs and sizes.

No selected-route/model fallback occurs. See [judge configuration](https://github.com/vikasagarwal101/scoutline/blob/main/docs/configuration.md#investigation-judge).
Fake-HTTP fixtures do not establish live account access or semantic accuracy.
Experimental:
executable bounded-transport supplier subset (tavily, exa, firecrawl,
linkup, spider — each serving search AND reader over an injected
transport), no retention/ZDR promises, value production without a
production extractor reports unsupported outcomes.
Selection reuses the existing resolver unchanged, and its outcome is
snapshot-sensitive exactly as everywhere else: with an undefined quota
snapshot the Z.AI compatibility default stands; with a real snapshot and
only Tavily configured, quota ranking legitimately picks Tavily
(--provider > SCOUTLINE_PROVIDER > configured routing > quota-ranked
pick > Z.AI). A resolved supplier outside the executable subset fails
closed, naming it. `--no-cache` and `--provider` carry over.
Runs share one finite physical-dispatch ceiling across acquisition,
judge and an explicitly observing producer; `SCOUTLINE_REQUIREMENTS_MAX_PHYSICAL`
may LOWER it (1..48, integer) and never raises it — any other value
rejects before any HTTP. An injected producer that does not use the
observer seam leaves its physical count explicitly unknown.

That ceiling and the reported count cover the investigation only. Once
the investigation returns a complete or partial result, the ordinary
due quota refresh can follow outside the attempt ledger, contacting
each configured quota-capable provider whose snapshot is stale or
missing — including one the investigation did not use. That return is
the boundary: a subsequent `--save` failure can still leave the
refresh eligible. `--isolated` suppresses that refresh (see
[Process Isolation](#process-isolation---isolated)), as does a run
rejected in preflight or ended by an error or interrupt inside the
investigation.

```bash
scoutline investigate --requirements reqs.json
cat reqs.json | scoutline investigate --requirements -
scoutline investigate --requirements-json '{"schemaVersion":1,"question":"What version?","requirements":{"version":{"question":"What version?","schema":{"type":"string"}}}}'
```

#### Workflow mode (`investigate --workflow`, EXPERIMENTAL)

`investigate --workflow <file|->` runs ONE reviewed v3 consumer workflow
from a bounded JSON document (file or stdin, <= 1 MiB). The envelope is
exact — `{ "schemaVersion": 1, "kind": "...", "request": {...} }` with
kind one of `comparison`, `monitor`, `extraction`, `audit`,
`resolution`; unknown keys and kinds reject before any runtime is
constructed, and the mode is mutually exclusive with the positional
question, the requirements modes, the caller modes and plain-mode
controls. Each kind forwards to its reviewed engine-backed consumer
through the same runtime selection, owned interruption, judge consent
and one-basis redaction as requirements mode:

- `comparison` — evidence-backed comparison matrix across declared
  entities/dimensions (per-cell outcomes, evidence provenance).
- `monitor` — ONE explicit monitoring tick for one fact against its
  last accepted baseline; the request names the caller-owned
  `stateRoot` (no implicit real-user store is created).
- `extraction` — structured extraction over ONE caller-retained public
  or synthetic release-manifest text (`Version:`/`License:` grammar);
  the claimed URL is unverified attribution; judgment routes only
  through the authorized runtime judge (consent-gated) — a request can
  never carry its own judge; without consent the outcome is an honest
  partial.
- `audit` — literal implementation claims against one pinned revision
  of an EXISTING local repository; evidence comes from bounded local
  Git object reads only (no fetch, no hooks, no shell); symlinks and
  submodules are refused as files.
- `resolution` — evidence-backed selection between 2 or 3 competing claims
  about one caller-declared question and scope, on any subject. Each claim
  is classified `supported`, `refuted` or `disputed` on the same retained
  evidence; a claim is selected only when exactly one is supported, every
  other is refuted, and each declared source was read and assessed.
  Anything else is an honest partial. Request version 1 is rejected with
  `VALIDATION_ERROR` and migration help before any search, read or judge
  work.

Every kind returns a kind-tagged JSON document. Verify `resultSha256`
by parsing the delivered object, removing its top-level `resultSha256`,
and hashing the UTF-8 bytes of `JSON.stringify` of the rest. In a saved
JSON artifact, this object is the `result` field. A comparison's
`engine` object has its own digest, verified the same way. Evidence display
digests bind the delivered content. Exit 0 complete / 1 partial
(absent judges, refused or incomplete coverage never fake success) /
2 monitor late-commit rejection / 130 interrupted. An audit reports when
its local Git read deadline leaves part of its coverage incomplete.
Completed workflows that dispatched provider acquisition can trigger the
ordinary due quota refresh, outside the workflow's attempt ledger.
When an interrupted manifest extraction or audit returns earned results
at exit 130, its output includes `cancelled: true` and
`stopReason: "cancelled"`. A cancelled monitor tick reports its
`monitorId` and `cancelled: true`. Artifact history records saved local
audits with `provider.effective` set to `local`.

```bash
scoutline investigate --workflow workflow.json
cat workflow.json | scoutline investigate --workflow -
```

Save one of these request objects as the workflow file. The monitor
directory must exist and be owned by the caller. For audit, use the
repository root and full commit ID from your local checkout.

**Comparison**

Use at most three cells total (entities × dimensions). Each dimension question must contain `{entity}` exactly once. For a runnable example with provider and judge setup notes, use `scoutline investigate --workflow --help`.

```json
{"schemaVersion":1,"kind":"comparison","request":{"schemaVersion":1,"question":"Compare CSV export","entities":["2.4.0","2.5.0"],"dimensions":{"csv":{"question":"Does ExampleApp {entity} support CSV export?"}},"frame":{"entity":"ExampleApp","edition":"Community"}}}
```

**Monitor**

```json
{"schemaVersion":1,"kind":"monitor","request":{"monitorId":"csv-export","stateRoot":"./monitor-state","definition":{"schemaVersion":1,"question":"Check CSV export","requirements":{"csv":{"question":"Does ExampleApp 2.4.0 support CSV export?","schema":{"enum":["supported","refuted","disputed"]},"required":true}}}}}
```

**Extraction**

Runs over the caller-retained manifest with zero web searches dispatched or counted (`usage.searches: 0`; physical acquisition remains `0`). Candidate judgment remains consent-gated through the authorized runtime judge.

```json
{"schemaVersion":1,"kind":"extraction","request":{"manifestText":"Version: 2.4.0\nLicense: MIT\n","admission":{"materialClass":"synthetic","claimedUrl":"https://example.org/releases/2.4.0","title":"Release manifest"}}}
```

Each row in `parse.fields[]` describes one bound field. A proposed row contains a candidate value even if a sibling abstains. A missing row reports `absent` or `unsupported-value`. An ambiguous row reports `conflicting-values`, `repeated-identical`, or `unsupported-value`.

**Audit**

Run `git rev-parse HEAD` from your local repository root and substitute
that full commit ID for `revision`. The example uses a historical Scoutline
commit. To run it verbatim, that commit must be present in the local checkout.

```json
{"schemaVersion":1,"kind":"audit","request":{"repository":"scoutline","revision":"e850b5fdc5d556bdf1ef893d524515534fafa094","localRepositoryPath":".","claims":[{"id":"package-name","text":"The package manifest names Scoutline","proofClass":"literal","checks":[{"path":"packages/scoutline/package.json","allOf":["scoutline"]}]}]}}
```

**Resolution**

The request states a question and 2 or 3 competing claims about one
subject. `scope` is an optional map identifying that subject (a software
version, an event, a date, a jurisdiction, anything that applies), and each
alternative may carry an optional `source` lead. Every claim is judged on
the same retained evidence as a `supported`, `refuted` or `disputed`
classification. A claim is selected only when exactly one claim is
supported, every other claim is positively refuted, and each declared
source was read and assessed; anything else is an honest partial (exit 1)
that keeps every claim and gap visible. `evidence.criteria` holds the rules
applied to every claim's judgment, and `limits` may only lower the engine's
ceilings: it accepts `readBatchSize`, `maxUniqueReads`, `maxSearchAttempts`,
`maxJudgeAttempts` and `deadlineMs`. One run admits at most 3 fields (one per
claim), 7 searches, 6 unique reads and one shared judge budget. The
`question`, each `id`, `claim` and source `title` are non-empty text of at
most 512 UTF-8 bytes. `scope` keys must be non-empty and its values strings;
each criterion must be a non-empty string. Their length is not capped here:
the shared engine bounds the assembled judge context, and the CLI caps the
whole request at 1 MiB. Each alternative is reported with
its verdict and the evidence IDs that support or refute it; `gaps` name the
blocked `claim:<id>`, a declared `source:<id>` that is unread, unassessed or
of unknown relevance, or the single `selection` gap.

```json
{"schemaVersion":1,"kind":"resolution","request":{"schemaVersion":2,"question":"What is the exact standard marathon distance?","scope":{"measurement":"standard race distance"},"evidence":{"criteria":["Prefer the reference that defines the standard over rounded summaries."]},"alternatives":[{"id":"standard","claim":"The standard distance is exactly 42.195 km.","source":{"url":"https://example.org/standards/marathon","title":"Marathon standard"}},{"id":"rounded","claim":"The standard distance is exactly 42 km."}]}}
```

Request version 1 — an entity/release scope with alternative `value`s, with
or without the license `domain` — is refused with `VALIDATION_ERROR` and
migration help before any search, read or judge work: set
`request.schemaVersion` to 2 (the outer envelope stays at `schemaVersion`
1), add the `question`, turn each `value` into a complete `claim`, carry the
subject scope into `request.scope`, keep each URL in its alternative's
`source`, and declare a correction as its own claim whose `source` is the
correcting document. `correctionOf` and `mirrors` are retired.

#### Caller-assisted Investigation (EXPERIMENTAL)

`investigate --caller-request <file|->` (or `--caller-request-json
'<json>'`) runs the retained caller-assisted investigation surface.
Requests are closed versioned objects (`schemaVersion: 1`) selecting one
operation: `start` and `continue` execute one explicit bounded round
with the same compiler, explicit provider/judge wiring and shared
physical ceiling as requirements mode; `inspect`, `readEvidence`, and
`delete` are offline, credential-free record operations. Every start or
continue declares `dataScope: "public" | "synthetic"`; this is a caller
assertion, not a privacy classifier — the tool rejects a declared
`private` scope and unsupported formats, unknown keys, malformed
bindings and output header bounds before any HTTP, but cannot detect
every sensitive fact inside public-labelled pasted text.

Caller URL leads reject local hostname forms and non-public/special-use IP
literals before work. The same screen runs before caller reader callbacks,
including restored and search-discovered URLs. This does not resolve hostnames
locally or certify a remote Reader's DNS/redirect policy: fetching is delegated
to the selected Provider, which owns that network boundary. Qualified synthetic
fixture names remain supported. Requirements/caller acquisition rejects redirects
on the app-to-supplier API hop; it does not control the supplier's subsequent
content-URL fetch. Other Reader command transport behavior is unchanged.
`--help`/`-h` with either investigation input
mode prints help without reading input, loading config or constructing a runtime.

Retained-store failures surface in the standard error envelope with these `code` values:

| `code` | Meaning |
| --- | --- |
| `STORE_CAPACITY` | The retained store is full; delete records to free space. |
| `OWNER_BUSY` | Another process holds the record's ownership; retry later. |
| `OWNER_UNCERTAIN` | Ownership could not be confirmed after an interruption; inspect before retrying. |
| `EXPECTED_REVISION` | The supplied `expectedRevision` is stale; re-`inspect` and retry with the current revision. |
| `CORRUPT_RECORD` | Record metadata is corrupt; the store fails closed for repair. |
| `CORRUPT_CONTENT` | Stored content fails digest/validation; the store fails closed. |
| `INVALID_REFERENCE` | The investigation reference is unknown or malformed. |
| `INVALID_RECORD_INPUT` | A write payload violates the record contract. |
| `UNACKNOWLEDGED_INTERRUPTION` | A round was interrupted and not acknowledged; inspect/acknowledge before continuing. |
| `DELETION_INCOMPLETE` | Deletion removed some data but not all; retrying `delete` is safe. |

Evidence pages expose `attribution`: source class, known serving Reader and
original/final URL, actual cache-service state, serve time, and supplied format/time.
Discovery Provider or original retrieval/publication time is not inferred from a
cache serve; unavailable fields stay `null`, and legacy missing attribution is
exposed as `null`. This metadata survives continuation and historical inspection.
An interrupt during the quota-snapshot read of `start` or `continue` exits 130
with `USER_CANCELLED` on stderr and leaves any retained revision intact.
A pre-dispatch cancellation reports an observed ownership-release failure without
claiming the ownership state after process exit. A start interrupted after initial
record creation can return its reference in error help; records remain until
intentionally deleted.
An interrupt during result publication exits 130 with an inspectable reference.
If the round's work already settled, the response marks `invocationCancelled`
and `retainedStopReason` separately; offline inspection retains the committed
round outcome. Cancellation does not roll back completed data or prove remote
termination.

The response is
`kind: "caller-assisted-investigation"` with investigation reference,
revision, settled round identity, fulfillment counts, current outcome
rows, retained evidence derivatives (original and redacted-display
digests), as-recorded usage accounting, and cursors for the seven paged
collections (`evidence`, `outcomes`, `proposals`, `assessments`,
`changes`, `gaps`, `rounds`). The handoff header carries a compact
physical-attempt summary (stage counts, admission, total) with the
attempt rows marked incomplete and located in the paged `assessments`
collection, which retains complete validated stages of the native ledger. Partial
prefixes from unknown stages are omitted; `knownSubtotal` is not a
complete HTTP total. The
caller proposes values only against
accessible current redacted evidence; bindings must be UTF-16 half-open
ranges whose exact quote binds an original retained range. Unchanged displays
preserve the selected coordinates even when the quote repeats; changed displays
still require a unique unchanged quote mapping. Identical bodies retain distinct
submission events: supply `evidenceId` with a binding or `readEvidence` when
content identity is ambiguous; evidence cursors pin that event. Response
schema version is 2 (requests and cursors remain version 1). The bounded
header points to complete redacted contract/schema/criteria/dependencies,
executed limits, original per-field proof revisions and latest baseline in
`changes`; exact retained usage, stop reason and physical ledger remain in
`assessments`. Mutations require `maxChars >= 8192` (default 16384, maximum
65536); read-only minimum stays 1024. New `start` requirement IDs must match
`[A-Za-z0-9_-]{1,64}` so the initial retained requirements can store them.
Continuation/replacement IDs retain the 128 UTF-8 byte addressability cap;
legacy reads remain available, and an oversized baseline needs a compatible
explicit replacement for continuation. `continue`
requires the current `expectedRevision` and may acknowledge an
interrupted settled round. Whole metadata/body redaction runs before
bounded paging; changed secret bases invalidate old cursors rather
than mixing pages. Offline `inspect`, `readEvidence` and `delete` read local settings for
redaction without judge activation or HTTP. Corrupt, unreadable or unsafe
secret bases yield a fixed view-unavailable refusal before deletion; correct
the basis before retrying. Public display redaction does not encrypt or scrub
the original private retained source bytes. Mutations conservatively refuse profiles that could redact
mandatory handoff identities or any part of the recovery diagnostic, before
record creation/ownership or paid work. If a result-dependent view fails only
after a round commits, stderr remains an error with the fixed message
`Caller round committed; do not repeat the mutation.` Its `help` is a JSON
inspect selector containing the exact retained reference and committed revision.
Parse that selector, add request `schemaVersion: 1`, and inspect the existing
record (for example `collection: "outcomes"`); do not repeat `start` to recover
the view. If `start` is interrupted before dispatch after its initial record
was created, the CLI exits 130 with `Round cancelled before dispatch.` and
the error `help` is the bare investigation reference. To remove that record,
submit a caller request `{ "schemaVersion": 1, "operation": "delete",
"investigationRef": "<help>" }` using that exact help value. A restrictive
profile may still refuse some pages; never disable credential redaction to
force them. Local records are retained until explicit safe-owned
deletion and are stored under `SCOUTLINE_INVESTIGATIONS_DIR` or
`<config-root>/investigations`.

```bash
cat request.json | scoutline investigate --caller-request -
scoutline investigate --caller-request-json '{"schemaVersion":1,"operation":"start","dataScope":"synthetic","requirements":{"schemaVersion":1,"question":"What version?","requirements":{"version":{"question":"What version?","schema":{"type":"string"}}}}}'
```

## Usage

`read --timeout` and `research --timeout` take positive whole seconds. Research accepts at most 2,147,483 seconds. Jina Reader caps its wire timeout at 180 seconds; Jina, Parallel, and Tavily bound their buffered local deadlines to Node’s timer limit.

`crawl --timeout` validates the whole raw token at the shared CLI boundary (rejecting malformed tokens such as `150xyz`, `30s`, `1e3`, or missing values with `VALIDATION_ERROR` before provider dispatch) while preserving integer truncation for syntactically valid decimal fractions (for example, `12.5` → `12`) and per-provider checks (Tavily accepts 10–150 seconds; Firecrawl and Spider.cloud reject `--timeout`).

The CLI is self-documenting. Use `--help` at any level:

```bash
scoutline --help              # All commands
scoutline vision --help       # Vision commands
scoutline search --help       # Search options
scoutline repo --help         # GitHub repo commands
scoutline doctor --help       # Provider diagnostics
scoutline quota --help        # Plan usage
scoutline cache --help        # Local cache inspection, clearing, and pruning
scoutline usage --help        # Local call-usage history (usage.json ledger)
scoutline history --help      # Saved artifacts + research journal (list/show/stats/recall/export/note/clear)
```

### Examples

```bash
# Provider selection
scoutline --provider minimax search "AI policy news"
scoutline --provider zai search "internal docs"

# Vision - analyze images
scoutline vision analyze ./image.png "Describe this"
scoutline vision ui-to-code ./design.png --output code
scoutline vision extract-text ./screenshot.png --language python
scoutline vision diagnose-error ./error.png

# Search - web search
scoutline search "TypeScript best practices" --count 10
scoutline search "security news" --recency oneDay

# Reader - fetch web content
scoutline read https://docs.example.com/api
scoutline read https://blog.example.com --format text
scoutline read https://example.com/long-article --max-chars 2000

# Repo - GitHub exploration
scoutline repo tree facebook/react
scoutline repo search vercel/next.js "app router"
scoutline repo read anthropics/anthropic-sdk-python README.md
scoutline repo search openai/codex "config" --language en
scoutline repo tree openai/codex --path codex-rs --depth 2
scoutline repo brief facebook/react
scoutline repo brief openai/codex --focus readme,manifest --max-chars 2000

# Quota - effective or all providers
scoutline quota                       # effective Provider
scoutline quota --all-providers       # every configured Provider

# Doctor - check setup
scoutline doctor                      # full diagnostics
scoutline doctor --no-tools           # metadata only, no transport
scoutline doctor --provider minimax   # MiniMax connectivity
scoutline doctor --available          # availability-"ok" rows only

# Cache - inspect, clear, or prune the local cache
scoutline cache stats                 # inventory of both subdirectories (live/expired, per provider and capability)
scoutline cache clear                 # delete every file under cache/ and tools/
scoutline cache prune                 # delete expired entries (effective TTL threshold)
scoutline cache prune --older-than 168h --provider zai    # age override + selectors (AND together)

# Usage - local call-usage history (billable attempts, not credits)
scoutline usage                       # last 7 days, every provider (usage.json ledger)
scoutline usage --days 30             # wider UTC-day window
scoutline usage --provider zai        # one provider's rows only

# Raw tools - discover and call MCP tools directly (Z.AI)
scoutline tools --filter vision                      # names only; --full for schemas, --typescript for interfaces
scoutline tool scoutline.zai.vision.analyze_image    # one tool's schema
scoutline call scoutline.zai.search.webSearchPrime --json '{"search_query":"LLM tools"}'
scoutline call scoutline.zai.zread.get_repo_structure --file ./args.json
echo '{"repo_name":"owner/repo"}' | scoutline call scoutline.zai.zread.get_repo_structure --stdin
scoutline call scoutline.zai.search.webSearchPrime --json '{}' --dry-run   # resolve without invoking

# Saved artifacts - clean reports (content + requestId), metadata joined by id
scoutline search "rust vs go" --save report.json   # master copy + export copy
scoutline search "rust vs go" --save --save-format markdown  # master only
scoutline history list --limit 5                   # newest saves, from the log
scoutline history show 20260829T142233Z-7f3a       # metadata + report, joined

# Research journal - recall past work instead of re-searching (offline)
scoutline history recall "rust async" --limit 5    # scored re-find over skeletons
scoutline history export                          # cited markdown dossier
scoutline search "rust async" --no-journal         # skip journaling one call

# Config - inspect and change settings (scriptable, always redacted)
scoutline config get                  # full config dump (credentials masked)
scoutline config set routing.search tavily,brave
scoutline config unset routing.search
```

## Output Format

Default output is **data-only** for token efficiency. Use `--output-format json` for structured responses:

```json
{
  "success": true,
  "data": "...",
  "timestamp": 1234567890
}
```

Quota output is a schema-version-1 `QuotaDashboard`:

```json
{
  "schemaVersion": 1,
  "effectiveProvider": "zai",
  "providers": [
    {
      "provider": "zai",
      "status": "ok",
      "categories": [
        { "name": "requests", "unit": "requests", "current": { "remainingPercent": 87.5 },
          "toolUsage": [ { "tool": "search-prime", "usage": 500 }, { "tool": "web-reader", "usage": 250 } ] },
        { "name": "tokens",   "unit": "tokens",   "current": { "remainingPercent": 64.2 } }
      ]
    }
  ]
}
```

A category may also carry an additive optional `toolUsage` array — one `{ tool, usage }` row per tool the Provider attributes consumption to (Z.AI's `TIME_LIMIT.usageDetails`) — shown as per-tool rows in the tty dashboard and carried verbatim in `json`/`data`; it is optional under schema version 1, so there is no schema-version bump, and a Provider that publishes no breakdown simply omits the field.

Doctor output is a schema-version-2 `DiagnosticsReport` listing every built-in
Provider with its configured state, declared capabilities, probe status, and a
one-line cache summary under the `cache` field. Every provider row also carries
an `availability` classification with the closed vocabulary
`ok | exhausted | error | unconfigured`: `exhausted` requires fresh
quota-snapshot evidence (a capability-relevant category at 0% remaining within
the 10-minute staleness gate) regardless of the probe outcome — a probe error
with fresh 0% evidence is `exhausted`, and a missing snapshot never fabricates
exhaustion. Rows are ordered healthy-first (`ok`, then `exhausted`, then
`error`, then `unconfigured`; same-class rows keep registry order), and the
top-level `availableProviders` array lists the `ok` providers in registry
order.

In an interactive terminal (the `tty` output mode), doctor renders the same
report as a human-friendly summary instead of JSON: a header with the
effective provider plus `capabilityMatrix`, routing, and cache summaries
(omitted when absent — never rendered as `undefined`), followed by every
provider row in the same healthy-first order. Each row carries an
availability glyph and label (`✓ ok`, `⚠ exhausted`, `✗ error`,
`· unconfigured`), the probe status, and snapshot source/age lines
(`quota snapshot · fresh (2m ago)` / `stale · non-authoritative`). Agents
capturing stdout and `data`/`json` modes keep the byte-identical JSON
payload — the summary is presentation-only.

## Notes

- `repo search` defaults to English results. Use `--language zh` for Chinese.
- `repo tree` supports `--path` (directory scope) and `--depth` (expand subtrees).
- `repo brief` composes tree + search + read into one schema-version-1
  `RepositoryBrief` envelope; `--focus` subsets the sealed set
  `structure, readme, manifest, files` (default all four).
- `quota --all-providers` exits 1 if any configured Provider fails; successful
  entries are still reported.
- `doctor` exits 1 when the effective Provider is unconfigured or any
  configured probe fails; successful entries are still reported. The
  healthy-first row ordering never changes exit codes. `--available` filters
  the `providers` array to the `availability: "ok"` rows; the
  `availableProviders` summary is unchanged by the filter.
- `read` returns a schema-version-1 envelope (content read or extract read) in every output mode. `--with-images-summary`, `--no-gfm`, and `--keep-img-data-url` are passed through to the Provider request. `--max-chars` is a whole-envelope budget on both shapes (extract reads trim field values only); `--full-envelope` is silently deprecated.
- Vision tool calls automatically retry transient 5xx/network errors (default: 2 retries). Configure with `ZAI_MCP_VISION_RETRY_COUNT` (or `ZAI_MCP_RETRY_COUNT` for all tools).
- Tool discovery can be cached to speed `tools`/`tool`/`doctor` (default: on, 24h TTL). The cache shares the unified root with the response cache; configure both via `SCOUTLINE_CACHE`, `SCOUTLINE_CACHE_TTL_MS`, `SCOUTLINE_CACHE_SIZE_MB`, and `SCOUTLINE_CACHE_DIR` (legacy aliases `ZAI_MCP_TOOL_CACHE*`, `ZAI_MCP_CACHE_DIR`, and `ZAI_CACHE*` are accepted silently).
- The local cache lives at `~/.scoutline/` (`cache/` for responses, `tools/` for tool discovery) on every platform. Inspect, clear, or prune it with `scoutline cache stats`, `scoutline cache clear`, and `scoutline cache prune`. On trusted Linux storage, clear separately reports response stages purged after their writer is shown gone and skipped stage candidates. Prune deletes expired entries by their stored timestamp (`--older-than <24h|90m|30s|seconds>` replaces the TTL threshold; `--provider`/`--capability` narrow the response scan to v2 filenames — the tool cache is unpartitioned and is always scanned age-only).

## Repository Exploration (P6)

`scoutline repo search`, `scoutline repo read`, `scoutline repo tree`, and
`scoutline repo brief` participate in `--provider` selection. Z.AI
advertises the `repository-exploration` Capability and supplies it through
the Z.AI Repository Adapter. MiniMax and the other built-in Providers do not
advertise it; by default (0.11.0+) Scoutline emits a stderr notice and
auto-reroutes to Z.AI. Under `--no-fallback` the preflight surfaces
`UNSUPPORTED_CAPABILITY` for the selected non-supplier before descriptor
configuration, Adapter creation, credential resolution for use, cache
identity, or transport construction. Pass `--no-fallback` to restore
the previous strict single-provider behavior.

### Breaking data-mode migration (v0.2 → v1)

The `repo search`, `read`, `tree`, and `brief` successes return
**schema-version-1 structured values** in every output mode. This is an intentional breaking change from the v0.2 raw
Search/File strings and the depth-dependent raw Tree shape:

| Command | v0.2 (legacy, now obsolete) | v1 (current) |
| --- | --- | --- |
| `repo search` | Raw ZRead text with `<excerpt>` blocks | `{schemaVersion, repository, query, language, excerpts:[{text}], truncated, originalTextLength}` |
| `repo read` | Raw `<file_content>…</file_content>` body | `{schemaVersion, repository, path, content, truncated, originalContentLength}` |
| `repo tree` | `<structure>` block (depth 1 returned split/deep routes) | `{schemaVersion, repository, path, depth, snapshots:[{repository, path, entries:[{name, path, kind}]}]}` (structured at every depth, including depth 1) |
| `repo brief` | — (new command) | `{schemaVersion, repository, focus, coverage:{probes}, tree?, docs?, entryPoints?, files?:[{path, content, truncated, originalContentLength}], detected:{hasReadme, hasManifest, manifestKinds}}` (sections gated by `--focus`; `coverage` and `detected` always present) |

`data` mode emits the exact object above. `json` and `pretty` wrap it through
the standard success envelope. Text-oriented modes (`compact`, `markdown`,
`refs`, `tty`) fall back to the JSON value because the command supplies no
prose presentation override.

**Scripting impact:** any consumer parsing v0.2 raw ZRead text or the v0.2
split/deep `tree` shape must switch to the v1 structured fields. The raw
`scoutline.zai.*` namespace remains available for callers that need the
legacy grammar; it is not wrapped in the v1 envelope.

### Canonical repository paths

- Tree aliases omitted, empty, `/`, or `.` normalize to the root path `""`.
- File paths must be non-root; the root is invalid for `repo read`.
- Leading `./` and leading `/` are accepted on File; leading and trailing `/`
  are stripped and repeated `/` collapses on both.
- Actual `.`/`..` segments, backslashes, and ASCII control characters are
  rejected. Percent escapes (`%XX`) are never decoded — they remain literal.

### `--max-chars` (Output Budget, deterministic and local)

`--max-chars` is **never** a summarization model call. It is presentation
projection applied to the normalized result after caching: "fit everything
this command prints in ~N characters" (ADR-0007).

- Absent, zero, or negative → no budget.
- `repo read` → whole-envelope budget; `content` trims and later sections
  drop late, repository/path never cut; preserves the original length in
  `originalContentLength` and sets `truncated: true`.
- `repo search` → whole-envelope budget; excerpts trim, trailing excerpts
  drop; URLs are never cut.
- `repo tree` → **rejects** the flag (`UNSUPPORTED_OPTION`).
- `repo brief` → applied **once** to the assembled brief envelope (never
  forwarded per-probe); README excerpts and file bodies trim, file inventory
  drops late, repository name and structure summary never cut.
- When the budget fires, the payload gains a `compaction` field and the full
  untrimmed envelope is saved to the artifacts store — recover with
  `scoutline history show <ref>`.
- Metadata and JSON envelopes are never part of the ladder's cut order.

### Empty results

A future Provider Adapter may explicitly return an empty `excerpts`/`entries`
array when its own contract distinguishes a valid empty state. The Z.AI
Adapter requires at least one well-formed `<excerpt>` block per Search;
unwrapped text is malformed and surfaces as a normalized `API_ERROR 502`, not
as an empty success. An empty ZRead structure without `entries` is malformed
the same way.

### Cache continuity

Repository results use a new key shape
`v2.repository-exploration-<op>.<provider>.<credential-hash>.<request-hash>.json`.
The credential hash is supplied by the Adapter (full lowercase SHA-256 hex
digest of the active credential) and is never re-hashed by cache code.

Legacy v0.2 Z.AI cache entries remain readable **read-only**: their key is
reconstructed from the same Adapter-resolved credential using the exact v0.2
algorithm, and a valid hit is written through to the new key. Old files are
never rewritten, migrated, or deleted. `--no-cache` performs no reads or
writes. Injected credentials drive the fingerprint and legacy-key
construction; ambient `process.env` is never reread.

`repo brief` is never cached as a unit: its probes reuse the per-operation
entries above, so a warm re-run still invokes the Explorer operations but
makes no new provider transport calls, and still produces byte-identical
output.

### Errors and lifecycle

Encoded MCP error envelopes are recognized before success parsing:
`QUOTA_ERROR` 429 (exhausted ZRead quota, code `1310`) is terminal; transient
429/5xx and a malformed envelope retry once; auth 401/403 and other 4xx are
terminal. Raw Provider response bodies, reset metadata, and error texts are
discarded.

Transport close is best-effort and called once per constructed attempt. A
successful operation does not become a failure when close rejects or times
out, and a primary failure remains the outward failure when close also fails.
Cache hits construct and close no transport.

### Diagnostics inventory

`capabilityMatrix` is derived from descriptor metadata: for each advertised
capability, the providers that supply it (in descriptor order).
`repository-exploration` therefore lists only `zai` while still participating
in Provider selection. Doctor help names MiniMax as unsupported for `repo`.

### Non-goals

This release does not add MiniMax repository exploration, automatic
summarization, or dynamic Provider loading. The P5 specialized
Vision mappings remain independent and are not claimed complete
here. Provider fallback is always-on by default in this release
(see `Capability Matrix` above) — passing `--no-fallback` restores
the previous strict single-provider behavior for scripting or
cost-sensitive workflows.

## Reader (P7)

`scoutline read` participates in `--provider` selection. Z.AI, Tavily,
Exa, and Firecrawl advertise the `reader` Capability and supply it
through their respective Reader Adapters. MiniMax and Brave do not
advertise it; by default (0.11.0+) Scoutline emits a stderr notice and
auto-reroutes to the next eligible configured supplier. Under
`--no-fallback` the preflight surfaces `UNSUPPORTED_CAPABILITY` for the
selected non-supplier before descriptor configuration, Adapter
creation, credential resolution for use, cache identity, or transport
construction. Pass `--no-fallback` to restore the previous strict
single-provider behavior.

### Breaking data-mode migration (v0.2 → v1)

`scoutline read` returns **schema-version-1 structured values** in every
output mode. This is an intentional breaking change from the v0.2 raw content
string and the bare extract array:

| Read shape | v0.2 (legacy, now obsolete) | v1 (current) |
| --- | --- | --- |
| Content read (default) | Raw content string | `{schemaVersion, url, finalUrl, title, content, contentFormat, truncated, originalContentLength}` |
| Extract read (`--extract <mode>`) | Bare JSON array of items | `{schemaVersion, url, finalUrl, mode, items, truncated, originalItemCount}` |

`url` is exactly what the caller passed; `finalUrl` is the URL the operation
actually fetched, which differs only when a Provider-side rewrite occurred
(e.g. `gist.github.com/<id>` → `gist.github.com/<id>/raw`). The v0.2 stderr
rewrite notice is gone — the signal now lives in `finalUrl`.

The four `--extract` modes (`code`, `links`, `tables`, `headings`) and the
shape of each item are unchanged from v0.2. Only the outer envelope changed
(bare array → schema-versioned object with `items`).

#### Output-mode behavior

| Mode | Content read | Extract read |
| --- | --- | --- |
| `data` | The content-read envelope object | The extract-read envelope object |
| `json` | `{success: true, data: <envelope>, timestamp}` (indent 0) | same |
| `pretty` | `{success: true, data: <envelope>, timestamp}` (indent 2) | same |
| `compact` | The `content` string directly | JSON fallback (the envelope object) |
| `markdown` | The `content` string directly | JSON fallback |
| `refs` | The `content` string directly | JSON fallback |
| `tty` | The `content` string directly | JSON fallback |

`compact`, `markdown`, `refs`, and `tty` exist to give operators a prose form
for human reading. A content read supplies one (the page body). An extract
read does not — extracted items are data, not prose — so those modes fall
back to JSON. This is the deliberate asymmetry from `repo`, whose results are
always structured data.

**Scripting impact:** any consumer that did `scoutline read URL > file.md`,
`scoutline read URL | jq -r .content`, or `scoutline read URL --extract code |
jq -c .[]` against v0.2 output must switch to the v1 envelope. `--max-chars`
is a whole-envelope Output Budget on both shapes; on extract reads it trims
field values only (never drops field names or URLs; extract reports
`originalItemCount`). The deprecated
`--full-envelope` flag is silently accepted and ignored — the envelope is
always returned at v1.

### URL rewrite as `finalUrl`

A Provider-side URL rewrite (today: gist URLs to their raw form) is recorded
as `finalUrl` in the v1 result. The rewrite is idempotent on URLs already
ending in `/raw` and preserves fragments. The v0.2 stderr notice is removed.

### Cache namespace

Reader results share the partitioned cache namespace and use the
`reader-fetch` operation suffix:

```text
v2.reader-reader-fetch.<provider>.<credential-hash>.<request-hash>.json
```

The Adapter resolves its credential once. The canonical request URL is the
**rewritten** URL so two requests that normalize to the same fetched URL share
one cache entry. Legacy v0.2 Z.AI entries are reconstructed from the same
Adapter-resolved credential using the exact v0.2 args-order algorithm and
remain read-only; a valid hit is written through to the new key; legacy files
are never migrated, rewritten, or deleted. `--no-cache` performs no reads or
writes. Injected credentials drive the fingerprint and legacy-key
construction; ambient `process.env` is never reread.

### Errors and lifecycle

Encoded MCP error envelopes are recognized before success parsing. The same
taxonomy that governs `repo` applies: exhausted WebReader quota (code `1310`
or explicit exhausted-limit meaning) surfaces as a normalized `QUOTA_ERROR`
429 and is terminal; transient 429/5xx and a malformed envelope retry once;
auth 401/403 and other 4xx are terminal. Raw Provider body, reset metadata,
and error-text strings are discarded. Transport close is best-effort and
called once per constructed attempt; a close failure never masks a primary
result. Cache hits construct and close no transport.

### Diagnostics inventory

`capabilityMatrix` is derived from descriptor metadata: for each advertised
capability, the providers that supply it. `reader` therefore lists only
`zai` while still participating in Provider selection, and Doctor help names
MiniMax as unsupported for `read`.

### Non-goals

This release does not add a MiniMax Reader Adapter, automatic summarization,
removal of the deprecated `--full-envelope` flag, or a future `--max-items`
truncation policy for extract reads.

## Contributing

See [CONTRIBUTING.md](https://github.com/vikasagarwal101/scoutline/blob/main/CONTRIBUTING.md) for development setup and guidelines.

## Performance

Benchmark tool discovery (cache on/off):

```bash
node scripts/bench-tools.mjs
```

## License

Scoutline is licensed under [MIT](https://github.com/vikasagarwal101/scoutline/blob/main/LICENSE). The [Code Mode prompt and interface formatter](https://github.com/vikasagarwal101/scoutline/blob/main/packages/scoutline/src/lib/code-mode-interfaces.ts) are covered by [MPL-2.0](https://github.com/vikasagarwal101/scoutline/blob/main/packages/scoutline/LICENSE-MPL-2.0).

## Links

- [GitHub Repository](https://github.com/vikasagarwal101/scoutline)
- [Documentation](https://github.com/vikasagarwal101/scoutline/tree/main/docs)
