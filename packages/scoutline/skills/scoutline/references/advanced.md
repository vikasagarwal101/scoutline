# Advanced Usage

This reference covers advanced commands and performance tuning for
`scoutline`, plus Provider-specific configuration and the package publication
gate.

## Investigation judge

The default OpenRouter and optional direct TypeSafe judge routes are independent
of acquisition Provider selection. Configure their credentials, consent and
compatible models through [judge configuration](https://github.com/vikasagarwal101/scoutline/blob/main/docs/configuration.md#investigation-judge).
OpenRouter keeps Jev 1.14 as default and adds explicit Liquid, Baseten, Nace
and Perplexity decision profiles. Judgments use the configured model and route
without automatic discovery or fallback.
The `investigate --workflow` request kind `extraction` parses a retained
manifest locally and uses the judge for candidate judgments. The judge has no
standalone provider-native extraction/locate or multimodal operation.
The new profiles are metadata-pinned and offline-tested. One dated live run
(2026-12-03) shows that profiles differ by judgment operation; its
[observed operation table](https://github.com/vikasagarwal101/scoutline/blob/main/docs/configuration.md#observed-judge-operation-compatibility-2026-12-03)
records which profile served which operation and which were not exercised.
Compatibility beyond that run and model-specific calibration remain unverified.

Caller URL leads and caller reader callbacks reject local hostname forms and
non-public/special-use IP literals, including restored and search-discovered
targets. This is destination screening, not a DNS/redirect guarantee for a remote
Reader Provider. Qualified synthetic fixture domains are supported. Add `--help`
or `-h` to either requirements/caller input mode to print help without processing
the input or constructing an investigation runtime.

Requirements/caller acquisition refuses redirects on requests to supplier APIs.
This protects that app-owned hop; the remote Reader's separate content-URL DNS
and redirect behavior remains delegated. Other Reader command behavior is unchanged.

Caller evidence pages retain known Reader/final-URL/cache attribution and supplied
representation metadata; unavailable or legacy metadata stays unknown. A late
invocation interrupt reports exit 130 without undoing a committed round. When
`invocationCancelled` is present, `retainedStopReason` describes that committed
round separately from the cancelled invocation; inspect the reference before retrying.

## Provider Selection

Shared commands (`search`, `vision analyze`, `quota`, `doctor`),
**`repo`**, **`read`**, **`crawl`**, **`map`**, and **`research`** accept
the global `--provider <zai|minimax|tavily|exa|brave|firecrawl|parallel|perplexity|jina|you|linkup|spider|bocha|searchapi|kagi|deepseek>` flag. Precedence:

1. `--provider <zai|minimax|tavily|exa|brave|firecrawl|parallel|perplexity|jina|you|linkup|spider|bocha|searchapi|kagi|deepseek>` on the command line
2. `SCOUTLINE_PROVIDER` environment variable
3. For capability commands, the first configured, capable provider in `routing.<capability>`
4. Otherwise, quota-ranked configured providers that support the capability
5. Compatibility default `zai` when no configured provider supports the capability

Unknown or empty pins fail with `VALIDATION_ERROR` before any Provider
invocation. Configuration determines eligibility for the unpinned steps.
Preflight checks capability before credentials. If Z.AI does not advertise
the capability (crawl, map, research), the compatibility default produces
`UNSUPPORTED_CAPABILITY`; advertised capabilities without Z.AI credentials
produce `CONFIGURATION_ERROR`.

`doctor` lists every provider; unpinned `quota` reports all configured
providers. These observational commands do not use routing or quota
ranking to choose a supplier.

`tools`, `tool`, `call`, and `code` accept the flag but ignore it; they
remain Z.AI-only and do not validate the supplied value. `repo` and `read`
participate in selection: Z.AI, Tavily, Exa, Firecrawl, Parallel, Jina,
You.com, Linkup, Spider.cloud, and DeepSeek supply `reader`; only Z.AI supplies
`repository-exploration`. `crawl` and `map` participate in selection and
are supplied by Tavily, Firecrawl, and Spider.cloud. `research` is
supplied by Tavily, Exa, Parallel, Perplexity, Jina, You.com, and
Linkup. By default (0.11.0+) Provider
fallback is always-on: selecting a non-supplier emits a stderr notice
and silently reroutes to the next eligible configured supplier in
registry order. Under `--no-fallback` (or `SCOUTLINE_NO_FALLBACK=1`)
the preflight surfaces `UNSUPPORTED_CAPABILITY` for the selected
non-supplier before descriptor configuration, Adapter creation,
credential resolution for use, cache identity, or transport
construction.

```bash
# 1. Flag wins over everything
scoutline --provider minimax search "React 19 features"

# 2. Environment variable when no flag is supplied
export SCOUTLINE_PROVIDER=minimax
scoutline quota

# 3. Routing preference, then quota ranking, when neither pin is supplied
unset SCOUTLINE_PROVIDER
scoutline search "TypeScript best practices"
```

## MiniMax Token Plan Configuration

The MiniMax Adapter is configured entirely through three environment
variables. Scoutline does not read `~/.mmx/config.json`, reuse `mmx` OAuth
state, or persist MiniMax credentials.

| Variable | Default | Purpose |
| --- | --- | --- |
| `MINIMAX_API_KEY` | Required for MiniMax | MiniMax Token Plan API key. |
| `MINIMAX_REGION` | `global` | Selects the MiniMax region. Accepted values: `global`, `cn`. |
| `MINIMAX_BASE_URL` | Region URL | Absolute HTTPS override for the MiniMax endpoint. |

Region base URLs:

| Region | Base URL |
| --- | --- |
| `global` | `https://api.minimax.io` |
| `cn` | `https://api.minimaxi.com` |

Rules:

- `MINIMAX_API_KEY` is required and non-empty.
- `MINIMAX_REGION` defaults to `global`; empty or unknown values are invalid.
- `MINIMAX_BASE_URL` must be an absolute HTTPS URL. Exactly one trailing slash
  is removed. The override applies to every MiniMax operation (Search,
  Vision, quota, diagnostics).
- Scoutline does not invoke the `mmx` executable or require a global
  installation.

```bash
export MINIMAX_API_KEY="your-minimax-key"
export MINIMAX_REGION=cn
export MINIMAX_BASE_URL=https://api.example.test   # optional HTTPS override

scoutline --provider minimax search "AI policy"
scoutline --provider minimax quota
scoutline doctor --provider minimax
```

## Tavily Configuration

The Tavily Adapter is configured through one environment variable
plus an optional per-request timeout. Scoutline does not read
`~/.tavily/`, reuse Tavily OAuth state, or persist Tavily credentials
anywhere on disk.

| Variable | Default | Purpose |
| --- | --- | --- |
| `TAVILY_API_KEY` | Required for Tavily | Tavily API key. |
| `TAVILY_TIMEOUT` | `30000` (ms) | Per-request timeout. |

Rules:

- `TAVILY_API_KEY` is required and non-empty.
- The Tavily endpoint is `https://api.tavily.com` (no region selector).
- `TAVILY_TIMEOUT` is read at call time; empty or non-numeric values
  fall back to the default.
- Scoutline does not invoke the `tavily` executable or require a global
  installation.

```bash
export TAVILY_API_KEY="your-tavily-key"
export TAVILY_TIMEOUT=60000

scoutline --provider tavily search "AI policy"
scoutline --provider tavily crawl https://example.com --depth 2
scoutline --provider tavily research "Rust async runtime comparison"
scoutline doctor --provider tavily
```

## Provider-Specific Image Limits

`scoutline vision analyze` enforces Provider-specific media rules before any
credential or transport access:

| Provider | Formats | Maximum |
| --- | --- | --- |
| Z.AI | JPG, JPEG, PNG | 5 MiB |
| MiniMax | JPG, JPEG, PNG, WebP | 50 MiB |
| Tavily | n/a | Tavily does not advertise `vision.interpret-image` |

Vision results are never written to the local response cache.

## Code Mode execution errors

`scoutline code run` and `code eval` report syntax errors, uncaught errors, worker failures, and execution deadlines as `CODE_EXECUTION_ERROR` with exit 1 and a redacted stderr envelope. This also applies with `--logs`; successful `--logs` output contains the result and captured console logs. Logs have a per-run limit and may be truncated without a marker.

## Raw MCP Tools (Z.AI)

Use these when you need schemas or direct tool invocation.

- `scoutline tools [--filter <text>] [--full] [--typescript] [--no-vision]`
- `scoutline tool <name> [--no-vision]`
- `scoutline call <tool> [--json <json> | --file <path> | --stdin] [--dry-run] [--no-vision]`

```bash
scoutline tools --filter vision --full
scoutline tool scoutline.zai.zread.search_doc --no-vision
scoutline call scoutline.zai.search.webSearchPrime --json '{"search_query":"LLM tools"}'
```

## Code Mode (Z.AI tool chains)

`code run` accepts JavaScript files and `.ts` files containing erasable TypeScript syntax such as annotations and interfaces. It does not type-check, load tsconfig, transform enums or other runtime TypeScript constructs, support JSX, or add import/module semantics. `code eval` accepts JavaScript. Run `code interfaces` to discover the names actually registered by your tools.

Code valid as JavaScript keeps JavaScript semantics in `.ts` files. Code needing type erasure must parse with Node's TypeScript parser: combinations it rejects, such as annotations with legacy octal literals or `with`, are unsupported.

Each advertised tool gets one guest name such as `scoutline_zai.search_<tool>`: the dotted segments after the namespace are joined with `_`, any character outside letters, digits and underscores becomes `_`, and a segment that starts with a digit gains a leading `_`. When two tools map to the same guest name (for example `foo-bar` and `foo_bar`, or `foo.bar` and `foo_bar`), `code run`, `code eval`, `code interfaces` and `tools --typescript` fail with `VALIDATION_ERROR` (exit 1) before any tool is called.

```bash
scoutline code run ./chain.ts
scoutline code eval "return 42;"
scoutline code interfaces
```

For example, a synthetic server advertising `synthetic-echo` under the search server is discovered as `scoutline_zai.search_synthetic_echo`; its guest call is `scoutline_zai.search_synthetic_echo({ message: "hello" })`. Use the name and arguments shown by `code interfaces` for your actual server.

A tool response that declares an error throws in the guest script, so `try/catch` around the call catches it as `MCP tool call failed`; the Provider's diagnostic text stays out of guest output, and the call is not retried. Empty and whitespace-only success text arrives as that exact string rather than numeric `0`; numeric-looking text, structured content, and other successful results keep their established shapes.

Code Mode interfaces render property names, JSON enum literals and draft-07 tuple positions. Tuple `minItems` and `maxItems` are represented within the listed positions; `additionalItems: false` closes the tuple, while allowed additional items become a rest type. Bounds beyond the listed positions and other JSON Schema constraints are not fully modeled; interfaces are guidance, not validation. TypeScript object types are structural and do not enforce exact JSON object equality.

## Performance Tuning

### Skip vision MCP startup

```bash
scoutline tools --no-vision
scoutline doctor --no-vision
```

### Unified cache (response + tool discovery)

Defaults: enabled, 24h TTL, 100 MB cap, lives at `~/.scoutline/`.

```bash
# Inspect both subdirectories
scoutline cache stats

# Clear both subdirectories (directory shells preserved)
scoutline cache clear

# Prune expired entries (TTL threshold; --older-than replaces it)
scoutline cache prune
scoutline cache prune --older-than 1h --provider zai --capability search

# Override the root directory (legacy aliases ZAI_MCP_CACHE_DIR,
# ZAI_CACHE_DIR accepted at lower precedence)
export SCOUTLINE_CACHE_DIR="$HOME/.scoutline"

# Disable both caches for the process (legacy alias: ZAI_CACHE=0)
export SCOUTLINE_CACHE=0

# Tighten the TTL (applies to both response and tool entries)
export SCOUTLINE_CACHE_TTL_MS=300000
```

### Retries for transient MCP failures

```bash
# Vision-only retries (default 2)
export ZAI_MCP_VISION_RETRY_COUNT=2

# Global retries for all tools
export ZAI_MCP_RETRY_COUNT=1
```

### Timeout

```bash
export Z_AI_TIMEOUT=300000  # milliseconds
```

## Local Cache

Search, reader, and ZRead responses are cached locally unless a command
receives `--no-cache`. Tool discovery (the MCP tool list `tools`/`tool`/
`doctor` consume) is cached separately. Both caches share one on-disk
root and one env-var policy. New cache keys are provider-partitioned:

```
v2.<capability>.<provider>.<credential-hash>.<request-hash>.json
```

The credential hash is a SHA-256 fingerprint supplied by the Adapter; cache
code never re-hashes it. Legacy `zai-cli` cache entries remain readable for
Z.AI as Adapter-owned candidates; their decoder is Provider-owned because
the old entries contain Provider response fields. Old entries are never
migrated or deleted.

### Directory layout

```text
~/.scoutline/
  ├── cache/    response cache entries (Provider responses)
  └── tools/    tool discovery cache (MCP tool lists)
```

The cache root defaults to `~/.scoutline/` on every platform. There is
no `~/Library/Caches/` branch and no `$XDG_CACHE_HOME` consultation;
the legacy `~/.cache/zai-cli/` directory is orphaned (never read,
migrated, or deleted). Override the root with `SCOUTLINE_CACHE_DIR`
(legacy aliases `ZAI_MCP_CACHE_DIR` and `ZAI_CACHE_DIR` accepted at
lower precedence).

### CLI surface

```bash
scoutline cache stats   # inventory both subdirectories (live/expired, byProvider, byCapability)
scoutline cache clear   # best-effort removal from both subdirectories
scoutline cache prune [--older-than <D>] [--provider <id>] [--capability <id>]
                        # delete expired entries by the stored envelope timestamp
                        # (`ts` or `timestamp`; never mtime);
                        # selectors AND together and match v2 filenames only
```

Clear can exit 0 even when removals are skipped; counts and bytes reflect
only files removed. Response clearing waits up to 30 seconds for the response
write lock. On timeout it reports zero responses removed and can still exit 0;
tool clearing can still succeed. On trusted Linux cache storage, clear separately
reports response stages purged after their recorded writer is shown gone and skipped
candidates, including live, legacy, foreign, or unverifiable stages. Retained stages can contain
cached data; prune retains all response stages.

`scoutline doctor` embeds a one-line cache summary in its
`DiagnosticsReport` under `cache.summary` (formatted by the dispatcher;
the report builder only embeds it).

### Canonical environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `SCOUTLINE_CACHE` | `1` (enabled) | `0` or `false` disables both caches. |
| `SCOUTLINE_CACHE_TTL_MS` | `86400000` (24h) | TTL for both response and tool entries. |
| `SCOUTLINE_CACHE_SIZE_MB` | `100` | Size cap (MB) for the response cache (LRU eviction). |
| `SCOUTLINE_CACHE_DIR` | `~/.scoutline/` | Overrides the root; `cache/` and `tools/` are created underneath. |

### Legacy aliases

The previous `ZAI_CACHE*`, `ZAI_MCP_TOOL_CACHE*`, and `ZAI_MCP_CACHE_DIR`
variables are accepted silently as lower-precedence aliases. New
`SCOUTLINE_CACHE*` names take precedence when both are set. A future
release may emit a one-time deprecation notice for the aliases.

| Old variable | Maps to |
| --- | --- |
| `ZAI_CACHE` | `SCOUTLINE_CACHE` |
| `ZAI_CACHE_TTL_MS` | `SCOUTLINE_CACHE_TTL_MS` |
| `ZAI_CACHE_SIZE_MB` | `SCOUTLINE_CACHE_SIZE_MB` |
| `ZAI_CACHE_DIR` | `SCOUTLINE_CACHE_DIR` |
| `ZAI_MCP_TOOL_CACHE` | `SCOUTLINE_CACHE` (was tool-only; now unified) |
| `ZAI_MCP_TOOL_CACHE_TTL_MS` | `SCOUTLINE_CACHE_TTL_MS` |
| `ZAI_MCP_CACHE_DIR` | `SCOUTLINE_CACHE_DIR` |

### Repository Cache

Repository results share the partitioned namespace and use a composite
operation suffix so File and Directory listings cannot collide:

```
v2.repository-exploration-<operation>.<provider>.<credential-hash>.<request-hash>.json
```

`<operation>` is one of `repository-search`, `repository-read-file`, or
`repository-list-directory`. The Adapter resolves its credential once; that
same credential drives both the new fingerprint and the legacy-key
reconstruction. No ambient environment is reread. A valid legacy v0.2 hit is
written through to the new key; the legacy file is never rewritten,
migrated, or deleted. `--no-cache` performs no reads or writes — the
operation validates, computes the identity, invokes the Adapter, projects
the result, and returns.

### Reader Cache

Reader results share the partitioned namespace and use the single
`reader-fetch` operation suffix:

```
v2.reader-reader-fetch.<provider>.<credential-hash>.<request-hash>.json
```

The canonical request URL is the **rewritten** URL (e.g. gist URLs to their
raw form) so two requests that normalize to the same fetched URL share one
entry. The Adapter resolves its credential once; that same credential drives
both the new fingerprint and the legacy-key reconstruction. No ambient
environment is reread. A valid legacy v0.2 hit is written through to the new
key; the legacy file is never rewritten, migrated, or deleted. `--no-cache`
performs no reads or writes. `--extract`, `--max-chars`, `--full-envelope`,
and output mode never enter the cache identity — they are projections
applied after the cached normalized content-read envelope is produced;
extract reads share the same cache entries as content reads.

## Normalized Quota and Diagnostics

`scoutline quota` returns a schema-version-1 `QuotaDashboard` (ADR-0001).
Percentages are remaining percentages clamped to `0..100`. Provider-specific
fields do not cross the Interface. With no provider pin, the dashboard
reports every configured Provider. Rows sort healthy-first (#96): `ok`
rows, then `error` rows, then `no-capability` rows, with registry order
preserved within each class. The command exits 1 if any provider fails.
A provider pin selects one provider; `--all-providers` forces the
multi-provider dashboard even under a pin.

```bash
scoutline quota                       # every configured Provider (default)
scoutline quota --provider tavily     # Tavily only
scoutline quota --all-providers       # every configured Provider, even under a pin
```

`scoutline doctor` returns a **schema-version-2** `DiagnosticsReport`
listing every built-in Provider with its configured state, declared
Capabilities, probe status, and a one-line cache summary under
`cache.summary`. It exits 1 when the effective Provider is unconfigured
or any configured probe fails.

```bash
scoutline doctor                # full diagnostics
scoutline doctor --no-tools     # metadata only, no transport
scoutline doctor --provider minimax
scoutline doctor --provider tavily
```

Inventory derivation is descriptor-driven: `capabilityMatrix` lists, for
each advertised capability, exactly which built-in Providers supply it.
`sharedCapabilities` and `zaiOnlyCapabilities` are gone; their two-array
derivation silently hid capabilities supplied by a subset of providers.
The matrix replaces them. `repository-exploration` is reported under
Z.AI alone; `reader` under Z.AI, Tavily, Exa, Firecrawl, Parallel, Jina,
You.com, Linkup, Spider.cloud, and DeepSeek; `crawl` and `map` under Tavily,
Firecrawl, and Spider.cloud; `research` under Tavily, Exa, Parallel,
Perplexity, Jina, You.com, and Linkup. Doctor help derives its
unsupported lists from the same descriptor metadata for every other
Provider.

### Repository Pipeline

```text
repo argv
  -> parse-level grammar validation
  -> --provider / SCOUTLINE_PROVIDER / routing.repository-exploration
       / quota-ranked configured suppliers / compatibility zai if none eligible
  -> descriptor capability check (repository-exploration)
  -> descriptor.isConfigured (effective Provider)
  -> descriptor.create -> Adapter
  -> Provider-neutral Explorer (canonical paths, BFS, projection)
       -> executeRepositoryOperation
            -> validate -> Adapter cache identity -> partitioned cache
            -> legacy candidate decode
            -> Adapter invoke (Z.AI: resolved public/internal ZRead name),
               wrapped through one retry (single-retry non-Vision policy)
            -> normalized cache write
  -> schema-version-1 CommandResult
```

The Explorer owns canonical repository paths, deterministic breadth-first
traversal, deduplication, request-bound directory safety, schema-v1
projection, and local `--max-chars` Output Budget projection. The Z.AI Adapter owns
credential resolution, legacy-key reconstruction, encoded MCP error
parsing, and best-effort per-attempt close.

### Reader Pipeline

```text
read argv
  -> parse-level grammar validation (URL scheme, --extract mode)
  -> --provider / SCOUTLINE_PROVIDER / routing.reader
       / quota-ranked configured suppliers / compatibility zai if none eligible
  -> descriptor capability check (reader)
  -> descriptor.isConfigured (effective Provider)
  -> descriptor.create -> Adapter
  -> thin read handler (commands/read.ts)
       -> executeReaderOperation
            -> validate -> Adapter cache identity (canonical URL is the
               REWRITTEN URL) -> partitioned cache
            -> legacy candidate decode
            -> Adapter invoke (Z.AI: resolved public/internal WebReader
               name; URL rewrite as finalUrl), wrapped through one retry
               (single-retry non-Vision policy)
            -> normalized cache write
       -> projection: --max-chars whole-envelope budget / --extract <mode>
  -> schema-version-1 CommandResult (content-read or extract-read envelope)
```

Reader has **no Explorer module.** A single URL fetch does not need BFS,
depth semantics, or canonical paths — projection lives in the thin
`commands/read.ts` handler. The Z.AI Reader Adapter owns URL rewrite,
credential resolution, legacy-key reconstruction, encoded MCP error parsing,
and best-effort per-attempt close. `--full-envelope` is silently accepted
and ignored; the v1 envelope is always returned. `--max-chars` is a
whole-envelope Output Budget on both shapes (extract reads trim field
values only; extract envelopes report `originalItemCount` instead).

### Encoded MCP Error Taxonomy

Encoded `MCP error -<status>` strings and malformed ZRead wrappers are
recognized before success parsing. Raw Provider body, reset metadata, error
code text, and message strings are discarded:

| Provider condition | Public code | Status | Retry |
| --- | --- | --- | --- |
| Exhausted quota (`1310` or explicit exhausted limit) | `QUOTA_ERROR` | 429 | terminal |
| Transient 429 / "rate limited" | `API_ERROR` | 429 | one retry |
| Auth 401 / 403 | `AUTH_ERROR` | matching | terminal |
| Provider 5xx | `API_ERROR` | matching | one retry |
| Other 4xx (including 404) | `API_ERROR` | matching | terminal |
| Malformed envelope or success wrapper | `API_ERROR` | 502 | one retry |

Each repository operation receives the current single-retry non-Vision
policy. A retry creates a fresh Adapter transport attempt with one
best-effort close; cache hits construct and close no transport. A successful
operation does not become a failure when close rejects or times out, and a
primary failure remains the outward failure when close also fails.

### Repository Path Conventions

- Tree aliases omitted, empty, `/`, or `.` normalize to root `""`.
- File paths must be non-root; the root is invalid for `repo read`.
- Leading `./` and leading `/` are accepted on File; leading and trailing
  `/` are stripped and repeated `/` collapses on both.
- Actual `.`/`..` segments, backslashes, and ASCII control characters are
  rejected.
- Percent escapes (`%XX`) are never decoded — they remain literal.

BFS expands only while `level < depth`, enqueues a canonical directory once,
preserves Provider sibling order, and snapshots in breadth-first order.
Canonical-but-outside child paths fail the whole tree rather than redirect
traversal; a mid-tree failure rejects the whole operation with no partial
result.

## Test Commands

```bash
# From packages/scoutline
npm run build
npm test                                # alias for npm run test:offline
npm run test:offline                    # full offline suite
npm run test:smoke                      # executable smoke suite
SCOUTLINE_LIVE_TESTS=1 npm run test:live               # both opt-in live files
SCOUTLINE_LIVE_TESTS=1 npm run test:live:release       # requires Z_AI_API_KEY + MINIMAX_API_KEY
```

`npm run prepublishOnly` is wired to the full offline suite, so publishing
without a green offline build fails fast.

## MiniMax Direct Transport

The MiniMax Adapter uses a direct HTTP transport for Search, Vision, and
Quota. The transport implementation lives in
`src/providers/minimax/coding-plan-client.ts`. Quota uses a narrow
Adapter-local transport against
`<baseUrl>/v1/api/openplatform/coding_plan/remains` to report plan usage.
The earlier `mmx-cli/sdk` dependency was removed in 0.6.0 — the direct
transport requires no SDK and is the sole runtime path for every MiniMax
capability. The same Search, Vision, quota, diagnostics, media, error, and
live conformance suite must pass before any transport change ships.
