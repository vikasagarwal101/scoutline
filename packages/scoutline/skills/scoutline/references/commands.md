# Command Reference

Deep operational contracts for non-investigation commands, local state, and
output/error semantics. Use `scoutline <command> --help` for full option lists.

## Science

Keyless scholarly literature search and retrieval across five suppliers:
arXiv, OpenAlex, Crossref, PubMed, and Europe PMC. No API key is required —
`scoutline science` dispatches credential-free. Optional `OPENALEX_API_KEY` and
`NCBI_API_KEY` environment variables unlock higher rate limits.

```bash
scoutline science search "graph transformers" --year 2020:2024
scoutline science search "attention" --author Vaswani --provider crossref
scoutline science get 10.1038/nature12373
```

- `science search <query>` — merged, deduplicated works across suppliers (default fan-out; `--provider <id>` pins one). Controls: `--author <name>`, `--year <y|y:y>`, `--venue <name>`, `--type <article|preprint|conference-paper|chapter|dataset|review|other>`. Each control is consumed only where the supplier wire supports it and rejected with `UNSUPPORTED_OPTION` elsewhere.
- `science get <identifier>` — fetch one work by bare DOI (`10.1038/nature12373`), numeric PMID (`31672840`), or arXiv id (`2401.12345`).
- Responses cache locally for 24h per supplier and request (`--no-cache` bypasses); transient failures (timeouts, network errors, 5xx) retry once with backoff while supplier 429s surface as terminal quota errors.
- Supplier deadlines cover response body reads. Caller cancellation takes precedence if it coincides with a deadline.
- `science search` fan-out save entries (including full artifacts from `--max-chars` compaction) record `provider.mode: "fanout"` and list contributing suppliers in `provider.arms` (one surviving supplier still counts as fan-out).

## Local Context Steering (`--context` / `--context-stdin`)

`research` and `search` accept a local notes file (markdown headings + question
lines, max 256 KiB) via `--context <path>` or `--context-stdin` (mutually
exclusive).

- `research ... --context notes.md` defaults to `--context-mode organize` (re-presents the report locally following headings; wire request and cache key unchanged). `bias`/`both` append a `(focus: ...)` segment derived from the file — only that segment leaves your machine, and it changes the cache key (separate paid job). Resume commands carry the context flags; `--context-stdin` runs must re-pipe identical content.
- `search ... --context notes.md` derives up to 8 sub-queries from headings and questions, keeps the original query first, and merges/dedupes results (`N sub-queries × M arms` billable searches under fan-out; mutually exclusive with `--merge`).
- Outputs record counts, source path, and SHA-256 — never raw file content.

## Saved Artifacts, History & Research Journal

Provider-backed commands accept `--save [<path>]` to store a clean report under
`SCOUTLINE_ARTIFACTS_DIR` (default `~/.scoutline/artifacts/`) alongside an
`index.json` metadata log. `--save-format markdown` renders human-readable;
overwriting an existing export target requires `--save-force` (`FILE_ERROR`
otherwise). `--save-force` rejects `false` and attached `=0`, `=no`, or `=off`
(case-insensitive); detached values remain positional. Reports are redacted
through the same seam as stdout and untouched by cache operations.

Every `search`, `read`, `research`, and `science` call (including batch ops)
records a local skeleton journal entry (query, provider, url+title identity,
content hash; mode `0600`, never uploaded, secrets redacted). Warm cache hits
record a thin repeat marker only when an eligible full entry matches under the
same cache key (fan-out checks capability, query, fan-out mode, supplier set,
and ordered merged results; pinned search checks query and ordered results for
the same capability and effective supplier); when no eligible full entry
matches, the search writes a full entry instead.

- **Prefer `scoutline history recall "<query>"`** offline before re-running a search (`--as-of <date>` filters inclusively `<=` using ISO-8601 or digit-only epoch milliseconds from `0` through `8640000000000000`; bodies are not stored without `--save`).
- Escape hatches: `--no-journal` for one call, `scoutline config set journal false` globally.

```bash
scoutline search "x" --save report.md --save-format markdown
scoutline history list --since 7 --command search         # --since N = day count
scoutline history show 20260829T142233Z-7f3a
scoutline history recall "rust" --capability search --as-of 2026-08-01
scoutline history note --capability search "decision: tavily for finance"
scoutline history export --since 2026-09-01                # --since = ISO date
scoutline history clear                                     # journal entries only
```

## Reader (`scoutline read`)

Returns schema-version-1 structured values:

