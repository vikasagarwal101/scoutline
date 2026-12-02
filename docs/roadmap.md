# Product Roadmap

This doc is **forward-looking only**: it holds product principles, candidate
features, and explicit exclusions. Completed work is not tracked here —
`CHANGELOG.md` is the durable record of what shipped. Candidates marked
"seed" carry their verified facts, scope, and decision gates in
`docs/plans/v2/`; a seed graduates to a plan (PRD/DESIGN/TASKS, cf.
`docs/plans/provider-isolation/`) when picked up.

Ordering principle: contract-free local features first; contract-extending
features next; features that reverse a written decision (ADR) last.

## Product Principles

- Preserve the data-only default stdout and the structured JSON error contract.
- Keep normal commands deterministic wrappers around named operations; Code Mode remains the explicit escape hatch for arbitrary tool chains.
- Keep local artifacts, local context, and cached responses separate so users control what leaves their machine.
- Make every new operation testable without a live API where practical.
- Keep provider adapters behind a stable Scoutline command and capability
  contract. Adding a provider must never require changing command execution/dispatch
  modules, capability interfaces, normalized fixtures, or outward result shapes.
  (The one expected per-provider command-module edit is the `init` wizard's
  `PROVIDER_PROMPT_META` row in `src/commands/init.ts`, enforced by
  `tests/provider-init-meta.test.js`.)

## Candidate Features

### Studied seeds — contract-free (pickup-ready)

### Studied seeds — contract-extending

- **Fan-out fusion & ranking layer**
  (`docs/plans/fanout-fusion/`) — **SHIPPED** (0.23.0; ADR-0012 accepted). Grilled Q1–Q7
  (2026-09-18): RRF default-on via `config set fusion` (no query
  flag) + init prompt; near-dup clustering in v1 (canonicalization
  widening + title shingles); provider weights deferred behind an
  unseeded routing-preference capability; ADR-0012 (accepted)
  supersedes ADR-0004. Plan set: PRD (12 ACs) / DESIGN (D1–D7) /
  TASKS (T1–T7).
- **GLM-OCR: supersede the vision-model OCR path**
  (`docs/plans/v2/20-glm-ocr-supersede-vision-ocr.md`) — **SHIPPED**
  (PR #265; ADR-0014; grilled 2026-09-20 with live API investigation
  incl. funded-key probes): exhaustion-aware routing for `vision
  extract-text` (1113 → loud fallback to plan-covered vision chat),
  token-metered $0.03/1M, layout_parsing cached (content-hash key),
  no ZHIPU parity. Plan set `docs/plans/glm-ocr/` retained for
  reference.
- **Science-vertical search commands**
  (`docs/plans/v2/18-science-verticals.md`) — **SHIPPED** (PR #139; polish
  + execution-hardening rounds in 0.21.1: PRs #162/#169 closed #141/#145/
  #147/#148/#149/#150/#151); the seed is retained for reference. Remaining
  follow-up: #140 (cache/retry plan gap).

- **`compare` command** (`docs/plans/v2/03-compare-command.md`) —
  *shelved (product decision 2026-08-15)*: superseded by multi-provider
  fan-out ([ADR-0004](adr/0004-multi-provider-search-fanout.md),
  accepted and implemented — see `CHANGELOG.md` "0.16.0"); the
  plan's arm-execution design transferred.

- **`--stream` streaming output** (`docs/plans/v2/17-streaming-output.md`)
  — JSONL event stream (start/progress/data/warning/error/complete) on
  stdout; non-streaming contract unchanged when absent. Tavily + Exa
  research SSE documented; Perplexity Agent API typed SSE now available
  (PR #114 unblocked it); Jina deferred (credits). Plan audit-corrected
  and pickup-ready at `docs/plans/streaming-output/`. Effort: medium.

### Studied seeds — ADR-gated (start with a superseding ADR, not code)

- **`serve` — MCP server mode** — **Deferred indefinitely**

### Studied seeds — visionary

- **`investigate` pipeline** (`docs/plans/v2/06-investigate-pipeline.md`)
  — **SHIPPED** (PR #264; ADR-0013, plan set
  `docs/plans/investigate-pipeline/` retained for reference).
  `verify` mode shipped (`CHANGELOG.md` 0.24.0: `investigate --verify`).
- **Selection strategies** (`docs/plans/v2/11-selection-strategies.md`) —
  `--strategy cheapest|freshest|diverse` extending the quota-aware ranking.

## Deferred Pending Work

### Cache-entry migration across credential sources (Fork-C)

When a user moves a credential between an environment variable and
`config.json` (or changes its value), the response-cache fingerprint
changes, so entries written under the old credential stop hitting on the
new one. Scoutline does **not** migrate, rewrite, or invalidate those
entries — they expire naturally (default 24h TTL) or are cleared manually
via `scoutline cache clear`. Reusing entries written under a previous
credential is deferred pending a concrete design; until then, `scoutline
cache clear` after a credential change is the documented recovery path.

## Deliberately Out of Scope

- **Cache replay commands** — rejected in the 2026-08-15 study as redundant:
  output-format flags are excluded from the cache key, so re-running with a
  different `--output-format` is already a network-free re-render.
  (`cache stats` and `cache clear` shipped.)
- **Offline mode (serve-from-cache-only)** — needs a new stable error code
  for cache-miss-under-offline while the cache is documented best-effort;
  weak foundation for an offline *promise*.
- **Local embeddings index** — needs an embedding dependency; revisit after
  the research journal (seed 07) exists.
- **`--fresh` / per-invocation `--cache-ttl`** — `--no-cache` already
  exists; marginal value does not justify new flag surface.
- **Serving the CLI itself as an MCP server** — reversal candidate: see
  ADR-gated seed 12.
- **Cross-provider result normalization / multi-provider fan-out beyond
  search** — the search-only reversal shipped ([ADR-0004](adr/0004-multi-provider-search-fanout.md)
  accepted, superseding ADR-0002 decision 6 for search; see
  `CHANGELOG.md` "0.16.0"). Reader, crawl, map, research, and vision
  remain strictly single-provider + fallback.
- **Additional search source-quality controls** beyond the existing
  filtering and merge behavior.
- **Dynamic provider loading, user-supplied adapter files, or external
  adapter packages.**
- **Migration of the orphaned legacy `~/.cache/zai-cli/` directory** —
  entries there are never rewritten, migrated, or deleted.
- **Provider inference from credentials** — provider selection stays
  explicit (`--provider`, `SCOUTLINE_PROVIDER`, the routing table, fallback).
  Provider fallback itself shipped (`--no-fallback` / `SCOUTLINE_NO_FALLBACK`
  to opt out); *inferring* a provider from ambient credentials remains
  excluded.
- **MiniMax raw tools.** (Code Mode, image diff, video analysis, and
  repository exploration shipped — see `CHANGELOG.md`.)
- **MiniMax Reader Adapter, removing the deprecated `--full-envelope` flag,
  and a `--max-items` truncation policy for extract reads.**
- **A deprecation notice for the legacy `ZAI_CACHE*` / `ZAI_MCP_TOOL_CACHE*` /
  `ZAI_MCP_CACHE_DIR` aliases** (deferred to a future release).

These capabilities can be reconsidered only after a concrete need is
proven; reversing a written decision starts with an ADR, following the
ADR-0002 precedent (provider fallback was once "deliberately out of scope"
too).
