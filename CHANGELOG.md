# Changelog

## [Unreleased]

### Fixed

- `history note` rejects a `--title` before the first `--url` or a second
  title for the same row before writing the note (#602).

## [0.27.3] - 2026-12-28

### Fixed

- **Fallback switch notices name a provider that will run (#608):** when a
  candidate fails and the plan entries after it are skipped as unconfigured or
  incapable, the `— trying <provider>` notice now names the next eligible
  candidate, or is not printed when none remains.

- **MiniMax and Z.AI vision URL prefetches bound and cancel response streams (#640):**
  `fetchHttpImageAsDataUri` and `fetchUrlToTempPath` now stream response bodies
  through `readBoundedResponseBody` (which accepts an optional `AbortSignal`,
  cancels the reader at most once, and releases the reader lock in `finally`),
  cancelling immediately on limit breach and removing `arrayBuffer()` size
  checks. Missing or non-stream bodies fail closed with `VALIDATION_ERROR`,
  mid-body non-abort read failures map to `NETWORK_ERROR`, abort timers remain
  armed across the full body read and clear once in `finally` (mapping aborts
  to `TIMEOUT_ERROR`), and Z.AI writes temp files only after size and format
  validation. Public size limits (5/8/50 MiB), `fetchImageSource`/`fetchVideoSource`
  signatures, `ProviderImageFetchResponse` (Brave), and existing no-signal
  `readBoundedResponseBody` callers are unchanged.

- **Archive availability null body fails cleanly (#658):**
  `archive get` now treats a Wayback availability HTTP 200 JSON `null` body the
  same as a missing snapshot, returning `VALIDATION_ERROR` (400) with the
  existing no-snapshot guidance after one request and no retries instead of a
  raw `UNKNOWN_ERROR` TypeError. Valid envelopes, `{}` no-snapshot responses,
  and retry policies are unchanged.

- **You, Exa, Spider, Firecrawl, Linkup, and Tavily readers reject blank content and stop retrying malformed responses (#652):**
  Reader normalizers now reject whitespace-only content (including post-strip
  output on Exa `--no-images`/`--format text` and Tavily `--no-images`) with a
  sanitized `API_ERROR` and `retryable: false` before caching while preserving
  leading and trailing whitespace on non-blank content. Malformed reader
  envelopes, wrong-typed fields, and reader non-JSON HTTP 200 responses mark
  `retryable: false` (forwarded through `normalizeExaError`,
  `normalizeSpiderError`, `normalizeFirecrawlError`, and `normalizeTavilyError`
  only when `retryableExplicit` is set, and opt-in on Firecrawl's reader call so
  the diagnostics probe keeps its retry). Search, Firecrawl `{ success: false }`,
  Exa per-URL status tags, You `markdown: null`, Tavily `failed_results`, real
  HTTP 429/503 retries, and Spider's aborted-body `TimeoutError` are unchanged.

- **Cache eviction and prune count only regular non-symlink entries (#628):**
  `evictIfNeeded` and `pruneSubdirByAge` now inspect entries with `fs.lstat` and
  skip non-regular files, matching `cache stats` and `cache clear` (see #609).
  Eviction no longer counts foreign directories or symlinks toward the size cap
  and credits freed bytes only after `unlink` succeeds; prune's pre-unlink
  revalidation also uses `fs.lstat` plus `isFile()` so a mid-window swap to a
  symlink is never unlinked.

- **Non-JSON HTTP 200 science supplier responses are not retried (#665):**
  `boundedScienceGet` now maps JSON parse failures (`SyntaxError`, including
  BOM-prefixed non-JSON bodies and `res.json()` rejections) to
  `ApiError("<Supplier> returned a malformed response", 500, { retryable: false })`
  so science commands and diagnostics probes fail after 1 request instead of
  retrying once. Non-parse stream/network errors, timeouts, HTTP 429/5xx
  responses, and `format: "text"` responses keep their existing retry and
  return behavior.

- **Malformed Jina and DeepSeek reader responses are not retried (#649):**
  `ScoutlineError` now records whether `retryable` was passed explicitly,
  `ZaiError` and `ApiError` accept and forward explicit `retryable`, and
  `isOperationRetryableError` honours explicit `retryable` in both directions
  while leaving unmarked errors unchanged. Malformed and blank Jina/DeepSeek
  reader failures mark `retryable: false` (forwarded through
  `normalizeJinaError`), keeping their existing `API_ERROR` status codes and
  messages while making a single provider request.

- **Archive metadata that is not valid JSON is not retried (#644):** `archive
  cdx`, `archive diff --since`, and the availability lookup behind `archive
  get` now make a single request when an HTTP 200 metadata body fails to
  parse and report a sanitized `API_ERROR` 502 with `retryable: false`,
  instead of retrying four times and reporting `NETWORK_ERROR` with
  connection advice and the raw parser text. Valid responses (including the
  valid non-array compatibility), HTTP 429/503 and transport-failure retries,
  the metadata byte ceiling, timeouts, and capture replay are unchanged.

- **`watch feed --format jsonl` writes one newline per record (#667):** the
  jsonl feed appended its own `"\n"` to every record before handing it to
  `writeStdout`, which adds the line terminator itself, so the real CLI
  printed a blank line after every record and the document failed `watch`'s
  own change-log parser when read back. Stdout now byte-equals the on-disk
  change log; redaction, the empty-log output, the RSS document, and the
  fail-closed framing validation are unchanged.

- **Reader cache rejects whitespace-only content (#648):** cached reader
  results whose `content` is whitespace only are now treated as misses in the
  shared decoder without trimming non-blank content; Parallel and DeepSeek
  reader fetches reject whitespace-only content with a sanitized `API_ERROR`
  before caching; and Z.AI's `parseZaiReader` rejects whitespace-only content
  with `API_ERROR` 502 on both fresh fetches and legacy cache entries.

- **PDF indirect `/Length` resolution matches complete object headers (#630):**
  `findObjectHeaderOffset` now requires a PDF token boundary before the
  `N G obj` header, so `5 0 obj` no longer matches inside longer object numbers
  like `15 0 obj`. Streams whose indirect length previously resolved the wrong
  object (or fell back at embedded `endstream`/`endobj` bytes) now extract
  their full text; comment, string, hex-string, and stream-body lookalike
  guards are unchanged.

- **Help does not refresh provider quota (#639):** `doctor` and `quota` help
  invocations no longer make quota requests or write shared quota state.

- **Linkup and Exa preserve the research recreation budget on lock adopt (#670):**
  Linkup and Exa no longer set `recreatedAfterNotFound` before checking whether
  another caller already published a replacement task under the state lock.
  Adopting a peer task now leaves the one-recreation budget intact (matching
  Tavily and Parallel), so a `not_found` on the adopted task can still create a
  replacement instead of terminating with zero replacement POSTs or (on Linkup)
  deleting the adopted peer's state on the terminal error path. On Exa,
  returning after `createResearchTask` runs (including post-POST `EEXIST`
  adoption) still consumes the one-recreation cap.

- **Science suppliers reject wrong-typed HTTP 200 fields (#642):** the
  OpenAlex, Crossref, and Europe PMC normalizers now reject a wrong-typed
  required field or container (OpenAlex `authorships`, `title`, `doi`,
  `ids.pmid`, `abstract_inverted_index`, and `id` or `ids.doi` when either is
  the value that supplies the work's url or DOI; Crossref `author`, `title`,
  `URL`; Europe PMC `firstPublicationDate`, `title`) with a sanitized
  `API_ERROR` (`<supplier> returned a malformed response`, `retryable: false`,
  one request) instead of a raw `UNKNOWN_ERROR` crash or a non-string title or
  url. A wrong-typed OpenAlex optional field is omitted while the rest of
  the work is still returned, and an OpenAlex `science get` response that
  carries no work identity (an empty object or an error envelope) is the
  existing 404 no-work error instead of an empty `{title:"",url:""}` work.
  Valid responses and identifier normalization are unchanged.

- **Jina Reader rejects malformed responses (#641):** empty content or wrong-typed
  reader fields now cause a provider error instead of reporting a successful
  read or caching an invalid result. Valid Markdown and text reads are unchanged.

- **Watch state readers reject malformed list fields and duplicate live targets (#606):**
  `parseChangeLogLine` now rejects present `added`, `removed`, or `changed` values
  that are not arrays of strings with `VALIDATION_ERROR` naming the log file,
  line, and field across both `watch feed --format rss` and `--format jsonl`.
  `validateRegistry` now rejects duplicate live target `id` and `name` entries in
  `targets.json` with `VALIDATION_ERROR` (checking duplicate ids before names).
  Valid records, empty diff arrays, moved entries, `retiredIds`, and
  `pendingPurges` behave as before.

- **Watch change-log `null` lines fail closed as `VALIDATION_ERROR` (#659):**
  `parseChangeLogLine` now rejects JSON `null` lines with the existing
  malformed-JSON `ValidationError` naming the log file and 1-based line number
  (and append-only help text) instead of dereferencing `null.kind` and surfacing
  a raw `TypeError` as `UNKNOWN_ERROR` across `readChangeLog`, `watch feed`
  (`rss` and `jsonl`), and `pendingCapture`. Non-null primitives, arrays, empty
  objects, malformed JSON syntax, and valid entries keep their existing messages
  and behavior.

- **Ambiguous bare tool names no longer pick the first match (#607):** a bare
  leaf name shared by several discovered MCP tools now fails as unknown, the
  way an ambiguous public name does, instead of resolving to the first one.
  A leaf with exactly one match and a name with none behave as before.

- **Linkup research guards resume-state removal and aborts before creating tasks (#595):**
  terminal polls (`completed`, `failed`, and second `not_found`) now remove
  resume state under the identity lock (no-wait, reaping at most one stale
  lock) only when the persisted `requestId` still matches the finishing task,
  so a concurrent successor survives and earned terminal outcomes do not wait
  behind a live lock holder. Initial create and `not_found` recreation callbacks
  now check the abort signal before and after reading state and (on recreation)
  after removing stale state, restoring the prior record without overwriting a
  concurrent successor and issuing no create request after abort.

- **`doctor --available` keeps the exit code (#615):** the exit code now comes
  from the unfiltered probe outcomes, so hiding rows with `--available` can no
  longer turn a failing configured provider into exit 0. The flag still changes
  only the `providers` array.

- **Error envelopes restrict `code` to documented Scoutline error codes (#596):**
  `formatErrorOutput` now validates error `code` values against the full
  `ScoutlineErrorCode` union instead of echoing arbitrary unwrapped codes into
  the public JSON envelope. Unwrapped Node filesystem errors (such as `EISDIR`
  from a failed registration deploy) map to `FILE_ERROR`, other unwrapped
  errors (such as `ERR_INVALID_ARG_TYPE` from valueless `call --file`) map to
  `UNKNOWN_ERROR` without forwarding `help` or `statusCode`, and valid
  Scoutline codes (including store, cancellation, and configuration codes)
  pass through unchanged with identical exit codes and redaction.

- **Malformed `fetch -H` operands are rejected before transport (#601):** a
  header operand whose name is not an RFC 9110 token or whose value contains
  CR, LF, NUL, other C0 controls, DEL, or code points above U+00FF now fails as
  `VALIDATION_ERROR` naming the operand before any request is sent, instead of
  being silently dropped (`": v"`) or reported as `NETWORK_ERROR`. Well-formed
  headers, the #462 case-insensitive override, and redirect header stripping
  are unchanged.

- **Science reroute notices redact configured credentials (#600):** the pinned
  search reroute notices (live arm, cache-served arm, and the "dropped from this
  reroute walk" line) and the `science get` reroute notice now apply the same
  invocation redaction as the fan-out arm notice (#454), so an upstream error
  that echoes a configured key no longer reaches stderr verbatim.

- **`cache stats` counts only regular files (#609):** a foreign directory or
  symlink in a cache subdirectory is no longer reported as a live entry with
  bytes, and `cache clear` applies the same rule, so the two agree on what
  they count.

- **`init` discloses config state when canceling after a corrupt-config backup (#668):**
  after the default store moves a corrupt `config.json` aside, a non-zero exit or
  thrown error from the fresh-onboarding flow now emits a guarded stderr notice
  naming the preserved `.bak` path and reporting the actual live state from a
  fresh `inspect()`: absent/unconfigured with the exact `cp <backupPath> <filePath>`
  restore command, partial `agentRules`-only settings, a populated config left
  untouched, or an undetermined state when inspection fails. `.bak` deletion,
  concurrent-config clobbering, and exit codes are unchanged.

- **`init` backs up a corrupt config with the default store (#594):** the
  production config store now performs the
  `<config.json>.corrupt-<timestamp>.bak` rename the repair prompt promises,
  preserving the exact original corrupt bytes, rechecking under the shared
  config-write lock so a concurrently repaired config stays live, refusing
  to overwrite an existing timestamped backup, and avoiding the misleading
  second "WITHOUT a backup?" question when the backup succeeds; declining
  repair and genuinely failed renames keep their existing behavior.

## [0.27.2] - 2026-12-09

### Fixed

- **Caller continuation cancellation (#584):** If a caller `continue` is
  interrupted during the quota-snapshot read, it exits 130 with
  `USER_CANCELLED` and no HTTP status. The error reports that nothing was
  dispatched, and the retained revision stays intact.

- **`investigate --verify` verdicts need anchored evidence (#566):** a claim is
  now `corroborated` or `contradicted` only when at least one passage is
  anchored to it; shared vocabulary alone no longer decides a verdict. Each
  evidence pointer carries a `match` grade: `anchored` (the passage contains
  the claim's opening term and capitalized names, every numeric literal of the
  claim as a whole literal, and a strict majority of the claim's non-copula
  terms) or `hint` (any lesser term overlap). A claim with hint
  pointers alone is `unresolved` and keeps the hints. Previously one passage
  stating that Jupiter is the largest planet corroborated both "Jupiter is the
  largest planet." and "Mars is the largest planet.", and a passage stating
  42.195 corroborated a claim of 93.728, because any single shared term
  counted and digit fragments matched inside other numbers. A negation cue on
  a hint passage no longer yields `contradicted`, and `negationCues` counts
  anchored passages only. Both verdicts remain lexical hints, not entailment.
  The decoder keeps a pointer's `match` when present, fails closed on any other
  value, and adds none to packs saved before this change.
- **Science supplier body-read deadlines:** When a supplier deadline
  interrupts a response body read, report `TIMEOUT_ERROR` even if the
  transport rejects with a generic error. Caller cancellation still
  takes precedence when both occur.

### Removed

- **Internal monitor import (#588):** The legacy Z.AI monitor delegate at
  `scoutline/dist/lib/monitor-client.js` was removed along with unused internal
  exports.

## [0.27.1] - 2026-12-09

### Fixed

- **Post-input investigation interrupts (#550):** A user interrupt that lands
  while the awaited quota-snapshot read of a caller `start` is pending (after
  the request is admitted, before any record or dispatch), or in `investigate
  --requirements` once the engine stage has begun, now reports
  `code: "USER_CANCELLED"` with exit 130 and no `statusCode`. Previously, each
  reported `VALIDATION_ERROR` with `statusCode: 400`. The caller `start` error
  now says that nothing was dispatched, where it named the requirements run and
  claimed work was in flight; its help is unchanged. The requirements error and
  help are unchanged, so they still say that work was in flight and the remote
  completion state is unknown. Stdout stays empty and each interrupt
  registration is released once. Unchanged: an interrupt during an input read,
  a real input error, a fault the run raises itself (a malformed
  physical-attempt measurement stays `VALIDATION_ERROR`, exit 1), a caller
  `continue` at the same quota-snapshot read, the caller pre-dispatch
  cancellation with its ownership-release and retained-reference diagnostics,
  the comparison's delivered partial result at 130, and the monitor and
  resolution workflows.
- **Monitor workflow first-run setup hint (#549):** A valid, unpinned `investigate --workflow` request with `kind: "monitor"` and no configured search provider now fails with `CONFIGURATION_ERROR` (exit 3) and the `scoutline init` setup guidance after request validation and monitor preparation, before runtime composition, network dispatch, or any tick commit. Malformed requests, explicit `--provider` / `SCOUTLINE_PROVIDER` pins, injected runtimes, cancellation precedence, existing committed monitor state, and other workflow kinds are unchanged.
- **Repository `--save` artifacts record only a dispatched `--depth` (#551):** `repo search` and `repo read` still accept `--depth` and ignore it, but their saved artifacts no longer list a `depth` that no request carried. `repo tree` and `repo brief` still record the depth they dispatched; `repo brief` now records its own validated value instead of the shared parse.

## [0.27.0] - 2026-12-08

### Changed

- **Breaking: the resolution workflow is a general claims resolver with request version 2 (#568):** `investigate --workflow` kind `resolution` now takes a caller's `question` and 2 or 3 competing `claim`s about any subject, with an optional `scope` map, optional `source` leads, `evidence.criteria` and lower-only `limits`. Each claim is assessed in one bounded run as a `supported`, `refuted` or `disputed` classification on the same retained evidence. A claim is selected only when exactly one claim is supported, every other claim is positively refuted and each declared source was read and assessed; the report keeps every claim, its supporting and refuting evidence IDs, and every gap. Exit 0 means a selection, exit 1 an honest partial (`disputed` or `unresolved`), and 130 an interruption with no selection. The kind previously reconciled software-release license claims only, yet its help presented it as general conflicting-evidence resolution, so the request reported in #568 (marathon distance, `42.195 km` against `42 km`) was searched as a license question. Request version 1 — an entity/release scope with alternative `value`s, with or without the never-released license `domain` — is refused with `VALIDATION_ERROR` (exit 1) and migration help before runtime composition, so nothing is searched, read or judged. To migrate: set `request.schemaVersion` to 2, add the `question`, turn each `value` into a complete `claim`, carry scope and sources into the request-level `scope` map and each alternative's `source`, and put the rules to apply in `evidence.criteria`. The specialist version 1 controls are retired: `correctionOf` and `mirrors` (declare a correction as its own claim whose `source` is the correcting document), per-alternative scopes, and up to 16 alternatives — version 2 accepts 2 or 3 because each claim is one classification requirement in a single run under the engine's 3-field ceiling. The programmatic `resolveConflict` callable takes the same version 2 input and returns `resolution.schemaVersion: 2` with `selectedId` in place of the extracted `selected` value. `investigate --workflow --help`, the package README, `docs/configuration.md` and the shipped skill reference describe the new contract.

### Fixed

- **Oversize evidence diagnosed by field (#559):** An unresolved field reports `evidence_oversize` in place of `exhausted` when it has attempted URLs in scope, every attempted scoped URL was rejected for exceeding the per-document byte ceiling, and the field has neither retained scoped evidence, evidence judged relevant, nor a failed search in scope. Shared queries and URLs with no recorded origin count toward every field. Size and URL details remain available in `coverageNotes`.
- Report `judge_budget_exhausted` instead of generic exhaustion when an unresolved classification field with retained evidence misses current-context judgment due to `limits.maxJudgeAttempts`, while preserving specific stop reasons (#561).
- Skip planned web searches on the retained-manifest `extraction` workflow so zero searches are dispatched or counted (`usage.searches: 0`, physical acquisition `0`) while leaving judge consent behavior unchanged (#562).
- **Whole passages in compact investigation packs (#567):** With `--max-chars`, once the budget ladder leaves one source or none, `scoutline investigate` now keeps whole passages instead of one-character fragments: every whole passage that fits, in rank order, falling back to a lower-ranked source when the top source has none that fits. A whole-passage replacement must retain at least as much quoted text as the trimmed pack. Otherwise, the leading excerpts stay and individual passages are restored where they fit. `--verify` packs, packs that keep two or more sources, and the saved untrimmed pack are unchanged.
- Add diagnostic `parse.fields[].reason` values (`absent`, `unsupported-value`, `repeated-identical`, `conflicting-values`) for missing and ambiguous release-manifest extractions while preserving valid sibling fields (#563).
- **Out-of-range epoch milliseconds in `history recall --as-of` (#556):** `scoutline history recall --as-of` now exits 1 with `VALIDATION_ERROR` before reading history when given a finite numeric epoch-ms outside the JavaScript Date range (`±8640000000000000`), matching `history export --since`. Valid ISO-8601 dates, valid epoch-ms values including the inclusive upper boundary `8640000000000000`, existing calendar-spelling acceptance, and exit/output contracts are unchanged.

### Documentation

- Document the three-cell comparison limit and include a runnable example in workflow help (#564).

## [0.26.0] - 2026-12-06

### Added

- **Non-interactive agent registration (`scoutline init --register <agents>`) (#475):** Register named supported agent tools (`claude`, `opencode`, `codex`, `gemini`, `qwen`, `copilot`, comma-separated or repeated) without a TTY, reusing the atomic/idempotent deploy engine and ownership safeguards while preserving existing config, judge settings/consent, and unrelated `agentRules` entries. Bare `scoutline init` remains the interactive TTY wizard; unknown, missing, or detect-only (`cursor`) targets and corrupt configs are rejected before any side effects. Documented headless credential/consent setup and `--register` in `skills/scoutline/references/setup.md`, `init --help`, `README.md`, and `docs/configuration.md`.

### Fixed

- **Explicit Antigravity skill registration (#471):** `init` now labels the stable `gemini` choice as Gemini CLI context/rules plus Antigravity App/IDE/CLI skill delivery at `~/.gemini/config/skills/scoutline`. Help and shipped setup references distinguish Gemini CLI's documented `~/.gemini/skills/` and `~/.agents/skills/` user-skill homes, disclose the `~/.gemini` detection boundary, and preserve existing choices, stamps, copy refresh, unregister behavior, and single-copy dual-harness writes.
- **Isolated stores stay separate when processes share a numeric PID (#364):** Under `--isolated`, the response cache, the tool-discovery cache, and the `--save` artifact store now resolve through one shared `isolated/<pid>-<token>` segment. `<pid>` is an inspection hint; `<token>` is a random value generated on the process's first isolated store use and kept for the rest of the run. Independent processes that report the same numeric PID — separate PID namespaces that each report PID 1 over a mounted home or an explicit store root, or a PID reused after its process exited — previously resolved the same directory and read each other's cached responses and history; they now keep separate stores. Non-isolated paths, explicit roots, per-process LRU/TTL eviction, and the non-isolated `cache stats`/`clear`/`prune` views are unchanged and still skip everything under `isolated/`. Directories that earlier releases wrote under the bare `isolated/<pid>` name are not migrated, reopened, or deleted: read a retained artifact store by pointing `SCOUTLINE_ARTIFACTS_DIR` at it without `--isolated`, and remove old directories by hand. This separates legitimate stores; it is not a security boundary against a process with its own filesystem access.
- **Cursor registration copy (#536):** `init --help` and `skills/scoutline/references/setup.md` now state that a detected engine-less `cursor` home is skipped silently — never prompted, never mentioned — matching the #178 runtime behavior they previously contradicted. The explicit headless `scoutline init --register cursor` rejection is unchanged and stays documented separately.
- **Shared crawl `--timeout` token validation (#526):** `scoutline crawl --timeout` now validates every raw `--timeout` occurrence at the shared CLI boundary before provider resolution or dispatch, rejecting malformed or valueless tokens (such as `150xyz`, `30s`, `1e3`, `12.5.6`, `--timeout=`, or `--timeout` with no value) with `VALIDATION_ERROR` across all crawl suppliers (`tavily`, `firecrawl`, `spider`) in both space and equals forms. Omitted/`--no-timeout`, valid integers, per-provider checks (Tavily's 10–150 s range; Firecrawl/Spider.cloud `UNSUPPORTED_OPTION`), and integer truncation for syntactically valid decimal fractions (`12.5` → `12`) are unchanged.
- **Judge-disabled investigation notice (#473)**. Requirements, caller rounds, and judge-backed workflows now emit one stderr notice per run when effective judge transmission is off and an eligible semantic field remains unresolved for lack of a judge. Other partial reasons and stdout output stay unchanged.
- First-run search and investigation errors now give one actionable provider setup hint, including caller-assisted `start`/`continue` after request/contract validation and before runtime/provider work, and workflow (`investigate --workflow`) comparison and resolution after their own request validation and before runtime/provider work; doctor keeps its diagnostic matrix and adds the hint (#472, #534, #538).
- **Direct MCP transport (#469):** `ZaiMcpClient` now uses `@modelcontextprotocol/sdk` directly for discovery and tool calls, preserving public tool names, cache identities, auth probing, response mapping, and the legacy wrapper retry policy. Programmatic discovery metadata now receives the same credential redaction as CLI output and persisted caches. The retired `@utcp/mcp` and `@utcp/sdk` dependencies also remove their nested vulnerable `zod@3.25.76`; the remaining SDK tree uses patched `zod@4.6.7`.
- **Tavily crawl timeout range (#519):** With Tavily, `scoutline crawl --timeout` now exits 1 with `VALIDATION_ERROR` for a value outside the documented 10–150 seconds, before any crawl request. A malformed value such as `--timeout nope` is rejected the same way; it previously sent `"timeout": null` and then failed with `TIMEOUT_ERROR` reporting `NaN` ms. The Tavily crawl transport also keeps its buffered local deadline inside Node's timer range, as the Reader transports do (#441, #443): a value whose deadline overflowed that range, such as `2147479`, previously sent the crawl request and then aborted at once with `TIMEOUT_ERROR`. Omitted and in-range timeouts, including 10 and 150, are unchanged, as are the other crawl suppliers.
- **Science fan-out saved and compacted attribution (#459):** `scoutline science search` fan-out `--save` artifacts and `--max-chars` full compaction masters now record `{ mode: "fanout", arms }` using the deterministic settled surviving suppliers in D5 arm order regardless of completion order, including one-survivor fan-out runs and `--no-journal` runs, while preserving pinned single-provider save metadata, saved report bodies, and the journal `saveRef` cross-link.
- **Science single-supplier compaction attribution (#518):** `scoutline science get` and single-supplier `science search` `--max-chars` full compaction log entries now record the supplier that actually served the result — `{ mode: "single", requested, effective, servedFrom }`, the same routing the run's saved artifact records — instead of the generic `effective: "science"` label, including after an eligible fallback or a cache-served run. An unpinned single-supplier run records its defaulted first eligible supplier as `requested`, matching saved artifacts. Output, compaction masters, saved envelopes, journal entries, fan-out entries and strict `--no-fallback` failures are unchanged.
- **Archive raw replay newline fidelity (#444):** `scoutline archive get --raw` no longer appends a line feed to replayed text when `--raw` selects the output mode itself (no explicit `-O`), so the decoded text keeps its trailing-newline state: a body without one keeps none, a body that already ends in one is not doubled, and an empty text capture writes zero bytes. Output is still redacted, so redacted output can differ from the served body; a binary capture still reports its newline-terminated status line; JSON/data envelopes and explicit `-O` text presentations keep their ordinary terminators and envelopes. Legacy charset decoding (invalid UTF-8 is replaced during decode, and a leading BOM is consumed) and byte-faithful binary export remain out of scope.
- **Repository tree depth suffix (#446):** `scoutline repo tree --depth` rejects a value with a trailing nonnumeric suffix, such as `2x`, with `VALIDATION_ERROR` before any directory request, instead of traversing at the numeric prefix's depth. Valid depths, the default and the fractional floor (`1.5` → 1) are unchanged.
- **Vision MCP tool-cache profile isolation & env enablement (#465):** Tool-discovery cache entries (`tools/` under the cache root) now key enabled-vision catalogs by the effective vision server command, parsed arguments, and working directory (`Z_AI_VISION_MCP_CWD` or the process working directory, preserving raw symlink/`..` paths and adding `baseCwd` for relative `cwd`s), while binding cache reads and writes on a live `ZaiMcpClient` instance to the profile actually registered until `close()`. Pre-fix un-profiled enabled-vision entries miss cleanly without being reused, legacy `v1` entries found at the active profile key path unlink on miss, and `--no-vision` / `Z_AI_VISION_MCP=0|false` retain warm reuse across vision profile changes. Ordinary (non-TypeScript) `scoutline tools`, `scoutline tool`, and `scoutline call` now leave `--vision`/`--no-vision` unset as `undefined` so `Z_AI_VISION_MCP=0|false` disables the vision server as documented unless `--vision` is passed explicitly (`tools --typescript` keeps its existing behavior).
- **Tavily research resume (#439, #440, #442):** Deliver completed reports and
  terminal errors even when another invocation holds the resume lock. An
  expired attempt cannot start a queued initial create. A create sent before
  expiry can still save its returned ID, and adopting another invocation's
  replacement leaves the caller's own one-recreation allowance available.
- Firecrawl crawl terminal cleanup preserves a successor job created by concurrent 404 recovery. Cleanup does not wait for a live lock and can reclaim a stale lock without needing a later 404. (#455)
- **Caller evidence pagination (#460):** Return the complete remaining evidence or metadata page when its serialized response fits the requested character budget, including when dropping the continuation cursor makes the terminal page smaller.
- Science search and get accept mixed-case and whitespace-padded supplier IDs in `--provider` and `SCOUTLINE_PROVIDER`. (#464)
- Warm web and science searches append a repeat marker only for a matching
  full entry under the same cache key. Fan-out checks the latest such entry for
  matching capability, recorded query, fan-out mode, supplier set, and ordered
  merged results. A pinned search checks the recorded query and ordered results
  of the latest single-provider entry for the same capability and effective
  supplier. Without a match, the search records a full entry so offline
  `history recall` can recover the returned results (#458).
- **TypeScript tool discovery name filter (#466):** `scoutline tools --typescript --filter <text>` now limits the generated interfaces to tools whose dotted public name (`scoutline.zai.search…`) or generated TypeScript access name (`scoutline_zai.search_…`) contains the text, case-insensitively. Plain `tools --filter` matches only dotted public names, so TypeScript mode accepts that superset. A no-match filter yields only the generated header, and unfiltered output is unchanged. `--no-vision` still excludes vision discovery, and catalog-wide guest-name collision validation still runs before the filter selects interfaces.
- **Fetch request headers (#461, #462):** `scoutline fetch --header` now replaces the default it names whatever the field-name spelling, so `accept` and `Accept` are one field and no longer send the default and the override as a joined value. A redirect that turns the request into a bodyless GET (303, and 301 or 302 for POST) now drops `Content-Type`, `Content-Encoding`, `Content-Language` and `Content-Location` with the body; a same-origin 307 or 308 still replays the method, body and headers.
- **Save-force value rejection (#436):** Reject case-insensitive false values and attached `--save-force=0`, `=no`, or `=off` before dispatch so they cannot overwrite an existing export; detached `0`, `no`, and `off` remain positional.
- **Investigation Reader fallback opt-outs (#437):** `scoutline investigate` (including `--verify`) now honors `--no-fallback`, `SCOUTLINE_NO_FALLBACK`, and persisted `config.fallbackEnabled: false` in its per-source Reader loop, and filters Reader suppliers to configured `reader`-capable providers before reading so unconfigured entries do not preempt the initial Reader. When fallback is disabled, a failed initial Reader records the source in `coverage.unread` without calling secondary Readers while preserving initial Reader selection (independent of the search `--provider` pin), default cross-provider Reader fallback, same-provider retries, and readable sources in the EvidencePack.
- **Exa research resume after timeout (#388):** 404 recovery keeps the saved
  run ID until Exa accepts a replacement and preserves a newer ID that another
  invocation already saved. If a replacement is recorded locally but the
  publication lock expires, rerunning can resume from that receipt. Successful
  reconciliation reaps obsolete receipts for the same request and credential.
- Archive Get reports the Wayback capture served after redirects. Archive Diff
  reports the served capture and rejects replays after the inclusive `--since`
  cutoff. Both commands fail when the replay cannot identify the capture (#438).
- **Reader and Research timeout validation (#441, #443):** Reject malformed timeout operands before provider operations. Research accepts whole seconds through 2,147,483; Jina, Parallel, and Tavily Reader keep their buffered local deadlines within Node’s timer range while retaining their wire timeout behavior.
- Current versions give each shared filesystem lock acquisition its own
  lease marker (#453). That marker and its lock survive a displaced
  holder's heartbeat and release. A displaced callback can keep running
  after takeover. Legacy regular-file acquisitions still use pathname-based
  cleanup and retain their previous races. Run a current version to
  recover an abandoned directory lock if an older version times out.
  An interruption during lock publication may leave an unused hidden
  staging directory that does not block later acquisitions.
  SQLite fact-monitor lock paths remain reserved for the monitor, including
  before its lock database is created.
- **Shipped skill and package README links (#477):** the investigation-judge
  guide links in the shipped skill and the package `README.md` were
  repository-relative, so they resolved only inside a repository checkout and
  dead-ended in the npm tarball and in every deployed agent home. They now use
  the absolute repository guide URL, the same form as the existing
  process-isolation links. A new offline link check
  (`tests/shipped-links.test.js`) builds the packed layout and deploys the
  skill into every documented agent home, then requires every relative path
  to resolve inside that layout, and every fragment and repository URL to
  name an existing heading or path.
- **Early investigation interrupts (#467):** When a user interrupt cancels
  the input read in `scoutline investigate --workflow` or `--requirements`
  mode, the error envelope now reports `code: "USER_CANCELLED"` with exit 130
  and no `statusCode` or `help`, matching the existing `CancellationError`
  contract. It reported `VALIDATION_ERROR` with `statusCode: 400`. Stdout stays
  empty, nothing is dispatched, and a malformed document still reports
  `VALIDATION_ERROR`.
- **Science fan-out arm notices (#454):** a partial `science search` fan-out now redacts the invocation's configured credentials from the per-arm stderr failure notice, using the same invocation policy as the `search` and `investigate` arm notices (#408). The arm label, non-secret error context and partial-success behavior are unchanged.
- **Impossible calendar dates in history cutoffs (#463):** `scoutline history recall --as-of` and `scoutline history export --since` now exit 1 with `VALIDATION_ERROR` for a year-first numeric date whose day does not exist, such as `2026-02-30`, `2026-02-29` outside a leap year, or the unpadded `2026-2-30`. `Date.parse` rolled such a day into the next month and silently moved the boundary to March 2 or March 1. Valid ISO dates and timestamps, epoch milliseconds and the inclusive boundary rules are unchanged. Other legacy spellings such as `2026/02/30`, `02/30/2026` and `Feb 30 2026`, and year-first dates with a year below 32 that are not in ISO form, such as `0012-2-30`, still go through V8's legacy parser unchecked.
- **Strict flags on an unknown command (#431):** with `SCOUTLINE_STRICT_FLAGS` set, an unrecognized command whose name is an inherited object property (`constructor`, `toString`, `__proto__`, …) followed by a flag exited 1 with `LOAD_ERROR` and `allowed.has is not a function`, with a rebuild hint. It now exits 1 with the standard `VALIDATION_ERROR` and `Unknown command` message. Dispatched commands keep their own flag validation.
- **Batch fallback documentation (#447):** `scoutline batch --help`, the README
  batch section, and the shipped skill's batch section said each operation
  runs on exactly its assigned provider, which read as a pin turning provider
  fallback off. They now state that every operation is assigned exactly one
  provider and never fans out, that provider fallback stays on by default with
  the assignment as its first candidate (a pin does not disable it), and that
  `--no-fallback`, `SCOUTLINE_NO_FALLBACK=1`, or a persisted
  `config.fallbackEnabled: false` restricts operations to their assigned
  provider. Fallback applies to eligible errors, not validation or unexpected
  errors. They also
  define `resolvedProvider` as the initial assignment, unchanged when another
  provider serves the operation, and point to the per-record `stderr` notice
  that names the provider that served it. Output shape and behavior are
  unchanged; `scoutline vision batch` follows the same rules.
- **Pre-dispatch investigation interrupts (#520):** A user interrupt that
  cancels the caller-mode input read of `scoutline investigate
  --caller-request`, or the awaited quota-snapshot read that precedes runtime
  composition in `investigate --requirements` and in the `investigate
  --workflow` comparison kind, now reports `code: "USER_CANCELLED"` with exit
  130 and no `statusCode`. Each reported `VALIDATION_ERROR` with
  `statusCode: 400`. The comparison's own pre-work and setup cancellation
  carries the same contract. Stdout stays empty, nothing is composed or
  dispatched, and each interrupt registration is released once. A real input
  error keeps `VALIDATION_ERROR`. The quota-snapshot read is awaited only
  when the caller supplied no snapshot. An interrupt later in the run keeps
  its existing outcome: caller cancellation after input, before round dispatch
  (with its ownership-release and retained-reference diagnostics), the monitor and
  resolution workflows, and the requirements and comparison engine stage are
  unchanged.

### Release notes selection and blank-note gate (#445, #481)

- `scripts/release.sh` accepts `--notes-file <path>` to ship curated release
  notes in one command. The bytes are frozen at argument parsing and reach
  `gh release create` unchanged (a byte-for-byte snapshot, with no re-encode
  or whitespace trimming), so a later edit or an alias of a rewritten release
  file cannot change what ships; the caller's file is never modified or
  deleted. Without the flag, the retitled CHANGELOG section remains the
  fallback body.
- A missing, unreadable, directory, empty, whitespace-only, or invisible-only
  (zero-width/format characters, lone combining marks) notes body now aborts
  the release. Curated and extracted notes share one Unicode-aware gate; the fallback validates the existing `## [Unreleased]` body before
  retitling it (the blank successor written afterwards is never release
  notes), so the abort lands before the version bump, commit, tag, push, or
  GitHub release. The driver-owned snapshot is removed on every exit path.

### CI wait before publishing (#482)

- `scripts/release.sh` waits for the `ci` run of the pushed release commit (a
  push to `main`) and requires it to conclude `success` before `gh release
  create` and `npm publish`. If the run disappears or is replaced during
  polling, the release stops with both publications pending. The recovery
  message names the pushed commit and tag and includes available run details.
  `--skip-ci-wait` skips the wait during a GitHub Actions outage, and
  `--dry-run` stops before it.

### Documentation

- **Judge profile operation observations (#479):** the investigation-judge
  guide records a dated table of claim and candidate judgment outcomes per
  route and profile from the 2026-12-03 live run reported in #307, names the
  profiles that run did not exercise, keeps retired profiles as history, and
  separates an indeterminate answer from a rejected response identity, an
  out-of-catalog request and an operation that is not integrated. The shipped
  `skills/scoutline/references/investigation.md` carries the table. No judge
  behavior, threshold or selectable profile changed.

## [0.25.0] - 2026-12-03

### Batch destination case collisions (#384)

- Real batch and vision batch runs check potentially case-equivalent ASCII
  outputs against the pinned parent directory's verified case policy. Linux
  ext4 requires trusted e2fsprogs `lsattr` 1.47.2; verified VFAT mount modes
  are also supported. Every real-run output parent, including the vision
  summary, requires an owned Linux ext4 or safely masked VFAT directory with
  group/other write mode bits clear and accessible procfs; unsafe directories fail
  before dispatch. New vision `--out` directories omit group/other write bits.
  Same-user and access outside checked mode bits must be cooperative; output
  paths and ancestors must remain stable. Real runs refuse multiple
  destinations in one VFAT directory because 8.3 aliases cannot be verified.
  Ext4 stages use private children to preserve inherited ACLs; VFAT requires
  a safe file mask. Live preflight may create and remove an empty private
  directory. Dry runs skip policy probes and per-operation/summary file writes;
  vision `--out` still creates a missing directory.
- Real vision batches include the implicit summary in duplicate destination
  validation before any provider work.
- On verified VFAT mounts, real runs reject trailing-dot aliases before
  dispatch, respecting the mount's case mode.

### Added

- **`investigate` workflow mode (EXPERIMENTAL, v3 consumer public integration):** `scoutline investigate --workflow <file|->` runs ONE reviewed v3 consumer workflow from a bounded JSON document (1 MiB ceiling). The envelope is exact — `{ "schemaVersion": 1, "kind": "...", "request": {...} }` with kind one of `comparison`, `monitor`, `extraction`, `audit`, `resolution`; unknown keys/kinds and mode conflicts (positional question, `--requirements*`, `--caller-request*`, plain-mode controls) reject with `VALIDATION_ERROR` BEFORE any runtime construction. Each kind forwards to its reviewed lane callable through the same runtime selection, owned SIGINT (exit 130, including a blocked stdin read), judge consent and one-basis redaction as requirements mode; the delivered envelope is kind-tagged with `resultSha256` over the UTF-8 bytes of `JSON.stringify` of the delivered redacted object excluding its own digest field (comparison engine results also carry an independent digest), and evidence display digests are computed against the delivered content (the shared projector no longer records display hashes before the final redaction can act). `monitor` runs one explicit tick against a caller-owned `stateRoot` (no implicit store; late commits exit 2); `extraction` runs the closed release-manifest set (`Version:`/`License:` grammar, unverified claimed-URL attribution) with judgment routed only through the authorized runtime judge — a request can never carry its own judge, and no consent stays an honest partial; `audit` pins one full revision of an EXISTING local repository and materializes declared paths through bounded local Git object reads only (`ls-tree` mode screen refuses symlinks/submodules; no fetch, hooks or shell); `resolution` preserves exact correction binding and selects a value only when every material alternative is accounted for. Engine closed-evidence capability (private adapter declaration on deps, never a contract key): extraction and audit close a field's contrary coverage only while every declared source is retained byte-exact — no search is faked as successful, open-search semantics elsewhere are unchanged, and absent/refused declared sources block only the fields that name them.


- **Liquid d1.2 judge selection:** adds `liquid/d1.2` through the existing OpenRouter judge registry, pinned to the explicit response snapshot. Existing defaults, thresholds and one-attempt/no-fallback controls are unchanged.

- **OpenRouter SystemOne model choices:** selected Liquid, Baseten, Nace Drex and Perplexity Decider profiles join existing TypeSafe/Jev models through the same investigation judge lifecycle. Model choices and exact response snapshots are explicit; Jev 1.14 stays the default, direct TypeSafe stays independent, and one-attempt/no-fallback behavior is unchanged. The new profiles are metadata-pinned and offline-tested, with live compatibility and model-specific calibration unverified. See [judge configuration](docs/configuration.md#investigation-judge).

- **Investigation judge migration:** OpenRouter is the default route. Existing direct TypeSafe users must select `SCOUTLINE_JUDGE=typesafe`; incompatible model overrides must be cleared. See [judge configuration](docs/configuration.md#investigation-judge).

- **Caller-assisted `investigate` (EXPERIMENTAL, unified-investigation):** `scoutline investigate --caller-request <file|->` / `--caller-request-json '<json>'` exposes the retained caller-assisted investigation surface as five closed operations (`schemaVersion: 1` + `operation`): `start` and `continue` run one explicit bounded requirements-engine round with the same executable supplier subset, provider resolver, judge consent pair and shared physical ceiling as requirements mode; `inspect`, `readEvidence` and `delete` are offline credential-free record operations. Each start or continue declares `dataScope: "public"|"synthetic"` (a caller assertion, not a privacy classifier — declared `private` scope and unsupported formats reject before HTTP, but sensitive facts inside public-labelled text are not detected); strict bounded request validation (1 MiB/depth 16, closed keys, prototype-named operations and reserved scope/field keys rejected, 32 leads / 16 supplied representations / 24 proposals, lower-only round limits, presentation `maxChars` 1024..65536, with mutating minimum 8192 and operation-specific requirement ID limits) runs before HTTP. Public responses use schemaVersion 2 (requests and cursors remain 1); duplicate bodies require exact evidence-event selection, complete selected redacted definitions/proof tokens are paged in `changes`, and cumulative accounting is exposed as recorded. The response is `kind: "caller-assisted-investigation"` with investigation reference, committed revision, settled round identity, stop reason, fulfillment counts, current outcome rows, retained evidence derivatives with original/display digests and redaction basis, a compact physical summary (complete validated ledger paged in `assessments`) and cursors for the seven paged collections (`evidence`, `outcomes`, `proposals`, `assessments`, `changes`, `gaps`, `rounds`). Whole metadata/body redaction runs before bounded paging; changed secret bases invalidate old cursors rather than mixing pages; stale `expectedRevision` and interrupted rounds are explicit. Records stay local until safe-owned `delete` and live under `SCOUTLINE_INVESTIGATIONS_DIR` or `<config-root>/investigations`. Offline `inspect`, `readEvidence` and `delete` read local settings for redaction without judge activation or HTTP; corrupt, unreadable or unsafe secret bases refuse before deletion. Caller accounting retains complete validated stages only: partial prefixes from unknown stages are omitted, and `knownSubtotal` is not a complete HTTP total.

- **`investigate` requirements mode (EXPERIMENTAL, unified-investigation):** `scoutline investigate --requirements <path|->` / `--requirements-json '<json>'` runs the requirements-driven investigation engine as a sibling of the ADR-0013 EvidencePack lane (plain-question behavior unchanged and byte-identical — the delegation fires before any plain-mode guard). The document's question is authoritative; a strict preflight (envelope/depth/known-key subset) plus the shared compiler reject unknown declarations BEFORE any acquisition; positional questions and plain-mode-only controls (`--verify --synthesize --context --sources --max-chars`) reject as typed mode conflicts. The result is a distinct envelope (`kind: "requirements-investigation"`, own `schemaVersion: 1`): accepted-only `data`, per-field outcome rows, evidence records with original/display content digests (locator basis preserved), and physical HTTP accounting (acquisition dispatches + direct-judge dispatches) plus a `resultSha256`. Exit 0 complete / 1 partial. Acquisition composes the reviewed bridge over the executable bounded-transport supplier subset (tavily, exa, firecrawl, linkup, spider — each serving search AND reader over an injected transport; brave/bocha/searchapi lack reader, jina lacks transport injection). Provider selection reuses the EXISTING shared resolver unchanged and snapshot-sensitive (undefined snapshot keeps the Z.AI compatibility default; a real snapshot with only Tavily configured legitimately quota-ranks Tavily) — no requirements-only default or branch; a resolved supplier outside the executable subset fails closed naming it, never a silent reroute. Acquisition, the selected judge and an explicitly observing producer share ONE finite pre-dispatch physical ceiling (experimental 48; `SCOUTLINE_REQUIREMENTS_MAX_PHYSICAL` may LOWER it within 1..48 and never raises it — any other value rejects before HTTP); an injected producer that does not observe leaves its physical count explicitly unknown rather than inferred. SIGINT is owned from the command's start (pending input read, compile, runtime and projection) and settles an explicit exit 130 with an uncertainty disclosure. Semantic judging defaults to OpenRouter Jev 1.14, with optional direct TypeSafe. Each route requires its own credential and explicit consent; keys alone are inert and selected-route/model failure never falls back. Fake-HTTP fixtures do not establish live account access or semantic accuracy. `--no-cache` and `--provider` carry over; `--requirements -` follows the batch-manifest stdin precedent. Injectable `requirementsRuntime` seam on `MainDependencies`/`HandlerDependencies` keeps the independent guards hermetic (fake transports + fake collaborators, zero network). Value-mode extraction rides only the injected runtime — no production parser is activated by judge credentials; unsupported value production reports explicit outcomes.

- **DeepSeek provider:** `--provider deepseek` supports standalone web search,
  Markdown reading, and diagnostics using `DEEPSEEK_API_KEY`. Includes config/init,
  routing and fallback integration, count/date-aware caching, bounded streaming,
  cancellation, and credential redaction. Search enforces DeepSeek's 128-character
  final-query limit and caps requested count at 50; unsupported controls fail
  explicitly. Diagnostic probes can incur a search charge.

### Fixed

- **Dead judge profiles removed:** `liquid/d1` and `liquid/d1.1` are no longer served by OpenRouter (404), and `perplexity/pplx-decider-v1.3:free` / `pplx-decider-flash-v1.3:free` return a model identity the pinned profile rejects. All four were removed from the selectable list. A saved config that named a removed profile no longer blocks unrelated commands: the stored model is accepted at config load and fails with an actionable error when an investigation resolves the judge. Re-select a current profile (or re-run `scoutline init`).

- **Judge profile setup copy:** `scoutline init --help` and the model picker called every SystemOne profile "supported" and listed them without distinction. The route default (Jev 1.14) is now labeled `(default)` and every other profile `(experimental)`, and the help states that non-default profiles are not production-verified. No model availability or judging behavior changed.

- **Code Mode execution errors (#330):** `code run` and `code eval` now exit 1 with a redacted `CODE_EXECUTION_ERROR` for syntax, uncaught runtime, worker, and deadline failures, including with `--logs`. Successful null results and console logs retain their output shape.

- **Code Mode `--timeout` validation (#345):** `scoutline code run` and `scoutline code eval` now reject a missing, empty, junk-suffixed, fractional, non-positive, or above-ceiling `--timeout` with a flag-specific `VALIDATION_ERROR` before any MCP registration or executor startup. Values like `--timeout 1000ms`, `--timeout bogus`, `--timeout 0`, and `--timeout 2147483648` previously reached the executor as a silently truncated budget, `NaN`, or a native timer that fires almost immediately; the junk case still registered tools and surfaced an execution timeout instead of a flag error. An omitted flag keeps its 30,000 ms default, plain positive integers through 2,147,483,647 remain accepted on both `run` and `eval`, the `--timeout=<ms>` equals form is equivalent, and a repeated flag keeps its last occurrence. Execution failures continue to report `CODE_EXECUTION_ERROR`, separate from flag validation.

- Fixed Code Mode hanging after it printed a result. Code Mode now runs in a QuickJS worker and closes its MCP sessions before returning, including waiting for a stdio child to exit after cancellation. Existing tool chains can still call tools with or without `await`. (#327)

- **Code Mode MCP results (#421):** a tool response that declares `isError: true` now reaches guest code as a catchable error instead of a successful value, and the Provider's diagnostic text stays out of guest output. The declared failure is classified after the MCP session call returns, so an application message that reads like a transport failure no longer evicts the session and replays the tool call. Empty and whitespace-only successful text is preserved verbatim instead of being coerced to numeric `0`; genuine numeric `0`, structured content, and the established successful result shape are unchanged.

- **Archive flags without a value (#341):** `scoutline archive cdx --limit`, `--from`, `--to` and `--status`, and `scoutline archive get --at`, now return `VALIDATION_ERROR` before any request when any occurrence is named with a missing or empty value (`--limit`, `--limit=`, `--limit ""`), in the default flag mode and under `SCOUTLINE_STRICT_FLAGS`. A valueless occurrence was dropped silently: `--limit` queried with the default of 50, `--from`/`--to`/`--status` queried unfiltered, and `--at` looked up and replayed the best capture. A later valid occurrence of the same flag (`--limit --limit 2`) hid it as well. An omitted flag still means its default, a repeated valid flag still keeps its last value, and `--help` still prints help.

- **Archive flag validation (#410, #412, #414, #416):** `scoutline archive` returns `VALIDATION_ERROR` before any request in four more cases. Under `SCOUTLINE_STRICT_FLAGS`, an option that another subcommand reads is rejected for the selected one (`archive get <url> --limit 5`, `archive cdx <url> --at 2020`), with the subcommand read even when options come before it; without strict flags such an option is still ignored. A `--timeout`, or a `diff` `--since`, named without a value is rejected even when a later repeat is valid (`--timeout --timeout 300`, `--since --since 30d`). A whitespace-only `--from`, `--to` or `--status` is rejected instead of being sent. `--from` and `--to` must be a Wayback timestamp of 1 to 14 digits (`2020`, `20200101`); any nonblank `--status` is still sent as supplied. Valid repeats keep their last value, and `--help` still prints help.

- **Vision batch prompt placeholders (#352):** `{filename}` and `{filepath}` resolve in one pass over the original template, so placeholder-shaped text inside a substituted filename or path (for example a file named `file-{filepath}.png` with `Describe {filename} @ {filepath}`) reaches the provider literally instead of expanding into a malformed nested path. Ordinary and repeated tokens, `$&` and other replacement metacharacters, glob absolute-source and manifest verbatim-source semantics, and the `diff` token rejection are unchanged.

- Code Mode interfaces quote escaped property names and represent JSON enum literals and draft-07 tuple positions. (#420)

- **Code Mode tool names that collide (#422):** `scoutline code run`, `code eval`, `code interfaces` and `tools --typescript` return `VALIDATION_ERROR` (exit 1) and call no tool when two advertised MCP tools map to one guest name, such as `foo-bar` beside `foo_bar`, or a dotted `foo.bar` beside `foo_bar`. The error names both tools. The later registration used to answer for both, whichever order the server advertised them in, so a chain could call a different tool than the one it named, and `code interfaces` listed one access path for two tools. Catalogs without a collision are unchanged, and this failure does not start the registration auth probe.

- **Code Mode TypeScript files (#329):** `code run` accepts erasable TypeScript syntax in `.ts` files when Node's TypeScript parser accepts the source. JavaScript-valid files retain JavaScript semantics; eval and other file extensions remain JavaScript. No type checking, runtime TypeScript transforms, JSX, or module loading is added.

- **Watch log publication:** failed or interrupted change-log writes preserve the previous snapshot baseline and recover the pending capture on retry, including at `--keep 1`. Conflicting or torn pending log data fails closed for repair.

- **CLI output completion (#326):** Piped results and errors now finish writing before the executable exits, while open provider connections no longer keep a completed command alive. A closed or failed output stream results in a nonzero status. Output draining has no deadline, so a consumer that stays open without reading can hold the process open.

- **Fetch timeout above the Node timer ceiling (#346):** `scoutline fetch --timeout` now rejects values above 2,147,483,647 ms with `VALIDATION_ERROR` before any transport is constructed, through both the CLI parser and `executeFetch`. Node's `setTimeout` wraps an above-ceiling delay to a ~1 ms timer, so a value like `--timeout 2147483648` previously reached the transport and aborted a healthy fetch with `TIMEOUT_ERROR` while reporting the oversized budget. The exact maximum, ordinary positive timeouts, safe-integer rejection, and the 30,000 ms default are unchanged.

- **MCP timeout overflow after seconds rounding (#419):** the shared Z.AI MCP template rounds `Z_AI_TIMEOUT` milliseconds up to whole seconds, and both the legacy UTCP transport and Direct Code Mode multiply those seconds back by 1000 before arming a timer. A millisecond value that fits Node's timer range, such as `2147483001`, rounded up to a seconds value that overflowed once converted back: Node emitted `TimeoutOverflowWarning` and fired the request timer after about 1 ms. Both the request `timeout` and `sse_read_timeout` template values are now capped at `floor(2147483647 / 1000)` seconds, so the effective timers stay within the shared `TIMEOUT_MS_MAX` ceiling. Default and ordinary rounding are unchanged, and the direct Vision subprocess still receives `Z_AI_TIMEOUT` in raw milliseconds.

- **`init --unregister` flag validation (#358):** `init --unregister` is a bare switch and now rejects valued spellings (`--unregister=false`, `--unregister false`, and other nonempty values, even when followed by a bare `--unregister`) with `VALIDATION_ERROR` in the dispatcher before any lazy registration refresh, reversal, or wizard prompt. Registered skills, rules, stamp, config, and recovery backups remain untouched; bare `--unregister`, empty-equals `--unregister=`, and `--help` precedence are preserved.

- **Missing output format (#337):** A trailing `--output-format` or `-O` now returns a validation error before dispatch instead of silently using the default output mode and potentially probing a provider or changing state.

- **Isolated quota probes (#324):** `scoutline quota --isolated` still created or rewrote the shared quota snapshot when a provider's snapshot was missing or stale, because the live probe's write-through used the store the dispatcher handed the handler. Under the flag the handler now gets no production store: the probe still runs and its row is returned unchanged, and only the write is skipped. Runs without the flag, including the env-only `SCOUTLINE_ISOLATED=1` mode, are unchanged.
- **Cold requests under journaling and `--save` (#357):** a cold `search` through Bocha, Jina, Kagi, Parallel or Perplexity, a `read` through Jina or Parallel, or a `research` through Jina, Parallel or Perplexity failed with `UNKNOWN_ERROR` ("Cannot read properties of undefined (reading 'validate')") before any request was sent, whenever the result was captured: under the default journaling, with `--save`, and inside a journaled `batch`. The capture wrapper called the provider method without its receiver; it now keeps it. Runs with `--no-journal` and no `--save`, cache hits and the other providers were not affected and are unchanged.

- **Omitted reader image control (#365):** bare `scoutline read` and `scoutline batch` read operations no longer materialize `noImages: false` into `retainImages: true` when `--no-images` is omitted, so Parallel and Spider bare reads reach their supported endpoints instead of failing with `UNSUPPORTED_OPTION` or silently falling back. Explicit `--no-images`, direct `ReadOptions` `noImages: false`, documented unsupported controls, repeated bare-read caching and `--no-images` separation, and unaffected provider defaults are preserved; pre-upgrade bare-read entries keyed by the old implicit `retainImages: true` request shape may miss after upgrade.

- **Batch outputs (#360):** Existing directory aliases are checked for duplicate output destinations before any operation runs. Declared output paths and atomic writes remain unchanged.

- **Isolated Brave searches (#322):** a successful Brave web search under `--isolated` wrote the shared quota snapshot from the response's rate-limit headers, because that passive harvest writes through its own store and bypassed the flag's shared-state skip. The harvest now stays off under the flag. Results, accounting and routing are unchanged, and a normal search or one under the env-only `SCOUTLINE_ISOLATED=1` mode still harvests.
- **Map and crawl numeric options (#362):** missing, malformed, zero, negative, or unsafe integer values for `--limit`, `--depth`, or `--breadth` return `VALIDATION_ERROR` before any map or crawl request.

- **Concurrent Firecrawl crawls (#334):** two identical `crawl --provider firecrawl` runs could both create a job, with a possible second charge. The second run checked for a saved running job only before it waited for the create lock; once admitted it went to the active-job list, which can leave out a job created moments earlier, and created its own. The saved job is now rechecked under the lock and resumed, whatever the active list returns. Resuming a saved job without the lock, reclaiming from the active list when nothing is saved, and the failed, cancelled and vanished-job handling are unchanged.

- **Firecrawl stale crawl recovery (#390):** Concurrent crawls now retain and resume a saved successor when a delayed response reports an older job missing. Recovery bounds successor adoption and replacement creation while excluding jobs already observed missing.

- **Research task recovery (#333, #367):** Exa recreates a missing research task at most once. Exa and Tavily skip 404 recreation after the attempt deadline, preserving the retained job for resume.

- **Parallel research resume (#363):** A late terminal poll no longer removes a newer run's saved resume ID, preventing an unnecessary additional task creation. A 404 adopts an already-published successor under the lock. Terminal cleanup is best effort: contention or filesystem failure can leave a finished run's ID to be resumed by the next invocation.

- **Search merge settlement (#335):** Started subqueries now finish before fallback, a fan-out arm is dropped, or an error is returned. Parallel launch and the first reported failure are preserved.

- **Requirements output:** Evidence display digests and the result hash now match the redacted data written to stdout and saved JSON.

- **TypeScript tool discovery (#369):** `tools --typescript --no-vision` and `tools --ts --no-vision` now skip the vision server and its interfaces.

- **Local Git audits:** Reports identify paths left unchecked at the read deadline. Commit provenance is reported only for files read from the verified local commit. Saved audits are labelled local in artifact history.

- **Workflow cancellation:** Interrupted manifest extraction and audit preserve earned results with cancellation details when available.

- **Fact monitoring:** A cancelled tick stops waiting for a pending validation check and leaves the stored state unchanged. Tick timestamps consistently use the configured clock.

- **Watch purge recovery (#368):** If evidence deletion fails after a target is retired, retry `watch remove <original-id> --purge` after correcting the error. The retired target remains unavailable to ticks while cleanup is pending.

- **Cache clear (#342, #343):** Response clearing now serializes with writers and pruning and skips lock files and stages without verifiable ownership. Clear remains best effort: skipped removals can still exit 0, and its counts and bytes reflect only files removed. A response lock timeout skips response clearing while tool clearing can still succeed.

- **Response cache staging (#385):** On trusted Linux cache storage, `cache clear` removes response stages only when their recorded writer is demonstrably gone, and reports purged and skipped stage candidates separately from completed responses. Unverifiable stages remain.

- **Workflow quotas:** The usual quota refresh can run after a workflow completes with provider acquisition.

- **Quota credential ownership (#338):** quota snapshots from a different or unknown credential no longer supply authoritative quota or demote the active credential. Successful observations are associated with a credential fingerprint; legacy unowned records remain neutral. Provider refresh cadence and isolated-run persistence rules are preserved.

- **Quota credential rotation (#392, #393):** Unacknowledged usage now survives credential switches, and a same-time foreign debit no longer replaces an observed quota. The state file retains at most one accounting entry per credential with pending usage until it is acknowledged or cleared; it stores fingerprints rather than credentials.

- **Requirements quotas (#295):** Documentation now discloses that once a requirements investigation returns a complete or partial result, the usual due quota refresh can contact configured quota-capable providers outside the attempt ledger. `--isolated`, preflight rejections and errors inside the investigation suppress it; a later `--save` failure does not. No behavior changed.

- **Doctor verification (#331, #332):** A successful probe promotes only the matching credential still stored at publication. Credentials with surrounding whitespace are conservatively ineligible for promotion. `--isolated` reports health without writing verification; environment-only isolation retains its partial behavior. Config publications coordinate through the shared lock.

- **Concurrent caller rounds:** start and continue return the round they committed, even if another caller commits a newer revision before the response is assembled.

- **History note collisions (#347):** note output now identifies the committed entry after an ID collision, and its note cache key follows the committed ID.

- **Artifact history publication (#359, #361):** saves and output compaction reserve request IDs against existing history rows and JSON or Markdown masters. Compaction publishes its master and history entry under the same lock as full history clear, so a concurrent clear either removes both or finishes before the new pair is published.

- **Direct TypeSafe judge retry (#299):** the opt-in transient retry treated an empty or whitespace-only `Retry-After` as an explicit zero and retried a 429/529 immediately. A blank value is now an absent hint, so the retry waits the ordinary backoff. Explicit `0`, positive seconds, HTTP-dates, retry limits and the default single-attempt profile are unchanged.

- **Bounded investigation API redirects:** requirements/caller acquisition refuses redirects on its app-to-supplier API requests, preventing hidden follow-up hops inside one counted fetch. This does not enforce the remote Reader's content-URL DNS or redirect policy; normal Reader commands are unchanged.
- **Bounded investigation timeouts:** direct acquisition calls refuse a `NaN`, infinite or over-ceiling `timeoutMs` with `VALIDATION_ERROR` before any reservation or request, instead of starting a paid request under a timer Node coerces to 1 ms. Requirements and caller modes pass the engine's bounded remaining time and are unchanged.

- **Caller cancellation release diagnostic:** pre-dispatch cancellation reports an observed ownership-release failure without asserting ownership state after process exit; the interrupted start reference remains available in error help.

- **Caller attribution and late interruption:** evidence pages retain known Reader provider, final URL, cache-service state, serve time and supplied representation metadata across continuation/history. Missing legacy or unobserved attribution stays unknown. An interrupt during publication returns exit 130 and an inspectable reference while preserving the committed round's work outcome; the cancelled response is bounded and rehashed.

- **Investigation help is zero-work:** requirements and caller input modes now honor `--help`/`-h` before reading input, loading configuration, registering lane interruption or constructing a runtime.
- **Caller acquisition destinations:** caller leads and reader callbacks reject local hostname forms and non-public/special-use IP literals, including restored and search-discovered URLs. Remote Reader Providers still control hostname resolution and redirects; this is not a provider-side SSRF guarantee.

- **Caller start preflight and committed-view recovery:** native-incompatible initial requirement IDs now refuse at public validation (`[A-Za-z0-9_-]{1,64}` for starts; continuation/replacement keeps its 128-byte cap). Unsafe identity/recovery redaction profiles refuse before record mutation or paid work. A later result-view refusal after a confirmed commit returns the exact retained reference/revision in JSON error help, with explicit guidance not to repeat the mutation. Shared redaction, stored schema and offline paging semantics are unchanged.

- **Dropped search arms in `investigate` packs (#354):** a fan-out `investigate` could finish on one provider after another search arm failed, while stdout and the saved EvidencePack looked the same as a healthy run: `coverage.armsUsed` counted the planned arms and only a stderr notice named the drop. Fan-out packs now carry `coverage.arms`, one row per planned arm in plan order. An arm that succeeded is `ok` with the rows it returned before fusion (0 means it found nothing); an arm that failed is `dropped` with a closed reason code — `AUTH_ERROR`, `QUOTA_ERROR`, `TIMEOUT_ERROR`, `NETWORK_ERROR`, `VALIDATION_ERROR`, `UNSUPPORTED_OPTION`, `UNSUPPORTED_CAPABILITY`, `API_ERROR`, `FILE_ERROR`, `CONFIGURATION_ERROR`, or `UNKNOWN_ERROR`. Error text never enters the pack and any other code reads `UNKNOWN_ERROR`. `armsUsed`, merged results, verdicts and the stderr notices are unchanged, packs with a single arm are byte-identical (no `arms` key), whether pinned or a fan-out that resolved to one arm, and `search` is unaffected. The exit status is unchanged as well: a dropped arm is a partial success (exit 0) only while another arm succeeded, and a run whose every arm failed still fails. Under `--max-chars` the arms rows are never cut, so a budget close to the pack's fixed part trims passages slightly further than before.

- Caller delete validates its acknowledgement before removing the record, preventing an unavailable response from hiding successful deletion.

- Empty or whitespace-only `--provider` pins now fail validation before
  configured search fan-out can create or bill provider arms. Explicit
  provider IDs, lists, and `all` retain precedence over environment pins.

- **Investigate arm-drop redaction (#408):** a plain `investigate` fan-out now redacts the invocation's configured credential values from the stderr notice it writes for a failed search arm, in parity with `search`. The shared fan-out executor already received that list from `search`; `investigate` called the same executor without it, so an injected error whose message echoed a configured credential reached stderr verbatim — the notice channel has no output-boundary scrub, so the line is composed pre-redacted. Credential-shaped text (`Authorization` schemes, `Digest`, `Credential=`, `x-api-key`, `*_API_KEY=`/`*_API_KEY ` forms, `tvly-`/`fc-` tokens, URL userinfo) was already replaced in both commands; this closes the configured-literal gap only. The notice itself, its non-secret diagnostic text, partial success (exit 0 while an arm succeeded), the merged evidence and `coverage.arms` are unchanged. Demonstrated with an injected synthetic error and synthetic providers; no shipped adapter's own error text is claimed to change.

## [0.24.2] - 2026-09-27

### Fixed

- **Equals-form parity at the exported raw-argv parsers + grammar-comment truth (#280):** `parseWatchArgs` and `parseScienceArgs` (exported from `dist/commands/watch.js` / `dist/commands/science.js`) now apply the #263 `--flag=value` ≡ `--flag value` seam at their raw-argv boundary, matching `parseArchiveArgs` — deep importers passing raw argv get identical grammar to the CLI. No production dispatch change: handlers consume already-normalized tokens through the new `parseWatchTokens`/`parseScienceTokens` inners (the seam stays single-application, so a produced value like `--name=--foo=bar` is never re-split). The stale pre-#263 grammar notes on the `--max-chars` and `--no-journal` pre-dispatch gates are corrected — both gates run on main()-normalized argv, so `--max-chars=500` and `--no-journal=1` reject identically to their space forms (the old "review T6" note claimed otherwise).

## [0.24.1] - 2026-09-22

### Added

- **Central `--flag=value` flag normalization (#263):** equals-form long flags now behave identically to their space form across every command (`--provider=brave` ≡ `--provider brave`) — normalized once at the shared seam before global options, best-effort mode, the strict-flag gate, and every handler parse. The split is first-`=` only, so values keep their own `=` (`--header=K:V=W` intact); `--flag=` degrades to the valueless form exactly like `--flag ""`; short flags (`-O=json`) and non-flag tokens are untouched (strict mode still rejects them as before, and strict mode now rejects unknown equals-form keys identically to space form). The two per-command local guards (archive's `#172` rejection, investigate's `--verify=`/`--synthesize=` scans) are deleted — one seam, no more silent garbage-key drops.

### Fixed

- **OCR URL prefetch is incrementally bounded (#266):** the glm-ocr fallback's URL prefetch no longer accumulates the response via unbounded `arrayBuffer()` — it streams through the shared `readBoundedResponseBody` reader with an active byte counter and immediate cancel at the OCR media ceilings (10MB image / 50MB PDF; content-type selects the cap; declared `Content-Length` is ignored in favor of the counter — chunked servers understate it). An oversize prefetch is a media-rule violation (`VALIDATION_ERROR`), not a transport failure — it pierces the prefetch catch's terminal-422 remap exactly like its sibling `fetchUrlToTempPath` seam. Hostile or merely large URL sources can no longer OOM the process through the prefetch path.

- **Unicode/CJK term matching across the investigate pipeline (#271):** the shared term seam now segments non-ASCII input with `Intl.Segmenter` (fixed locale, word granularity — deterministic, byte-stable) instead of the ASCII-only tokenizer, so `investigate --verify` on a CJK statement corroborates against CJK content and CJK passages match in extraction. Pure-ASCII input keeps the legacy split verbatim (byte-identical by construction — the segmenter fuses ASCII punctuation like `3.14` into words, so the swap is scoped to non-ASCII text). Non-ASCII terms match as substrings inside passages (unspaced CJK has no word separators — a boundary-guarded matcher was structurally impossible); the 4-char ASCII term floor never applies to CJK segments (single characters are meaningful units); the 40-char cap is enforced inside the tokenizer (the segmenter dictionary-chunks long unspaced runs). Negation cues remain English literals — non-Latin contradiction detection stays out of scope.
- **Ideographic sentence terminators in passage extraction (#276):** the extraction/claim-splitting window grammar now recognizes 。 (U+3002) and fullwidth ！？ as unconditional terminators — no space lookahead, which unspaced scripts can never satisfy — so CJK pages extract as per-sentence passage windows instead of few giant ones. Clause commas (，、) deliberately stay non-terminal. The grammar is defined once (`IDEOGRAPHIC_TERMINATORS`, exported) and shared by extraction and claim splitting (the duplicated copy deleted).
- **`history recall` understands CJK queries (#277):** journal recall scoring now uses the shared Unicode term seam — an unspaced CJK query recalls its CJK entries (the old private ASCII run-split collapsed them into one giant token with zero overlap). ASCII recall scoring is unchanged.

## [0.24.0] - 2026-09-22
### Added

- **`investigate` command (ADR-0013) — local investigation pipeline:** `scoutline investigate "<question>"` composes Scoutline's own capabilities into a transparent, cache-resumable pipeline: three-tier deterministic planning (explicit `|` sub-queries via the `--merge` grammar > `--context` derivation > template fallback, capped at 5), fan-out search per sub-query over search's activation tiers, Fusion ranking, bounded-concurrency reads of the top `--sources` (default 5) distinct cluster representatives, and deterministic term-based passage extraction. The deliverable is a schema-version-1 `EvidencePack` (question, sub-queries, sources with `contentSha256` over normalized reader content plus `passages {quote, charRange}`, and a coverage block recording arms, cache hits, and unread sources with reason codes — never silently dropped). Agent-synthesis is the contract: `--synthesize` (Z.AI chat) is the additive-only escape hatch whose `brief` attaches to the pack, never replaces it. `--max-chars` rides the ADR-0007 budget ladder with the mirrored compaction artifact; `--save` flows through the shared seam; `--isolated` is accepted (no async-job state — resumability is pure cache replay); cost is explicit N×M+K billable searches + K reads with consumption-linearity pins. `verify` mode is deferred to a follow-up.

- **`investigate --verify` (ADR-0013's deferred follow-up):** claim-corroboration mode on the investigate pipeline — `scoutline investigate --verify "<statement>"` splits the statement into sentence-claims (extract-grammar terminators, capped at 8, fail-loud; `--context` pair-rejected; `|` literal), searches one sub-query per claim through the unchanged fan-out/Fusion/read machinery, and deterministically matches claims to extracted passages. The EvidencePack gains an additive `verify` block (schemaVersion stays 1; question-mode packs byte-identical): per claim a verdict — `corroborated` (matching passages, zero cues) / `contradicted` (a term-matching passage carries a negation cue from the frozen 31-entry list — a disclosed hint-grade heuristic, never semantic NLI) / `unresolved` (no matches) — plus evidence pointers into the same pack and the per-claim cue count for agent re-judgment (the agent-synthesis contract: the caller owns the semantics). Budget ladder extends (passages trim, then evidence pointers, claim text/verdicts never cut; dropped sources scrub their pointers); `--synthesize`, `--save`, `--isolated`, `--no-journal` compose unchanged.
### Changed

- **`vision extract-text` routes to GLM-OCR with exhaustion-aware fallback (ADR-0014):** the Z.AI engine for extract-text is now the purpose-built `glm-ocr` specialist (`POST /paas/v4/layout_parsing`, token-metered at $0.03/1M tokens uniform input+output — PAYG balance required; NOT covered by the GLM Coding Plan, live-verified): verbatim document-order markdown extraction, PDF input up to 50MB on the existing surface (a capability gain; images ≤10MB), and content-hash caching under the `v2.vision-ocr-layout-parsing.zai.*` namespace — a deliberate, scoped departure from the vision no-cache rule for the deterministic OCR arm (disable for a run with `SCOUTLINE_CACHE=0`; same file bytes at different paths hit one entry; cache hits construct no transport and record no usage rows). Accounts without PAYG credits get the pre-lane plan-covered vision model through a loud one-line stderr fallback (wire error 1113 → `QUOTA_ERROR` → fallback; non-1113 errors propagate unchanged with no engine fallback). `--language` and custom prompts are warn-and-strip on the OCR arm (honored verbatim on the fallback arm and on MiniMax); the usage ledger counts attempts (warm OCR run = 1 row, 1113+fallback = 2, cache hit = 0); `vision batch` inherits the routing including PDFs in globs. The capability contract, `VisionOperation` set, and MiniMax path are byte-identical.

## [0.23.0] - 2026-09-19

- **Registry completeness gates (#231, #236):** the init wizard's `PROVIDER_PROMPT_META` map gained an offline completeness gate (a missing provider row now fails the suite instead of exploding only inside `scoutline init`), and `SCIENCE_SEAT_IDS` in `tests/provider-enum-help.test.js` — the last hand-maintained registry mirror — now derives from the science seam (`science-registry.test.js` keeps its independent membership pin).
- **`scripts/rebaseline-skill-hash.mjs` (#235):** one command replaces the manual `SKILL_BODY_SHA256` rebaseline ritual (16 hand-rebaselines, 2 cross-lane collision surgeries); `--check` is the CI-guard shape.
- **Redaction completeness is derived, not hand-synced (#232):** every provider credential env name is now pinned to appear in every redaction surface (`CREDENTIAL_KEYS`, the `[=:]` rows, the whitespace lookahead loop, `configuredSecrets`) by a test importing each `providers/*/credentials.ts` module's exported names — a future provider naming a credential variable redact.ts doesn't cover fails at PR time. The live coverage gaps at base (four v3 key names missing from `CREDENTIAL_KEYS`, nine incumbent names missing from the whitespace loop) are closed with mutation-proof rows.
- **Fan-out notice reports pre-slice unique count; count-0 bills nothing (#243, #230):** `--count 0` now returns before invoke, consumption, and cache write (the old path spent a billable call and cached a full page to slice it empty); the fan-out summary reads `→ N shown of M unique of K results`; the clustering Jaccard gains a total guard and the fusion test helper strips `clusterUrls`.
- **Kagi polish + conformance fixture filter-coverage (#239, #237):** typed `search` capability, named `DEFAULT_SEARCH_LIMIT`, `KagiErrorBody` unexported, probe strings aligned (`scoutline-doctor-probe`) across kagi/crossref/openalex; kagi's conformance fixture gains a `t:1` row making the related-query drop gate-observable (convention note in the fixture header; cross-provider audit filed as #251).
- **Timeout sweep guard + six `*_TIMEOUT` resolvers (#233, #234):** a source-sweep test asserts every `parseInt`-on-`*_TIMEOUT` site calls `clampTimeoutMs` at the match line (import-presence is not enough), and spider + the five science suppliers gain env timeout overrides through the shared seam, documented in `docs/configuration.md`.
- **Doc-truth gates extend to the READMEs + configuration.md (#238):** the provider-docs-completeness suite now derives pins for the root/package README provider-selection enums and capability-matrix headers/delimiters and the configuration.md registry-order brackets (from the catalog seam, zero hardcoded ids) — the root cause of the earlier doc-rot sweeps is gated; architecture.md gains the missing Bocha/SearchApi/Kagi control bullets and a delimiter-uniformity pin.
- **CLI semantics: strict flags, flag-pair guard, env-door validation once, config-get docs (#241, #242, #244, #245):** opt-in `SCOUTLINE_STRICT_FLAGS` rejects unknown flags; `rejectFlagPair` covers the `--no-X` two-spelling contract; env doors validate once pre-dispatch for all commands (a bogus `SCOUTLINE_FUSION` now fails identically everywhere, while an explicit `--provider` flag makes a bad `SCOUTLINE_PROVIDER` inert); `config get` stored-key semantics documented.
- **Z.ai multi-entry quota semantics + TimeoutError retry hints (#204, #205):** `normalizeZaiQuota` picks the first self-consistent TIME_LIMIT entry (first-wins for TOKENS_LIMIT), grounded in the captured wire shapes; `TimeoutError` carries an additive `retryAfterMs` that brave/jina forward from `Retry-After` through the adapter rewraps into the executor's hint floor.
- **Review follow-ups: enum straight-join, europepmc env seam, brave dead branch (#256, #257, #258):** the enum-help expectations drop the zai-first `slice(1)` hardcode (byte-identical straight join — registry ordering stays guarded by the adapter-conformance order pin alone); europepmc destructures `env` into its capability deps like every sibling science adapter (RED-pinned: injected `EUROPEPMC_TIMEOUT` arms the timer, not ambient); brave's `mapStatusError` loses its `>=500` branch that returned byte-identically to the fall-through.
- **Science transport-env precedence ruled and pinned (#260):** crossref's adapter now destructures `env` into its capability deps like every sibling science adapter (RED-pinned: injected `CROSSREF_TIMEOUT` arms the timer, not ambient); the family contract — descriptor env is authoritative, the transport deps' optional env field is decorative in the adapter path — is documented beside its characterization pin (transport-injected `PUBMED_TIMEOUT` cannot override; mutant-kill proven).
- **Every provider filter is now deletion-observable at the conformance gate (#251):** the zai/you/perplexity/jina/bocha raw fixtures gain the drop-worthy rows their skip logic exists to remove (null shape rows, url-less rows — absent from the shared normalized fixture by definition), completing the #237 convention: neutering any provider's filter now REDs the gate naming the provider (all five RED captures recorded in the commit).
### Added

- **Bocha AI provider (`--provider bocha`)** — Search and Diagnostics against the Bocha AI API (`BOCHA_API_KEY`): search unwraps the Bing-compatible `data.webPages.value[]` envelope (`name` → title, `summary` preferred over `snippet`, rows without a URL dropped), maps `--domain` to a `site:` query prefix, `--recency` to the pass-through `freshness` field, `--content-size high` to `summary: true`, and `--topic` to a query keyword append — `--location` and `--type` are rejected with `UNSUPPORTED_OPTION` before any I/O; an HTTP 200 response carrying application `code: 401` is still a `CONFIGURATION_ERROR`. The diagnostics probe issues a single `count: 1` search. Quota authority is always-unknown (no `quota` capability, no spend endpoint). Wired into the static registry, the init wizard, the controls-conformance table (six search control rows), and the provider docs.
- **Kagi provider (`kagi`)**: a fifteenth shared/search Provider supplying Search and Diagnostics. Search runs against `GET https://kagi.com/api/v1/search` with `Authorization: Bot <key>` (Kagi wire truth — not Bearer); `--domain` maps to a `site:` operator prefixed onto the query and `--topic news` routes to `GET https://kagi.com/api/v0/enrich/news`, while `--recency`, `--location`, `--content-size`, and `--type` are rejected with `UNSUPPORTED_OPTION` before any transport call. The `{ meta, data: [...] }` envelope keeps `t === 0` rows (`t: 1` related-query suggestions are dropped); a non-array `data` or a malformed `t: 0` row fails closed rather than degrading to an empty or incomplete success. The diagnostics probe issues a single `limit=1` search GET and normalizes failures through the shared probe-error seam (401 → `CONFIGURATION_ERROR`, 403 → quota). Credentials: `KAGI_API_KEY` wins over the legacy `KAGI_TOKEN`; whitespace-only values count as absent. Kagi advertises no quota capability, so its quota authority is `always-unknown`. Wired into the static registry, the init wizard, the controls-conformance table (six search control rows), the search-conformance factory, and the provider docs.
- **SearchApi.io provider (`searchapi`)**: a fourteenth built-in Provider supplying Search, Quota, and Diagnostics. Search runs exact Google SERP through `GET https://www.searchapi.io/api/v1/search` (Bearer-header auth only — the key never travels as a query parameter); `--domain` maps to a `site:` operator, `--recency` to `time_period` (`last_day`/`last_week`/`last_month`/`last_year`), `--location` to `gl`, and `--topic news` routes to `engine=google_news` (every other topic stays on `engine=google` — engine-only routing, no keyword appendage). `--content-size` and `--type` are rejected before any transport call. Quota reads the non-destructive `GET /api/v1/me` (costs no search credit) and maps `current_month_usage`/`monthly_allowance` into a single `searches` category (unit `credits`) through `buildQuotaWindow`, with `resetsAt` derived from `subscription.period_end`; SearchApi is a `mapped` quota-authority provider (real credit signal, honest limit). The diagnostics probe rides the same `/me` GET. Credentials: `SEARCHAPI_API_KEY` wins over the legacy `SERPAPI_API_KEY`; whitespace-only values count as absent.
- **Fusion ranking config key (`fusion`) + `SCOUTLINE_FUSION` environment door:** the merged-search ranking algorithm is now scriptable. The config key accepts the strict enum `rrf | occurrence` (lenient at load like `journal`: a non-enum value drops with a stderr warning), resolved with precedence `SCOUTLINE_FUSION` > config `fusion` > default `rrf`; the env door is strict, failing a non-enum value loudly. `scoutline init` asks once (default `rrf`) and writes the choice, and `scoutline config set fusion <value>` prints a stderr notice naming the ordering consequence. `scoutline config get fusion` reports the stored value.

### Changed

- **Merged-search ranking defaults to reciprocal rank fusion (fusion seed-24):** merged lists from multi-provider fan-out and `--merge` now rank by rrf (Σ 1/(60 + rank) over every arm × sub-query occurrence) instead of raw cross-provider occurrence count; rrf rows additively carry a fixed 3-decimal `fusionScore` and near-duplicate cluster members on `clusterUrls` (both additive fields — no shape break). `scoutline config set fusion occurrence` (or `SCOUTLINE_FUSION=occurrence`) restores the pre-fusion ordering (the identity layers — canonicalization widening and near-duplicate clustering — apply in both modes).

### Fixed

- **Doc-truth sweep 2: provider prose completion (#224):** seven stale doc surfaces brought to twenty-provider truth, verified against the controls-conformance rows and adapters: the README init-wizard checklist now names every registry entry the wizard walks (the fifteen shared Providers — Bocha AI, SearchApi.io, and Kagi added — plus the five keyless science suppliers); the README `--topic` sentence covers Bocha AI (keyword append), Kagi (native enrich/news routing for `news`, keyword append for `finance`), and SearchApi.io's `google_news` engine routing; the README `--domain`/`--recency` sentence adds Bocha AI (`site:` prefix, `freshness`; `--location` rejected) and Kagi (`site:` prefix; `--recency` and `--location` rejected); the README `--content-size` sentence adds Bocha AI's unconditional `summary: true` body flag and SearchApi.io and Kagi as `UNSUPPORTED_OPTION` rejectors; `docs/configuration.md`'s `PROVIDER_NON_AUTHORITATIVE` row adds Bocha AI and Kagi (both always-unknown per `src/lib/quota-mapping.ts`); `docs/architecture.md`'s three runtime-flow registry lists (Adapter, transport, service) widen from twelve to the full registry (twenty entries; the service list keeps ZRead, Z.AI's repository-exploration service, alongside the twenty) matching `src/providers/registry.ts`; and `CONTEXT.md`'s Provider-fallback registry bracket widens from nine to the current registry order. Closes #224.
- **SKILL.md registry truth (#225):** the npm-shipped skill and `references/advanced.md` still enumerated the pre-bocha/searchapi/kagi 12-provider registry in every stale surface — the SKILL frontmatter description, the intro provider list, both `--provider <zai|…|spider>` flag enums, both registry-order brackets, the capability-coverage bullets (search/diagnostics/read enumerations and the quota non-advertiser list), the Setup env-var and key-signup blocks, the Quick Start sections, the Which-provider-when table (no Bocha AI or SearchApi rows), the Reader-section supplier list, and the quota no-capability set — plus the same two stale enums and the reader/crawl/map/research supplier lists in `references/advanced.md`. Every enumeration now carries the 15-shared registry (`…, you, linkup, spider, bocha, searchapi, kagi`); the capability matrix Bocha/SearchApi Search cells state their real control truth (Bocha: `site:` domain, no location/type; SearchApi: `site:` domain, no content-size/type); the every-Provider `--topic` claim now scopes Firecrawl's `finance` rejection (option-level fallback retries it); the Bocha/SearchApi/Kagi cells in the non-supplier rows adopt the same bold non-supplier form as the other shared providers (Reader and Repository also carry the `UNSUPPORTED_CAPABILITY` parenthetical), and the `SKILL_BODY_SHA256` body pin in `tests/agent-registration-docs.test.js` was rebaselined once with lineage narration (teeth re-proven: a one-byte body change reddens the pin). Closes #225.

- **Whitespace-only secrets no longer become replacement tokens (#222):** `normalizeSecrets` filtered empty strings but not whitespace-only values, so a credential env var set to `"  "` produced a whitespace replacement token that mangled any output text containing that exact gap into `[REDACTED]` markers (surfaced — not introduced — by the #216 redaction rows; the injected-secrets path `redactCredentialString(text, extraSecrets)` has no `pickNonBlank` upstream guard). Whitespace-only entries are now dropped by the same rule as empty ones — drop-only, never trim-to-match, so a secret with meaningful edge spaces still matches only its exact literal. Unit rows pin the whitespace-only drop (spaces/tab/newline), the mixed real-secret case, and the exact-literal padded behavior (`tests/redact.test.js`). Closes #222.

- **You.com reader timeout clamps to the setTimeout 32-bit max (#221):** `fetchYouContents` computed `crawl_timeout * 1000 + 5000` from the CLI `--timeout` (seconds) and passed it to a raw `setTimeout` with only the `Math.max(DEFAULT_TIMEOUT_MS, …)` lower bound — a large `--timeout` (e.g. 999999999 s → ~1e12 ms) exceeds Node's 32-bit signed timer maximum, which emits `TimeoutOverflowWarning` and fires the timer at 1 ms, aborting the read instantly instead of running long. The computed value now routes through the shared `clampTimeoutMs` seam (the #214 rule; the only literal `setTimeout` overflow not behind a `*_TIMEOUT` env resolver), keeping the lower bound and clamping the upper to 2147483647. A unit row with an out-of-range `crawl_timeout` asserts the clamped value (`tests/you-adapter.test.js`). Closes #221.

- **Firecrawl crawl-staleness timestamp anchors to UTC (#218):** `matchActiveCrawl` parsed the active-crawl `createdAt` with bare `Date.parse` for the 24h reclaim-staleness guard, so a zone-less wire value inherited the HOST timezone and shifted the staleness window by the local offset — an active crawl could be wrongly reclaimed (double-charge guard bypassed) or wrongly refused. The parse now routes through the shared `parseZonedInstant` seam (the #207/#212 anchor), inheriting #217's widened minute-precision grammar. A `TZ=America/New_York`-forced row with a zone-less `createdAt` 23h old pins reclaim-over-create (`tests/firecrawl-adapter.test.js`). No other bare `Date.parse` on external timestamps remains (`retry-after.ts` is UTC-anchored; `usage-ledger` and `watch-store` are explicit-Z or validity-only). Closes #218.

- **Zone-less minute-precision timestamps anchor to UTC (#217):** `parseZonedInstant`'s zone-less grammar required seconds precision (`\d{2}:\d{2}:\d{2}`), so the valid ISO 8601 minute form (`2026-09-01T00:00`) slipped the match and fell through to bare `Date.parse`, which reads zone-less strings in the HOST timezone — the exact host-TZ shift the helper exists to prevent (the #207/#212 class, latent: both current suppliers send seconds). The grammar now accepts optional seconds (`\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?`) and trims surrounding whitespace before matching; `America/New_York` TZ-forced unit rows pin the minute form, the seconds form, and the trim against the UTC anchor (`tests/parse-zoned-instant.test.js`). Closes #217.

## [0.22.0] - 2026-09-18

### Fixed

- **Z.AI quota normalizer trusted a self-contradicting counter (issue #191):** the adapter derived `remaining` from `currentValue`/`usage` with no consistency guard, so a pathological upstream entry (currentValue 5067 against a `usage` of 1000, `remaining` 0) fabricated 0% remaining — read downstream as `exhausted` availability plus a 24h `KNOWN_EXHAUSTED` demotion while MCP calls were still succeeding. A `TIME_LIMIT` entry is now trusted only when it is internally self-consistent (`usage` > 0, 0 ≤ `currentValue`, 0 ≤ `remaining` ≤ `usage`, `percentage` within 0..100, and |(`usage` − `currentValue`) − `remaining`| ≤ 1 for upstream rounding); an inconsistent entry emits the `requests` category with an empty window, so `doctor` falls back to probe-based availability classes, scoring degrades to `PERCENT_CORRUPT`, and no demotion fires — while a genuine 0-remaining exhaustion (counts and the published percentage agreeing) still reads `exhausted` and still demotes. A consistent entry prefers the Provider's own published percentage (100 − `percentage`, a USED share) over anything derived from the counts. The same release adds an additive optional `toolUsage` field on quota categories (#191): Z.AI's `TIME_LIMIT.usageDetails` maps `modelCode` → `tool` and `usage` → `usage` (non-positive or unnamed entries dropped, an all-dropped list omits the field rather than publishing an empty array), rendered as per-tool rows in the tty dashboard and carried verbatim through the standard redaction seam into `json`/`data`; additive and optional under schema version 1, so there is no schema-version bump (the PB-T5 precedent, ADR-0001 amended). Closes #191.
- **Provider retry hints are honored (issue #186):** the shared retry executor now raises its backoff to `min(8s, max(policy backoff + jitter, retryAfterMs))` when an adapter parsed a `Retry-After` / `X-RateLimit-Retry-After` / `X-RateLimit-Reset` header onto the normalized error — a floor, never a replacement, capped against hostile values. Covered suppliers: the five science suppliers (OpenAlex documented), Brave, and Jina; Tavily and Firecrawl were audited as non-emitters and deliberately unwired. Absent headers keep the previous backoff byte-identical, and `QuotaError` stays terminal (the hint is informational there).
- **`Credential=` redaction terminates at `&`/`;` (PR #185 review):** the SigV4 query-string form (`X-Amz-Credential=…&X-Amz-Signature=…`) previously swallowed the sibling param label into the redaction — the header form's comma-delimited siblings stayed readable but the presigned-URL form's `&`-separated ones did not. Both sibling shapes now keep their labels; the credential value still redacts whole. The four v3-key lookahead rows also collapse into one guarded loop (same pattern, four names — boundary can no longer drift between rows).
## [0.21.3] - 2026-09-16
### Added

- **Science response cache, shared-seam retry, and journal warm-repeat markers (issue #140):** `science search`/`science get` consult a 24h local response cache keyed per supplier and request — per-arm/attempt consult with honest `servedFrom` journal truth, `--no-cache` bypass for one invocation. Invocations go through the shared `executeProviderOperation` retry seam: transient failures (timeouts, network errors, 5xx) retry once with jittered backoff; supplier 429s surface as terminal quota errors. Cache-served runs journal tiny warm-repeat markers (journal-cold recall resolves to the same full entry). `parseCacheFileName` widened for dotted capabilities and keyless (empty) credential fingerprints, so `cache stats` buckets and `cache prune --provider/--capability` selectors now see science entries — hand-authored/foreign cache filenames with non-hex hashes bucket as `legacy` and stop matching provider/capability selectors (real keys are always SHA-256). Closes #140.

- **`--isolated` caches and stateful-command rejection (#157):** under `--isolated`, the response cache now writes to `<cacheRoot>/cache/isolated/<pid>/` and the tool-discovery cache to `<cacheRoot>/tools/isolated/<pid>/`, mirroring the artifact store's existing `isolated/<pid>` segment — the three surviving local surfaces of an isolated run are now all per-process, so concurrent runs sharing one root no longer collide on or evict each other's entries. Isolated subtrees stay inside their parent directory (the ordinary LRU size cap and TTL bound their growth while the process lives), an injected DI cache still wins over the isolated default, and `cache stats`/`clear`/`prune` remain non-isolated views that skip the `isolated/` subdirectories so a cleanup in one process never deletes another's in-flight entries. Because `research` and `crawl` are credit-intensive and resume an interrupted job from a state file under the shared cache root — the double-charge guard — their resume contract is exactly the shared local state an isolated run must not depend on: bringing the job-state store under the per-pid contract would hide it from the next run and silently charge twice, so both now reject at parse time with `VALIDATION_ERROR` (exit 1) naming the store and the remedy (`Drop --isolated to keep resume state.`), and `batch` rejects a manifest op per-op (`operations[N]: command "X" is stateful and cannot run under --isolated`). `map` is synchronous and stateless, and is allowed. Watch's existing rejection is unchanged.

### Fixed

- **SigV4 `Credential=` values and cross-quote lookahead over-redaction (#180):** AWS SigV4 authorization headers (`Authorization: AWS4-HMAC-SHA256 Credential=AKIA…/20260916/…, SignedHeaders=…, Signature=…`) carry the access-key-id inside a `Credential=` parameter that matched no existing scheme pass, so the key id survived redaction; a new pass captures the value up to whitespace, comma, or quote — the Digest param discipline — and replaces it while preserving the readable `Credential=` label and the comma-separated sibling parameters. Separately, the four whitespace-separated v3 key passes (`YDC_API_KEY`, `YOU_API_KEY`, `LINKUP_API_KEY`, `SPIDER_API_KEY`) scoped their digit/letter lookaheads to `\S*`, which includes the JSON quote: in `{"h":"YDC_API_KEY abcdefgh","n":1}` the digit lookahead saw the sibling `1` across the closing quote, so a value carrying no digit of its own was redacted and the JSON string corrupted. Both lookaheads are now scoped to the value token (`[^\s"]*`), matching the capture's long-standing `"` boundary (#174); true-credential rows are unaffected. Closes #180.

- **Async-job state knobs fail loud on half-paired injection (#158):** all five async-job provider descriptors (`tavily`, `exa`, `linkup`, `firecrawl`, `parallel`) now throw at construction via a shared `assertAsyncJobStateKnobPair` helper when a `*StateFile` knob is injected without its `*StateDir` (or vice versa), naming both knobs and the remedy — the create-lock directory cannot be derived from an in-memory state file (doubles have no path) and the file cannot be derived from the directory without silently replacing the injected port, so a half-paired injection previously resolved a production path behind the caller's back. A plain `Error`, not a CLI `ValidationError`: this is a dependency-injection programmer error, not user input. Exa gains the `researchStateDir` knob it lacked so it can be paired symmetrically. The production path (neither knob injected) is unchanged; existing test sites that injected one knob now pin the pair.
- **Async-job state directories resolve at `create()`-time, not import-time (#159):** the four descriptors that captured `asyncJobStateDir(...)` at descriptor-construction (firecrawl, linkup, tavily, exa) now capture a thunk and resolve inside `create()`, matching parallel's existing shape — the registry evaluates descriptor factories at module import, so the old capture froze the path against the import-time environment and never saw a `SCOUTLINE_CACHE_DIR` set later in the process. The resolver defers even the string math, so imports stay IO-free; the invariant is documented at the registry seam.

## [0.21.2] - 2026-09-15

### Fixed

- **`writeConfig` refuses empty-over-populated wipes and introduces `scripts/sandbox-run.mjs` wrapper (issue #168):** `writeConfig` now checks if a normalized zero-provider config would overwrite an existing populated config file, throwing `ConfigurationError` with `.bak` recovery advice unless `allowEmpty: true` is explicitly passed; the guard is file-only because `.bak` is recoverable history rather than live state, so writes while the live config is already empty or absent are always allowed; deliberate empty-over-populated flows in `scoutline init` (`remove-provider` removing the final provider and `rerun-full` selecting zero providers) pass `allowEmpty: true` to permit intentional teardown; new `scripts/sandbox-run.mjs` wrapper provides isolated scratch execution under `/var/tmp` for probes and mutations without triggering perimeter-guard false positives.
- **Consumption layer no longer swallows test-isolation violations (issue #156):** the three best-effort catch sites in the consumption emission path — `createQuotaStoreConsumptionSink`'s `record`, the composite sink's `recordIsolated`, and `emitConsumption`'s defensive outer catch — now rethrow `TestIsolationViolationError` FIRST, before the warn-and-swallow (mirroring the 9b41730 `writeConfigFile` fix). Defense-in-depth, not a user-visible behavior change: in every production composition an inner chokepoint (`quota-store`'s `writeStateFile`, `usage-ledger`'s sink writer, or `withAsyncFileLock`) fires before the emission layer, so an un-isolated test write still surfaces as the same stderr warning at the CLI level — unchanged there. The rethrows close the composition gap where injected sinks bypass those inner guards: a violation routed THROUGH the consumption layer was previously eaten as an accounting warning. Genuine accounting failures still warn-and-resolve, unchanged.
- **`doctor`'s Crossref probe exercises the search capability, not bare connectivity (issue #163):** the probe is still ONE minimal keyless wire call with `rows=1`, but it now carries `query=test` — previously a bare works-list call could stay green while the Crossref search surface degraded, so the doctor row reported capability health it never tested. Red on a degraded search is INTENDED: the row reports the search capability, not bare connectivity. A degraded search (HTTP 500) on the probe already surfaces as a failed row via the ApiError pass-through normalizer — unchanged.
- **release.sh dry-run restores the tree on ANY exit, not just the happy path (issue #170):** an EXIT-scoped trap (gate failure, set -e abort, SIGTERM/SIGINT-with-job-control — not SIGKILL) reverts the retitle + version-bump before exiting, so a failing dry-run can no longer strand a mutated CHANGELOG/package.json on the tree (observed once at the 0.21.1 cut). Companion sweep items shipped without bullets by scope-class: troubleshooting provider-list sync (issue #166, docs) and the hygiene bundle (issue #167, dead aliases + run-process temp-dir cleanup on all exit paths).
- **Scheme-pass credential redaction captures full runs and checks candidates callback-side (issue #171):** value-matching in Bearer, Token, and ApiKey scheme passes now captures the full non-quote run `[^\s"]{8,}` (terminating at JSON string quotes and whitespace) so quote boundaries are never crossed and comma-bearing credentials (CSV key lists, Bearer tokens with uppercase post-comma segments) are redacted whole; in the bare pass, the replacement callback strips trailing punctuation before evaluating the case-sensitive `CREDENTIAL_CHAR` check, ensuring ordinary prose (trailing-comma clauses like "Token subscription," or ellipsis like "token context...") survives unredacted while genuine credentials in prose and JSON are redacted without swallowing adjacent keys. A third quoted-scheme recovery pass (`Bearer "ghp_..."` and JSON-escaped `Bearer \"ghp_...\"`) restores coverage for quoted credentials without leaving orphan backslashes, while the boundary invariant is extended family-wide across Basic (anchored and bare now terminate at quotes), the 14 env-var `[=:]` assignments, and Digest authentication headers (escaped-quote-tolerant parameter parsing and bare-token boundary protection so parameters never leak and adjacent JSON properties are preserved).
- **archive --timeout is parsed, validated, and threaded on cdx and get (issue #172):** `handleArchive` now runs the diff branch's `--timeout` gates (valueless boolean form rejected with `--timeout requires a value.`, positive-integer digits with a non-zero check, 2147483647 ms Node setTimeout ceiling) through a shared `parseArchiveTimeout` helper called in all three archive subcommand branches, and threads the parsed value into the CDX request and both the availability and replay legs of `get` (previously `flags.timeout` was silently dropped on cdx/get, so callers always waited on the 30000 ms default and invalid values like `--timeout abc` or `--timeout 0` were accepted without complaint); `--timeout <ms>` rows added to the 'archive cdx' and 'archive get' help sections. Diff behavior is unchanged — its inline validation collapsed onto the same helper, message strings identical.
- **archive diff live-leg transport failures surface as NETWORK_ERROR, not UNKNOWN_ERROR (issue #173):** `fetchLiveDocument`'s catch previously converted only aborts and rethrew every other failure raw, so an undici transport failure (`TypeError: fetch failed`) escaped the typed-error contract every sibling archive path honors and the formatter classified it as UNKNOWN_ERROR with no cause text; the catch now rethrows already-typed `NetworkError`/`TimeoutError`/`ValidationError` untouched (no double-wrap of the in-loop failed-capture, redirect-limit, and size-ceiling throws) and wraps everything else as `NetworkError` (`Live fetch failed: <message>`), preferring the undici cause message (`getaddrinfo ENOTFOUND …`) over the opaque `fetch failed`. No FileError branch — this seam has no @file request body, the diff path's CDX/snapshot gate precedes the live fetch, and watch targets are http(s), so a filesystem-coded cause cannot legitimately reach this catch. Abort semantics unchanged (`TimeoutError` on caller timeout). New pins: closed-port live leg → `NETWORK_ERROR` at executor and handler boundaries (red at HEAD — `UNKNOWN_ERROR`), direct undici-shape pin asserting the cause text survives into the message, hanging-live-fetch timeout pin (`TimeoutError`), and an exact-message pass-through pin (HTTP ≥ 400 keeps `Live fetch failed with HTTP <status>.` verbatim — no double-wrap).
- `--flag=value` form rejected on archive; diff help documents `--timeout` (ref #172 review).
- **Whitespace-guarded env-var passes terminate at JSON boundaries (#174, PR #175 review):** value-matching in YDC_API_KEY, YOU_API_KEY, LINKUP_API_KEY, and SPIDER_API_KEY whitespace-separated passes now captures `[^\s"]{8,}` instead of `\S{8,}` so closing quotes in stringified JSON payloads are not consumed, preserving JSON boundaries while keeping genuine credentials in prose and JSON redacted.

## [0.21.1] - 2026-09-14

### Fixed

- **Test suites no longer write to the ambient ~/.scoutline/artifacts store (issue #137):** `resolveArtifactsDir` now refuses the ambient fallback under `NODE_TEST_CONTEXT` unless isolated via `SCOUTLINE_ARTIFACTS_DIR`/`SCOUTLINE_CONFIG_DIR` or bypassed with `SCOUTLINE_NO_TEST_GUARD=1`.
- **Test-isolation write-chokepoint guard on cache seams (issue #152):** `writeCache`, `writeToolCache`, cache evict/clear/prune unlinks, and readCache touch now refuse fs mutations under `NODE_TEST_CONTEXT` when the target is outside every set isolation root (`SCOUTLINE_CACHE_DIR`, legacy aliases `ZAI_MCP_CACHE_DIR`/`ZAI_CACHE_DIR`, or `os.tmpdir()`); best-effort catches in `writeCache` and `writeToolCache` rethrow `TestIsolationViolationError` so un-isolated test writes fail loud instead of being swallowed. Bypassed only via `SCOUTLINE_NO_TEST_GUARD=1` (strict equality check; `=0` does not bypass).
- **Test-isolation write-chokepoint guard on quota and usage seams (issue #153):** `quota-store`'s `writeStateFile` and `usage-ledger`'s sink writer now refuse writes under `NODE_TEST_CONTEXT` outside every set isolation root (`SCOUTLINE_CONFIG_DIR` or `os.tmpdir()`) and rethrow isolation violations from their best-effort catches, while `atomicReplaceFile` and `withAsyncFileLock` guard underlying state mutations and lock directories. Bypassed only via `SCOUTLINE_NO_TEST_GUARD=1` (strict equality check; `=0` does not bypass).
- **Test-isolation write-chokepoint guard on watch and job seams (issue #154):** `watch-store` mutations (`appendSnapshot`, `appendChangeLog`, `purgeTarget`) and `async-job-state` mutations (`write`, `remove`, `read-unlink`) now refuse fs mutations under `NODE_TEST_CONTEXT` when target paths are outside every set isolation root (`SCOUTLINE_WATCH_DIR`/`SCOUTLINE_CONFIG_DIR` for watch; `SCOUTLINE_CACHE_DIR` for jobs) or `os.tmpdir()`. Bypassed only via `SCOUTLINE_NO_TEST_GUARD=1` (strict equality check; `=0` does not bypass).
- **OpenAlex search drops non-record `results[]` entries instead of mapping phantom works (issue #148):** the search invoke maps works only from entries that survive the record check (`toOpenalexWork(r) !== undefined`, the same semantics as crossref `items.filter(isRecord)` and europepmc `.filter(defined)`) — a `null` or scalar entry in the supplier's `results` array is skipped rather than coerced through `?? {}` into a phantom `{title:"",url:""}` row polluting every consumer downstream. Defensive parity with the sibling science suppliers (not observed corruption); the GET path already guarded, unchanged.
- **PubMed DOI fallback hardened to the record's own `PubmedData` list, value-keyed ELocationID precedence (#147 review):** cited works carry their own `ArticleIdList` inside `ReferenceList` spans, and eutils can emit that cited list before the record's own — the block-level leftmost match could stamp the record with a *citation's* DOI (the first `scienceMergeKey` choice, so fan-out dedup would merge unrelated works; replay of 200 pre-2007 records showed the unscoped shape assigning 88 wrong DOIs). The fallback now reads only the record's own list (`PubmedData`-scoped when present, `ReferenceList` spans stripped). A present-but-empty or whitespace-only `ELocationID` element now falls through to the fallback too (the contract keys on carrying a value, not on element presence); a real `ELocationID` DOI still wins. New pins: cited-vs-own retarget, empty/whitespace ELocationID, both-present precedence, multi-record no-bleed. (Changelog bullet recovered one commit late — the c2ff0e5 splice anchor missed.)
- **PubMed DOI fallback via `PubmedData/ArticleIdList` when `ELocationID` omits it (issue #147):** pre-2007 eutils records carry the DOI only as `<ArticleId IdType="doi">` inside `ArticleIdList`, so the ELocationID-only extraction parsed them DOI-less — `identifiers` was omitted entirely (the PMID dropped with it) and `scienceMergeKey` (DOI-first, normalized-url fallback) could never merge the PubMed row with the Europe PMC / OpenAlex row for the same work, yielding duplicate fan-out rows. The fallback regex runs only when the ELocationID lookup misses and is scoped to the captured `ArticleIdList` block, so it cannot match across sibling records; when both sources carry a DOI, ELocationID still wins. A record with no DOI from either source keeps `identifiers` honestly absent (the PMID's house identity remains `url`) — unchanged.
- **`science search` fan-out journal entries record SURVIVOR arms, not attempted arms (issue #149):** a multi-arm fan-out whose arms failed at invoke time journaled the full attempted arm set — the routing record was indistinguishable from a clean full merge. `provider.arms` now carries only the arms that actually served (recomputed from the `Promise.allSettled` settlement, whose order equals arm order), and the fan-out vs single SHAPE keys on whether >=2 arms were ATTEMPTED at resolution (new `fannedOut` thunk captured before the one-arm reroute), not the survivor count — a five-arm run narrowed to one survivor stays `{mode:"fanout", arms:[<survivor>]}` (routing happened, it narrowed) while a pinned or rerouted genuinely-single-arm run keeps `{mode:"single"}` exactly as before. The per-arm stderr drop notices are unchanged.
- **MCP client single-flight guard holds through the failure-path auth probe (issue #143):** `ZaiMcpClient._doInit` cleared `initPromise` at catch-entry, before the auth probe's await — a concurrent `init()` caller arriving during the parked probe saw the guard empty and started a duplicate `registerManual` registration + duplicate probe. The nulling now lives in a `finally`, applied only once the attempt has fully settled (mirroring the code-mode fix `8b3a824`), so concurrent programmatic consumers share one in-flight init; retry-on-next-call semantics and the `close()` lifecycle reset are unchanged.
- **Vision reasoning-effort model gate admits two-digit minor versions (issue #144):** `REASONING_EFFORT_MODEL_RE` (`^glm-5\.[2-9]`) matched a single minor digit, so glm-5.10+ silently lost `reasoning_effort: "max"` on the vision wire — violating the gate's own documented "GLM-5.2 and above" rule. Widened to `^glm-5\.(?:[2-9]|\d{2,})` so two-digit minors match through `\d{2,}`; boundary pin `glm-5.10` → parameter present added (red at HEAD), existing glm-5.3-flash / pre-5.2 pins unchanged.
- **Bounded response consumption across all science provider clients (issue #150):** hardened five keyless science clients (`arxiv`, `crossref`, `europepmc`, `openalex`, `pubmed`) against unbounded memory accumulation across seven total consumption paths (six ok-path reads — `arxiv`, `crossref`, `europepmc`, `openalex`, plus PubMed's two-step `esearch.fcgi` JSON and `efetch.fcgi` XML — plus the non-ok response drain). Each client now enforces a Content-Length header pre-check against the shared 50MB `MAX_BUFFERED_RESPONSE_BYTES` ceiling from `src/lib/bounded-body.ts` (cancelling the body and throwing a terminal 413 `ApiError`), consumes bodies incrementally via `readBoundedResponseBody` with active byte tracking and reader cancellation on breach, and replaces the buffered `res.text().catch(...)` non-ok drain with immediate zero-buffering connection release via `res.body?.cancel().catch(...)`. That ceiling is now genuinely single-sourced: the local 50MB constants in `fetch`, `archive`, and `watch` fold onto it, so the five science clients, watch, and both direct commands share one constant (issue #150 review). The test-double `json()` no-body fallback returns parsed objects verbatim (object-bearing by construction — BOM impossible there); the BOM strip guards the `text()` fallback and the buffered stream path.
- **Abort signals threaded through science execution and honest cancellation error (issue #151):** `handleScience` now creates an `AbortController` and registers a SIGINT interrupt listener mirroring the research command shape (with teardown guaranteed in `finally`), threading the signal into all four invoke sites (reroute first arm, reroute retry arm, fan-out arms, and sequential get walk). The five keyless science clients (`arxiv`, `crossref`, `europepmc`, `openalex`, `pubmed`) now distinguish abort sources via internal timer tracking: an external signal or caller abort (including Ctrl-C) surfaces an honest terminal `ApiError` (status 499) rather than misclassifying as `TimeoutError` ("Request timed out after 30000ms"). Multi-arm fan-out search cancels all arms via the shared signal, and fully-aborted commands throw without writing journal entries. A caller cancel during response body consumption now classifies by abort SOURCE rather than error shape — undici can surface an external abort as a raw non-`AbortError` (a `TypeError: terminated`), which previously mapped to a retryable `NetworkError` and dishonest network wording — and the serial reroute and get walks stop at a caller cancel instead of attempting the next arm and emitting a misleading reroute notice.
- **Science execution hardening — review round (headerless doubles, unified 413 envelope, BOM-safe parse, cancellation teeth, single-sourced ceiling, abort-edge honesty) (issues #150 #151 review):** headerless minimal doubles work again and breach envelopes unify to terminal 413 (was ValidationError with fetch `--out` help); BOM-prefixed JSON parses across clients (was 500 malformed response); chunked test fixtures now terminate with reader cancellation failure pins, loopback socket-release pins, and strict >50MB ceiling boundary pins; the 50MB ceiling is single-sourced across fetch, archive, watch, and science clients via `MAX_BUFFERED_RESPONSE_BYTES`; and caller-abort tie-breaks now prefer 499 (Ctrl-C never reads "timed out" even when the timer raced), between-attempt aborts surface honest 499 abort wording, partial-abort fan-outs preserve exit 0 and survivor journaling while suppressing misleading drop notices, and signal registration runs inside try with optional cleanup.

### Added

- **Science skeletons carry optional DOI/PMID/arXiv identifiers (issue #141):** `SkeletonItem` gains an optional `identifiers: { doi?, pmid?, arxivId? }` populated on the science search path (`buildSearchSkeleton` threads the optional field off rows that carry it; every non-science caller's skeleton shape is unchanged). Suppliers emit different URLs per work (openalex `W…` vs `doi.org/…`), so url+title-only skeletons hashed the same work into distinct "generations" — persistent identifiers give the record the work's real identity. The field is OPTIONAL from day one: the journal validator accepts entries with it AND legacy entries without it (a legacy round-trip pin guards the whole-log fail-open surface), and recall matching is unchanged — tokens of query+url+title only (identifier-aware recall is #140). New entries hash differently from legacy ones; acceptable, since `contentHash` is per-entry display context, never a cross-entry identity anchor (recorded in a code comment).
- **Troubleshooting guide gains science entries (issue #146):** six new docs-truth-verified sections in `docs/troubleshooting.md` — science supplier keys and rate-limit tiers (permanently keyless arXiv/Crossref/Europe PMC; optional free `OPENALEX_API_KEY`/`NCBI_API_KEY` rate-limit upgrades; `scoutline doctor` as the check), OpenAlex anonymous search 503 pauses (symptom message, why a red doctor probe during a pause is intended now that the probe exercises search, key remedy), fan-out dropped-arm stderr notices (what the disclosure means, exit codes, survivor-only `provider.arms`), arXiv multi-word query handling (the `all:"phrase"` wrap that prevents implicit-OR flooding, and its consequence for raw boolean/field syntax), `--max-chars` budgeting on `science search`/`science get` (the `SCIENCE_LADDER` steps, never-cut fields, artifacts recovery via `history show`), and science journal records post-#141 (skeleton `identifiers`, legacy compatibility, contentHash semantics). Every claim verified against shipped behavior at HEAD before writing; `science search`/`science get` also added to the guide's general `--max-chars` surface list.
- **`doctor`'s OpenAlex probe exercises the search capability, not bare connectivity (issue #145):** the probe is still ONE minimal keyless wire call with `per-page=1`, but it now carries `search=test` — previously a bare works-list call could stay green while anonymous OpenAlex SEARCH was 503-paused under load, so the doctor row reported capability health it never tested. Red during an anonymous pause is INTENDED: the row reports the search capability, and the remedy is a free API key via `scoutline init` (`OPENALEX_API_KEY` restores a higher rate-limit tier). A 503 on the probe call already surfaces as a failed row via the ApiError pass-through normalizer — unchanged.

- **Skeleton identifier seam hardened: validator teeth, real-adapter threading, copy/blank hygiene (#141 review):** the journal validator's identifier checks now have direct pins — entries WITH valid identifiers and legacy entries WITHOUT them both validate, while the four malformed shapes (`identifiers` as string/array/null, numeric `doi`) are rejected by `asJournalEntry` (the whole-log fail-open chokepoint: a loosened check would silently blank every `history` read). The #141 threading promise is now pinned beyond a single test double: real Crossref and PubMed adapters (stubbed transport, real normalization) feed `buildSearchSkeleton`, asserting their rows carry `identifiers` into the skeleton. The builder now COPIES the identifiers object (killing the first aliased field on the seam) and drops blank-string identifier values; all-blank or `{}` collapses to no field. Recall matching remains untouched (query+url+title tokens only).

- **Empty-record phantom drop + troubleshooting truth corrections (#148 #146 review):** the OpenAlex search mapping now ALSO drops post-map rows with neither title nor url — an empty record `{}` passes the #148 record check yet still mapped to a phantom `{title:"",url:""}` work; a real work always carries `id` (→ non-empty url), so the fully-empty-row drop is the honest catch-all (the pin fixture now includes `{}`). `docs/troubleshooting.md` science entries corrected against shipped behavior: the NCBI bullet no longer claims scoutline throttles 3→10 r/s (no client-side limiter exists — the key is an `api_key=` query param and the server-side tier is quoted as NCBI's fact, hedged); `doctor` no longer claimed credit-free (the OpenAlex probe is one real anonymous search drawing on the same small anonymous budget); the OpenAlex tier note now cites the shipped `scoutline init` summary and hedges upstream pricing; internal ticket labels ("Post-T4"/"pre-T4") removed; the budget-ladder wording made plain-language with the internal `SCIENCE_LADDER` name parenthetical once; the `refs` presentation added to the rebuilt-presentation list; the trim-summaries ellipsis claim hedged for empty remainders; "research journal" renamed "history journal"; the authenticated-pool claim attributed to OpenAlex's docs rather than stated as scoutline-verified.

All notable changes to this project will be documented in this file.

## [0.21.0] - 2026-09-12


### Changed

- **Vision generation params aligned to the glm-5.3-flash documented recipe (issue #136 remainder):** `Z_AI_TEMPERATURE`'s default is now `1` and `Z_AI_TOP_P`'s default `0.95` (was `0.8`/`0.6`, which predate the GLM-5 series) — the Recommended Settings from `docs.z.ai/guides/vlm/glm-5.3-flash`, where the model was designed for that recipe. The wire client now also sends `reasoning_effort: "max"` alongside the already-present `thinking: { type: "enabled" }` (the model only supports `enabled`; the two share the same hardcoded-by-design stance) — gated to GLM-5.2+ vision models (`^glm-5\.[2-9]`), because Z.AI documents the parameter only there and `Z_AI_VISION_MODEL` keeps older models (glm-4.6v, glm-4.5v, GLM-5/5.1) selectable; those now simply omit the field instead of failing the request after retries. Env overrides (`Z_AI_TEMPERATURE`/`Z_AI_TOP_P`) and the deliberate 32k `Z_AI_MAX_TOKENS` output bound (the documented 1M context is a ceiling, not a generation recommendation) are unchanged; `docs/configuration.md` re-synced. Deliberately deferred: `thinking.clear_thinking: false` (also doc-recommended) — the server default for the absent param is unverified and enabling it would change response shape (more retained reasoning content) without observable user demand; noted as a follow-up with an env knob if reasoning-output requests appear.
- **Fixture-secret hygiene audit complete — every file in scope classified benign (issue #134):** the ~200 short (1-3 char) fixture-secret literals across the named suites were censused against the discriminating rule from the #120 flake (exposed = main()-driven redaction boundary AND a literal-pinned rendered string containing a randomized `mkdtemp` suffix). Result: zero exposed files — the main-driven suites (async-fallback, effective-provider, quota-conformance, search-fanout) render fixture-only envelopes (URLs, report text, quota numbers) with no randomized path under any literal pin; their mkdtemp roots are config/quota dirs that never render; the remaining files (adapter-conformance, controls-conformance, quota-snapshot, errors, output) never cross the redaction boundary at all. Each file now carries the one-line `#134 fixture-secret classification: BENIGN` comment recording the reasoning so the class stops being rediscovered file-by-file; the actually-exposed pattern remains confined to the separately-filed pinned-path twins. Deliberately skipped: the optional lint-style source-scanning guard — with zero exposed files it would encode a heuristic regex over test sources with no defect to fence (noted for revival if a new exposed file ever appears).
- **`main()` plumbs `deps.env` into `createDefaultQuotaStore` (issue #132):** the default quota store's `state.json` path now resolves from the SAME injected environment the rest of the invocation seam threads — `createDefaultQuotaStore({ env })` at the `??` default, with the factory gaining an `env` option that resolves through the pure config-root resolver (`resolveConfigRootPure(env, { homedir })`, mirroring the usage-ledger sink) — instead of ambient `process.env`. The omitted-env default keeps the guarded ambient resolver verbatim (the #119 fence still fails loud under test context), so existing direct constructors are unchanged. This was the production-side root of the #119 test-leak class (748 bare-run failures fenced on the test side; the ambient read at the `??` site is now closed). Blast radius (impact-first): LOW, 4 symbols — d=1 `main` (the edited call site) + `writeQuotaSnapshot` (options pass-through, unchanged when unset), d=2/3 the Brave passive-harvest chain (ambient default preserved).
- **Code Mode resolved timeout only accepts supported positive delays (PR #142 review):** the per-instance `Z_AI_TIMEOUT` resolution now clamps parseable-but-invalid values (`"-1"`, above unsigned-32-bit) to the 30s fallback — previously such values reached `AbortSignal.timeout`, whose throw degraded the failure-path probe to inconclusive (a real 401/403 surfaced as generic `API_ERROR` instead of `AUTH_ERROR`).
- **Code Mode init single-flight holds through the auth probe (PR #142 review):** a failed registration keeps the in-flight guard (`initPromise`) armed for the whole failure path — including the bounded auth probe's await — and clears it only once initialization has fully settled; a concurrent caller during the probe now joins the SAME failing init instead of spawning a duplicate registration and probe (retry-on-next-call semantics unchanged).
- **Code Mode auth failures classified via a provenance-gated failure-path probe (issue #135):** `scoutline code` initialization failures are no longer uniformly opaque `API_ERROR` 500s. The registerManual-failure ApiError is now sentinel-tagged (mirroring the #128 gate in the MCP client), and ONLY that class triggers one bounded (5 s) authenticated `initialize` probe against the MCP endpoint the registration template was going to use — 401/403, whether HTTP-level or Z.AI's 200-wrapped `{"code":401,...}` body, surfaces as `AUTH_ERROR` (statusCode 401, exit 1) with static credential guidance (check `Z_AI_API_KEY`, the configured API key, or GLM Coding Plan status). A factory/transport-thrown `ApiError` fails fast with its original status preserved and zero probe network requests; every other probe answer keeps today's sanitized envelope, and no byte of the probe body ever reaches the public message. Tests: the code-mode suite stubs fetch file-wide with an inconclusive answer so the legacy registration-failure pins stay offline, and the two open fetch mocks in `mcp-client.test.js` (the #129 class — non-api.z.ai URLs fell through to REAL fetch) now throw on unexpected URLs.

- **Z.AI MCP init probe gated on failure provenance (issue #128):** the failure-path auth probe now runs ONLY for the registerManual-failure ApiError (sentinel-tagged at construction); a factory/transport-thrown `ApiError` during initialization fails fast with its original STATUS preserved under the sanitized "MCP initialization failed" message (envelope unchanged from before) and zero probe network requests — instead of risking reclassification by an unrelated 401/403 probe answer. RegisterManual failures keep the #117 behavior (one bounded probe, AUTH_ERROR classification).
- **Z.AI MCP auth failures classified via a failure-path probe (issue #117):** when Z.AI MCP initialization fails, the client issues ONE cheap authenticated `initialize` against the same MCP endpoint (same Bearer) on the failure path only and classifies the real status — 401/403, whether HTTP-level or Z.AI's 200-wrapped `{"code":401,...}` body, now surfaces as `AUTH_ERROR` (statusCode 401, exit 1) with credential guidance (check `Z_AI_API_KEY`, the configured API key, or GLM Coding Plan status) instead of the opaque `API_ERROR` 500 "MCP initialization failed". Every other status keeps today's envelope; the probe never runs on a successful initialization, and its body is read for classification only — never copied into the public message.
- **Library-level `maxChars` seams unified (issue #105)**: the retired per-field `--max-chars` truncation is deleted from the deep-import library surface — `ReadOptions`/`CrawlOptions` (read.ts/crawl.ts), `RepoSearchOptions`/`RepoReadOptions` (repo.ts), and `ExplorerOptions` (repository-explorer.ts) no longer carry `maxChars`, and the per-field projection functions are gone. Every library entry point a deep importer can reach (`search`, `read`, `crawl`, `map`, `research`, `repoSearch`, `repoRead`, `repoBrief`, `explorerSearch`, `explorerReadFile`, `explorerTree`, `executeFetch`, `executeArchiveCdx`, `executeArchiveGet`, `executeArchiveDiff`, `handleWatch`) now rejects a smuggled `maxChars` with the same `VALIDATION_ERROR` (`maxChars is not a <fn> option — the dispatcher seam owns --max-chars`), mirroring the existing `repoBrief`/`research` guards. No CLI behavior change: the dispatcher seam remains the only `--max-chars` consumer (whole-envelope Output Budget via `applyCommandOutputBudget` + ladder; batch per-op `maxChars` still compiles to `--max-chars` argv).

- **Docs correction (issue #106): `read --max-chars` heading-survival wording.** `read --help`, the ladder docstring, `docs/troubleshooting.md`, and `skills/scoutline/SKILL.md` no longer claim "headings never cut" without qualification. True semantics: headings are never cut mid-value, but at crush budgets the drop rule removes whole trailing sections — headings included; the full untrimmed page remains recoverable via `scoutline history show <ref>`. No behavior change.
- **`--max-chars` is now a whole-envelope Output Budget** (ADR-0007): on every ladder surface — `search`, `read`, `crawl`, `research`, `repo search`, `repo read`, and `repo brief` — the flag means "fit everything this command prints in ~N characters," applied by a deterministic per-command priority ladder (URLs, titles, and citations are never cut; `--max-summary` and `--count` still compose underneath/before the budget). This replaces the previous per-field truncation on read/crawl/research/repo surfaces and the total-excerpt budget on `repo search`. Batch manifests inherit the same semantics: per-op `maxChars` on read/crawl/research/repo search/read/brief ops budgets that op's whole envelope (the batch envelope itself is never budgeted).
- **`repo brief --max-chars` now consumes the flag once on the assembled brief envelope** instead of forwarding it verbatim to every underlying search and read probe (the tree probe was never character-limited and remains so).
- **`repo tree --max-chars` now rejects with `UNSUPPORTED_OPTION`** instead of silently accepting and dropping the flag, and repo `--max-chars` parsing is strict everywhere: fractional or trailing-junk values (e.g. `500x`) fail with `VALIDATION_ERROR` instead of being silently `parseInt`-truncated. Every command without a budget ladder (`vision`, `map`, `batch`, `tools`, `tool`, `call`, `doctor`, `quota`, `code`, `cache`, `usage`, `history`, `init`, `config`, `fetch`, `archive`, and `repo tree`) rejects `--max-chars` at parse time — no surface accepts and drops it.
- **Perplexity research migrated from Sonar chat completions to the Agent API (#107):** `scoutline research --provider perplexity` now calls `POST /v1/agent` with `preset: "high"` (Perplexity's official `sonar-deep-research` successor; the chat-completions surface sunsets 2026-09-27). The normalized research envelope is unchanged — `schemaVersion: 1` with `query`/`model`/`report`/`sources` — and the request-based cache identity is untouched, so existing cache entries remain valid. Reports now embed preset-native `[web:n]` inline citations (previously `[n]`), and `sources[]` is the union of the response's `search_results` output items deduped by URL; `model` echoes the model the preset actually ran (e.g. `openai/gpt-5.6-sol`, falling back to `"high"` when the response omits it). Research `model`/`--output-length`/`--citation-format`/`--domain` still reject as `UNSUPPORTED_OPTION`. The search capability and the diagnostics probe are unaffected (they ride the separate `/search` API, verified against the current reference). `PERPLEXITY_RESEARCH_TIMEOUT` keeps its 300 s default — the same budget `sonar-deep-research` ran under; raise it via the env var for longer `high`-preset runs.
- **Agent-registration line pointers follow the file's own line ending (issue #131):** registering into a CRLF `CLAUDE.md`/`GEMINI.md` now writes the `<!-- scoutline:start -->` region with CRLF glue instead of injecting LF bytes, and unregister swallows whole CRLF pairs in both directions — no more mixed line endings or stranded `\r`. Idempotency recognizes regions written by earlier versions (LF glue inside a CRLF file), so re-registration never appends a duplicate pointer, and an unwrapped user-owned pointer on a CRLF file is now correctly detected as hands-off.
- **Agent-registration refresh: total failure emits one summary notice (issue #130):** when every attempted tool's lazy refresh fails, the per-tool stderr notices are followed by a single summary line ("agent registration refresh failed for all N registered tools — registration may be partially modified or deleted; next run retries") — total failure is no longer indistinguishable from partial, and the wording does not over-promise atomicity (refresh is not transactional: a skill directory can be removed before a later copy or rule/pointer write fails). Opted-out tools are not attempts, so a fully opted-out stamp stays quiet, and the #122 behavior (no stamp rewrite on any failure) is unchanged.
- **Default vision model updated to the documented current model (issue #136):** `Z_AI_VISION_MODEL`'s default is now `glm-5.3-flash` — Z.AI's documented current vision model (the previous `glm-5v-turbo` has zero mentions in Z.AI's docs index and survives only as undocumented server-side acceptance, a silent-break risk if the alias sunsets). The env override is unchanged; `docs/configuration.md` was re-synced. Generation params (`temperature`/`top-p`/`max-tokens`) were subsequently reviewed and aligned — see the vision generation-params entry later in this section.

### Added

- **Reference-preserving compaction:** when a budget fires, the printed payload carries a `compaction: { budget, ref?, note? }` field inside the data (all output modes), and the full untrimmed envelope is written to the artifacts store in the same shape as `--save` (redacted through the same seam), so nothing gathered is lost — `scoutline history show <ref>` recovers the complete result offline. A budget that fits writes no artifact and stamps no `compaction`.
- **`scoutline science search|get` — keyless scholarly lookups across five suppliers** (arXiv, Crossref, OpenAlex, PubMed, Europe PMC): `science search <query>` returns a merged, deduplicated identity list; `science get <identifier>` fetches a single work. `--provider` pins one supplier; the `--author`/`--year`/`--venue`/`--type` controls are consumed only on suppliers whose wire supports them and rejected with `UNSUPPORTED_OPTION` elsewhere (never accept-and-drop). Science is credential-free (dispatches before config load), rides the `--max-chars` output-budget ladder, and records journal skeletons like the other journalable commands. Science does not join batch in v1 (explicit non-goal).

### Added

- **Keyless Page Monitoring (`scoutline watch <add|list|remove|run|feed>`)**:
  - `watch add <url> [--name <name>] [--keep <1..100>]`: registers a page target (http(s) pages only in v1) in a persistent registry under `SCOUTLINE_WATCH_DIR` (default `~/.scoutline/watch`). Names are unique case-sensitively (default name is the host+path slug); ids are never reused — removal retires the id. `--keep` bounds the snapshot ring (1..100, default 5).
  - `watch list`: the registry, oldest first.
  - `watch remove <name-or-id> [--purge]`: identity-guarded removal; the per-target change log and snapshots survive as evidence unless `--purge` deletes them.
  - `watch run <name-or-id|--all> [--timeout <ms>]`: one monitoring tick with a cron-facing exit contract — 0 = no change (the first run establishes a baseline, also exit 0), 1 = change (including a permanent move), 2 = fetch error (network error, timeout, or HTTP >= 400; a failed capture never enters the snapshot ring). `--all` ticks every registered target concurrently (one shared `now`, results in registry order) and exits with the worst result (2 > 1 > 0). `--timeout` must be a positive integer at most 2147483647 (Node's `setTimeout` ceiling). A permanent (301/308) redirect whose final URL left the registered one reports `moved` and exits 1 even when content is byte-identical. Plain validation errors (unknown target, bad flag values) keep the house `VALIDATION_ERROR` exit 1 behavior — do not conflate them with the tick contract's exit 1.
  - `watch feed <name-or-id> [--format <jsonl|rss>]`: the change history as a document — `jsonl` (default) streams the change log line-by-line (byte-faithful per line, bounded memory, never a whole-log copy), `rss` renders the `change` and `moved` entries as an RSS 2.0 document with guid `{targetId}:{gen}`; both formats pass the configured-secrets redaction boundary and the RSS filter enforces the XML 1.0 `Char` production (U+FFFE/U+FFFF and lone surrogates never reach the document) (baseline/no-change/error entries stay log-only). In both modes stdout IS the document; a valueless `--format` is refused.
  - `--isolated` is rejected at parse time: watch is stateful by design (persistent snapshot ring plus a never-pruned change log).
- **Always-on research journaling + the `history` research-memory family (ADR-0008)**:
  - Every `search` / `read` / `research` call — batch-driven ops included — records a thin local **journal entry** (the **skeleton**: query, provider, timestamp, content hash, url+title identity / citations) in the shared artifacts store (`~/.scoutline/artifacts/`, mode 0600, never uploaded; query text redacted at the write seam). A warm cache repeat records a tiny **repeat marker** instead. Result bodies are never journaled — they live in the 24h cache or an explicit `--save` artifact — and nothing is ever re-fetched. Journaling changes no provider-call volume; savings come from using `history recall` instead of re-running searches. Journal entries distinguish `servedFrom: live|cache` in their provider field (issue #108).
  - `history recall "<text>"`: offline recollection over recorded skeletons (token-overlap scoring; `--limit`, `--capability`, `--as-of <date>` ≤-boundary). Local-only and fail-open; an empty journal adds one stderr orientation notice. Zero network, zero cache reads.
  - `history export [--since]`: a provenance-cited markdown dossier (one section per finding, `{url, at, contentHash}` lines); repeat markers are never sections; saved bodies surface only through an existing `--save` master via `saveRef` (never fetched).
  - `history note`: the explicit write (hand-supplied capability/query/record).
  - `history clear`: the family's first mutating subcommand — bare `clear` removes journal entries only (the fast-refilling layer); `--all` extends to `--save` entries and their masters.
  - `history list --kind <save|journal>` filter, `--repeats` (marker rows skipped by default), a kind column in the rendered table, and `history stats` per-kind plus a full-entry-vs-marker split. (`stats` `byCommand` folds journal rows under capability keys.)
  - Escape hatches ship with the first write: `--no-journal` on the three journalable commands (rejected as `UNSUPPORTED_OPTION` everywhere else — never accept-and-drop for a privacy flag) and top-level config `"journal": false` (settable via `scoutline config set journal false`, unsettable back to default-on, and toggleable in the `init` re-config menu).
  - Disclosure: one `scoutline init` wizard confirm (default enabled, writing `"journal": true` into the 0600 config). **Users who never run init journal by default too** — this change ships enabled for existing installs; run the prompt, the re-config menu, or `config set journal false` to switch it off. No runtime stderr notice: the journal is a user-serving feature, not a tracker.
- **Snapshot-vs-Live Section Diff (`scoutline archive diff <url> --since <date|duration>`)**:
  - One-shot comparison of a Wayback snapshot against the live page. `--since` (ISO date, ISO datetime, or duration like `30d`) resolves the newest CDX capture at or before the target instant — never a nearest-after substitution; no qualifying capture is a `VALIDATION_ERROR` pointing at `archive cdx` to inspect coverage.
  - Both sides compare through the raw bytes (snapshot via Wayback `id_` verbatim replay, live via a real HTTP fetch) and a deterministic section-diff engine: heading-anchored `{added, removed, changed}`; non-HTML bytes degrade to a sha256 hash-only verdict over raw bytes; a permanent redirect to a different final URL reports `moved`.

- **Agent Registration (`scoutline init` + lazy refresh + `init --unregister`)**:
  - `init` now offers, per detected agent tool home (claude, opencode, codex, gemini, qwen, copilot), a one-time confirm (default yes) to register scoutline: a thin always-loaded rules file plus the full agent skill deployed to that tool's native skills home. Choices persist to the additive `agentRules` config key; undetected tools never prompt; detected-but-unsupported homes (cursor) print an honest notice.
  - Every shared-file mutation (pointer line, marker block, JSON array entry) is idempotent, atomic, and byte-preserving outside the managed region; the first mutation of a pre-existing file mints a `<file>.scoutline-bak` backup. A single `agent-registration.json` stamp under the config root drives a lazy refresh on version or rule-text drift — no re-prompt, and a failed refresh degrades to a stderr notice that never fails the invoked command.
  - `scoutline init --unregister` fully reverses the registration (owned files removed, pointer lines/marker blocks/array entries stripped in place, stamp and `agentRules` cleared, backups deleted). The `.scoutline-bak` backups are a disaster-recovery-only escape hatch — never restored from; user edits survive byte-for-byte.
  - The shipped skill's `SKILL.md` frontmatter description is tightened to a progressive-disclosure budget (agent tools load name+description before the body); body content is unchanged.

### Fixed

- **Agent registration: pointer lines now land under existing rules lists** (#121) — the `lineInsert` convention was fully implemented but never passed by `writePointer`, so every claude/gemini pointer landed at EOF; the registry rows now carry their convention (`/^@rules\//`, `/^@\S*\/rules\//`) and the pointer splices in after the last matching rules/import line, falling back to EOF when no list exists.
- **Agent registration: a partial refresh failure no longer stamps all tools as refreshed** (#122) — when one registered tool's drift refresh fails, the stamp stays drifted so the next command run retries the failed tool instead of silently skipping it forever.
- **Agent registration: unregister no longer deletes user-owned whitespace-only files** (#123) — `stripManagedRegion` removed any file left whitespace-only after the strip (e.g. a pre-existing `" \n"`), destroying those bytes outright; deletion now requires a byte-empty survivor (a file the registration itself created) and any other survivor is written back verbatim.
- **`scoutline --help` now lists `config`** (get / set / unset, credential-free) alongside the other 21 commands — the row had been missing since the command family shipped (PR #33). A new structural pin (`tests/help-surface.test.js`) ties the MAIN_HELP Commands block to `DISPATCHED_COMMANDS` in both directions, so a dispatched command can never again ship without a help row (and vice versa).
- **Secret-bleed test flake eliminated (issue #120)**: the research `--context` suite now uses long, distinctive fixture provider keys and pins envelope path assertions redact-both-sides (expected value through the same `configuredSecrets` redaction as stdout), so a fixture secret colliding with a randomized temp-directory name can no longer flip an assertion. Tests-only; no product change.

- **Test-isolation resolver guard + config `.bak` rotation (issue #119)**: `resolveConfigRoot()` now fails loud with a `CONFIGURATION_ERROR` when it would resolve the real `~/.scoutline` default inside a test context (`node --test` sets `NODE_TEST_CONTEXT` and neither `SCOUTLINE_CONFIG_DIR` nor `SCOUTLINE_NO_TEST_GUARD` is set) — the injected-env seam and the pure sibling `resolveConfigRootPure` are unchanged, so production resolves exactly as before. `writeConfig` now keeps a single-generation `<config>.bak` (mode 0600, best-effort: first writes create none, backup failures never fail the write) so a botched write or `config set`/`unset` is one rename away from recovery — note the `.bak` intentionally doubles the at-rest copy of the credential-bearing config (kept at mode 0600; delete it if that tradeoff is unwanted). Config-command and main-config-hermetic tests that drive `main()` now pin the runner-style `SCOUTLINE_CONFIG_DIR` injection the guard demands, so direct `node --test` runs stay hermetic. New pins: `tests/config-resolver-guard.test.js`.

## [0.20.0] - 2026-09-04

### Added

- **Evidentiary Direct Retrieval (`scoutline fetch <url>`)**:
  - Direct HTTP retrieval client supporting GET/POST/PUT/PATCH/DELETE/HEAD methods, custom headers (`-H / --header`), user-agent overrides (`-A / --user-agent`), request timeouts, and file payloads (`--data @file` or JSON inline).
  - Evidentiary integrity auditing: `--md5` calculates MD5 digests over raw retrieved response bodies.
  - Safe local disk saving: `--out <file>` captures verbatim bodies without screen truncation.
  - Credential-free early dispatch: operates directly over HTTP/HTTPS without requiring AI provider credentials or local config.
- **Temporal Archival Intelligence (`scoutline archive <cdx|get>`)**:
  - `archive cdx <url>`: Direct temporal index querying against the Internet Archive CDX API with `--from`, `--to`, `--status`, and `--limit` filters.
  - `archive get <url>`: Verbatim snapshot replay in Wayback `id_` raw mode (bypassing Wayback toolbars and script injection) with automatic nearest-snapshot resolution via Wayback Availability API and polite jittered exponential backoff retry under 429/503 rate limits.
- **Format Fidelity & Hybrid PDF Processing**:
  - Zero-dependency pure-Node PDF text extraction (FlateDecode inflation, text operators `BT`/`ET`, `Tj`, `TJ`, `Td`, hex strings) with opportunistic system delegation to `pdftotext` and `qpdf` when available.
  - Structural cross-reference reconstruction and repair (`--pdf-repair`) for damaged or truncated PDF streams.
  - `--md5` / `--sha256` checksums in `fetch`: Both digests (combinable) always describe the ORIGINAL response bytes — repaired buffers, when `--pdf-repair` runs, feed text extraction only and never the digest, byte count, or `--out` artifact.
  - `--raw` flag in `fetch` and `archive get`: Emits the response/snapshot body directly on stdout without the JSON envelope (an explicit `-O` still wins). Byte-exact binary output remains `--out`'s contract — stdout is a text surface. `read` intentionally stays provider-normalized — `read --pdf`/`--pdf-repair` reject with a pointer to `fetch` (byte-faithful retrieval is impossible through the Reader provider path).
- **Active Provider Health Diagnostics & Concurrency Isolation**:
  - `doctor --health`: Active live connectivity and latency probe against configured providers with structured response status (`ok`, `auth_error`, `error`) and latency metrics in milliseconds.
  - `--isolated` global flag & `SCOUTLINE_ISOLATED=1`: Namespaces artifact stores into process-isolated temporary directories AND skips shared-state persistence (usage-ledger writes, quota-snapshot writes, background quota refresh) for high-throughput headless multi-agent concurrency.
  - Jittered exponential backoff in async file locking to prevent lock-step contention between concurrent processes.
- **Standardized Output Envelopes & Strict Controls Conformance**:
  - Standardized `{ success: true, data, timestamp }` envelope guaranteed under `-O json` and `-O pretty` across all command results.
  - Strict capability-matrix validation for `--lang` / `--language` parameter controls (`ValidationError` on invalid values).

## [0.19.7] - 2026-09-01

### Changed

- The TTY quota dashboard now renders a used-only window's observed count (`N used`) instead of printing no counts line — the JSON has carried `used` for ceiling-less windows since #99; the terminal view catches up. No limit or remaining is fabricated.

## [0.19.6] - 2026-09-01

### Changed

- **Tavily unlimited keys keep their observed usage count (#99):** `buildQuotaWindow` now retains a valid `used` alongside an explicit remaining percentage when no `limit` exists (used-only window), instead of silently dropping it — Tavily's `/usage` documents `key.limit` as null for unlimited keys, and those dashboards previously showed a bare "100% remaining" with no counts. `limit` and `remaining` stay omitted rather than fabricated; every other input shape is byte-identical (additive under QuotaDashboard schema v1).

### Documentation

- **Tavily plan window vs key-level pool (#100):** configuration.md and troubleshooting.md now explain the two windows — the key-level `requests` pool gates calls while the account-level `plan` is the billing window, per-endpoint categories clamp used-over-limit to 0%, and a "plan limit exceeded" error can coexist with fresh plan-window remaining.

## [0.19.5] - 2026-09-01

### Added

- **Skill guide now teaches all twelve providers (#98):** the agent-facing `skills/scoutline/SKILL.md` gains Quick Start example blocks for Firecrawl, Parallel AI, Perplexity, Jina AI, You.com, Linkup, and Spider.cloud (capabilities verified against the live capability matrix), a "Which provider when" guidance table with per-provider strengths and cost notes, key-registration links for 9 more providers (from the init wizard's registration metadata), and a diversified `routing.reader` example alongside the existing `routing.search` one.

## [0.19.4] - 2026-09-01

### Changed

- **Provider selection is now exhaustion-aware (#97):** a known-tier provider whose capability-mapped quota category reads 0% on a snapshot observed within the last 24 hours (`QUOTA_EXHAUSTION_DEMOTION_HORIZON_MS`) is demoted below the unknown tier in the quota-ranked pick — a depleted provider no longer outranks healthy non-authoritative providers (linkup/you/parallel/spider/…) just because it is mapped. Demotion is ranking-only (scoring still reports `authority:"known", score:0`), strictly below every natural unknown (ADR-0005), runs only when a clock is supplied (programmatic callers without `now` keep the pre-#97 ordering byte-for-byte), and the routing-prefix walk plus reactive fallback are unchanged. The previously documented "0%-known still wins" contract is reversed; configuration.md and the ranking docstrings describe the new bands.
- `quota` dashboard rows now present **healthy-first** (#96): `ok` rows, then probe errors, then no-capability rows, with registry order preserved within each class (stable sort — same-class rows never reorder). Previously rows were presented in raw registry order regardless of health. Resolution is still settled-all; exit codes and the single-provider default dashboard are unchanged. The ordering is now the documented contract (architecture.md, `quota --help`, SKILL.md).

## [0.19.3] - 2026-08-31

### Added

- `doctor` availability surfacing: every provider row now carries `availability` (`ok | exhausted | error | unconfigured`) — `exhausted` requires fresh quota-snapshot evidence of a capability-relevant category at 0% remaining (within the standard 10-minute staleness gate), regardless of the probe outcome, so a provider whose key pool is drained classifies as `exhausted` even when a generic probe error would otherwise mask it; a missing snapshot entry never fabricates exhaustion. Rows are ordered healthy-first (`ok`, then `exhausted`, then `error`, then `unconfigured`; same-class rows keep registry order, stable), a top-level `availableProviders` array lists the `ok` providers in registry order, and the new `--available` flag filters the `providers` array to those rows (`availableProviders` is unchanged by the filter; exit codes and `--no-tools` semantics are unchanged).
- `doctor` TTY presentation (#95): in a terminal (the `tty` output mode) doctor now renders the diagnostics report as a human-friendly summary instead of falling through to compact JSON — a header with the effective provider plus `capabilityMatrix`/routing/cache summaries (absent optional fields are omitted, never `undefined`), then every provider row in the report's healthy-first order, each with an availability glyph + vocabulary label (`✓ ok`, `⚠ exhausted`, `✗ error`, `· unconfigured`), probe status, verification state, and snapshot source/age labels (`quota snapshot · fresh (2m ago)`). The summary is presentation-only (`presentations.tty`); `data`/`json`/scripted output is byte-identical to before.

## [0.19.2] - 2026-08-31

### Changed

- **Linkup quota `unit` is now `"USD"`** (was `"credits"`): Linkup's `/v1/credits/balance` returns a dollar-denominated prepaid balance (per-call costs of $0.005–$2.50 are quoted in USD; "credits" is Linkup's branding), so the quota category publishes the exact remaining amount under `unit: "USD"`. Category name and numeric value are unchanged; the TTY dashboard (which never renders the unit field) is unaffected. Scripted consumers keying on `unit == "credits"` for linkup must update.
- **`doctor` quota blocks are honest about absent ground-truth (#92):** a provider entry's `quota` summary now reports `{ source: "none", authoritative: false }` (with `observedAt` omitted) when the provider does not advertise the `quota` capability, has no snapshot entry, or its entry is a bare scaffold (`observedAt: 0` — created but never observed); previously a capability-less provider or scaffold could surface as `source: "snapshot"` with a fabricated `observedAt`. Real snapshot entries (`observedAt > 0`) keep the existing shape.

## [0.19.1] - 2026-08-30

### Fixed

- **Tavily/Firecrawl crawl/map conformance (#87):** crawl and map controls for both advertisers now have consume-or-reject rows, and the coverage-guard map enumerates them (the #81 remainder). Firecrawl crawl `instructions`, `contentSize`, and `timeout` — previously accepted and dropped — now reject at validation before any transport access.
- **Registry-derived doc-completeness pin (#88):** `docs/architecture.md` and `skills/scoutline/SKILL.md` provider tables/matrices are asserted against `PROVIDER_IDS`, so a provider landing without its table cell fails the gate.

## [0.19.0] - 2026-08-30

### Added

- `--save [<path>]`, `--save-format <json|markdown>`, and `--save-force` global flags: after a successful provider-backed run (`search`, `read`, `crawl`, `map`, `research`, `repo`, `vision`), save a durable **clean report** — content plus a request id, nothing else — with stdout unchanged. The master copy always lands in the artifact store (default `~/.scoutline/artifacts/`, override `SCOUTLINE_ARTIFACTS_DIR`); `--save <path>` additionally writes an export copy, refused on an existing target unless `--save-force` (`FILE_ERROR`, and the pre-dispatch check catches it before any provider call). Reports are redacted through the same seam as stdout and never touched by `cache clear` or TTLs.
- `history list [--since N] [--limit N] [--command C]`, `history show <requestId>`, and `history stats`: credential-free, fail-open inventory over the artifact store's `index.json` metadata log (mode-aware provider routing incl. fan-out arms, redacted provider-influencing args, versions), joined to reports by request id.

### Compatibility

- stdout, the stderr JSON error contract, `config.json` schema, and cache-key identity are unchanged; no new stable error code — overwrite refusals and missing artifacts reuse `FILE_ERROR`, flag-shape errors reuse `VALIDATION_ERROR`.

## [0.18.1] - 2026-08-29

### Post-release debt closed: #79, #80, #81, #84

- **Consolidated doc sweep (#79):** `docs/architecture.md`, `docs/configuration.md`, and the packaged skill now all enumerate the full twelve-provider registry — provider tables, capability matrices (11→14 columns), control matrices, new Linkup/Spider.cloud settings sections, quota-authority rows, and every `--provider` enumeration. The you-docs enumeration pin is strengthened to derive `PROVIDER_ENUM` (the file's full-registry constant), so a provider landing without its doc strings fails the gate — the #82/#83 lesson applied to docs.
- **Spider crawl/map conformance rows (#81):** fifteen rows pin that every documented crawl/map control is either wire-consumed (`format` → `return_format`, `limit`, `depth`; map `limit`) or rejected at validation before any transport access — and the coverage-guard map, the hole that let these capabilities ship unpinned, now enumerates them. Teeth evidenced by dist mutation in both directions (dropped wire mapping, dropped rejection).
- **Error-sanitization leak pins (#84):** you, linkup, and spider search are pinned to strip credential-bearing transport errors, mirroring the Parallel/Perplexity/Jina pins. Spider's defense is layered — client transport wrap plus adapter re-wrap — and the mutation evidence records that breaking either layer alone stays green.
- **Dead quota constants removed (#80):** the post-flip `LINKUP_CREDIT_CAPABILITIES` / `SPIDER_CREDIT_CAPABILITIES` leftovers are deleted (GitNexus impact: zero upstream dependents; quota display already runs through each provider's own quota capability).
- **Subprocess usage time-bomb defused:** the CLI-surface usage test's ledger fixture was pinned to 2026-08-16 and aged out of the rolling 7-day window on 2026-08-24 — two days after passing the 0.18.0 release gate. It now writes today's UTC day key.

Full suite: **3921/3921 (glob) · 3918/3918 (offline gate) — zero failures.**

## [0.18.0] - 2026-08-22

### Three new built-in providers: You.com, Linkup, and Spider.cloud

The provider registry grows from nine to twelve. All three are key-header HTTP adapters cloned from their documented analogs (Exa+Jina, Tavily+Jina, Firecrawl), landed through the full class-guard pipeline: every documented control is wire-consumed or rejected at validation — never accept-and-drop — and the controls-conformance table pins all three.

### You.com provider (`you`)

- **New built-in `you` provider (You.com):** search, reader, research, and diagnostics behind `--provider you`, wired into the static registry, the init wizard, and the controls-conformance table. Dual-host client — `ydc-index.io` for search/contents, `api.you.com` for research — with the key sent as an `X-API-Key` header.
- **Credential resolution:** `YDC_API_KEY` (preferred) with `YOU_API_KEY` as a lower-priority alias; a missing key fails closed with `CONFIGURATION_ERROR` (exit 3). The init wizard offers You.com with a billable validation probe; the cache identity fingerprints the resolved key (SHA-256, never the raw value).
- **Search controls:** `--domain`, `--recency`, `--location`, `--content-size`, and `--topic` are consumed and mapped (`domain` → `include_domains`, `recency` → `freshness`, `location` → `country`, `content-size` → extraction mode, `topic` → keyword append); `--type` is rejected before any I/O with `UNSUPPORTED_OPTION` — no accept-and-drop.
- **Quota policy:** always-unknown — You.com advertises no `quota` capability and exposes no spend endpoint, so quota ranking never fabricates remaining/limit numbers for it.

### Added
- **Linkup provider (`--provider linkup`)** — Search, Reader, Research, Quota, and Diagnostics against the Linkup API (`LINKUP_API_KEY`): search controls map to `includeDomains`, a `fromDate` recency window, `q` keyword appends for topic/location, and a `depth` parameter for content size (`type` is rejected as unsupported); the reader fetches rendered markdown (`renderJs`); research runs the async submit/poll lifecycle with crash-safe job state and `model` mapping to Linkup's reasoning depth; quota and diagnostics report credit balance from `GET /v1/credits/balance` (credits-remaining window, no invented limits). The controls-conformance guard now covers every documented Linkup control and a responder pins the wire endpoints.

- **Spider.cloud provider (`--provider spider`)** — Search, Reader, Crawl, Map, Quota, and Diagnostics against the Spider.cloud API (`SPIDER_API_KEY`): search controls map to a domain `whitelist`, Google-style `tbs` recency filters, `country_code` for `--location`, and a topic keyword appended to the query (`--type` is rejected as unsupported; content size observes the markdown return format); the reader POSTs the locked four-field `/scrape` body and rejects every Z.AI-only reader option instead of accept-and-drop; crawl is a synchronous one-shot POST (`/crawl`) keeping only `status === 200` pages with non-empty content — no job file, no polling; map (`/links`) deduplicates discovered URLs; quota and diagnostics report credit remaining from `GET /data/credits` (credits-remaining window, no invented limits; the diagnostics probe costs no credit). The controls-conformance guard now covers every documented Spider.cloud control and a responder pins the wire endpoints.

### Fixed
- **Linkup reader controls are wired or rejected, never dropped:** `renderJs` is honored as a wire control (defaults to `true` for SPA rendering when absent), `--timeout` wires to the client abort budget via a per-request `LINKUP_TIMEOUT` override, and every reader control with no Linkup `/fetch` wire equivalent (`--format text`, `--no-images`, `--with-links`, `--no-gfm`, `--keep-img-data-url`, `--with-images-summary`) is rejected with `UNSUPPORTED_OPTION` at validation before any transport access. Conformance reader rows cover the full documented matrix.
- **Linkup recency window uses UTC arithmetic:** the month-end and leap-year clamps now reason on the same UTC timeline the window is serialized with; local-time accessors previously skewed `fromDate` by one day whenever the local and UTC calendar days differed.
- **Linkup research no longer orphans a paid task on a state-write failure:** a non-EEXIST state-file write error no longer discards the just-created (billable) task id — persistence is best-effort resumability, so the invocation polls the task it created instead of failing and double-paying on retry.
- **Linkup quota authority is pinned to always-unknown:** the credit balance is an exact-remaining signal with an unknown limit, so Linkup never fabricates `remainingPercent`, emits no `PERCENT_CORRUPT` warnings, and ranks in the unknown tier with a credits rationale.
- **Linkup capability docs synchronized across surfaces:** CLI help (read, top-level capability list), `docs/architecture.md` (registry order, provider table, capability matrix, control matrix, reader prose), and the packaged scoutline skill now all list Linkup.
- **v3 provider keys are redacted (#78):** `redactCredentialString` now covers `YDC_API_KEY`, `YOU_API_KEY`, `LINKUP_API_KEY`, and `SPIDER_API_KEY` assignments — both `[=:]` and the x-api-key whitespace-separator form, the latter guarded by the true-credential bar (8+ chars with a letter and a digit) so prose naming the variable stays intact.
- **Command-help provider enumerations repaired and pinned (#82, #83):** the read/crawl/map/quota/doctor `--provider` lists were malformed after the integration train (comma separators, a missing `you`, a joined option line) and `search --help` counted 10 providers at 12 — all five enumerations now list the full registry, and new pins derive the expected enumeration and count straight from `PROVIDER_IDS` so a provider landing without its help strings fails the gate.

Full suite: **3902/3902 (glob) · 3899/3899 (offline gate) — zero failures.**

## [0.17.7] - 2026-08-19

### Class-guard findings resolved: every control honored or honestly disclosed (#66-#71)

- **Six dropped reader controls wired (#66, #68, #69, #70), API-documented:** Tavily `retainImages` (local image-markdown strip — the API has no content-image toggle) and `timeout` (forwarded to the /extract body, client abort budget raised so the server ceiling governs); Firecrawl `timeout` (per-request client abort budget); Jina `noGfm` (the documented `X-No-Gfm` header — the stale "no GFM toggle" comment corrected); Parallel `timeout` (forwarded to `advanced_settings.fetch_policy.timeout_seconds`); Exa `retainImages` (local strip — /contents has no retention knob). Empty-after-strip surfaces a terminal 422, mirroring Parallel's guard.
- **Exa research strip-and-warn is now a pinned contract (#67):** `outputLength`/`citationFormat`/`domain` remain accepted-then-stripped with the stderr disclosure (documented OD1 fallback, owner-endorsed); the controls-conformance guard gained a `documented-strip` outcome asserting all three legs (accepted, stripped from the wire, disclosure fired). The findings registry is empty.
- **Extraction-error detail passes through (#71):** a Parallel extract failure from the response's `errors[]` surfaces its adapter-authored message verbatim — the failing URL and the provider's error_type — instead of the generic wrap. Every other ApiError path keeps the sanitized constant message byte-identically (#56 contract).

Full suite: **3767/3767 (glob) · 3764/3764 (offline gate) — zero failures.** With this release every open issue in the tracker is closed.

## [0.17.6] - 2026-08-19

### Hermetic `main()` by construction (#73, #72)

The ambient-config test-failure class (the #63-#65 fence trio's root cause) is now structurally impossible:

- **`deps.config` short-circuit (#73):** `MainDependencies.config` provides the loaded config verbatim — `main()` never reads the operator's config file when it is present. One normalized loader seam now feeds all four hermeticity gates (config load, quota-refresh, verification promoter, trigger detection).
- **Hermetic-by-default tests (#73):** `hermeticMainDeps()` defaults an empty config loader — 178 existing sites became hermetic in one edit; 54 ambient sites and 15 strays were converted individually. Every `main()` test in the repo now isolates config; `provider-live` remains intentionally ambient.
- **Injectable routing (#72):** `MainDependencies.routing` wins over the config file's routing table (`dependencies.routing ?? config.routing`), mirroring `configFanout` — the last ambient-config leak into dispatch is closed.

Full suite: **3767/3767 (glob) · 3764/3764 (offline gate) — zero failures.**

## [0.17.5] - 2026-08-19

### Fence trio resolved: hermetic config isolation (#63-#65)

All three long-standing local suite failures shared one root cause: non-hermetic `main()` tests reading the operator's real `~/.scoutline/config.json` — where `fanout: true` and stored provider keys made the fan-out path engage inside tests that modeled fan-out-off or nothing-configured scenarios. The code was correct in all three cases (quota ranking verified by direct probe; the pin-override notice matches ADR-0004; Brave genuinely serving video results across arms is the documented partial-support philosophy).

- **#63 (effective-provider ranking):** the dispatch test pins `configFanout: false`, so the ambient config can no longer divert search to fan-out mode (which bypasses quota-ranked selection by design).
- **#64 (fanout byte-identity):** run B injects an empty config loader — the "explicit pin: fan-out ignored" notice now appears only on runs that actually enable fan-out.
- **#65 (`--type video` with no credentials):** hermeticized with an empty config loader (deterministic `CONFIGURATION_ERROR`) and the stale "keyless Jina" premise corrected (Jina search has been keyed since 0.14.6); a new companion test pins the documented partial-support outcome — a type-rejecting arm drops with an `UNSUPPORTED_OPTION` disclosure while a supporting arm serves, exit 0 — and the test no longer performs ~23s of real billable network fanout on configured machines.
- Follow-ups filed for the systemic findings: #72 (`dependencies.routing` not injectable — same hermeticity class) and #73 (make `main()` config loading hermetic by default, completing what #42 started).

The full suite is now green on both gates (glob and `npm run test:offline`) on config-bearing machines.

## [0.17.4] - 2026-08-19

### Review-audit hardening (wave 3: test gates + docs)

- **Conformance gate executes (#59):** the adapter-conformance gate no longer stops at `typeof factory === 'function'` — it runs every registered provider's conformance suite end-to-end against the shared fixtures and asserts registry coverage (every provider advertising `search` must have an executed factory). Teeth proven by scratch-mutation: a dropped-summary adapter bug that passed the old gate now fails.
- **Assertion pins (#60):** the Parallel extraction-error test now pins the exact surfaced message and a decoy-errors entry (wrong-URL throws fail the status pin); the search type-control test pins exit 1 + `UNSUPPORTED_OPTION` exactly as its comment always claimed. The follow-through for literal error-detail passthrough is tracked as #71 (discovered during work).
- **Doctor settlement + docs drift (#61):** a provider's failing probe settles as its own error entry while other probes still run (the missing-descriptor guard now settles instead of escaping synchronously); doctor's reader/research narratives, read's fallback supplier list, the README search note (Sonar is research-only), and the Exa header comment match current behavior; the init wizard's keyless behavior and `JINA_DEEPSEARCH_TIMEOUT` (default 120s, milliseconds) are now documented.
- **Supply-chain pins (#62):** all documented `npx` invocations (README quick-starts and the agent skill) pin `scoutline@0.17.4`; the skill's stale `@0.14.11` pin is gone.

## [0.17.3] - 2026-08-19

### Review-audit hardening (wave 2: provider correctness + cleanup)

- **Jina quota honesty (#49):** tier inference removed — quota windows publish the exact remaining value with an explicitly unknown limit (used/limit/remainingPercent omitted rather than fabricated, per ADR-0001's no-meaning-change rule); the all-provider dashboard filters capability-aware so keyless Jina is excluded instead of yielding a ConfigurationError row; `buildQuotaWindow` accepts remaining-only windows; the stale "Jina advertises no quota capability" policy reason corrected; TTY renders percent-less windows without bars.
- **Firecrawl reclaim safety (#50):** crawl-option compatibility now checks depth symmetrically — a default-depth invocation can no longer reclaim a same-URL job created with an explicit deeper crawl.
- **Perplexity + Jina controls (#51):** research `model` is rejected as an unsupported option (was silently ignored — invoke hardcoded sonar-deep-research); 408/504 on research calls surface research-appropriate timeout guidance end-to-end (the adapter no longer re-wraps it with the plain hint); Jina search skips results without a URL instead of emitting empty-URL sources.
- **Parallel reader (#52):** `retainImages: false` is honored (image markdown stripped client-side; the API has no server toggle); omitted keeps byte-identical passthrough, `true` still rejected.
- **Jina SSE validation (#53):** wrong-shape deepsearch annotations now reject with ApiError 502 instead of being silently dropped.
- **Brave timeouts (#54):** abort/timeout errors during JSON body reads keep their TimeoutError classification (only genuine parse failures map to the malformed-response wrap).
- **Credential-state honesty (#55):** a keyless-only configuration classifies as the new explicit `keyless` state instead of mislabeling as `file-configured`.
- **Parallel transport (#56):** error bodies are drained before throwing (no socket pinning under repeated failures); the duplicated catch-block mapping is one shared helper with byte-identical semantics.
- **Probe-error factory (#57):** seven near-identical `normalizeProbeError` implementations replaced by a config-driven factory (net −20 lines); every provider divergence (Tavily's quota omission, Perplexity's client pre-wrap, Parallel's reachable fallback) preserved under 50 characterization pins.
- **Controls-conformance class-guard:** a 119-row table-driven test now pins, for every provider, that each documented search/reader/research control is either explicitly rejected at validation or observably consumed on the wire — the recurring option-drop class is now structurally un-reintroducible (its first sweep surfaced #66-#70, tracked separately).
- **Cleanups (#58):** credential keys are returned trimmed (whitespace-padded keys were sent verbatim); dead seams removed (unreachable `now` injection params, unreachable `!win` guard, the never-threaded providers-boundary `utcpFactory` field — the live lib-level seam is untouched).

## [0.17.2] - 2026-08-19

### Review-audit hardening (wave 1)

- **Redaction:** Digest parameter redaction honors quoted-string realm values (RFC 7235), so `realm="My App"` no longer terminates parsing early and leaks `nonce=`/`response=`; the 8-char whitespace guard no longer over-redacts ordinary prose while true ≥8-char credentials stay redacted (#44).
- **tool-cache:** legacy v1 cache envelopes — which may contain un-redacted provider credentials — are unlinked (best-effort) the moment the version mismatch is detected, instead of lingering on disk until manual cleanup (#45).
- **async-file-lock:** lock mtime is refreshed while critical sections run, so a live holder is no longer displaced as stale after `staleMs`; non-ENOENT `fs.stat` failures propagate as real errors instead of masquerading as contention (#46).
- **Cancellation:** `withAsyncFileLock` accepts an `AbortSignal` (pre-aborted or mid-wait callers reject promptly; running critical sections are not interrupted); the `executeProviderOperation` retry loop checks `signal.aborted` before invoking and aborts backoff sleeps mid-wait (#47).
- **Lock-timeout classification:** lock-acquire timeouts raise a typed `LockTimeoutError` whose message no longer matches provider "timed out" heuristics, so Firecrawl/Tavily normalizers stop misrouting lock contention to request-timeout guidance (`Z_AI_TIMEOUT`); `cache.ts`/`config-store.ts` detection uses the typed error with the legacy message-tail fallback preserved (#48).

## [0.17.1] - 2026-08-18

### Quota snapshot accounting

- **Pre-harvest consumption lands:** `QuotaStore.writeConsumption` no longer no-ops when no snapshot exists. It scaffolds `observedAt: 0` and records finite decrements on `decrementedSinceObserved` so usage before the first `quota`/`doctor` harvest is not dropped (`state.json` v1, additive field).
- **Refresh no longer clobbers local estimates:** `writeObserved` reconciles pending decrements against provider `used` growth. Usage the harvest already includes is not applied twice; leftover is re-applied onto the fresh categories so a lagging usage endpoint cannot reset the between-refresh estimate.

## [0.17.0] - 2026-08-18

### Local usage ledger + `scoutline usage`

- **`usage.json` ledger:** every billable invoke — `search` (fan-out arms and `--merge` sub-queries each record their own invoke), `read`, `crawl`, `map`, `research`, `repo`, and `vision` — now appends counters to `<config-root>/usage.json` (sibling of `config.json`; `SCOUTLINE_CONFIG_DIR` moves it, cache-dir variables do not). Rows are keyed by UTC calendar day → provider → capability id and hold `attempts` / `firstTries` / `exactUnits` (reserved, 0 today) / `estimateUnits` / `unknownCount`; retries each count as an attempt and cache hits record nothing. Writes are lock-serialized (`usage.json.lock`) read-modify-write cycles applied as atomic temp-file renames; retention is 90 days, pruned on the first write of a new UTC day; a read or write failure degrades to one fixed redacted warning (no event detail, no filesystem paths) and never fails the command. The ledger stores counters only — never queries, URLs, prompts, results, or credentials — and a corrupt or version-mismatched file is treated as empty (fail-open) rather than blocking the CLI.
- **`scoutline usage [--days N] [--provider <id>]`:** new credential-free early-dispatch command (same short-circuit class as `cache`) that folds the ledger into a schema-v1 envelope — `windowDays`, `generatedAt`, `unitNote`, per-provider `totals` with ascending per-capability rows and providers ascending; data mode emits the envelope, text modes render a fixed-column table of the same data. Default window is 7 UTC days; `--days` must be an integer from 1 to 100000 (`--days 0` / non-numeric / out-of-range → `VALIDATION_ERROR`), and an unknown `--provider` id exits 1 listing the accepted ids while a known-but-unrecorded id reports an empty window. A missing or corrupt ledger reports an empty window with exit 0 — never stderr noise.
- **Wiring closure (PB-T2 follow-up):** the consumption seam was previously threaded end-to-end for vision and the search fan-out arms only; the single-path `search()` call and the read / crawl / map / research / repo handlers now forward the sink too, so every dispatch path records. The production sink composes the existing quota-store sink with the new ledger sink behind one composite (`createCompositeConsumptionSink`) behind the same hermeticity gate as before — either side's failure is isolated to a warning and `state.json` / quota-store behavior is unchanged. `MAIN_HELP`, the README usage section, `docs/configuration.md` (new "Usage Ledger" section), and `skills/scoutline/SKILL.md` document the command.

### Local context refinement (`--context` / `--context-stdin`)

- **`scoutline research "<q>" --context <path> [--context-mode organize|bias|both]`** — load a local notes file (max 256 KiB; NUL-byte detection rejects binary input) to steer deep research. The default `organize` mode re-presents the provider's report following the file's headings (exact-slug section re-mapping; unmatched provider sections are appended, never dropped) purely locally: the wire request and cache identity are byte-identical to a no-context run (golden-pinned). `bias` (and `both`) append a capped `(focus: ...)` term segment to the query before the request is built — derived from the file, so it changes what leaves your machine and fragments the cache key (each mode is a separate paid job). The resume command printed on interrupt carries the context flags (shell-quoted `--context <path>`; `--context-stdin` runs must re-pipe the same content unchanged); the research envelope gains an optional `context` field (source, path, sha256, mode, derived counts — metadata only, never content).
- **`scoutline search "<q>" --context <path>`** — derive up to 8 sub-queries from a local file's headings and questions and join them with the (always-kept, always-first) user query through the merge pipeline (dedupe + occurrence ranking; pipe-only escaping round-trips literal `|` and `\`). `--merge` together with any context flag is a `VALIDATION_ERROR`. JSON data modes wrap the result array as `{ context: { counts, sha256 }, results }`; text modes stay unwrapped; without the flag, output is byte-identical to 0.16.0. Under fan-out every arm runs every sub-query, disclosed once on stderr as `context: N sub-queries × M arms = K billable searches`.
- **`--context-stdin` for both commands** — the same parsing from standard input through the invocation adapter's `readStdin` seam. The source is drained exactly once per invocation, in the handler and before fallback dispatch, so a provider retry can never silently drop the context; oversize input fails with `VALIDATION_ERROR` rather than truncating; a value-carrying `--context-stdin "<q>"` fails validation before the help gate instead of swallowing the query; `--context` and `--context-stdin` are mutually exclusive (`VALIDATION_ERROR`).
- **Privacy boundary (test-enforced)** — parsed file content crosses the wire in exactly two shapes: the research `bias`/`both` focus segment and the search-derived sub-query strings. `organize` sends nothing derived; envelopes, wrappers, and stderr notices carry counts, the source path, and a SHA-256 only — never a heading, question, term, or file byte.
- **Review-hardened parsing** — CRLF-authored notes keep their questions; `--context-stdin` is bounded at the 256 KiB cap before decoding; a heading and a question reducing to the same string emit one sub-query; organize-mode headings with an all-non-Latin (empty) slug never cross-match unrelated provider sections.

### `batch` manifest runner + `vision batch` (provider distribution by default)

**One manifest, many operations, one summary envelope.** `scoutline batch`
executes a strict schema-v1 JSON manifest of capability operations through a
bounded worker pool, and `scoutline vision batch` runs a directory of media
through the same runner. Stdout carries exactly one write — the stable v1
summary envelope; `results[]` keeps manifest order regardless of completion
order, and every operation runs in data mode with per-op notices and errors
captured in its own result (never re-emitted live).

- **Distribution is the default:** unpinned operations are assigned
  round-robin across configured, capable providers per capability group, in
  registry order. `routing.<capability>` preferences are ignored inside
  batch (all eligible providers participate) and search fan-out is
  suppressed — each operation runs on exactly its assigned provider, with
  the runtime fallback chain still rescuing a failing one. Pin per op
  (manifest `provider` field) or globally (`--provider`) to opt out.
- **Allowlist (capability operations only):** `search`, `read`, `research`,
  `repo`, `vision`, `crawl`, `map` — anything else rejects with one stable
  message. Manifests come from a file or `-` on stdin (the operations
  themselves can never read stdin). Input fields are scoped to the
  subcommands whose handlers consume them (repo `language` → `search`;
  repo `maxChars` → `search`/`read`/`brief`), so a manifest can never
  request an option that would be silently ignored.
- **Flags:** `--concurrency <n>` (integer 1-8, default 4; `vision batch`
  default 1), `--fail-fast` (stop scheduling after the first failure;
  unscheduled ops are recorded as skipped), and `--dry-run` — the full
  assignment preview with pre-dispatch gates (configured +
  capability-advertised), no transport, no cache reads/writes, no output
  files (the post-command quota refresh is skipped as well), and
  per-handler flag semantics explicitly not validated.
  Boolean-only flags take no value (`--dry-run false` rejects instead of
  silently running providers); an unknown global `--provider` id rejects
  the whole batch before the pool.
- **Per-op `output`:** optional output paths write the captured stdout via
  temp-file + rename; a write failure is recorded per op (`outputWriteError`)
  without failing the operation. Duplicate output targets reject at
  manifest parse (naming the earlier owner; path-equivalent spellings
  like `out/./a.json` vs `out/a.json` count as duplicates), and a
  successful op that emitted no stdout writes no zero-byte file (recorded via
  `outputWriteError` instead).
- **`vision batch`:** a single-directory glob (`.jpg/.jpeg/.png/.webp/
  .mp4/.mov/.m4v/.avi/.webm/.wmv`; the extension infers `video` vs
  `analyze`) or a one-vision-op manifest, `{filename}`/`{filepath}` prompt
  substitution (inserted literally — `$&` in a filename is never a
  replacement token), sanitized per-input result files under `--out`
  (required for more than one input; the directory is created if missing)
  plus `<out>/summary.json` (written via temp-file + rename; an operation
  named `summary` rejects when `--out` is used so nothing collides with
  it). `--dry-run` validates existence and extension for BOTH `diff`
  sources (`expected` + `actual`), and a valueless `--prompt` rejects
  rather than silently using the default. A manifest `promptTemplate`
  carrying `{filename}`/`{filepath}` rejects for `diff` operations (diff
  has two sources and no single one to substitute against; token-free
  templates pass through), `fields` array members must be non-empty
  (`[""]` would render a flag the handler parses as boolean `true`), and
  the post-command quota refresh is skipped for dry-run batches too.

### Documentation
- README usage plus a Batch Manifest Runner section, `skills/scoutline/SKILL.md`
  (commands table + batch section), `scoutline batch --help` / `scoutline
  vision --help` (routing-ignored and fan-out-suppressed semantics), and
  `docs/roadmap.md` (batch candidate retired; shipped work lives in this
  changelog).

## [0.16.0] - 2026-08-16

**Three parallel feature streams, landed as PRs #34/#35/#36:** local cache
maintenance, deterministic repository orientation, and multi-provider search
fan-out (reversing ADR-0002 decision 6 for search per the now-accepted
ADR-0004). Notable review-driven fix: `resolveEnvFromConfig`'s env-wins guard
previously suppressed file-configured credentials for keyless-posture
capabilities (Jina), excluding them from selection and fan-out arms.

### `cache prune` + enriched `cache stats`

- **`scoutline cache prune`:** new `cache` subcommand deleting expired entries from both the response cache and the tool cache by each entry's stored timestamp (`ts` for response entries, `timestamp` for tool entries; never mtime — reads touch mtime for LRU, so it is unreliable for age). Without flags, prune uses the effective TTL as the age threshold; `--older-than <D>` (`24h`, `90m`, `30s`, or a bare integer of seconds) **replaces** the TTL when present. `--provider <id>` and `--capability <id>` selectors AND together and narrow the response-cache scan by parsing v2 filenames only (legacy non-v2 files stay age-selectable but are never selector-selected; unknown selector values are not pre-validated — they filename-match nothing in the response cache, while the selector-free tool scan still prunes expired tool entries). `--provider` works before or after the command token. A valueless `--older-than`, `--provider` (trailing or immediately followed by another option token), or `--capability` fails with `VALIDATION_ERROR` (exit 1), as does an invalid `--older-than`; a validation failure performs no deletion. Response pruning serializes on the response dir's `cache-write` lock (the same identity writes hold), so a prune can never race a concurrent eviction sweep or atomic rename; a lock timeout surfaces as a sanitized `FILE_ERROR` envelope instead of being swallowed, and `.lock`/`.tmp` staging files are never touched. The lock-free tool scan revalidates each file's identity (inode/size — never mtime, which LRU reads touch) before unlinking, so a concurrent tool-cache write that replaces an expired file mid-scan usually survives; this revalidation is best-effort, since the tool cache has no lock convention and a rename landing in the residual stat→unlink window can still be deleted. An explicit `--older-than` run does not short-circuit under a disabled cache (`SCOUTLINE_CACHE=0`) — deletion is not a cache read/write.
- **Enriched `cache stats` (additive):** `responseCache` and `toolCache` gain `live`/`expired` counts from the same `ts`-vs-threshold comparison prune uses, and `responseCache` adds `byProvider`/`byCapability` breakdowns where every bucket repeats `{entries, totalBytes, live, expired}`; non-v2 legacy filenames group under a `legacy` bucket. Existing fields and Doctor's one-line cache summary are unchanged.

### Repository briefing (`repo brief`)

- **New `scoutline repo brief <owner/repo>` subcommand:** composes the existing repository operations — one tree, two searches (`README` and the manifest names), and up to four file reads — into a single schema-version-1 `RepositoryBrief` envelope (`schemaVersion`, `repository`, `focus`, always-present `coverage` and `detected`, plus focus-gated `tree`/`docs`/`entryPoints`/`files` sections). Deterministic by construction: file selection is tree-derived (the shallowest README first, then one manifest per kind in the canonical `package.json`, `pyproject.toml`, `Cargo.toml`, `go.mod` order; hard cap of 4 reads total — the cap counts the README, so when a README is present only the first three manifest kinds are read), probe queries are constants, and the envelope carries no timestamp or randomness — identical provider responses with a warm cache produce byte-identical output.
- **`--focus` and flag forwarding:** `--focus` accepts only the sealed set `structure, readme, manifest, files` (default all four, order preserved; repeatable — repeated flags combine in first-seen order). Focus gates the optional probes and their envelope sections together: an excluded README/manifest search or read stage does not run and is recorded `skipped`/`focus-excluded` in `coverage.probes`; the tree probe is the exception and always runs, because read-path selection and `detected` both derive from it. `--path`/`--depth` scope the tree probe only; `--no-cache` forwards to every probe; `--max-chars` is forwarded verbatim as a per-call budget to each search and read (the tree is never character-limited). `--depth`/`--max-chars` are strict positive integers validated at parse time, before Provider resolution — fractional or trailing-junk values (e.g. `1.5`, `500x`) fail with `VALIDATION_ERROR` instead of being silently `parseInt`-truncated.
- **Probe degradation is data, not stderr noise:** every probe runs in a settled wrapper — a throw becomes a `failed` record in `coverage.probes` (stable code + redacted message) and the brief continues (a failed tree marks its dependent reads `skipped`/`dependency-failed` and nulls the `detected` fields). Exit stays 0 while any probe succeeded — the tree probe always runs regardless of `--focus`, so its success counts too; exit 1 only when every probe failed. With no configured supplier for `repository-exploration`, the brief fails closed with the inherited typed error before any probe runs. The brief itself is never cached as a unit — its probes reuse the existing per-operation repository cache entries.

### Multi-provider search fan-out (ADR-0004 accepted)

- **One query, many providers, one merged answer.** `scoutline search` can now fan out across several providers in parallel (search only; reader/crawl/map/research/vision stay single-provider). Activation tiers, highest precedence first: `--provider tavily,exa` (comma list) or `--provider all` (every configured search provider, registry order); an explicit single `--provider id` or `SCOUTLINE_PROVIDER` pin (fan-out ignored — stderr says so when the switch is on); `config set fanout true` (arms = `routing.search` when set, else all configured search providers; default **off**); otherwise today's single-provider selection. The single-pin path is byte-identical to the previous behavior (golden-tested).
- **Deterministic cross-provider merge.** Arms run in parallel, one client each, pinned (no per-arm fallback); results are deduped by canonical URL identity (scheme/host lowercased, default `:80`/`:443` ports, fragments, trailing slashes, `utm_*`/`fbclid` removed — dedupe identity only; emitted URLs stay the first arm's originals), ranked by cross-arm occurrence count with arm-order tiebreak, sliced to `--count` post-merge, and carry an additive `mergedFrom` provenance list. `--merge` composes: the grid is arms × sub-queries.
- **Degradation and cost policy (ADR-0004 §7-8).** An arm that rejects a search control drops with a stderr notice naming the control; ≥1 successful arm → merged output, exit 0 (`fanned out to N providers (a, b) → M unique of K results` summary on stderr); all arms failed → the last arm's typed error through the standard boundary. N arms = N billable calls — the cost sentence ships verbatim in `config set fanout true` and `scoutline search --help`. Cache keys stay provider-partitioned (fan-out adds no new key); `--no-cache` forwards to every arm.
- **Review fixes (PR #36).** A typo'd non-empty `--provider` value now fails with `VALIDATION_ERROR` even when `fanout=true` (it used to silently convert into a fan-out activation). `--merge` genuinely composes with fan-out: every arm runs every sub-query and occurrence ranking spans the arms × sub-queries grid (previously each arm received the whole `a|b` string as one query). Fan-out arms record consumption events through the configured sink, so local quota accounting no longer goes stale. The canonical dedupe identity is stricter: percent-encoded tracking names (`?%66bclid=x`) collapse with decoded ones, while raw paths (dot segments) and userinfo are preserved verbatim — D4 authorizes no other normalization; the raw re-slice also follows the WHATWG parser's authority boundary, so parser-equivalent spellings with extra/mixed slash separators (`https:///h/p`, `https:/\h/p`, `https:h/p`) collapse to one identity without duplicating host text or inventing userinfo. `config set fanout true` names only the ELIGIBLE routed providers when `routing.search` narrows the arms (configured ∩ search-capable — the same arm set the resolver computes; zero eligible arms → a zero-arms notice, never a false billable claim), and `config --help` documents `config unset fanout`.
- ADR-0004 flipped to accepted with a ships-in note; README, `docs/architecture.md` (search section), `skills/scoutline/`, and the roadmap updated.

## [0.15.0] - 2026-08-16

### Per-capability provider routing + `config` command family

- **Routing table (`config.json` `routing` key):** an optional per-capability ordered provider preference list. When no explicit `--provider` / `SCOUTLINE_PROVIDER` pin exists, the first configured-and-capable provider in the routed list is selected for that capability — routing is an instruction, not a hint: it wins over quota ranking. Routing never reduces availability (no eligible routed provider → the existing quota-ranked path unchanged), and explicit pins always bypass it. Load-time validation is lenient: unknown provider ids (`UNKNOWN_PROVIDER`) and unknown capability keys (new `UNKNOWN_CAPABILITY`) warn and drop, never failing config load. Known trade-off: an older binary that rewrites the config drops the key (accepted over a `version` bump, which would hard-fail older binaries).
- **`scoutline config get/set/unset`:** a scriptable, non-TTY settings surface over a typed key registry (`fallbackEnabled`, `routing` / `routing.<capability>`, read-only `providers.<id>`). `get` output is always redacted (credential values masked by value match and by field name); `set` is strict — a typo'd provider or capability fails with the accepted list instead of storing something different — and credential-bearing paths refuse outright with a pointer to `init` / env vars (API keys never ride command arguments). Writes are atomic read-modify-write with a round-trip re-parse guarantee.
- **Config family hardening:** `config` commands run before the credential-bearing config load, so a corrupt `config.json` never blocks inspecting or changing settings. Typos fail fast everywhere they can be typed: unknown capabilities and unknown provider ids are rejected with the accepted list, provider field paths (`providers.<id>.<field>`) are refused by `get` rather than dumping the whole provider object, and trailing unexpected arguments are rejected instead of silently ignored. Concurrent `config set`/`config unset` invocations serialize through an advisory lock (same pattern as cache writes), so overlapping changes can no longer silently overwrite each other. `set`/`unset` surface write-time config warnings. The `init` routing editor accepts mixed-case capability keys. Skill docs pin `npx scoutline@<version>` examples; README/roadmap provider-quota, search-controls, and shipped-feature references re-synced.
- **`scoutline init`** re-config menu gains an "Edit routing table" action (interactive wizard for humans; `config` for scripts/agents — both funnel through the same validation). **`scoutline doctor`** embeds the effective routing table additively (`routing` field; schemaVersion stays 2) and its help documents the full selection precedence.

### Documentation: provider-neutral canonization + v2 plan seeds

- **Doc-drift fix (provider-agnostic behavior canonized):** `docs/architecture.md` no longer speaks the two-provider dialect — the Search section now documents the full per-provider control matrix (incl. Parallel's `advanced_settings` controls and Jina's `X-Site`/`gl`, shipped in 0.14.6 but undocumented); Reader/Crawl/Map/Research sections list the real supplier sets (reader: six providers; research: five); the diagnostics-inventory paragraphs derive from the current nine-provider matrix. `skills/scoutline/references/advanced.md`, `skills/scoutline/SKILL.md` (quota now includes Jina; command one-liners fixed; `repository-exploration` typo), `docs/configuration.md` (stale "storage substrate only" paragraph removed; quota-aware selection marked shipped; always-unknown tier table completed with jina/parallel/perplexity), and `README.md` (Search Controls completed for Parallel/Jina/Firecrawl/Perplexity) are aligned to the same facts.
- **PB-T2 honesty note:** `architecture.md` now documents that the consumption seam is wired end-to-end for vision only — the other shared handlers do not yet thread the sink (matching the wiring notes in `src/index.ts`); completing the wiring and adding a retained ledger are open follow-ups.

### Vision default model upgraded to GLM-5V-Turbo

- **Default vision model changed from `glm-4.6v` to `glm-5v-turbo`** (the correct API identifier for Z.AI's GLM-5V-Turbo vision model — there is no `glm-5.0v`). Verified live against the Coding Plan endpoint (`api.z.ai/api/coding/paas/v4`): a vision analysis request with `glm-5v-turbo` succeeds. Override remains available via `Z_AI_VISION_MODEL`. README, `docs/configuration.md`, and `skills/scoutline/` updated to match.

## [0.14.11] - 2026-08-09

### Post-arc tech-debt cleanup (cache lock + Z.AI boundary cast)

- **Inter-process cache lock (finding 5.5):** concurrent `scoutline` invocations writing the same response-cache key now serialize through an advisory lock. `writeCache` + `evictIfNeeded` are wrapped in the existing `lib/async-file-lock.ts` (reused — no new dependency) under a single fixed identity (`cache-write`); reads stay lock-free. The best-effort, never-throws contract is preserved (lock-acquire failures are swallowed alongside write failures). Eviction now skips `*.lock` files so it cannot delete an active lockfile. Previously, concurrent writes were last-write-wins via the atomic temp+rename — tolerable but undefined; the behavior is now defined.
- **Z.AI SDK-boundary double cast removed (finding 4.10):** the `as unknown as McpClientOptions` cast at `defaultZaiClientFactory` is eliminated. The root cause was a mismatch between two internal same-named `ZaiMcpClientOptions` types (lib vs providers); the lib now declares a local structural `McpUtcpClient` port (`getTools(): Promise<Tool[]>`), and the adapter forwards only the fields it uses (omitting `utcpFactory`, which it never injects). Net casts vs main: −1; no replacement cast introduced. Type-only change — runtime behavior unchanged.
- **Tests:** 4 new concurrent-cache tests (parallel writers, external-lock blocking observation, size-cap eviction preserving the lockfile via an aged sentinel). Suite: 2751 → 2755.

## [0.14.10] - 2026-08-09

### Cleanup: jina header harvesting + shared create-lock (Angle 8 follow-ups)

- **Jina quota reporting (8J.5 telemetry):** the transport now harvests `X-RateLimit-Remaining-Requests` and `X-RateLimit-Remaining-Tokens` response headers (verified against Jina's OpenAPI schema — not the `x-ratelimit-limit`/`x-usage-tokens` the original finding claimed). A new `jina/quota.ts` capability infers the account tier from the remaining values, so `scoutline quota --provider jina` reports real remaining quota.
- **Shared async-file-lock (consolidation):** extracted `lib/async-file-lock.ts` from the near-identical `withCrawlLock` (firecrawl) and `withResearchLock` (parallel). Firecrawl + parallel migrated to delegate (no behavior change). Tavily research now uses the shared lock, closing the concurrent-double-create gap. All cleanup paths (404 + terminal) use identity-guarded state removal (remove only when `requestId` matches), preventing a lagging poll from deleting a replacement task's state. Lock timing constants centralized.

## [0.14.9] - 2026-08-09

### Jina research: deepsearch streaming (Angle 8, 8J.6)

- DeepSearch now sends `stream: true` and parses the SSE response (was hardcoded `stream: false`, risking gateway HTTP 524 on long research runs per Jina's explicit warning). The SSE parser accumulates content + citations from the stream, fails closed on premature EOF / malformed JSON, whitelists delta types, de-duplicates annotations/visitedURLs, and produces the same normalized result as the non-stream path — so the adapter is unchanged.
- HTTP 524 (Cloudflare origin timeout) is now classified as `TimeoutError` (was generic `ApiError`), with DeepSearch-specific help text.
- The streaming SSE contract was verified against Jina's docs and a live API call (a 6992-line fixture was captured and the parser validated against it).

## [0.14.8] - 2026-08-09

### Exa research: drop vestigial beta header (EXA-8-01 reclassified)

- **EXA-8-01's premise was inverted.** The finding assumed `/agent/runs` was a deprecated beta to migrate away from and `/research/v1` was the stable target. **Live API verification proved the opposite**: `/research/v1` returns **410 Gone (`RESEARCH_RETIRED`)** and `/agent/runs` is the **current, working** endpoint (confirmed in the OpenAPI spec). The prescribed migration was therefore **not performed** — it would have broken production research.
- The actual defect was a vestigial pinned `Exa-Beta` request header (accepted but unnecessary); removed from create + poll. The now-dead `extraHeaders` transport parameter is also removed.
- Added live-captured `/agent/runs` fixtures (create + completed-poll) and a fixture wire-shape test, grounding the existing research lifecycle against the real response shape.

## [0.14.7] - 2026-08-09

### Parallel research: real Task/Deep Research API (Angle 8, 8P.1 HIGH)

- `scoutline research --provider parallel` now invokes Parallel's real asynchronous Task/Deep Research API (`POST /v1/tasks/runs` → long-poll result) instead of relabeling a search call as research. The create→poll→retrieve lifecycle maps `output.content` → report and `output.basis[].citations[]` → sources, with `run_id` state-file resume (mirrors Tavily's research lifecycle). Processor map: mini→pro-fast, pro→ultra, auto→pro; input limit raised to the documented 15,000 chars.
- A `withResearchLock` (mirroring firecrawl's `withCrawlLock`) prevents concurrent identical research invokes from double-creating/double-billing — the second caller finds the persisted `run_id` and polls it.
- Removes the false-equivalence tests that previously encoded the search-alias as "research".
- Known follow-up: Tavily research has the same concurrent-double-create gap (no lock) — same `withCrawlLock` precedent would apply.

## [0.14.6] - 2026-08-09

### Rejected-but-supported controls + capability gating (Angle 8)

- **Jina capability-aware keyless gating (8J.1, HIGH):** `isConfigured` now takes an optional `capabilityId`. Reader (`r.jina.ai`) remains keyless; Search/Research/Diagnostics (and the Search-based diagnostics probe) require `JINA_API_KEY`, so fallback no longer selects Jina for an operation guaranteed to fail with 401. Backward-compatible — callers that omit `capabilityId` behave as before. The diagnostics probe now fails-closed with `ConfigurationError` when no key is present.
- **Control acceptance (rejected-but-supported pattern):** Parallel now accepts `domain`/`recency`/`location`/`contentSize` via `advanced_settings` and enforces the documented 200-char per-query limit (bounded code-point count); Jina accepts search `domain` (`X-Site`)/`location` (`gl`) and research `domain` (DeepSearch `only_hostnames`); Exa accepts `location` via `userLocation`. A shared domain-validation helper deduplicates the logic.
- Each newly-accepted control carries a wire-parameter regression test; the capability gating carries no-key tests per advertised capability.

## [0.14.5] - 2026-08-09

### Reader-completeness (Angle 8, Track 4)

- Parallel reader now requests `advanced_settings.full_content`, so the full page (not bounded excerpts) is fetched and mapped to content.
- Jina reader now forwards all normalized options (format, image retention, GFM/alt-tag, link/image summaries, timeout) to Jina's documented headers; decodes `data.text` for text-mode responses (previously normalized as empty); echoes the requested `contentFormat`. The timeout now correctly converts the CLI's seconds to Jina's `X-Timeout` (a units bug that would have sent `X-Timeout: 0` was caught in review and fixed). Stale "API bug" comment removed.
- Tavily reader now forwards `format` to the extract API wire body (previously set only the output label); `format` is typed as `"markdown" | "text"`.
- Tavily map client timeout now mirrors the crawl pattern (`max(default, 150s+5s)`), so map operations no longer abort before the 150s server ceiling.
- Each fix carries a wire-level regression test (jina markdown + text-mode fixtures; tavily request-body assertion; parallel `full_content` assertion).

## [0.14.4] - 2026-08-09

### Error-classification hardening (Angle 8, Track 1)

- Parallel: HTTP 402 → terminal `QuotaError`, 422 → `ValidationError` (were generic `ApiError`); direct-API auth switched to the documented `x-api-key` header (was `Authorization: Bearer`).
- Jina: 429 → terminal `QuotaError` (was retryable); 403 body-parsed to distinguish insufficient-balance (`QuotaError`) from credential failure (`AuthError`); the balance-keyword match narrowed so "insufficient permissions" no longer misclassifies as a quota error.
- Brave: 429 → terminal `QuotaError` (was retryable `ApiError(429)`), so the shared retry classifier no longer hammers an exhausted quota.
- Tavily: endpoint-aware 403 — crawl/map "URL is not supported" → `ApiError(403)` (was misleadingly `AuthError`); the endpoint label is now a string-literal union so a typo can't reroute a URL rejection into an auth failure.
- Each fix carries a status-probe regression test asserting the typed error class.

## [0.14.3] - 2026-08-09

### Firecrawl domain-correctness fixes (Angle 8)

- `--depth` now controls crawl depth end-to-end: serialized as the v2 `maxDiscoveryDepth` field (the v1 `maxDepth` was silently ignored by Firecrawl's server), with the correct 0-based mapping (`--depth N` → `maxDiscoveryDepth N-1`; `--depth 1` crawls only the root, matching the CLI contract). Previously every `--depth` invocation was a no-op in production.
- HTTP 402 (insufficient credits) is now mapped to terminal `QuotaError` instead of generic `ApiError`, surfacing the actionable billing signal instead of a retryable-looking failure.
- A server-`cancelled` crawl is now handled as a documented terminal status (`ApiError` 499) instead of a 500 "malformed response".
- Business-error `{success:false}` envelopes now propagate the server code with HTTP 400 (not a hardcoded 422).
- Active-crawls reclaim-on-miss now reads the v2 `createdAt` field (not v1 `created_at`), so the staleness guard actually fires — fixing a silent credit double-charge on Ctrl-C-and-re-run.
- HTTP 503 is now mapped to retryable `NetworkError`.
- The `--depth` cap (1-5) rationale is now documented in the crawl command help.

## [0.14.2] - 2026-08-08

### Test-quality improvements

- Redaction false-positive tests now cover prose-length strings matching the `fc-[a-zA-Z0-9]{20,}` regex, documenting the known trade-off (extremely unlikely in practice) and confirming tokens with spaces are not redacted.
- MCP client retry-count test now verifies actual retry behavior: a fake UTCP client with `ZAI_MCP_RETRY_COUNT=0` produces 1 attempt, `=2` produces 3 attempts — replacing the indirect "env is stored" assertion with a behavioral test.

## [0.14.1] - 2026-08-08

### Post-release audit fixes

- AbortSignal cancellation is now classified as terminal (not retryable) in the shared execution path. Previously, a user-initiated cancel could trigger a retry. The signal is now checked both after `invoke()` rejects and after the backoff sleep, so cancellation during backoff also terminates promptly.
- Diagnostics capability mapping now throws on descriptor/index mismatch instead of silently omitting a provider id, making registry inconsistencies immediately visible.

## 0.14.0 — 2026-08-08

**Actionable errors (minor):**

- The JSON error envelope now includes a `help` field for `UNSUPPORTED_CAPABILITY` and other typed errors, suggesting the next action (e.g., "Use --provider <id> to select a Provider that supports this Capability, or remove --no-fallback to enable cross-Provider rerouting.").
- All typed error classes are now contract-tested through `formatErrorOutput` (parameterized). A regression that drops a field for a specific error type will fail CI.
- The JSON error envelope shape is now documented in the README under "JSON Error Envelope," including the stable error codes (`AUTH_ERROR`, `API_ERROR`, `CONFIGURATION_ERROR`, `QUOTA_ERROR`, `UNSUPPORTED_CAPABILITY`, `UNSUPPORTED_OPTION`, `VALIDATION_ERROR`, `TIMEOUT_ERROR`, `NETWORK_ERROR`, `FILE_ERROR`, `UNKNOWN_ERROR`) and the stream contract (error envelopes go to stderr; data-only stdout is preserved).
- Hot-fix: addresses 4 review findings from the original PR — error-envelope stream corrected to stderr in docs, `UNKNOWN_ERROR` added to the documented codes, `QuotaError` added to the parameterized envelope-contract test, comment direction corrected.

**Backwards compatibility:** the `help` field is additive. Scripts that read the JSON envelope and ignore unknown fields are unaffected. The `code` field remains stable.

## [0.13.14] - 2026-08-08

### Security policy

- `SECURITY.md` now documents the supported version policy, the scope of "vulnerability," and a one-paragraph summary of the redaction guarantees.
- A new ADR records the plaintext-at-rest credential storage as an accepted CLI tradeoff (consistent with AWS CLI, gcloud, kubectl) until OS-keyring integration is adopted.

## [0.13.13] - 2026-08-08

### Redaction and environment

- Firecrawl API keys (`fc-…`) now have a length-constrained regex backstop; previously, only literal-value replacement covered bare Firecrawl keys.
- The redaction regex recognizes non-Bearer auth schemes (`Basic`, `Digest`, custom headers).
- `ZaiMcpClient`'s retry/timeout constants are now resolved from the invocation-local environment, not frozen at module import time.

## [0.13.12] - 2026-08-08

### Type-system cleanups

- `package.json` is now loaded via native import attributes where possible, instead of `createRequire`.
- Global fetch narrowing is centralized in a typed wrapper.
- Cache decoding now accepts a decoder function or returns `unknown`.
- Tool JSON is now `structuredClone`-cloned (preserves future non-JSON fields).

## [0.13.11] - 2026-08-07

### Type-system hardening

- `ScoutlineError.code` is now typed as a tagged union of valid codes; runtime values outside the union are rejected at construction.
- `parseToolArgs` now rejects non-object JSON values (primitives, `null`, arrays) before they reach `callTool`.
- `callToolRaw`'s return type is now correctly modelled as `T | string`; callers receive the union they actually get.
- The provider-fallback executor's capability dispatch is exhaustively typed against `ProviderCapability`; adding a new Capability without updating the executor is now a compile-time error.
- The `init` wizard's Back choice is correctly typed as `ProviderId | undefined`.

## [0.13.10] - 2026-08-07

### Type-system hardening

- `tsconfig.json` now enables `noFallthroughCasesInSwitch` and
  `noUncheckedIndexedAccess`. No public-API change. Some
  previously implicit `T | undefined` returns are now explicit;
  callers that relied on the implicit type are caught at
  compile time.

## [0.13.9] - 2026-08-07

### UX polish

- Stderr newline ownership moved to the invocation adapter (single authority); some messages no longer produce unexpected blank lines.
- `runQuietly` now suppresses dependency `console.error` noise that previously interleaved with structured stderr output.

## [0.13.8] - 2026-08-07

### Cleanup

- Legacy `formatErrorOutput` (1-arg) removed from `lib/errors.ts`; the 2-arg version in `lib/output.ts` is the sole path.
- Superseded `src/lib/silence.ts` removed.
- Unused `resolveTtyMode` removed from `src/lib/tty.ts`.

## [0.13.7] - 2026-08-07

### Test improvements

- `SCOUTLINE_NO_FALLBACK=1` env-var path is now contract-tested through `main()`, mirroring the `--no-fallback` CLI flag.
- Perplexity and Jina diagnostic probes are now offline-tested with a fake transport.
- Firecrawl crawl test now uses an injected `sleep` instead of a real 50 ms `setTimeout`.
- Z.AI reader hang watchdog reduced from 5 s to 1 s.
- `tests/helpers/fake-adapter.js` documents the fresh-state contract.

## [0.13.6] - 2026-08-07

### Programmatic cancellation

- `executeSearch`, `executeRepositoryOperation`, and `executeReaderOperation` now accept an optional `AbortSignal` and forward it to the underlying Provider `invoke()`. CLI behaviour is unchanged (SIGINT still kills the process); the change is additive for programmatic consumers (MCP server, library use).

## [0.13.5] - 2026-08-07

### Hardening

- Cache and tool-cache files now use explicit `0600` mode (directories `0700`); the previous default `0644` relied on the parent directory mode for protection, which did not hold if `SCOUTLINE_CACHE_DIR` redirected the cache outside `~/.scoutline/`.
- `writeCache` and `writeToolCache` now use atomic write (temp-file + rename) so a crash mid-write cannot leave a partially-written cache file. The read path was already self-healing.
- `ZaiMcpClient.close()` and `ZaiCodeModeClient.close()` no longer leak a referenced `setTimeout` timer for up to 2 seconds after each command, eliminating a small post-command event-loop hang.

## [0.13.4] - 2026-08-07

### Documentation

- `CONTEXT.md`, `README.md`, `skills/scoutline/SKILL.md`, and the
  `--help` output now correctly document that `--topic` is accepted
  by every Provider (Perplexity and Jina support added in 0.13.3).
- README, SKILL.md, and `docs/architecture.md` updated to reflect
  all 9 Providers (Parallel AI, Perplexity, and Jina AI were added
  in 0.13.0 but the docs were incomplete).
- `docs/configuration.md`, `docs/troubleshooting.md`, and
  `skills/scoutline/references/advanced.md` synced to the
  9-Provider registry.
- Stale MiniMax SDK section in `docs/architecture.md` and
  `skills/scoutline/references/advanced.md` replaced with the
  current direct-transport description.

## [0.13.3] - 2026-08-07

### --topic every-Provider contract

- Perplexity and Jina now accept `--topic <general|news|finance>`
  via the shared `applySearchTopic` helper (previously raised
  `UnsupportedOptionError`). The user-facing documentation update
  is folded into 0.13.4.

## [0.13.2] - 2026-08-07

### New-adapter conformance

- Parallel, Perplexity, and Jina now sanitize upstream error
  messages, validate requests before Provider access, derive
  normalized `source` from result metadata, and honour cooperative
  cancellation.
- Search conformance test now covers all 9 Providers; a new CI
  guard fails the build if a Provider is added to the registry
  without a corresponding search-conformance factory.

## [0.13.1] - 2026-08-07

### Security

- **File-only configured API keys** (in `config.json` but not in
  `process.env`) are now correctly redacted from the on-disk tool
  cache and from `scoutline tools list/show`. If you previously
  configured keys this way, run `scoutline cache clear --type tool`
  to remove any pre-fix un-redacted entries. The tool cache version
  was bumped from 1 to 2 to invalidate all pre-fix entries.
- **`ZaiApiClient` now fails closed on `Authorization`-bearing HTTP
  redirects** (previously Node undici forwarded the `Authorization`
  header across cross-origin redirects). No known exploitation.

## [0.13.0] - 2026-08-07

### Added
- **Integrated Parallel AI (`parallel`), Perplexity Sonar API (`perplexity`), and Jina AI (`jina`) providers.**
  - **Parallel AI**: Adds `search` (semantic search with dense excerpts), `research` (deep research via `objective=deep-research`), `reader` (Extract API — full page content including PDFs and JS-rendered pages), and `diagnostics` capabilities via `PARALLEL_API_KEY`.
  - **Perplexity Sonar**: Adds `search` (dedicated Search API with ranked results, snippets, and dates), `research` (deep research report synthesis via `sonar-deep-research` model with structured `search_results[]` sources), and `diagnostics` capabilities via `PERPLEXITY_API_KEY`.
  - **Jina AI**: Adds `search` (`s.jina.ai` neural web search), `reader` (`r.jina.ai` web-to-markdown extraction), `research` (`deepsearch.jina.ai` multi-step agentic research with reasoning and citations), and `diagnostics` capabilities via `JINA_API_KEY` (keyless supported).

### Fixed
- **Provider help strings in `crawl`, `map`, `read`, and `research` commands** now include `brave`, which was previously omitted.

## [0.12.1] - 2026-08-06

### Fixed
- **Exa research no longer hard-rejects `--output-length`, `--citation-format`,
  or `--domain`.** The Exa Agent create body has no native fields for those
  provider-neutral options (only `query` + `effort`), so the adapter now
  warn-and-strips them on stderr and continues the run. Previously
  `UNSUPPORTED_OPTION` aborted the Exa attempt and could turn a recoverable
  Tavily→Exa fallback into a total failure ([#4](https://github.com/vikasagarwal101/scoutline/issues/4)).
- **Provider-fallback exhaustion surfaces the last eligible failure when the
  effective provider never ran.** If the preferred provider was skipped as
  incapable/unconfigured and later candidates failed at runtime, the JSON
  error envelope now carries that last actionable error instead of masking
  it behind `UnsupportedCapabilityError` / `ConfigurationError` for the
  skipped effective.

## [0.12.0] - 2026-07-27

### Added
- Added the versioned `~/.scoutline/config.json` storage substrate for the
  upcoming install/onboarding flow: a dedicated `SCOUTLINE_CONFIG_DIR` root,
  strict validation with tolerant repair inspection, unknown-provider
  warnings, blank-key normalization, and private atomic replacement. This is
  additive infrastructure only; existing commands continue to use their
  current environment-variable paths.
- **File-configured API keys now flow to shared commands.** A key stored
  under `providers.<id>.apiKey` in `~/.scoutline/config.json` reaches every
  shared command (`search`, `read`, `crawl`, `map`, `research`, `repo`,
  `vision`, `doctor`, `quota`) through the real provider descriptor/handler
  boundary. Environment variables always take precedence over file keys, and
  the documented alias precedence (`Z_AI_API_KEY` > `ZAI_API_KEY` > file key)
  is preserved. File keys are redacted at every outward boundary exactly like
  environment-variable keys. `process.env` is never mutated. Users without a
  config file see byte-for-byte identical behavior to the previous release.
- **`config.fallbackEnabled` preference is now wired into runtime fallback.**
  Provider fallback is resolved as: invocation flag (`--no-fallback`) or
  environment opt-out (`SCOUTLINE_NO_FALLBACK`) > `config.fallbackEnabled` >
  default `true`. This makes the wizard's onboarding answer effective at
  runtime instead of write-only.
- **Credential-free commands now short-circuit before config load.**
  `--help`, `--version`, and `cache` (stats/clear) never read
  `config.json`, so a corrupt or unreadable file cannot block them.
- **File-configured API keys now flow to the raw Z.AI commands and the
  cache fingerprint.** A key stored under `providers.zai.apiKey` in
  `~/.scoutline/config.json` now reaches `scoutline tools`, `tool`,
  `call`, and `code` through the real `ZaiMcpClient` / `ZaiCodeModeClient`
  boundary, and the on-disk response cache fingerprints against the
  resolved credential rather than ambient `process.env`. Combined with
  the shared-command coverage from the previous entry, a file-only key
  is now sufficient to run **every** command. The normal dispatch path
  no longer reads ambient `process.env` credentials; the load-failure
  adapter (`node-command-invocation-adapter.ts`) and the back-compat
  `lib/monitor-client.ts` quota delegates remain the two documented
  intentional ambient exceptions (the monitor delegates have zero
  in-tree callers; the live Z.AI quota path uses
  `providers/zai/quota.ts`, which passes an explicit key). The
  `ZaiMcpClientOptions` / `ZaiCodeModeClientOptions` / `McpTemplateOptions`
  / `ToolsOptions` / `CallToolOptions` / `CodeRunOptions` option bags
  gain an optional `env` field — additive, source-compatible, and
  ignored by injected test fakes. `buildCacheKey` accepts an optional
  third `env` argument with the same default. The SHA-256 / filename
  cache key algorithm is unchanged; migration of existing cache entries
  across credential sources is deferred (see `docs/roadmap.md`).
- **`scoutline init` interactive onboarding wizard is complete.** The
  wizard writes `~/.scoutline/config.json` (mode 0600) through a
  provider checklist (registry-derived, equal weight, none
  pre-checked), per-provider ask-key-first → hidden input → single
  inline validation probe against an ephemeral in-memory environment,
  honest broad classification of probe failures (`AuthError`/`ApiError`
  reject and re-prompt; `NetworkError` offers save-unverified; no
  false-precise subtypes), credit-cost disclosure before any paid
  probe, env-key import offer, fallback-preference question, and
  atomic write. The candidate credential lives only in the ephemeral
  probe env until the final atomic write — `process.env` is never
  mutated. `@inquirer/prompts` is a new direct runtime dependency;
  the wizard is hermetic (every prompt, config-store, descriptor,
  clock, and TTY access is injected through `MainDependencies.initPrompts`
  / `initConfigStore` seams). Four lifecycle states: absent → fresh
  flow; valid + empty → fresh flow; valid + already-onboarded →
  re-config menu (edit key, add/remove provider, change fallback,
  re-run full, cancel); corrupt → backup + rewrite (init is the
  recovery path). Editing a key invalidates the prior verification
  record. Formal non-TTY refuse: without a terminal the wizard
  refuses before any prompt, prints env instructions, and exits.
  Stale-env-after-import warning notes that env precedence keeps
  winning at runtime.
- **Trigger detection for unconfigured commands (Option B).** When a
  credentialed command runs with environment-variable credentials but
  no `config.json`, scoutline emits a ONE-TIME stderr hint pointing
  at `scoutline init` and persists `config.json.hintShown` so the hint
  never repeats. The command then runs normally with its natural
  output and exit code. A missing credential everywhere continues to
  surface the existing `CONFIGURATION_ERROR` exit 3 through the
  handler's own preflight (the trigger layer does not intercept, so
  the locked validation-before-configuration ordering is preserved).
  Credential-free commands (`--help`, `--version`, `cache`, `init`,
  `<command> --help`) never read the config file — a corrupt
  `config.json` cannot block help rendering. `doctor` and `quota` are
  observational: they report per-Provider state and are exempt from
  trigger detection. Raw Z.AI commands (`tools`, `tool`, `call`,
  `code`) are credentialed and Z.AI-only; the env-only hint applies.
- **Doctor verification promotion.** `scoutline doctor` now flips
  `providers.<id>.verification.status` from `unverified` to `verified`
  after a successful probe. The promotion is awaited and best-effort:
  a write failure is isolated through a stderr notice and never turns
  a successful probe into a Doctor failure. Only `status:"ok"` records
  are promoted; skipped, failed, no-tools, and network-deferred
  records are not. The injected `verificationPromoter` /
  `HintShownStore` seams keep tests hermetic.
- **Tolerant config load in production.** The dispatcher now uses
  `inspectConfig` (absent | valid | corrupt) instead of strict
  `readConfig` for the production path. Corrupt config still refuses
  credentialed commands with `CONFIGURATION_ERROR` exit 3, but
  command-local help (`<cmd> --help`) bypasses the refuse so help
  stays usable. Tests that inject `loadScoutlineConfig` keep the
  strict-throw semantics for backward compatibility.

### Changed
- `loadConfig` and `getApiKey` in `lib/config.ts` now accept an explicit
  `env` parameter (defaulting to `process.env`). The signature is additive;
  existing no-argument callers keep working unchanged.
- **`quota` and `doctor` now surface the PB-T1 quota snapshot that drives selection (PB-T5 — Plan B).** Both commands stay on their existing schema versions (Quota `schemaVersion: 1`, Doctor `schemaVersion: 2`); the new fields are **additive and optional**, so every pre-PB-T5 consumer (TTY renderer, exit-code computation, JSON-envelope scripts, test fixtures) continues to work byte-for-byte. The schema decision is documented in `docs/configuration.md` § "Quota snapshot integration".

  - `scoutline quota` reads each configured provider's snapshot first and labels the row's source: `quotaSource.source = "snapshot"` (within the 10-min freshness threshold, `authoritative: true`) or `"live"` (stale/missing/corrupt → live-probe fallback, `authoritative: true` because just observed). A successful live-probe fallback is **awaited-write-through** so the next dashboard reflects fresh data. The TTY renderer shows a `source` line beneath each provider's categories with a relative age and a `fresh` / `stale · non-authoritative` flag.
  - **Exa no-signal row.** In default (multi-provider) mode, a configured provider without a `quota` capability (today: Exa) now appears as `{ status: "none", reason: "no-capability" }` with **zero adapter/transport calls** — no live-probe fallback is attempted. Pinning Exa explicitly (`--provider exa quota`) still throws `UnsupportedCapabilityError` (the user explicitly asked for one provider's quota — a no-signal row would hide the user error). Pre-PB-T5 the multi-provider dashboard excluded Exa entirely via a capability filter; the no-signal row is the new contract.
  - **Brave rate-limit caveat.** Brave's snapshot stores categories only (PB-T1's contract); provider-authored `warnings` (e.g. Brave's rate-limit caveat) are **not** carried through the snapshot — they surface only when a live probe runs (stale/missing). Extending the snapshot schema to carry warnings is out of scope for PB-T5 (PB-T1 owns the schema).
  - `scoutline doctor` embeds a per-provider `quota` summary (`{ source: "snapshot" | "none", observedAt?, authoritative }`) derived from the snapshot — **never** via a live quota probe (Doctor is observational; the live probe belongs to `quota`). The summary appears even under `--no-tools` (a snapshot read is local state, not transport) and even when the diagnostics probe fails (the snapshot is independent of the probe). Each provider entry also carries a `verification` summary mirroring Plan A's `config.providers[id].verification` record.
  - **Correlating selection with the dashboard.** The `quotaSource.authoritative` flag is the **same flag** PB-T4's selection resolver uses, so a user can correlate a selection pick with the data that drove it without misattributing the pick to fresher data than it is. A non-authoritative row means the selection treated the provider as eligible-but-neutral.
  - Freshness is judged solely from `observedAt` — the snapshot's ground-truth clock. `locallyUpdatedAt` (PB-T2's local decrement) **never** resets the staleness clock; a snapshot with a stale `observedAt` and a fresh `locallyUpdatedAt` is still non-authoritative.
- `buildMcpCallTemplate`, `buildCacheKey`, `ZaiMcpClient`,
  `ZaiCodeModeClient`, and the Z.AI Provider descriptor's default client
  factory now consult a captured credential view (resolved env) instead
  of ambient `process.env`. Each gains an optional `env` parameter /
  option-bag field that defaults to `process.env`, so existing direct
  constructors and injected test fakes keep working unchanged. The
  descriptor's `create(context)` wraps the client factory to merge
  `context.env` into every capability's client construction call.
- **Local consumption decrement (PB-T2).** Shared execution emits one
  typed `ConsumptionEvent` per billable `operation.invoke()` attempt at
  the execution seam (`lib/execution.ts`), bypassing handler-success
  hooks so cache hits do not decrement, retries count one event per
  attempt, and observational handlers (`quota`/`doctor`) emit nothing.
  The event carries provider, canonical capability id, category, unit,
  and an explicit `exact`/`estimate`/`unknown` amount (never a fake
  "1"; Research/Vision/Crawl persist `unknown` for variable cost).
  Production writes through PB-T1's `QuotaStore.writeConsumption`,
  advancing `locallyUpdatedAt` and adjusting the matching category's
  count set; `observedAt` (ground truth) is never moved. The write is
  awaited before the call returns outward and survives the bin's
  immediate `process.exit`. A sink failure is converted to a redacted
  stderr warning and never reaches the retry classifier. The
  `consume?: ConsumptionSink` field is opt-in on
  `ExecutionDependencies` / `HandlerDependencies` /
  `MainDependencies` — without it, no events are emitted and behavior
  is byte-for-byte identical to the previous release. `executeWithFallback`
  and its candidate/error classification remain untouched.
- **Quota normalization — capability mapping + authority-aware scoring
  (PB-T3).** New pure module `lib/quota-mapping.ts` derives a remaining
  score per `(provider, capability)` from PB-T1's raw category
  snapshot, so the upcoming selection algorithm (PB-T4) can rank
  providers without learning any provider's category schema. Two
  review fixes shape the contract:
  - **Map raw categories, not a pre-derived remaining.** A static
    table declares which `QuotaCategory.name` governs which
    `(provider, capability)` pair (Z.AI `requests`/`tokens`; Tavily
    endpoint categories with aggregate `requests` fallback; Firecrawl
    `Credits`; MiniMax model-name aliases with a documented default
    table). The score is the matched category's
    `current.remainingPercent` (already normalized 0..100 by
    `buildQuotaWindow`); no re-derivation, no re-clamp. Aliases are
    matched case-sensitively against the normalizers' emission.
  - **Separate authority from score.** Providers with a real
    credit/token signal form a **known tier**, ranked by score;
    providers without a signal (Brave rate-limit, Exa none) form an
    explicit **unknown tier**, ranked after every known provider.
    Unknown is never encoded as a numeric `50` — the prior "neutral 50
    yet never fullest" contradiction is fixed by keeping authority on
    a separate axis. A known-tier provider at 5% (or even 0%) still
    ranks above an unknown-tier Brave/Exa provider.
  Fail-open is total: a missing snapshot, an empty categories array, a
  renamed/mismatched category, and a corrupt `remainingPercent` each
  return a typed `authority:"unknown"` result with a machine-readable
  reason — never a throw. Every degradation routes through an injected
  `onWarning` callback (the pure module never calls
  `process.stderr.write`). `rankProvidersForCapability` returns the
  deterministic, known-first / unknown-last ordering PB-T4 will walk.
  This is additive derivation only; existing commands are byte-for-byte
  unchanged. PB-T4 wires the scorer into the selection algorithm.
- **Quota-balanced provider selection (PB-T4 — first-pick-only).** When
  no explicit `--provider` / `SCOUTLINE_PROVIDER` pin is supplied and a
  quota snapshot is available, the seven shared handlers (`search`,
  `read`, `crawl`, `map`, `research`, `repo`, `vision`) now resolve the
  effective provider via PB-T3's authority-aware ranking: the
  highest-scored **known-tier** configured provider wins; if none are
  known, the compat default `zai` is returned. An explicit pin still
  bypasses ranking entirely and preserves the existing typed
  `ValidationError` / `UNSUPPORTED_CAPABILITY` errors. When no
  `quotaState` is wired (every existing test and pre-PB-T4 caller),
  selection delegates to `resolveProviderId` byte-for-byte — no
  behavioral change. `executeWithFallback` and its candidate/error
  classification are untouched; only the first-pick resolution changes.
  Doctor and quota remain observational and never participate in
  selection.

### Fixed
- **Test runner isolates `SCOUTLINE_CONFIG_DIR`.** The offline/smoke
  test modes now set `SCOUTLINE_CONFIG_DIR` to a unique per-run temp
  directory so the developer's real `~/.scoutline/config.json` (written
  by `scoutline init`) does not leak into non-hermetic tests that call
  `main()` without injecting `loadScoutlineConfig` /
  `providerDescriptors`. Tests that inject their own config are
  unaffected. Fixes 87 pre-existing failures in repository-command,
  reader-command, and search-type-control suites; the full suite is now
  green.

## [0.11.0] - 2026-07-26

### Changed (contract reversal — please read)
- **Provider fallback is always-on by default.** The long-standing
  "no fallback" contract is reversed: when the selected provider
  does not advertise a capability (for example, MiniMax does not
  advertise `repository-exploration` or `reader`) or fails at
  runtime, Scoutline now emits a stderr notice and silently tries
  the next eligible configured Provider in registry order
  `[zai, minimax, tavily, exa, brave, firecrawl]`. The selected
  provider remains the *first* one tried, so the user-visible
  behavior is identical when the pin works; the change only affects
  what happens when it does not. This reverses the most heavily
  documented invariant in the project, so every public surface that
  promised "no fallback" has been updated; the previous behavior is
  preserved verbatim by the new kill-switch.
- **New kill-switch: `--no-fallback` (or `SCOUTLINE_NO_FALLBACK=1`).**
  Restores the previous strict single-Provider, fail-loud behavior
  for scripting and cost-sensitive workflows. Under the kill-switch
  the candidate plan is reduced to the effective provider only and
  the same preflight (capability metadata → configuration → adapter
  handle agreement) runs on it, so an incapable effective throws
  `UNSUPPORTED_CAPABILITY` (exit 1) and an unconfigured effective
  throws `CONFIGURATION_ERROR` (exit 3) with zero adapter work for
  the unsupported case. The capability-before-configuration
  ordering (FR-023, FR-024) is **preserved** under `--no-fallback`,
  not retired. `--no-fallback` is tested to restore exact 0.10.x
  exit codes for every shared-capability command.

### Added
- New ADR [`docs/adr/0002-provider-fallback.md`](docs/adr/0002-provider-fallback.md)
  records the decision, the kill-switch, the critique's evidence
  that the pre-charge boundary is unprovable, the explicit
  acceptance of the async double-charge risk, and which old
  selection requirements are preserved vs retired.
- A "Why did I get charged twice?" entry in
  [`docs/troubleshooting.md`](docs/troubleshooting.md#why-did-i-get-charged-twice-on-a-single-crawl--map--research)
  documenting the accepted async risk with worst-case charged-request
  bounds: `crawl` ≤ 2, `map` ≤ 2, `research` ≤ 2 under retry+fallback
  with both candidates configured; default (winner only) = 1 each;
  `--no-fallback` = 1/1/1.

### Accepted risk (cost-bearing async ops)
- For `crawl`, `map`, and `research`, a runtime failure on the
  effective provider may fall back to another provider **even if the
  failed provider had already accepted or charged a job**. Providers
  (Firecrawl, Tavily, Exa) do not offer idempotency keys,
  pre-charge acknowledgements, or refunds for accepted-then-failed
  work, so the residual double-charge risk is **accepted** in
  exchange for resilience. `--no-fallback` is the documented opt-out
  for cost-sensitive workflows. The accepted risk is stated in the
  ADR, the `crawl` / `map` / `research` command help, and
  `docs/troubleshooting.md`.

## [0.10.2] - 2026-07-25

### Fixed
- **Vision URL fallback now actually triggers and succeeds.** The 0.10.1
  fallback only fired on HTTP 400/422, but the Z.AI vision MCP surfaces a
  `code 1210` image-format rejection (and URL fetch timeouts) as a
  sanitized `ApiError` 500 with the original detail discarded — so the
  fallback never ran and every retry re-sent the same URL. The trigger
  now fires on any transport/processing failure for an HTTP(S) source
  except auth (401/403) and exhausted quota, catching the 1210-as-500 and
  timeout paths. If the local fetch or retried attempt then fails, a
  terminal 422 error is surfaced (naming both the Provider failure and
  the fallback failure) so the shared retry policy does not multiply
  latency. Verified end-to-end: a URL Z.AI cannot fetch but scoutline can
  (e.g. the Google logo) now succeeds via the temp-file retry.
- **The fallback URL fetch now sends a `User-Agent`.** Many CDNs and
  image hosts reject requests with no User-Agent. (Note: some hosts —
  e.g. Wikimedia hotlink-protected thumbnails — return 400 to every
  caller; for those, the fallback now surfaces a clear "fallback also
  failed" error instead of an opaque 1210.)

## [0.10.1] - 2026-07-25

### Fixed
- **`scoutline repo tree` / `scoutline repo read` returned `API_ERROR` 502
  against the current Z.AI ZRead output.** ZRead now wraps the
  `<structure>` / `<file_content>` block in a preamble (`Directory
  Structure of <repo>:`, `File content for <path> in <repo>.`,
  `Source: <url>`) and a trailing `Tip:` line, and omits the glyph-less
  root label (entries start directly with `├──`). The parsers now locate
  the single wrapper pair anywhere in the response and treat the root
  label as optional, so both the current and the legacy grammar parse.
  Duplicate/nested wrappers, unclosed tags, and glyph-less siblings are
  still rejected.
- **Vision image URLs the Provider cannot fetch now fall back to a local
  fetch.** Z.AI's vision MCP rejects base64 and its server-side URL
  fetcher fails on some image URLs with a fast `code 1210` (HTTP 400) or
  returns empty. On a 400/422 for an HTTP(S) image/video source, the
  Z.AI Adapter now fetches the URL itself (validated against the same
  media limits), writes it to a temp file, retries with that path, and
  cleans up. Timeouts/5xx are untouched (the shared retry policy owns
  them; a fallback there would double latency).

### Changed
- **`scoutline quota` now defaults to multi-Provider.** Plain `scoutline
  quota` reports every configured Provider with a quota Capability, in
  registry order (previously: only the effective Provider). Pin a single
  Provider with `--provider <id>` or `SCOUTLINE_PROVIDER=<id>`;
  `--all-providers` forces the multi-Provider default even under a pin.
  This is the behavior the report flagged — the flag already existed, it
  is now the default.

### Known Limitations
- **`scoutline vision diagnose-error` remains image-only.** A `--text`
  mode is not available: the Z.AI MCP exposes no text-chat tool (the
  operation maps to `vision.diagnose_error_screenshot`, which requires
  an `image_source`), and the raw Z.AI chat-completions API requires a
  separate paid resource package (`code 1113` on the MCP-plan key). The
  workaround is to screenshot the error and pass the image path.

## [0.10.0] - 2026-07-24

### Added
- **Firecrawl Provider** as the sixth built-in Provider. New module
  `src/providers/firecrawl/` with a direct-HTTP v2 transport Adapter
  (`Authorization: Bearer`, injectable fetch/timers) and an error-envelope
  dual-check (Firecrawl returns HTTP 200 with `{success:false}` for some
  business errors → terminal `API_ERROR` 422). Default endpoint
  `https://api.firecrawl.dev`; credential `FIRECRAWL_API_KEY`. The
  production registry grows from `[zai, minimax, tavily, exa, brave]` to
  `[zai, minimax, tavily, exa, brave, firecrawl]`.
- **Firecrawl capabilities** (4 data + 2 operational):
  - `search` — `/v2/search`; `--content-size high` requests scraped
    markdown summaries (+1 credit/result); `--topic`→`sources`,
    `--recency`→`tbs`, `--domain`→`includeDomains`; rejects `--location`.
  - `reader` — `/v2/scrape` with native markdown/text; returns genuine
    page titles (richer than Tavily's null); `--no-images`→
    `removeBase64Images`; `proxy:"basic"` pinned.
  - `crawl` — asynchronous `/v2/crawl` (create→poll→resume). Resumes
    after Ctrl-C via a state file (reuses the generalized
    `lib/async-job-state.ts`) and reclaims an in-flight job on a lost
    create-POST via `GET /v2/crawl/active` (cost-safety). Rejects
    `--breadth`. Zero-retry create (shared execution).
  - `map` — `/v2/map`; `links[]`→urls.
  - `quota` — `/v2/team/credit-usage` → one "Credits" category via the
    widened `unit:"credits"` enum (additive; existing providers
    unaffected).
  - `diagnostics` — a single basic `/v2/scrape` probe (1 credit), not
    the quota endpoint (rate-limit safety).
- Firecrawl does NOT advertise `research` (`/deep-research` is
  deprecated); `--provider firecrawl research` returns
  `UNSUPPORTED_CAPABILITY`.

### Changed
- `defaultRetryPolicy("crawl")` is now `maxRetries:0` (grouped with
  `research`) — crawl is per-page cost-bearing; an auto-retried create
  could double-charge. Recovery is via state-file resume / reclaim-on-
  miss on the next user invocation. Affects Tavily crawl too (was 1).
- `defaultRetryPolicy("map")` is now `maxRetries:0` (grouped with
  `crawl` / `research`) — map is cost-bearing per batch; the documented
  `--no-fallback` cost guarantee of `1/1/1` per command depends on this
  default (0.11.0 review Fix 1). Affects Tavily map too (was 1).
- `lib/research-state.ts` generalized to `lib/async-job-state.ts`
  (reusable async-job resume); the persisted `requestId` field is
  unchanged for wire compatibility.
- Migrated Exa's research test to the renamed `async-job-state` module
  (missed during the FC-01 rename; caught during release verification).

## [0.9.0] - 2026-07-24

### Added
- **Brave Provider** as the fifth built-in Provider. New module
  `src/providers/brave/` with the direct-HTTP Adapter, credentials
  module, and a shared `BraveTransportDeps` injection seam (fetch +
  timers). Default endpoint `https://api.search.brave.com`; auth via
  the `X-Subscription-Token` header; credential
  `BRAVE_SEARCH_API_KEY` (whitespace-only = absent; missing →
  `CONFIGURATION_ERROR`, exit 3). The production registry at
  `src/providers/registry.ts` now includes brave:
  `[zai, minimax, tavily, exa, brave]`.
- **Brave capabilities**:
  - `search` — default → web search (`/res/v1/web/search`);
    `--topic news` → dedicated news endpoint (`/res/v1/news/search`);
    `--topic finance` → keyword append (no Brave finance vertical);
    `--topic general` → web. `--domain` → `site:`, `--recency` →
    `freshness` (pd/pw/pm/py), `--location` → `country` (US/CN).
    `--count` is client-side (never sent to Brave). Brave is the
    **only** Provider that advertises `--type video`
    (`/res/v1/videos/search`); `--type` is mutually exclusive with
    `--topic`. `--content-size high` maps to the Brave LLM Context
    endpoint (`/res/v1/llm/context`, extracted passages joined into
    summaries); `medium`/default → web (no-op depth). Dispatch
    precedence: `video > high > news > web`. `--content-size` is a
    deliberate per-provider overload (Z.AI `content_size`; Tavily
    `search_depth=advanced`; Brave → LLM Context; MiniMax rejected as
    `UNSUPPORTED_OPTION`).
  - `quota` — Brave has no `/usage` endpoint. Quota is read from
    `X-RateLimit-*` response headers on a 1-query probe and surfaces
    the monthly rate-limit window (used/limit/remaining/%/reset); the
    per-second window is dropped. A prominent caveat warns this is a
    **rate-limit window, not spend or credits consumed** — Brave uses
    metered billing, so it is not a budget signal. The caveat prints
    to stderr and appears in the JSON output's `warnings` field.
  - `diagnostics` — 1-query web-search probe; unconfigured Brave is
    listed but skipped.
- Brave does **not** supply Reader, Crawl, Map, Research, or Vision.
  Selecting Brave for any of those returns `UNSUPPORTED_CAPABILITY`
  with no fallback.
- New environment variables: `BRAVE_SEARCH_API_KEY` (required for
  Brave), `BRAVE_TIMEOUT` (default `30000` ms).
- Operational note: Brave recently shifted from a pure free tier to
  $5 monthly metered credits (a saved card is now billable).
- **`BRAVE_SEARCH_API_KEY` redaction** — added to `CREDENTIAL_KEYS`,
  the assignment regex, and `configuredSecrets` in `lib/redact.ts`.

### Changed
- `scoutline --help` advertises `--provider <zai|minimax|tavily|exa|brave>`
  and lists Brave alongside the shared search Providers.
- `scoutline search --help` documents `--type video` (Brave-only) and
  the per-Provider `--content-size` overload including Brave's LLM
  Context mapping.
- Provider documentation across `README.md`, `docs/architecture.md`,
  `docs/configuration.md`, `docs/troubleshooting.md`, `docs/roadmap.md`,
  and `skills/scoutline/` updated to include Brave.

## [0.8.0] - 2026-07-24

### Added
- **Exa Provider** as the fourth built-in Provider. New module
  `src/providers/exa/` with the direct-HTTP Adapter, credentials
  module, and a shared `ExaTransportDeps` injection seam (fetch +
  timers). Default endpoint `https://api.exa.ai`; credential
  `EXA_API_KEY`. The production registry at
  `src/providers/registry.ts` grows from `[zai, minimax, tavily]` to
  `[zai, minimax, tavily, exa]`.
- **Exa capabilities** (3):
  - `search` — same normalized `SearchSource[]` shape; accepts
    `domain`, `recency`, `content-size`, and `topic` natively (Exa
    maps topic to a `category` parameter); rejects `location` with
    `UNSUPPORTED_OPTION`. Exa uses camelCase JSON bodies and always
    sends `contents: { highlights: true }`; `highlights[]` are
    space-joined into the `summary` field.
  - `reader` — backed by the Exa `/contents` endpoint. Implements a
    per-URL status total function: `/contents` returns HTTP 200 even
    on per-URL failure, so the adapter inspects `statuses[]` (matched
    by `id == request.url`) before reading results. Timeout conversion:
    `livecrawlTimeout = request.timeout * 1000` (CLI seconds → Exa
    milliseconds). `--format text` triggers a best-effort markdown
    strip. Z.AI-only reader options are rejected.
  - `research` — backed by the Exa Agent API (`POST /agent/runs` +
    `GET /agent/runs/{id}` poll). Requires the pinned
    `Exa-Beta: agent-2026-05-07` header on Agent endpoints only.
    State-file resume reuses the shared `lib/research-state.ts`
    (Ctrl-C + re-run polls the existing run, no second POST). Model
    mapping: `auto`→auto, `mini`→low, `pro`→high (result echoes the
    requested model). `--output-length`, `--citation-format`, and
    `--domain` are rejected (concepts the Agent lacks). `cancelled`
    status is terminal (Exa-specific).
- **Exa operational capability** (1):
  - `diagnostics` — lightweight `/search` probe with a stub query,
    fed into the existing doctor pipeline.
- **`--all-providers` quota filter** — `buildAllProvidersDashboard`
  now filters configured descriptors by advertised `quota`
  capability, so a provider without quota (Exa) is cleanly omitted
  from `scoutline quota --all-providers` (no failure entry, no exit 1).
- **`EXA_API_KEY` redaction** — added to `CREDENTIAL_KEYS`, the
  assignment regex, and `configuredSecrets` in `lib/redact.ts`.
- **CONTEXT.md** — Exa glossary entry as the fourth Provider;
  Research Flagged Ambiguity updated to reflect the Tavily+Exa
  sharing; example dialogue updated.

## [0.7.0] - 2026-07-23

### Added
- **Tavily Provider** as the third built-in Provider. New module
  `src/providers/tavily/` with the direct-HTTP Adapter, credentials
  module, and a shared `TavilyTransportDeps` injection seam (fetch +
  timers). Default endpoint `https://api.tavily.com`; credential
  `TAVILY_API_KEY`. The production registry at
  `src/providers/registry.ts` grows from `[zai, minimax]` to
  `[zai, minimax, tavily]`.
- **Tavily capabilities** (5):
  - `search` — same normalized `SearchSource[]` shape; accepts
    `domain`, `recency`, `content-size`, and `topic` natively; rejects
    `location` with `UNSUPPORTED_OPTION`.
  - `reader` — backed by the Tavily `/extract` endpoint; same
    normalized `ReaderFetchResult` shape; Z.AI-only options
    (`--with-links`, `--no-gfm`, `--keep-img-data-url`,
    `--with-images-summary`) are rejected with `UNSUPPORTED_OPTION`
    when set to `true`.
  - `crawl` — multi-page website traversal (depth 1-5, breadth 1-500,
    limit, path regex filters, natural-language `instructions`,
    per-page `--max-chars` projection). New `CrawlCapability` and
    `CrawlRequest` / `CrawlResult` contracts under
    `src/capabilities/crawl.ts`; new `scoutline crawl` command.
  - `map` — URL-set discovery without fetching pages. New
    `MapCapability` and `MapRequest` / `MapResult` contracts under
    `src/capabilities/map.ts`; new `scoutline map` command.
  - `research` — asynchronous deep research with citations (model
    `mini` / `pro` / `auto`, output length, citation format, optional
    domain restriction). Costs 4-250 credits per request. New
    `ResearchCapability` and `ResearchRequest` / `ResearchResult`
    contracts under `src/capabilities/research.ts`; new
    `scoutline research` command.
- **Tavily operational capabilities** (2):
  - `quota` — normalized `QuotaDashboard` against the Tavily account
    endpoint.
  - `diagnostics` — raw quota probe without a generative request,
    fed into the existing doctor pipeline.
- **Shared search control `--topic <general|news|finance>`** —
  accepted by every Provider. Tavily passes the topic natively to its
  API; Z.AI and MiniMax lack a native topic parameter, so the Adapter
  appends a small keyword to the query string inside `invoke()` (see
  `lib/search-topic.ts`). The appendage is skipped when the query
  already ends with the topic word (case-insensitive).
- **Research state file** at `~/.scoutline/research/<state-hash>.json`
  for resume-on-Ctrl-C. A research task runs asynchronously server-side
  (POST then poll). If the CLI exits mid-poll, the task keeps running
  and consuming credits; without persistence the next identical
  request would POST a SECOND task (a double charge). The state file
  records `{ requestId, identityHash, createdAt, status }` so the
  next invocation polls the existing task instead. Atomic creation
  via `{ flag: "wx" }`; corrupt files are deleted on read; ENOENT is
  swallowed on remove.

### Added (commands)
- `scoutline crawl <url> [options]` — multi-page website traversal.
  Options: `--depth`, `--breadth`, `--limit`, `--select-paths`,
  `--exclude-paths`, `--instructions`, `--format`, `--content-size`,
  `--timeout`, `--max-chars`, `--no-cache`. Tavily-only at launch.
- `scoutline map <url> [options]` — URL-set discovery without
  fetching pages. Options: `--depth`, `--breadth`, `--limit`,
  `--select-paths`, `--exclude-paths`, `--instructions`, `--no-cache`.
  Tavily-only at launch.
- `scoutline research <query> [options]` — deep research with
  citations. Options: `--model`, `--output-length`,
  `--citation-format`, `--domain`, `--max-chars`, `--timeout`,
  `--no-cache`. **CREDIT-INTENSIVE** (4-250 credits) — help text
  carries an explicit disclaimer. Ctrl-C preserves the in-flight task
  via the research state file; re-running the same command resumes
  polling instead of creating a new task. Tavily-only at launch.

### Changed
- `scoutline --help` now lists `crawl`, `map`, and `research` as
  top-level commands and advertises `--provider <zai|minimax|tavily>`
  for shared capabilities.
- `scoutline search --help` documents `--topic` and the per-Provider
  control map; `--domain`/`--recency`/`--content-size`/`--location`
  are explicitly Z.AI-only.
- `scoutline read --help` documents Tavily as the second Reader
  Provider and lists the Z.AI-only options it rejects.
- `scoutline doctor --help` documents the schema-v2 `capabilityMatrix`
  field and names Z.AI/MiniMax as unsupported for `crawl`/`map`/
  `research`.

### Breaking (data-mode)
- **Doctor schema v2 — `capabilityMatrix` replaces `sharedCapabilities` /
  `zaiOnlyCapabilities`.** `DiagnosticsReport.schemaVersion` bumped from `1`
  to `2` (a TypeScript literal type, so any missed consumer fails at compile
  time). The old two-array derivation silently hid any capability supplied by
  2-of-3 providers; the matrix lists, for each advertised capability, exactly
  which providers supply it. `deriveSharedCapabilities` and
  `deriveZaiOnlyCapabilities` are removed and replaced by
  `deriveCapabilityMatrix`. No capability information is lost — the matrix is
  strictly more informative.

## [0.6.4] - 2026-07-21

Boundary-tightening patch — the F3/F4/F5 follow-ups from the
`code-review-baseline` review. No current confirmed leak; these remove
the codebase's dependence on upstream message-author discipline and close
two classifier/regex precision gaps.

### Changed (boundary tightening)
- **F3 — MiniMax `ApiError` rewrap no longer echoes upstream messages.**
  `normalizeMiniMaxError` (`adapter.ts`) rebuilt the outward `ApiError`
  from `error.message` verbatim. Today every upstream ApiError message is
  a hardcoded constant, but the boundary trusted it unconditionally — a
  future change embedding a raw Provider body would leak through
  normalization, the cache, and stdout. The rewrap now builds the message
  from a status-keyed constant table. The single intentional exception is
  the 2038 real-name-verification URL (a curated upstream constant), which
  is preserved so the user sees the actionable URL.
- **F4 — encoded-error quota classifier no longer matches bare "quota".**
  `classifyEncodedMcpError` (`encoded-error.ts`) classified any encoded
  message containing the substring "quota" as terminal `QuotaError`,
  which mis-fired on non-exhaustion messages ("quota window reset
  succeeded") and blocked the legitimate single retry. Exhaustion is now
  signalled only by code 1310 (authoritative) or the explicit phrases
  "exhausted" / "limit reached" / "limit exceeded".
- **F5 — named-key redaction accepts colon separators.**
  `redactCredentialString` (`redact.ts`) accepted only `=` for
  `Z_AI_API_KEY` / `ZAI_API_KEY` / `MINIMAX_API_KEY`, so the JSON/YAML/
  HTTP-header form `Z_AI_API_KEY: sk-foo` slipped the named-key backstop.
  The separator class is now `\s*[=:]\s*`. Bare whitespace is
  intentionally NOT a separator for these names: they appear in prose
  error messages ("MINIMAX_API_KEY environment variable is required") and
  a whitespace separator would over-redact that prose (the first
  iteration of this fix did exactly that and was corrected before ship).

### Added (tests)
- F3: a thrown `ApiError` carrying a "raw body" is rebuilt from the
  status-keyed constant (raw body does not leak).
- F4: a bare-"quota" non-exhaustion message stays retryable ApiError 429
  (not terminal QuotaError).
- F5: colon-separator forms redacted; a prose mention with no separator
  token is left intact.

### Verification
Build ✓; offline suite **1676/1676** passing (+3 boundary tests). No
public CLI behaviour change for documented paths: the 2038 verification
URL still survives (existing C1 test), and the documented quota phrases
("limit reached/exceeded", "exhausted", code 1310) still classify as
terminal QuotaError (existing P6-04B tests).

### Out of scope (follow-up)
- Evaluator refinements F6/F7/F8 (chart comma-separated swap,
  extract-text semantic-key elision, loose "up" trend synonym) — defer
  until `chart` is live-attested or a semantic-keyed fixture lands.

## [0.6.3] - 2026-07-21

Patch release closing a redaction-contract gap surfaced by the
post-v0.6.2 baseline code review (`code-review-baseline` artifact).
Success-path output and response-cache writes were the two outward
boundaries that did NOT apply the recursive credential redaction the
error path and tool-discovery cache already applied. A credential
embedded in a provider response could reach stdout (via `scoutline call`
raw passthrough or `scoutline read` page content) and persist to
`~/.scoutline/cache/<hash>.json` in cleartext across runs.

### Fixed (security — redaction contract)
- **F1 — success-path output is now redacted.** `invokeCommand`
  (`command-invocation.ts`) threaded `secrets` only through the error
  branch; the success branch emitted `result.data` / presentation
  overrides verbatim. Secrets are now resolved once and applied at both
  boundaries. Most exposed surface: `scoutline call <raw-tool>` (raw
  provider response) and `scoutline read` (page content).
- **F2 — response-cache writes are now redacted.** `ZaiMcpClient.callTool`
  / `callToolWithPublicCacheIdentity` (`mcp-client.ts`) wrote raw
  responses via `writeCache`; a credential embedded in a response
  persisted in cleartext. Responses are now scrubbed (mirroring
  `writeToolCache`'s `redactTool`) before both the cache write and the
  return, so the on-disk cache and the in-memory return value are
  consistent and clean.

Both fixes use the existing `redactSecrets` / `configuredSecrets`
helpers. Redaction is a no-op for normalised Capability data (it carries
no credential-shaped fields), so legitimate output is unchanged.

### Added (tests)
- New `invokeCommand` success-redaction cases (credential-keyed field,
  presentation-override embedded value, TextCommandResult).
- New `ZaiMcpClient` response-cache-redaction case proving both the
  returned value and the on-disk cache file carry `[REDACTED]`. The prior
  suite exercised only `noCache: true`, so the cache-write path was
  previously untested.

### Verification
Build ✓; offline suite **1673/1673** passing (+4 redaction tests). No
public CLI behaviour change for normalised data. The two CRITICAL-fan-in
symbols touched (`invokeCommand`, and `writeCache`'s call sites) have
unchanged signatures; the change is additive redaction. Scoped to the
legacy response cache; the partitioned (normalised) cache stores no
credential-shaped fields and is unaffected.

### Out of scope (follow-up patches)
- F3 (MiniMax ApiError message constant-table), F4 (encoded-error bare
  `"quota"` substring), F5 (`redact.ts` separator consistency) —
  boundary-tightening passes with no current confirmed leak; tracked in
  the `code-review-baseline` artifact.

## [0.6.2] - 2026-07-21

Patch release extending MiniMax specialized-Vision runtime support from
two operations to four, plus attestation-tooling fixes that the live
re-attestation run surfaced. `extract-text` and `diagram` are now
live-attested against the direct MiniMax transport and routable through
MiniMax at runtime. `chart` remains pending: its fixture image has a
rotated, low-resolution Y-axis label that VLMs read inconsistently — a
fixture-image-quality blocker, not an evaluator or transport issue.

### Added (runtime-supported capabilities)
- **MiniMax `vision extract-text` and `vision diagram` are now supported
  at runtime** through MiniMax. The specialized-vision live-attested set
  grows from {`ui-artifact`, `diagnose-error`} to {`ui-artifact`,
  `extract-text`, `diagnose-error`, `diagram`}. Both were live-attested
  against the v0.6.0 direct transport (`scoutline-direct@0.5.0`);
  selecting MiniMax for either now routes through the Adapter instead of
  failing `UNSUPPORTED_CAPABILITY`. `chart` remains `live: pending` and
  fail-closed.

### Changed (conformance evaluators)
- The three specialized-vision conformance evaluators were loosened to
  admit natural VLM output while preserving content fidelity (the design
  intent of "do not accept paraphrase" of *content*). The previous
  evaluators required output to match a hand-crafted ideal shape; the
  offline suite passed but live VLM output varied enough to fail.
  - **diagram** (`evaluateDiagram`): edges now accept any
    intrinsically-directional connector — ASCII `->`, Unicode `→`, or a
    verb (`connects to`, `leads to`, `points to`, `goes to`, `flows to`,
    `flows into`, `feeds into`, `followed by`) — as a
    `${from} … <connector> … ${to}` match scoped to one sentence.
    Reversed edges still fail. A proposed positional "structural
    fallback" was dropped after pressure-testing (passive voice and "X
    receives from Y" defeat surface-order checks).
  - **chart** (`evaluateChart`): trend broadened to 17 word-boundary
    synonyms (`increasing`, `rising`, `upward`, `growth`, `higher`, …);
    axes matched sentence-scoped (`\bx\b`/`\by\b` word boundaries + the
    label co-occurring in the same sentence). The former
    `forbiddenTrends` naive-substring check was **removed**: it flagged
    correct answers that mentioned a forbidden word in negation ("the
    trend is increasing, not flat"). The positive trend requirement is
    the load-bearing filter.
  - **extract-text** (`evaluateExtractTextLines`): now matches on the
    alphanumeric content body after prefix/separator stripping
    (case-insensitive, forward-cursor preserved). Tolerates
    `1. hello` ≈ `Line 1: HELLO`; still rejects missing, reordered, or
    substituted content. `EXTRACT_TEXT_INTENT` also prescribes
    prefix/punctuation/casing preservation and forbids preamble/markdown
    wrappers.
- `specialized-cases.json`: the chart assertion's `forbiddenTrends`
  field removed (the evaluator no longer consults it).
- New offline rejection suite ("evaluators reject wrong answers and
  admit natural VLM variants"): reversed diagram edges, node-only
  paragraphs, wrong/swapped chart axes, wrong trend, and
  missing/reordered/substituted extract-text lines all MUST fail;
  natural variants (Unicode arrows, directional verbs, trend synonyms,
  prefix/case/fence tolerance) MUST pass. The prior suite had no
  negative cases.

### Fixed (attestation tooling — surfaced by the live re-attestation run)
- `scripts/attest-minimax-vision.mjs` was broken by the v0.6.0
  direct-transport refactor: it imported `createMiniMaxSdk` from the
  deleted `sdk-client.ts`. Rewired to the Adapter's direct path
  (`resolveImageSource` → `convertToDataUri` → `fetchMiniMaxVlm`). The
  shipped v0.6.0/v0.6.1 attestations were re-pinned via `--refresh`, so
  this breakage was not observed at release time.
- `attest-minimax-vision.mjs` `canFlipLiveState` / `flipLiveStateToPass`:
  the state-flip regex was built with `JSON.stringify(operation)`,
  producing `"diagram":` — but `diagram` and `chart` are bare object
  keys in the conformance source. The regex now treats the surrounding
  quotes as optional. Never exercised before because `diagram`/`chart`
  had never been attested.
- `vision-specialized-conformance.test.js`: "compiled attestation
  manifest matches the attested set" now compares as sets (sorted)
  rather than ordered arrays — the manifest is in append-history order
  while the attested set is canonical order, which diverge once an op is
  attested out of sequence.

### Documentation
- README, `docs/architecture.md`, `docs/configuration.md`,
  `docs/troubleshooting.md`, and `skills/scoutline/SKILL.md` updated
  for the four-operation MiniMax specialized-vision support set. Stale
  Implementation-identity references (`mmx-cli-sdk@1.0.16`) corrected to
  `scoutline-direct@0.5.0`; the troubleshooting "Adapter routing" note
  corrected from `sdk.vision.describe` to the direct VLM transport.

### Known Issues
- `chart` remains `live: pending`. Three independent VLM reads of
  `tests/fixtures/vision/chart.png` (320×200) disagree on the Y-axis
  label (Sales / Revenue / Rupees); the rotated, tiny label is
  unreadable. Regenerating the fixture image with a clear, large,
  horizontal label is the follow-up that unblocks it.

### Verification
Build ✓; offline suite **1669/1669** passing; live attestation run
**2/3 passing** (extract-text, diagram attested; chart blocked on the
fixture image). Public `scoutline.zai.*` raw tool surface unchanged.

## [0.6.1] - 2026-07-21

Patch release fixing the Z.AI Search name-translation defect that
surfaced during the 0.6.0 release's live verification run. The P2-03
public→internal name-translation fix had landed for `zread` and
reader methods but missed `webSearch` and all 8 vision methods.

### Fixed
- **Z.AI `webSearch` capability no longer fails with a generic
  "MCP tool call failed" error.** `webSearch` was routing through
  the unresolving `callTool` path, which forwarded the public dotted
  name (`scoutline.zai.search.web_search_prime`) verbatim to UTCP —
  but UTCP registered the tool under the sanitized internal name
  (`scoutline_zai.search.web_search_prime`, with the manual-segment
  dots replaced by underscores). UTCP couldn't find the public name
  and the call failed. The fix routes `webSearch` through
  `callToolWithPublicCacheIdentity`, which resolves the public name
  to the internal UTCP identity on a cache miss — the same pattern
  already in use for `zread` and reader methods.
- **All 8 vision methods (`analyze_image`, `ui_to_artifact`,
  `extract_text_from_screenshot`, `diagnose_error_screenshot`,
  `understand_technical_diagram`, `analyze_data_visualization`,
  `ui_diff_check`, `analyze_video`) received the same fix.** They
  had the identical routing bug; they were equally broken but
  unexercised by the live suite unless `ZAI_TEST_ENABLE_VISION=1`
  was set. Fixing all 9 methods (webSearch + 8 vision) in one pass
  prevents the same bug class from surfacing later.

### Changed
- Three P0-03 baseline tests in `tests/mcp-live.test.js` updated to
  reflect the fixed state:
  - **"Normal Search via webSearch reports translation defect
    (P0-03 baseline)"** — was a negative test asserting the defect
    existed (expecting `webSearch` to throw with a name-mismatch
    error). Rewritten as **"Normal Search via webSearch returns a
    Z.AI result array (P2-03 regression)"** — a positive regression
    test asserting `webSearch` succeeds and returns an array. The
    stale negative structure should have been flipped when P2-03
    landed but wasn't.
  - **"includes expected core tools"** — search tool name corrected
    from `webSearchPrime` (camelCase) to `web_search_prime`
    (snake_case) to match what the Z.AI server actually exposes.
    Reader keeps `webReader` (camelCase — the server exposes reader
    under that exact name).
  - **"calls every discovered tool via mapped raw names"** — same
    snake_case correction for the search handler key + invocation.

### Verification

Build ✓; offline suite **1668/1668** passing (unchanged from 0.6.0
— the fix is live-gated); live run **6/6 passing** (3 Z.AI tests
that previously failed now pass; 2 MiniMax parity tests still pass;
1 discovery smoke test still passes). Public `scoutline.zai.*` raw
tool surface unchanged.

## [0.6.0] - 2026-07-21

The MiniMax direct-transport series lands ten commits across three
phases (A: foundation; B: adapter rewire; C: release verification).
The transitional `mmx-cli/sdk` runtime dependency is removed from
the Adapter's call path and replaced with two pure functions that
POST directly to the MiniMax Coding Plan endpoints. The SDK remains
installed as a devDependency so the live envelope-parity test can
compare the new transport against the legacy SDK for ongoing
regression coverage.

### Added
- `packages/scoutline/src/providers/minimax/coding-plan-client.ts`
  direct-transport module. Two pure functions (`fetchMiniMaxSearch`,
  `fetchMiniMaxVlm`) plus a shared `MiniMaxTransportDeps` shape
  mirror the existing `quota-client.ts` pattern. Owns HTTP-status
  error mapping (Layer 1) and `base_resp.status_code` error mapping
  (Layer 2). Sends `MM-API-Source: Scoutline` and
  `User-Agent: scoutline/<version>` headers.
- `convertToDataUri` in `packages/scoutline/src/providers/minimax/media.ts`.
  Performs the data-URI conversion the SDK used to do. Three branches:
  `data:` passthrough, HTTP fetch (30 s timeout via injected
  `setTimeout`, 50 MiB cap), local file read. MIME table mirrors the
  SDK's `IMAGE_MIME_TYPES` 1:1.
- Unified `MiniMaxTransportDeps` injection seam (replaces
  `sdkConstructor` + `quotaFetch`/`quotaSetTimeout`/`quotaClearTimeout`).
  Flows through `MiniMaxAdapterDependencies.transport` to all
  capabilities (search, vision, quota, diagnostics).
- `ProviderImageFetchResponse` type in `providers/types.ts`. Extends
  `ProviderQuotaFetchResponse` with `headers` and `arrayBuffer` for
  image-fetching transports.
- Optional `help` parameter on `TimeoutError` (strict superset of the
  previous signature; existing Z.AI callers unchanged).
- Layer T1 transport contract tests:
  `tests/minimax-coding-plan-client.test.js` (119 tests covering every
  HTTP status + every `base_resp` code, MIME matrix, sentinel
  message-integrity across all error paths).
- Adapter-level regression test in `tests/minimax-adapter.test.js` for
  the 2038 verification URL survival through `normalizeMiniMaxError`.
- Offline helper tests for the attestation script:
  `tests/attest-minimax-vision-helpers.test.js` (15 tests including a
  regression test for the manifest-manipulation bug discovered during
  live verification).
- Live envelope-parity fixture in `tests/mcp-live.test.js`. Compares
  direct-transport responses against the legacy SDK; verifies MiniMax
  does not echo `MM-API-Source` / `User-Agent` into response bodies.
  Gated behind `ZAI_LIVE_TESTS=1` + `MINIMAX_API_KEY`.
- `--refresh` flag on `scripts/attest-minimax-vision.mjs`. Re-issues
  attestations against a new implementation identity; refuses by
  default to prevent accidental overwrite; refuses `"fail"` state
  unconditionally.
- `scripts/lib/attest-manifest.mjs`. Pure manifest-manipulation
  helpers extracted from the attestation script for testability.

### Changed
- MiniMax Adapter rewired. `adapter.ts` calls `fetchMiniMaxSearch` /
  `fetchMiniMaxVlm` (direct transport) instead of constructing
  `MiniMaxSDK` instances. Three call sites updated; specialized-vision
  path inserts `convertToDataUri` between `resolveImageSource` and
  `fetchMiniMaxVlm`. `createMiniMaxDescriptor` consumes the unified
  `transport` seam.
- `normalizeMiniMaxError` preserves typed errors through the rewrap:
  `QuotaError` passes through (terminal retry preserved); `ApiError`
  message preserved (2038 verification URL survives); `AuthError` uses
  the 2-arg form (keeps `MINIMAX_API_KEY` in help text); `TimeoutError`
  uses `MINIMAX_TIMEOUT` help text (was `Z_AI_TIMEOUT`).
- MiniMax error code mapping tightened. `base_resp.status_code` 1028/1030
  (quota exhausted) now throws `QuotaError` (was `ApiError`); 1004
  (invalid key) → `AuthError` with `MINIMAX_API_KEY` keyName; 2038
  (real-name verification) → `ApiError(403)` with verification URL;
  1002/1039 (content filter) → `ApiError(400)`; 2061 (wrong plan) →
  `ApiError(403)`.
- MiniMax request headers changed: `MM-API-Source: Scoutline` (was
  `Minimax-MCP`); `User-Agent: scoutline/<version>` (was
  `mmx-cli/<version>`). Live envelope-parity fixture confirms MiniMax
  does not echo these into response bodies.
- `MINIMAX_VISION_IMPLEMENTATION_ID` bumped from `mmx-cli-sdk@1.0.16`
  to `scoutline-direct@0.5.0`. Both shipped attestations (`ui-artifact`,
  `diagnose-error`) re-pinned; `mappingRevision` values refreshed
  (Implementation ID participates in the SHA-256 digest, so all five
  revisions regenerated). Live re-attestation against the direct
  transport confirmed both operations still pass.
- `mmx-cli` moved from runtime `dependencies` to `devDependencies`.
  The direct transport owns the runtime path; the SDK remains for the
  live envelope-parity test. Exact-pin `1.0.16` preserved.
- Boundary test (`tests/provider-boundary.test.js`) enforces ZERO
  `mmx-cli/sdk` imports across the source tree (was: exactly one
  allowed in `sdk-client.ts`).
- Attestation script's `removeAttestationFromManifest` replaced with a
  brace-counting parser (handles nested objects inside `assertions`
  arrays; the previous regex corrupted the manifest on entries with
  nested `{...}`).
- Attestation script's `main()` calls a read-only `canFlipLiveState`
  precheck BEFORE writing (was: write first, check after — could leave
  a partial manifest on refusal).

### Removed
- `packages/scoutline/src/providers/minimax/sdk-client.ts` deleted.
  The `MMX_CONFIG_DIR` sentinel workaround disappears with it.
- `MiniMaxSdkPort` and `MiniMaxSdkConstructor` types removed from
  `providers/types.ts`.
- Two obsolete Adapter-layer scrubbing tests removed from
  `tests/minimax-adapter.test.js`. The raw-body-scrubbing invariant
  moved to the transport layer via T1 sentinel message-integrity
  tests at `tests/minimax-coding-plan-client.test.js`.

### Fixed
- `QuotaError` no longer downgraded to a retryable `ApiError(500)` by
  the Adapter's `normalizeMiniMaxError` rewrap. Exhausted-quota
  requests now terminate after one attempt instead of being retried.
- 2038 real-name-verification URL no longer stripped from the error
  message by the Adapter rewrap. Users hitting the China-platform
  verification requirement now see the actionable URL.
- `MINIMAX_API_KEY` name now appears in `AuthError` help text for
  MiniMax auth failures.
- `MINIMAX_TIMEOUT` now appears in `TimeoutError` help text for
  MiniMax timeouts (was hardcoded to `Z_AI_TIMEOUT`).

### Known Issues
- Three live-only Z.AI translation-defect baseline tests fail in
  `tests/mcp-live.test.js` (`includes expected core tools`,
  `Normal Search via webSearch reports translation defect`,
  `calls every discovered tool via mapped raw names`). These are
  pre-existing — unrelated to the MiniMax direct-transport work —
  and tracked in a separate follow-up ticket. Does not affect
  MiniMax-direct-transport behavior; targeting a `0.6.1` patch
  release once root-caused.

## [0.5.0] - 2026-07-20

The Cache Module Unification series lands three commits across two
parallel tickets (02: tool cache extraction from `ZaiMcpClient`; 03:
CLI surface + Doctor + documentation migration). The release gate
will promote this section to a versioned entry once the cohesive cold
review returns DELIVERED or DELIVERED WITH RESIDUAL RISK.

### Added
- `scoutline cache` command with `stats` and `clear` subcommands.
  `scoutline cache stats` prints the unified cache directory, status
  (enabled/disabled, TTL, size cap), and per-subdirectory entry count
  and total size for both the response cache and the tool discovery
  cache. `scoutline cache clear` deletes every file under `<root>/cache/`
  and `<root>/tools/` while preserving the directory shells (no
  directory-creation race on the next invocation) and reports the count
  and bytes freed. The orphaned legacy `~/.cache/zai-cli/` directory is
  never touched.
- One-line cache summary embedded in the `DiagnosticsReport` returned
  by `scoutline doctor` under the `cache.summary` field. The summary
  is formatted by the dispatcher from `cacheStats()` output and threaded
  through `DoctorDiagnosticsDependencies.cacheSummary`; the report
  builder only embeds it (L1 fix from the cold-critique).
- Unified on-disk cache layout: `~/.scoutline/cache/` (Provider
  responses) and `~/.scoutline/tools/` (MCP tool discovery) as sibling
  subdirectories under one root. Same convention on Linux, macOS, and
  Windows.
- Unified environment-variable surface: `SCOUTLINE_CACHE`,
  `SCOUTLINE_CACHE_TTL_MS`, `SCOUTLINE_CACHE_SIZE_MB`, and
  `SCOUTLINE_CACHE_DIR` control both caches.
- Extracted `src/lib/tool-cache.ts`. The tool-discovery cache that
  previously lived inline in `src/lib/mcp-client.ts` (`ZaiMcpClient`)
  is now its own module with its own enable check, versioned envelope,
  redaction-on-write, and TTL semantics. Consumed by `ZaiMcpClient`;
  the response cache never touches it.
- New `tests/tool-cache.test.js` covering the extracted tool-discovery
  cache and new `tests/cache-command.test.js` covering the
  `cache stats` / `cache clear` command surface (format helpers, exit
  codes, isolated `SCOUTLINE_CACHE_DIR`, doctor embeds the summary).

### Changed
- Cache directory renamed from `~/.cache/zai-cli/` (XDG-flavoured) to
  `~/.scoutline/` (dotfile). Both `cache/` and `tools/` live under one
  root on every platform.
- Cache environment variables renamed: the previous `ZAI_CACHE*` and
  the tool-cache-specific `ZAI_MCP_TOOL_CACHE*` / `ZAI_MCP_CACHE_DIR`
  are replaced by `SCOUTLINE_CACHE*`. Old names remain as silent
  lower-precedence aliases.
- All cache env reads are call-time (H1 fix). Module-load capture was
  removed so per-suite env mutations in tests remain observable.
  Affects `isCacheEnabled`, `getCacheTtlMs`, `getCacheSizeCapBytes`,
  and the tool-cache enable check.
- `cacheStats()` return shape extended with nested `responseCache`
  and `toolCache` sections. The previous top-level `entries` and
  `totalBytes` fields are removed; callers must read from the nested
  sections. `clearAllCaches()` returns `{ responsesCleared,
  toolsCleared, bytesFreed }`.
- The LRU eviction loop in `src/lib/cache.ts` scans `cache/` only and
  never deletes files under `tools/`. Eviction coupling between the
  two caches is now structurally impossible.
- Doctor's `DiagnosticsReport` carries an optional `cache` field. The
  field is present when the dispatcher supplies a `cacheSummary`
  through `DoctorDiagnosticsDependencies`; older callers that omit
  the dependency produce a report without the field (backward
  compatible).

### Removed
- `XDG_CACHE_HOME` consultation. The unified cache adopts the dotfile
  convention (`~/.scoutline/`) on every platform; the Linux-only
  XDG branch is gone.
- `ZAI_MCP_TOOL_CACHE*` independence. The tool cache no longer has its
  own enable/TTL env vars; `SCOUTLINE_CACHE*` controls both caches.
  Old names alias silently to the unified names. (The D3 granularity
  deviation in `src/lib/cache.ts` is preserved: setting `SCOUTLINE_CACHE=0`
  disables BOTH caches; the legacy `ZAI_MCP_TOOL_CACHE=0` alone still
  disables ONLY the tool cache so existing operator configurations
  keep working.)
- Top-level `entries` and `totalBytes` fields on `cacheStats()` output.
  Callers must read `responseCache.entries` / `toolCache.entries`
  (and the matching `totalBytes`) instead.

### Migration
- **Hard cut.** The new code never reads from `~/.cache/zai-cli/`.
  The directory is not migrated and not deleted; clean it up manually
  with `rm -rf ~/.cache/zai-cli/`.
- First invocation creates `~/.scoutline/cache/` and
  `~/.scoutline/tools/` fresh. Response cache entries start fresh
  (24h TTL); tool cache re-discovers on first call.
- Old `ZAI_CACHE*` / `ZAI_MCP_TOOL_CACHE*` / `ZAI_MCP_CACHE_DIR` env
  vars are silently accepted as lower-precedence aliases. An operator
  with `ZAI_CACHE=0` in their shell profile sees the same behaviour
  (caching disabled) with no warning. `SCOUTLINE_CACHE*` wins when
  both are set.
- Inspection and clearing: prefer `scoutline cache stats` and
  `scoutline cache clear` over manually deleting files. The CLI
  commands honour the unified env policy and never race with running
  invocations.

## [0.4.0] - 2026-07-20

### Added
- Provider-selected Reader Capability. `scoutline read` participates in the
  existing Provider selection order (explicit `--provider`, then
  `SCOUTLINE_PROVIDER`, then default `zai`). The Z.AI descriptor advertises
  the `reader` Capability and the Z.AI Reader Adapter
  (`src/providers/zai/reader.ts`) supplies it through a typed
  `executeReaderOperation` wrapper over `executeProviderOperation`
  (`src/lib/execution.ts`). MiniMax does not advertise the Capability;
  selecting MiniMax (explicitly or via the environment) for `read` returns
  `UNSUPPORTED_CAPABILITY` before descriptor configuration, Adapter creation,
  credential resolution for use, cache identity, or transport construction,
  with no implicit Z.AI fallback.
- Schema-version-1 Reader result envelopes. Content reads return
  `{schemaVersion, url, finalUrl, title, content, contentFormat, truncated,
  originalContentLength}` (with optional `metadata` and `external` when the
  Provider returns them). Extract reads (`--extract code|links|tables|
  headings`) return `{schemaVersion, url, finalUrl, mode, items, truncated,
  originalItemCount}`. The four extract modes and their item shapes are
  unchanged from v0.2; only the outer envelope is new. The total decoder
  starts from `unknown`, rejects malformed values without throwing, and
  preserves `metadata`/`external` verbatim when present.
- URL rewrite observability. The Provider-side URL rewrite (today: gist
  URLs to their raw form) is recorded as the `finalUrl` field on every
  Reader envelope. The v0.2 stderr rewrite notice is removed; the signal
  now lives in the result. The rewrite is idempotent on URLs already
  ending in `/raw` and preserves fragments.
- Reader cache namespace
  `v2.reader-reader-fetch.<provider>.<credential-hash>.<request-hash>.json`,
  where the credential hash is the full lowercase SHA-256 hex digest of
  the Adapter-resolved credential and is never re-hashed by cache code.
  The canonical request URL is the **rewritten** URL so two requests that
  normalize to the same fetched URL (e.g. `gist.github.com/<id>` and
  `gist.github.com/<id>/raw`) share one cache entry. Legacy v0.2 Z.AI
  cache entries remain readable **read-only** — their key is reconstructed
  from the same Adapter-resolved credential using the exact v0.2 args-
  order algorithm (the Adapter never sends `no_cache`, so `--no-cache`
  entries written by v0.2 — if any — are intentionally unreconstructible;
  the contract requires `--no-cache` to perform no reads or writes).
  `--no-cache` performs no reads or writes. Injected credentials drive the
  fingerprint and legacy-key construction; ambient environment is never
  reread.
- Encoded MCP error taxonomy for Reader operations, recognized before
  success parsing through the shared `classifyEncodedMcpError` helper
  factored out of `repository.ts` in 0.3.0 (`src/providers/zai/encoded-error.ts`).
  Exhausted WebReader quota (code `1310` or explicit exhausted-limit
  meaning) surfaces as a normalized `QUOTA_ERROR` 429 and is terminal;
  transient 429/5xx and a malformed envelope retry once; auth 401/403 and
  other 4xx are terminal. Raw Provider body, reset metadata, and error-
  text strings are discarded. The P6-04A/B/C corrections (code 1310 wins
  regardless of status; "rate limited" excluded; "limit reached/exceeded"
  included; 403 → `AUTH_ERROR` status 403 exact; 5xx retryable) apply to
  Reader for free.
- Descriptor-derived `DiagnosticsReport` inventories extended to Reader.
  `reader` appears under `zaiOnlyCapabilities` while still participating
  in selection, and Doctor help names MiniMax as unsupported for `read`.
- A fake second Reader Adapter conformance suite under
  `tests/helpers/fake-adapter.js` and `tests/reader-conformance.test.js`
  that proves the seam without making MiniMax claim support. The fake
  Adapter is registered under the `"zai"` ID because production
  `parseProviderId` rejects unknowns — this proves the dispatcher branches
  on descriptor metadata and Adapter handles, never on Provider ID itself.
  The matrix asserts byte-identical public stdout across content × extract
  × {data, json, pretty, compact}.

### Changed
- **`scoutline read` data-mode success payloads are intentionally
  breaking.** This release replaces the v0.2 raw content string for
  content reads and the bare JSON array for extract reads with the
  schema-version-1 contract. The migration table:

  | Read shape | v0.2 (legacy, now obsolete) | v1 (current) |
  | --- | --- | --- |
  | Content read (default) | Raw content string | `{schemaVersion, url, finalUrl, title, content, contentFormat, truncated, originalContentLength}` |
  | Extract read (`--extract <mode>`) | Bare JSON array of items | `{schemaVersion, url, finalUrl, mode, items, truncated, originalItemCount}` |

  Any consumer that did `scoutline read URL > file.md`, `scoutline read
  URL | jq -r .content`, or `scoutline read URL --extract code | jq -c .[]`
  against v0.2 output must switch to the v1 envelope.
- Output modes for `read` results are intentionally asymmetric with `repo`
  because Reader content is naturally prose:
  - `data` emits the schema-version-1 envelope object (content or extract).
  - `json` and `pretty` emit the standard `{success, data, timestamp}`
    envelope (indent 0 for `json`, indent 2 for `pretty`).
  - Text-oriented modes (`compact`, `markdown`, `refs`, `tty`) emit the
    `content` string directly for **content reads** (prose presentation);
    they fall back to the JSON envelope for **extract reads** because
    extracted items are data, not prose. (`repo` always supplies JSON
    fallback because every `repo` result is structured data.)
- The v0.2 URL rewrite **stderr notice is removed**. The same signal now
  lives on the `finalUrl` field of every Reader envelope. Scripts that
  parsed the stderr notice must read `finalUrl` from the v1 result.
- The `--full-envelope` flag is **silently deprecated**. It is still
  accepted for compatibility but has no effect and emits no warning: the
  envelope is always returned at v1. The deferred decision to add a
  one-time deprecation notice in a future release is recorded in the
  reader-migration-core-flows artifact.
- `--max-chars` is **ignored on extract reads.** Content reads truncate
  the envelope's `content` (set `truncated: true` and preserve
  `originalContentLength`); extract reads report `originalItemCount`
  instead because truncating a code block or link list mid-item would be
  harmful. `--max-chars` never invokes a model — it is post-normalization
  projection only.
- The static `commands/read.ts` Module is now a thin read handler: parse-
  level validation (URL scheme, `--extract` mode), `executeReaderOperation`
  invocation, schema-v1 envelope projection (`--max-chars` content
  truncation, `--extract` slicing), and output-mode presentation. Provider
  selection (explicit `--provider`, `SCOUTLINE_PROVIDER`, default Z.AI),
  the capability support gate, the configured-but-unconfigured check, and
  Adapter creation live in `src/index.ts`. Direct `ZaiMcpClient`
  construction/close, raw WebReader name resolution, URL rewrite, response
  parsing, cache/retry policy, and close lifecycle have moved to the Z.AI
  Reader Adapter. Reader has no Explorer module — a single fetch does not
  need one; projection lives in the thin handler.
- `ZaiMcpClient.webRead` TypeScript return type widened from `Promise<string>`
  to `Promise<ReaderRawResponse>` (`ReaderRawObjectResponse | string`). The
  characterization probe proved the runtime shape was always the union;
  the v0.2 type was a lie. The package's `main` entry is the CLI dispatcher
  and does not re-export `ZaiMcpClient` or `webRead`, so external consumers
  are unaffected unless they deep-import `scoutline/dist/lib/mcp-client.js`
  (a discouraged pattern). Internal callers were migrated: the Reader
  Adapter uses `callToolRaw` directly and `commands/tools.ts` uses
  `callToolRaw`; zero `.webRead(` call sites remain in `src/`. The
  `webRead` wrapper itself stays on `ZaiMcpClient` for raw-tool callers
  (`scoutline.zai.reader.webReader` via `tools` / `tool` / `call`).
- The shared encoded-MCP error classifier (`src/providers/zai/encoded-error.ts`)
  introduced in 0.3.0 is reused by the Reader Adapter. The Reader migration
  consumed the P6-04A/B/C corrections for free with zero changes to the
  classifier; `repository.ts` and `reader.ts` share one helper.

### Out of scope (not added)
- MiniMax Reader Adapter implementation. MiniMax still does not advertise
  `reader`; an explicit MiniMax `read` fails closed with
  `UNSUPPORTED_CAPABILITY`.
- mmx-cli/sdk replacement (still pinned to `1.0.16` for the MiniMax
  Search/Vision transport).
- Removing the deprecated `--full-envelope` flag.
- Future `--max-items` truncation policy for extract reads.
- Automatic summarization or an implicit `--summarize` mode.
- Reopening P5 specialized Vision attestation state.

## [0.3.0] - 2026-07-20

### Added
- Provider-neutral repository exploration. `scoutline repo search`,
  `scoutline repo read`, and `scoutline repo tree` participate in the
  existing Provider selection order (explicit `--provider`, then
  `SCOUTLINE_PROVIDER`, then default `zai`). The Z.AI descriptor
  advertises the `repository-exploration` Capability and the Z.AI
  Repository Adapter supplies it through a Provider-neutral Explorer
  (`src/commands/repository-explorer.ts`) plus shared
  `executeRepositoryOperation` (`src/lib/execution.ts`). MiniMax does not
  advertise the Capability; selecting MiniMax (explicitly or via the
  environment) returns `UNSUPPORTED_CAPABILITY` before descriptor
  configuration, Adapter creation, credential resolution for use, cache
  identity, or transport construction, with no implicit Z.AI fallback.
- Schema-version-1 structured `repo` successes (`RepositorySearchResult`,
  `RepositoryFileResult`, `RepositoryTreeResult`) with strict request
  defaults: Search carries `language: "en" | "zh"`, Directory root is
  `path: ""`, File paths are non-root, repeated and trailing `/`
  collapse, leading `./` is normalized on File, and actual `.`/`..`
  segments, backslashes, and ASCII control characters are rejected.
  Provider sibling order and Search excerpt order are preserved.
- Deterministic, local `--max-chars` projection. `--max-chars` never
  invokes a model. Absent, zero, or negative means no truncation.
  `repo search` applies one total budget across `excerpts[].text` in
  Provider order, truncates the final retained excerpt with the existing
  ellipsis rule, and omits later excerpts. `repo read` truncates only
  `content` and preserves `originalContentLength`. `repo tree` is never
  character-limited. The flag is post-normalization projection — it
  never enters the Provider request or cache identity.
- Repository cache namespace
  `v2.repository-exploration-<operation>.<provider>.<credential-hash>.<request-hash>.json`,
  where the credential hash is the full lowercase SHA-256 hex digest of
  the Adapter-resolved credential and is never re-hashed by cache code.
  Legacy v0.2 Z.AI cache entries remain readable **read-only** — their
  key is reconstructed from the same Adapter-resolved credential using
  the exact v0.2 algorithm, and a valid hit is written through to the
  new key without rewriting, migrating, or deleting the legacy file.
  `--no-cache` performs no reads or writes. Injected credentials drive
  the fingerprint and legacy-key construction; ambient environment is
  never reread.
- Encoded MCP error taxonomy for repository operations, recognized
  before success parsing. Exhausted ZRead quota (code `1310` or explicit
  exhausted-limit meaning) surfaces as a normalized `QUOTA_ERROR` 429
  and is terminal. Transient 429 / 5xx and a malformed envelope retry
  once. Auth 401/403 and other 4xx are terminal. Raw Provider body,
  reset metadata, and error-text are discarded.
- Best-effort per-attempt transport close. Each `operation.invoke`
  creates a fresh ZRead client with internal cache and retry disabled
  and best-effort closes it once in `finally`, bounded by the existing
  2000 ms semantic. Close rejection or timeout never replaces a
  successful result or masks a primary failure. Cache hits construct
  and close no transport.
- Descriptor-derived `DiagnosticsReport` inventories. `sharedCapabilities`
  is the intersection across built-in Provider capabilities; `zaiOnlyCapabilities`
  is Z.AI support minus the union of every other built-in Provider.
  `repository-exploration` therefore appears under Z.AI-only while still
  participating in selection, and Doctor help names MiniMax as
  unsupported for `repo`.
- A fake second Repository Adapter conformance suite under
  `tests/helpers/fake-adapter.js` and `tests/repository-conformance.test.js`
  that proves the seam without making MiniMax claim support, plus an
  integrated legacy-cache, retry, transport, close, selection, and
  credential-clean test matrix.

### Changed
- **`scoutline repo` data-mode success payloads are intentionally
  breaking.** This release replaces the v0.2 raw-string Search/File
  returns and the depth-dependent raw Tree/deep-snapshot shape with the
  schema-version-1 contract. Any consumer parsing the v0.2 raw text or
  the v0.2 split-depth Tree shape must switch to the v1 fields. The
  raw `scoutline.zai.*` namespace remains available for callers that
  need the legacy grammar; it is not wrapped in the v1 envelope.
- Output modes for `repo` results:
  - `data` emits the raw schema-version-1 value as plain JSON (no envelope).
  - `json` and `pretty` emit the standard `{success, data, timestamp}`
    envelope (indent 0 for `json`, indent 2 for `pretty`).
  - Text-oriented modes (`compact`, `markdown`, `refs`, `tty`) receive
    the JSON fallback — the same value as `data` mode — because `repo`
    supplies no per-mode prose presentation override.
  Root Tree path is `""` and Tree is structured at every depth
  including depth 1.
- Search default `language` is `"en"`; pass `--language zh` for Chinese.
  File paths must be non-root; canonical paths normalize leading and
  trailing separators, collapse repeated `/`, and reject actual `.`/
  `..`, backslashes, and ASCII controls. Percent escapes are never
  decoded — they remain literal characters in the canonical path.
- The static `commands/repo.ts` Module is now a thin command routing
  layer: parse-level validation, dispatch table, Explorer invocation,
  and `CommandResult` wrapping. Provider selection (explicit
  `--provider`, `SCOUTLINE_PROVIDER`, default Z.AI), the capability
  support gate, the configured-but-unconfigured check, and Adapter
  creation live in `src/index.ts`. Direct `ZReadMcpClient`
  construction/close, raw ZRead name resolution, response parsing,
  cache/retry policy, and close lifecycle have moved to the
  Provider-neutral Explorer, shared execution, and the Z.AI Repository
  Adapter.
- Specialized MiniMax Vision mappings remain independent and conformance-
  gated; they are not claimed complete by this release. The conformance
  registry, attestation workflow, fallback behavior, and the `vision.diff`
  / `vision.video` Z.AI-only scope are unchanged.

### Out of scope (not added)
- MiniMax repository implementation.
- Reader migration.
- Automatic summarization or an implicit `--summarize` mode.
- Dynamic Provider loading or external Adapter packages.
- Implicit Z.AI fallback for an unsupported Provider.
- Reopening P5 specialized Vision attestation state.

## [0.2.0] - 2026-07-18

### Added
- Provider selection (`--provider <zai|minimax>` / `SCOUTLINE_PROVIDER` /
  default `zai`) for shared capabilities: `search`, `vision analyze`,
  `quota`, `doctor`. Unknown or empty values fail with `VALIDATION_ERROR`
  before any Provider invocation; credentials never participate in selection.
- MiniMax Token Plan Provider Adapter. Supports Search, general single-image
  Vision (`vision analyze`), normalized quota, and Provider diagnostics.
  Implemented on top of the transitional `mmx-cli/sdk@1.0.16` for Search and
  Vision, with a narrow Adapter-local transport for quota. Configured via
  `MINIMAX_API_KEY`, `MINIMAX_REGION` (`global` default, `cn`), and an
  optional `MINIMAX_BASE_URL` HTTPS override.
- `quota` command returns a schema-version-1 normalized `QuotaDashboard`
  (ADR-0001). Default mode reports the effective Provider; `--all-providers`
  queries every configured Provider in registry order with settled
  collection, preserves successful entries, and exits 1 when any Provider
  fails.
- `doctor` command returns a schema-version-1 `DiagnosticsReport` listing
  every built-in Provider with its configured state, declared Capabilities,
  and probe status. Probes every configured Provider unless `--no-tools` is
  supplied. Z.AI connectivity uses MCP tool discovery; MiniMax connectivity
  uses a raw single-attempt quota probe.
- Provider-partitioned cache keys (`v2.<capability>.<provider>.<credential-hash>.<request-hash>.json`).
  Legacy `zai-cli` cache entries remain readable for Z.AI as Adapter-owned
  candidates; old entries are never migrated or deleted.
- Recursive, case-insensitive credential redaction at every outward
  boundary: output, errors, diagnostics, quota failures, cached metadata,
  and fatal shell errors. Covers `Z_AI_API_KEY`, `ZAI_API_KEY`,
  `MINIMAX_API_KEY`, Bearer / `x-api-key` values, and embedded credential
  strings.
- Specialized MiniMax Vision conformance registry and attestation workflow.
  Five operations (`ui-artifact`, `extract-text`, `diagnose-error`,
  `diagram`, `chart`) have dedicated prompt-composition modules with
  offline-conformance fixtures, generated SHA-256 mapping revisions, and a
  per-operation live attestation script. Two operations (`ui-artifact`,
  `diagnose-error`) are live-attested and enabled at runtime; the remaining
  three are offline-pass but pending live conformance.

### Fixed
- Raw Provider response bodies no longer leak to public error output.
  Adapter error normalization, MCP init paths, and Code Mode init paths
  now surface clean typed messages while preserving error codes and status
  for retry classification.
- `ZAI_API_KEY` alias fully honored by the Z.AI adapter (was only accepted
  by `lib/config.ts`; the adapter read `Z_AI_API_KEY` exclusively).
- Provider selection default (`zai`) no longer consults credentials or
  descriptors (FR-003 compliance). The "is configured?" check moved to
  the dispatch layer.
- Missing credentials throw `ConfigurationError` (exit 3) instead of
  `AuthError` (exit 1). `AuthError` is reserved for Provider-rejected
  credentials (401/403).
- Retry classification corrected: HTTP 404 is terminal (was retried as
  500); unexpected-system errors map to positive 500 (was negative -500,
  which escaped retry).
- Injected `MainDependencies.env` credentials properly redacted (was
  reading ambient `process.env` only).
- Invalid `--count` values rejected with `VALIDATION_ERROR` before provider
  resolution or credential checks. `--count` without a value is an error.
  Uses `Number.isSafeInteger`.
- Offline test suite makes zero network calls regardless of ambient
  credentials (NFR-001 compliance).
- Pre-invocation errors (invalid provider, invalid output mode) respect
  the requested output format.
- `TimeoutError` preserves original duration when rewrapped by adapters.

### Changed
- Quota output is now a schema-version-1 normalized `QuotaDashboard`
  (ADR-0001). Provider-specific quota fields (Z.AI `usageDetails`,
  `nextResetTime` shape; MiniMax `model_remains`, `end_time`,
  `weekly_end_time`) no longer cross the Interface. The previous
  Z.AI-specific quota payload is replaced — this is a deliberate
  machine-readable compatibility change. See `docs/adr/0001-normalize-provider-quota-output.md`.
- Z.AI Search public tool names resolve through `scoutline.zai.*` and use the
  Adapter's name-translation fix; the previous UTCP internal sanitized names
  (`web_search_prime` and similar) are reachable only via the raw
  `scoutline call` flow.

## [0.1.0] - 2026-07-16

### Added
- Scoutline CLI for visual media, web, and repository source investigation.
- Provider-qualified Z.AI raw-tool namespace: `scoutline.zai.*`.