| Read shape | v1 schema |
| --- | --- |
| Content read (default) | `{schemaVersion:1, url, finalUrl, title, content, contentFormat, truncated, originalContentLength}` |
| Extract read (`--extract code\|links\|tables\|headings`) | `{schemaVersion:1, url, finalUrl, mode, items, truncated, originalItemCount}` |

- Text modes (`compact`, `markdown`, `refs`, `tty`) emit `content` directly for content reads and **fall back to JSON** for extract reads (`-O data` always emits the envelope).
- `--max-chars` applies a whole-envelope Output Budget (content reads trim later paragraphs then bottom sections, setting `truncated: true`; extract reads trim field values only without dropping field names or URLs). `--full-envelope` is silently accepted and ignored.
- Cache namespace: `v2.reader-reader-fetch.<provider>.<credential-hash>.<request-hash>.json` keyed on the rewritten `finalUrl`. Legacy v0.2 Z.AI entries remain readable read-only and write through on hit; `--extract`, `--max-chars`, and output mode are post-cache projections.

## Repository Exploration (`scoutline repo`)

Z.AI-only (`repository-exploration`). Returns schema-version-1 JSON (text modes
fall back to JSON):

| Command | v1 schema |
| --- | --- |
| `repo search` | `{schemaVersion:1, repository, query, language, excerpts:[{text}], truncated, originalTextLength}` |
| `repo read` | `{schemaVersion:1, repository, path, content, truncated, originalContentLength}` |
| `repo tree` | `{schemaVersion:1, repository, path, depth, snapshots:[{repository, path, entries:[{name, path, kind}]}]}` |
| `repo brief` | `{schemaVersion:1, repository, focus, coverage:{probes}, tree?, docs?, entryPoints?, files?:[{path, content, truncated, originalContentLength}], detected:{hasReadme, hasManifest, manifestKinds}}` |

- `repo brief` `--focus` subsets `structure,readme,manifest,files` (tree always runs). File reads pick the shallowest README plus up to one manifest per kind (`package.json`, `pyproject.toml`, `Cargo.toml`, `go.mod`) capped at 4 reads total (`go.mod` drops when a README is present). `--max-chars` applies once to the assembled brief (tree is never truncated); `repo tree` rejects `--max-chars` (`UNSUPPORTED_OPTION`).
- Tree aliases omitted/empty/`/`/`.` normalize to `""`; `repo read` rejects root `""`; `.`/`..`, backslashes, and ASCII control chars are rejected; `%XX` escapes stay literal.
- Cache namespace: `v2.repository-exploration-<operation>.<provider>.<credential-hash>.<request-hash>.json`.

## Watch & Archive (`scoutline watch`, `scoutline archive`)

Keyless and credential-free. `watch` state lives under `SCOUTLINE_WATCH_DIR`
(default `~/.scoutline/watch`) and is rejected under `--isolated` (as are
stateful `research` and `crawl`; `map` is stateless and allowed).

- `watch run` cron exit contract: `0` no change (or baseline), `1` change or permanent move (`moved`), `2` fetch error (snapshot ring unchanged) or output delivery failure (can occur after snapshot advance). Pending output drains without a deadline. `--all` runs every target and exits worst-wins (`2 > 1 > 0`); validation errors stay house exit `1`.
- `watch add <url> [--name <name>] [--keep 1..100]`, `watch remove <name-or-id> [--purge]`, `watch feed <name-or-id> [--format jsonl|rss]` (`rss` uses `guid` `{targetId}:{gen}`).
- `archive get <url> [--at <timestamp|best>]`: `--raw` replays decoded text preserving trailing-newline state when `--raw` selects the output mode (redaction still applies; binary captures report a status line; explicit `-O` wins). Returns `NETWORK_ERROR` if the final replay cannot identify the served capture.
- `archive diff <url> --since <date|duration>`: selects newest CDX capture at or before the cutoff; returns `VALIDATION_ERROR` if Wayback serves a capture after the cutoff or if no eligible CDX capture exists.

## Batch (`scoutline batch`)

Runs a schema-v1 JSON manifest (`allowlist: search, read, research, repo,
vision, crawl, map`) in one process (`scoutline batch manifest.json`, `cat
manifest.json | scoutline batch -`, `--dry-run`, `--concurrency 1..8` default 4,
`--fail-fast`, `scoutline vision batch './shots/*.png' --out out/`).

