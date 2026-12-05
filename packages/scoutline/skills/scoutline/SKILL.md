---
name: scoutline
description: |
  Multi-provider web search, page reading, evidentiary HTTP fetch, Wayback archive diffing,
  page monitoring, scholarly lookup, GitHub repo exploration, vision, and structured
  investigations via `scoutline`. Select providers with `--provider <id>`; always-on
  provider fallback reroutes unavailable capabilities unless `--no-fallback` is passed.
---

# Scoutline

Invocation guide for `scoutline`. The CLI is self-documenting — `--help` at any
level (`scoutline --help`, `scoutline <command> --help`,
`scoutline investigate --workflow --help`) is canonical for flags and options.

## References

Load these on demand rather than keeping everything in context:

- [`references/setup.md`](references/setup.md) — provider API keys, `scoutline init`, headless `scoutline config`, and Investigation Judge setup
- [`references/providers.md`](references/providers.md) — 21-provider capability matrix, selection precedence, fallback, fan-out, Fusion ranking, and limits
- [`references/investigation.md`](references/investigation.md) — `investigate` EvidencePack, `--verify`, EXPERIMENTAL `--requirements`/`--workflow`/`--caller-request`, consent gating, structured exit-1 partials, and dated judge compatibility
- [`references/commands.md`](references/commands.md) — deep command contracts (`science`, `read`, `repo`, `fetch`/`archive`/`watch`, `batch`, `tools`/`call`/`code`), `--context`/`--context-stdin`, `--max-chars`, cache, journal, usage, and error taxonomy

## Commands

| Command | Purpose | Posture / Notes |
| --- | --- | --- |
| `search` | Real-time web search (`--provider a,b` / `all` fans out) | Provider-backed; `--context` / `--context-stdin` local steering |
| `read` | Fetch web page as Markdown or `--extract` items | Provider-backed (10 suppliers); `--max-chars` budget |
| `science` | Keyless scholarly `search` / `get` (5 suppliers) | Credential-free (optional rate-limit keys) |
| `fetch` | Direct binary-safe HTTP client (`--md5`/`--sha256`/`--pdf`/`--raw`) | Credential-free, no AI provider or fallback |
| `archive` | Wayback Machine `cdx`, `get`, and `diff` | Credential-free, no AI provider |
| `watch` | Keyless page monitoring (`add`/`list`/`remove`/`run`/`feed`) | Stateful (`~/.scoutline/watch`); rejected under `--isolated` |
| `crawl` | Multi-page site traversal (Tavily, Firecrawl, Spider.cloud) | Provider-backed; rejected under `--isolated` (async resume state must persist) |
| `map` | URL-set discovery without page fetches | Provider-backed (Tavily, Firecrawl, Spider.cloud) |
| `research` | Deep research with citations (7 providers; 4–250 credits) | Provider-backed; `--context` / `--context-stdin`; rejected under `--isolated` |
| `investigate` | Local EvidencePack pipeline; `--verify`; EXPERIMENTAL `--requirements`, `--workflow`, `--caller-request` | Provider-backed (`audit` and `inspect`/`readEvidence`/`delete` are local/offline) |
| `repo` | GitHub `search`/`read`/`tree`/`brief` (Z.AI) | Provider-backed (Z.AI only; schema v1) |
| `vision` | Image/screenshot/video analysis (`analyze`, specialized ops, `batch`) | Provider-backed (Z.AI, MiniMax) |
| `batch` | Run a JSON manifest of ops in one process | Distributes across providers by default; fallback stays on |
| `quota` | Normalized plan usage dashboard (`--all-providers`) | Provider-backed |
| `doctor` | Provider health & verification diagnostics (`--no-tools`, `--available`) | Operational probe + snapshot state |
| `tools` | List Z.AI MCP tools (`--filter`, `--full`, `--typescript`) | Z.AI only |
| `tool` | Inspect one Z.AI MCP tool schema | Z.AI only |
| `call` | Invoke a raw Z.AI MCP tool (`--json`, `--file`, `--stdin`, `--dry-run`) | Z.AI only |
| `code` | Chain Z.AI MCP tools in QuickJS (`run`, `eval`, `interfaces`) | Z.AI only |
| `history` | Saved `--save` artifacts + offline `recall`, `export`, `note`, `clear` | Credential-free local store |
| `cache` | Inspect (`stats`), `clear`, or `prune` `~/.scoutline/` caches | Credential-free local store |
| `usage` | Report 90-day local call-attempt counters (`usage.json`) | Credential-free local store |
| `config` | Read/write `~/.scoutline/config.json` (`get`/`set`/`unset`) | Scriptable, no TTY; credential paths refused |
| `init` | Interactive onboarding wizard (`--unregister` reverses agent setup) | Requires TTY (incl. judge setup step) |

## Invocation Essentials

### Output & Redaction

- **Default output is `data`** (`-O data`): raw JSON/value for token efficiency. Use `-O json` (or `--output-format json`) for `{ success, data, timestamp }` wrapping, or `-O pretty` for indented JSON.
- Text modes (`compact`, `markdown`, `refs`, `tty`) fall back to JSON for structured-only commands (`repo`, `read --extract`, `investigate`).
- Errors emit a redacted JSON envelope on stderr (`VALIDATION_ERROR`, `AUTH_ERROR`, `QUOTA_ERROR`, `UNSUPPORTED_CAPABILITY`, `UNSUPPORTED_OPTION`, `API_ERROR`, `NETWORK_ERROR`, `TIMEOUT_ERROR`, `FILE_ERROR`, `CONFIGURATION_ERROR`, `CODE_EXECUTION_ERROR`). Unknown flags are ignored unless `SCOUTLINE_STRICT_FLAGS=1`.