- **Distribution is default**: unpinned ops distribute round-robin per capability group in registry order (`routing.<capability>` is ignored; search fan-out is suppressed).
- **Fallback stays on by default**: each op tries its initial assignment first and may fall back on eligible errors (`resolvedProvider` keeps the initial assignment; fallback completions log `completed via <provider> (fallback)` in record `stderr`). Disable with `--no-fallback`, `SCOUTLINE_NO_FALLBACK=1`, or `config set fallbackEnabled false`.
- **Output-parent filesystem policy**: real runs with file outputs (including `vision batch` summary) require an owned Linux ext4 or safely masked VFAT parent directory with group/other write bits clear and accessible procfs (ext4 preserves ACLs; VFAT rejects multiple destinations in one directory and trailing-dot aliases). Dry runs skip policy probes and file writes (vision `--out` still creates a missing dir).

## Raw MCP Tools & Code Mode (Z.AI)

- `scoutline tools [--filter <text>] [--full] [--typescript] [--no-vision]`
- `scoutline tool <name> [--no-vision]`
- `scoutline call <tool> [--json <json> | --file <path> | --stdin] [--dry-run] [--no-vision]`
- `scoutline code run <file.js|file.ts>` / `code eval "<js>"` / `code interfaces`: executes in QuickJS. `.ts` supports erasable TypeScript syntax only (no `tsconfig`, runtime enums, JSX, or imports). Guest names normalize dotted/punctuated tool names (`scoutline_zai.<server>_<tool>`); name collisions fail fast with `VALIDATION_ERROR`. Tool errors throw `MCP tool call failed` without provider diagnostic leakage or retries. Execution/syntax/deadline errors report `CODE_EXECUTION_ERROR` (exit 1; `--logs` may truncate without marker). Draft-07 tuple `minItems`/`maxItems` and `additionalItems` guide interfaces but are not runtime validation.
- Z.AI MCP env tuning: `ZAI_MCP_VISION_RETRY_COUNT` (default `2`), `ZAI_MCP_RETRY_COUNT` (default `1`), `Z_AI_TIMEOUT` (ms, default `30000`), and `Z_AI_VISION_MCP` (default enabled; `0`/`false` disables the vision MCP server for faster non-vision startup — `--no-vision` is the per-run equivalent on `tools`/`tool`/`call`, and explicit `--vision` overrides it on non-TypeScript `tools`, `tool`, and `call`; see [Vision MCP configuration](https://github.com/vikasagarwal101/scoutline/blob/main/docs/configuration.md#vision-mcp)).

## Output, Quota, Doctor, Cache & Usage Ledger

- `quota` (schema v1 `QuotaDashboard`): sorts healthy-first (`ok`, `error`, `no-capability`); exits `1` if any provider fails; `--all-providers` overrides a pin.
- `doctor` (schema v2 `DiagnosticsReport`): carries `capabilityMatrix`, `cache.summary`, `availability` (`ok`/`exhausted`/`error`/`unconfigured`), `availableProviders`, `quota`, and `verification`; `--available` filters rows to `ok`.
- **Local Cache** (`~/.scoutline/{cache,tools}`; never `XDG_CACHE_HOME`): `cache stats`, `cache clear` (best effort, 30s response write-lock timeout, exits `0` on skipped removals, reports purged orphaned stages on trusted Linux), `cache prune [--older-than <D>] [--provider <id>] [--capability <id>]` (selectors AND together and match v2 filenames only).
  - Env vars: `SCOUTLINE_CACHE` (`1`), `SCOUTLINE_CACHE_TTL_MS` (`86400000`), `SCOUTLINE_CACHE_SIZE_MB` (`100`), `SCOUTLINE_CACHE_DIR` (`~/.scoutline/`). Legacy `ZAI_CACHE*` and `ZAI_MCP_*` aliases are accepted at lower precedence.
- **Usage Ledger**: 90-day local attempt counters in `~/.scoutline/usage.json` (moved with `SCOUTLINE_CONFIG_DIR`; credential-free `scoutline usage [--days N] [--provider <id>]`). Cache hits record nothing; retries count as attempts.
- **Encoded MCP Error Taxonomy (Z.AI)**:

| Provider condition | Public code | Status | Retry |
| --- | --- | --- | --- |
| Exhausted quota (`1310` or explicit exhausted limit) | `QUOTA_ERROR` | 429 | terminal |
| Transient 429 / `"rate limited"` | `API_ERROR` | 429 | one retry |
| Auth 401 / 403 | `AUTH_ERROR` | matching | terminal |
| Provider 5xx | `API_ERROR` | matching | one retry |
| Other 4xx (incl. 404) | `API_ERROR` | matching | terminal |
| Malformed envelope or success wrapper | `API_ERROR` | 502 | one retry |