### Exit Codes & Structured Partials

- **`0`**: Success or complete result (`watch run`: no change / baseline established).
- **`1`**: Error envelope on stderr **or** a valid structured outcome on stdout:
  - `investigate --requirements` / `investigate --workflow`: exit `1` means an **honest structured partial** (absent judge/consent, indeterminate judgment, missing extractor, or incomplete coverage). **Do not blindly retry exit 1** — parse stdout JSON (`status`, `outcomes`/`cells`/`report`, `stopReason`, `usage`) and inspect what succeeded vs remained unresolved.
  - `watch run`: exit `1` means a change or permanent URL move was detected.
- **`2`**: `watch run` fetch/output delivery error, or `investigate --workflow` `monitor` late-commit rejection.
- **`130`**: Interrupted (`SIGINT` / `USER_CANCELLED`). Extraction, audit, and monitor workflows may return earned partial results with `cancelled: true`; `investigate --caller-request` never undoes a committed round.

### Provider Selection & Fallback

- **Precedence** (capability commands): `--provider <id>` > `SCOUTLINE_PROVIDER` > `routing.<capability>` > quota-ranked configured suppliers > `zai` compatibility default. `doctor` and unpinned `quota` are observational: they list or report all configured providers and do not apply routing or quota ranking.
- **Provider fallback is on by default**: selecting a provider that lacks a capability (or fails eligibly at runtime) emits a stderr notice and reroutes in registry order. Pass `--no-fallback`, set `SCOUTLINE_NO_FALLBACK=1`, or run `scoutline config set fallbackEnabled false` to disable rerouting; capability gaps fail with `UNSUPPORTED_CAPABILITY`, while runtime failures retain their original error. This is recommended for cost-sensitive `crawl`/`map`/`research` to avoid double billing.
- **Search fan-out**: `--provider a,b` or `--provider all` (or `scoutline config set fanout true`) runs parallel arms (`N` arms = `N` billable calls) and merges with RRF Fusion (`config set fusion occurrence` restores legacy ordering).

### Investigation Judge & Experimental Modes

- `--requirements`, `--workflow`, and `--caller-request` are **EXPERIMENTAL**. Non-default OpenRouter judge profiles (Liquid, Baseten, Nace, Perplexity) are **EXPERIMENTAL**.
- Semantic judging defaults to route `openrouter` (`OPENROUTER_API_KEY`) and model `typesafe/jev-1.14`. Direct TypeSafe (`TYPESAFE_API_KEY`) requires explicit `SCOUTLINE_JUDGE=typesafe` or `scoutline config set judge.route typesafe`. Override model per run with `SCOUTLINE_JUDGE_MODEL` or persistently with `scoutline config set judge.<route>.model <id>`.
- **Keys alone are inert**: transmission requires explicit consent (`SCOUTLINE_JUDGE_TRANSMIT=1` or `scoutline config set judge.<route>.transmitConsent true`). Without consent, deterministic evaluation continues and semantic fields remain unresolved (honest partial exit `1`).
- **No judge fallback**: `allowFallbacks: false`, `maxAttempts: 1`. Invalid higher-priority judge env controls or model-identity mismatches fail closed.
- **Workflow consent gating**: `comparison`, `extraction`, `resolution`, and semantic `monitor` ticks route judgment through the authorized runtime judge (consent-gated; requests may not embed a judge). `audit` is local-Git-only (no provider or judge).
- See [`references/setup.md`](references/setup.md#investigation-judge-setup) for configuration and [`references/investigation.md`](references/investigation.md) for partial handling and dated compatibility evidence.

### Cache, Journal & Isolation

- Prefer `scoutline history recall "<query>"` offline before repeating a search.
- Use `--no-cache` / `--no-journal` to bypass local cache/journal for one run, `--save [<path>]` to save a clean report, and `--isolated` for per-process cache/artifact isolation.

## Examples

```bash
# 1. Search, multi-provider fan-out, read, and direct evidentiary fetch
scoutline search "React 19 new features" --count 5
scoutline --provider tavily,exa search "rust async runtimes"
scoutline read https://docs.example.com/api
scoutline fetch https://api.github.com/repos/nodejs/node --sha256

# 2. Keyless scholarly lookup, Wayback diff, and page monitoring
scoutline science search "graph transformers" --year 2020:2024
scoutline science get 10.1038/nature12373
scoutline archive diff https://example.com/ --since 30d
scoutline watch run --all

# 3. Local EvidencePack investigation, claim verification, and offline recall
scoutline investigate "rust async | rust tokio" --sources 8
scoutline investigate "X is fast. Y lags." --verify
scoutline history recall "rust async" --limit 5

# 4. Headless judge consent + EXPERIMENTAL structured investigation modes
export OPENROUTER_API_KEY="your-openrouter-key"
scoutline config set judge.openrouter.transmitConsent true
scoutline investigate --requirements reqs.json
scoutline investigate --workflow workflow.json

# 5. Diagnostics, quota, config, and cache inspection
scoutline doctor
scoutline quota --all-providers
scoutline config get judge
scoutline cache stats
```
