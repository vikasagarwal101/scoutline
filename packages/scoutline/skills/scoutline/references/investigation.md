# Investigation & Judging

`scoutline investigate` covers the deterministic local EvidencePack pipeline,
claim corroboration (`--verify`), and three **EXPERIMENTAL** structured modes
(`--requirements`, `--workflow`, `--caller-request`).

## Local EvidencePack Pipeline (`investigate <question>`)

Plans sub-queries, fans out search, merges by Fusion, reads top sources, and
extracts deterministic passages into an `EvidencePack` (`schemaVersion: 1`). No
provider-side research job runs. Agent-synthesis is the default (pack is data;
text output modes fall back to JSON). `--synthesize` is an additive-only Z.AI
chat brief (ignores `--provider`; attaches `brief` after pack assembly).

- **Sub-query planning precedence**: explicit pipes (`|`, escape literal with `\|`, max 8) > `--context <path>` (local notes file, max 256 KiB; the file stays local, while its derived sub-query strings are sent to search providers) > deterministic templates (deduped, capped at 5).
- **Cost & Reader selection**: bills `N sub-queries × M arms` searches + up to `K` sources (`--sources`, default 5); per-source Reader retries and cross-provider fallback can bill more than one read per source. `--provider` pins search arms only; per-source reads walk configured `reader`-capable suppliers in registry order and fall back across them by default. `--no-fallback`, `SCOUTLINE_NO_FALLBACK=1`, or `config.fallbackEnabled: false` keeps only the initial Reader (preserving same-provider retries) in both plain and `--verify` modes.
- **Partial degradation**: unread sources land in `coverage.unread` (`no-reader-supplier`, `reader-failed:<code>`). On fan-out, `coverage.arms` records each arm (`ok` or `dropped` with a closed reason code); a dropped arm is exit `0` while at least one arm succeeds (`coverage.armsUsed` keeps the planned count, so check `coverage.arms`).
- **Budget & rejected flags**: `--max-chars` trims passages first and late sources last; once one source or none is left, whole passages take over as far as the budget allows while preserving at least as much quoted text. This applies to plain packs. `--verify` keeps the ladder's trimmed passages. The projection carries `compaction: { budget, ref }` (recover full pack via `scoutline history show <ref>`). `--depth`, `--arms`, `--budget-tokens`, and `--context-stdin` fail fast with `VALIDATION_ERROR` by design.

## Claim Verification (`investigate --verify`)

Treats the positional argument as a STATEMENT of up to 8 sentence-claims (`|`
is literal text; a 9th fails with `VALIDATION_ERROR`). Mutually exclusive with
`--context`. Each claim is searched verbatim and matched deterministically to
extracted passages (`verdict`: `corroborated`, `contradicted`, or `unresolved`).

**Match grades**: every evidence pointer emitted by `investigate --verify` is
`anchored` or `hint` (legacy packs saved before this change may omit `match`).
`anchored` means the passage carries the claim's opening term and capitalized
names, every numeric literal of the claim as a whole literal, and a strict
majority of the claim's non-copula terms; `hint` is any lesser term overlap.
Only anchored passages decide a verdict — a claim with hint pointers alone is
`unresolved`, with the hints kept as citable leads. Generic word overlap, a wrong
opening term or capitalized name, or a wrong number cannot corroborate or
contradict (a lowercase non-opening term is only weighed by the majority rule).

**Hint-grade disclosure**: both verdicts are lexical hints, not entailment.
`contradicted` only means an anchored passage carries a fixed-list negation cue;
use `negationCues` (anchored passages only) and the evidence pointers to judge
semantically. `--max-chars` never cuts claim text or verdicts (evidence pointers
drop last, whole).

## Requirements Mode (`investigate --requirements`, EXPERIMENTAL)

`scoutline investigate --requirements <path|->` or `--requirements-json '<json>'`
runs the requirements-driven engine (`kind: "requirements-investigation"`):
unknown keys/declarations reject before any acquisition. Returns accepted-only
`data`, per-field `outcomes`, `evidence` with original/display digests, physical
HTTP accounting, and `resultSha256`. Mutually exclusive with positional
question and `--verify`/`--synthesize`/`--context`/`--sources`/`--max-chars`.

- **Executable supplier subset**: `tavily`, `exa`, `firecrawl`, `linkup`, `spider` (serving both search and reader over an injected transport). Selection keeps standard precedence (`--provider > SCOUTLINE_PROVIDER > routing > quota-ranked > zai` compatibility default, snapshot-sensitive); any resolved supplier outside the subset fails closed without rerouting.
- **Physical ceiling & quota refresh**: acquisition, judge, and an observing producer share one finite physical-dispatch ceiling (`SCOUTLINE_REQUIREMENTS_MAX_PHYSICAL` may lower it to `1..48`, never raise); an opaque injected producer leaves its count unknown. After returning complete or partial results (even if a trailing `--save` fails), due quota refresh may contact configured quota-capable providers whose snapshot is stale or missing unless `--isolated` is passed ([process isolation](https://github.com/vikasagarwal101/scoutline/blob/main/docs/configuration.md#process-isolation---isolated)); preflight/error/interrupted runs suppress it.
- **Redirect boundary**: acquisition refuses redirects on the supplier API hop; remote Readers control content-URL DNS resolution and redirects.
- **Oversize sources.** An unresolved field can report `evidence_oversize` in place of `exhausted`
  when at least one scoped URL was attempted and every attempted scoped URL
  was rejected for exceeding the per-document byte ceiling. Retained scoped
  evidence, evidence judged relevant, a failed read or search in scope, or no
  attempted scoped URL keeps the existing reason. Shared queries and URLs with no
  recorded origin count for every field. Field-specific queries count for
  their own field. `coverageNotes` lists rejected URLs and sizes. A later
  caller round can retry a rejected lead and report the new result.

## Workflow Mode (`investigate --workflow`, EXPERIMENTAL)

`scoutline investigate --workflow <file|->` runs ONE reviewed v3 consumer
workflow from a bounded JSON document (`<= 1 MiB`), exact envelope
`{ "schemaVersion": 1, "kind": "...", "request": {...} }`. Unknown keys/kinds
reject before any runtime construction; mutually exclusive with positional
question, `--requirements*`, `--caller-request*`, and plain-mode controls.

### Workflow Kinds & Judge Consent Gating

| Kind | Behavior & Judge Consent Gating |
| --- | --- |
| `comparison` | At most three cells total (entities × dimensions); include `{entity}` exactly once per dimension question. See `scoutline investigate --workflow --help` for a runnable request. **Consent-gated** semantic judging (`SCOUTLINE_JUDGE*` / `judge.*`); without consent, deterministic checks only and unresolved cells yield an honest partial (exit `1`). |
| `monitor` | One explicit monitoring tick against caller-owned `stateRoot`. **Consent-gated** when semantic proof is needed; exits `2` on late-commit rejection. |
| `extraction` | Structured extraction over retained `Version:`/`License:` release-manifest text (`claimedUrl` is unverified attribution). Dispatches and counts zero searches (`usage.searches: 0`; physical acquisition remains `0`). Candidate judgments route **ONLY** through the authorized runtime judge (**consent-gated**; caller-supplied `judgeTransmission`/`authorizedRuntimeJudge` are rejected). Without consent, returns an honest partial (exit `1`). |
| `audit` | Literal implementation claims against one pinned commit of an **existing local repository** via bounded local Git object reads only (no fetch, no hooks, no shell, no provider/judge runtime). Reports incomplete coverage if the read deadline is reached. |
| `resolution` | Evidence-backed selection between **2 or 3 competing claims** about one caller-declared `question` and optional `scope` map, on any subject (`request.schemaVersion: 2`; each alternative is `{ id, claim, source? }`). Every claim is classified `supported`/`refuted`/`disputed` on the same retained evidence; one is selected only when it alone is supported, every other claim is positively refuted and each declared `source` was read and assessed. Anything else is an honest partial (exit `1`) keeping every claim and gap. Request version 1 is rejected with `VALIDATION_ERROR` and migration help before any runtime, search, read or judge work. See `scoutline investigate --workflow --help` for a runnable request. **Consent-gated** semantic runtime: without judge consent every claim stays unresolved. |

Each row in `parse.fields[]` describes one bound field. A proposed row contains a candidate value even if a sibling abstains. A missing row reports `absent` or `unsupported-value`. An ambiguous row reports `conflicting-values`, `repeated-identical`, or `unsupported-value`.

- **Integrity digests**: verify `resultSha256` over UTF-8 bytes of `JSON.stringify` of the delivered redacted object with its own `resultSha256` field removed (a `comparison` `engine` object carries its own digest computed the same way).
- **Exit codes & post-run refresh**: `0` complete, `1` honest partial, `2` monitor late-commit rejection, `130` interrupted (`cancelled: true`, `stopReason: "cancelled"` where earned). Completed workflows with provider acquisition can trigger ordinary due quota refresh outside the attempt ledger.

## Caller-Assisted Investigation (`investigate --caller-request`, EXPERIMENTAL)

`investigate --caller-request <file|->` or `--caller-request-json '<json>'`
executes one of five closed `schemaVersion: 1` operations (`schemaVersion: 2`
responses; cursors remain `1`):

- **`start` / `continue`**: explicit bounded rounds over the retained requirements engine using the same executable suppliers, provider precedence, judge consent pair, and shared physical ceiling as `--requirements`. New `start` IDs match `[A-Za-z0-9_-]{1,64}` (continuation/replacement IDs keep the 128 UTF-8 byte cap); `continue` validates `expectedRevision`; proposals bind only to current accessible redacted evidence; duplicate content requires an exact `evidenceId`.
- **`inspect` / `readEvidence` / `delete`**: offline and credential-free, reading local config only for redaction (no judge activation or HTTP). Corrupt, unreadable, or unsafe colliding secret bases refuse before deletion.
- **Destination & redaction safety**: URL leads and caller reader callbacks reject local hostnames and non-public/special-use IP literals (qualified synthetic fixture domains allowed). `maxChars` bounds paging (`1024..65536`; mutating headers `>= 8192`). Changed secret bases invalidate old cursors. Display redaction does not scrub original retained private bytes.
- **Interrupted or committed-view recovery**: an interrupt during the quota-snapshot read of `start` or `continue` reports `USER_CANCELLED` on stderr and exits `130` before dispatch. A late interrupt exits `130` without undoing a committed round (`invocationCancelled` + `retainedStopReason`). If a result-dependent view fails after commitment (`Caller round committed; do not repeat the mutation.`), parse the JSON `help` selector and inspect that retained record with `schemaVersion: 1` (`collection: "outcomes"`) — **never retry `start`**.

## Judge Operations, Partials & Compatibility (EXPERIMENTAL)

Configure judge route, model, API key, and consent via
[`references/setup.md`](setup.md#investigation-judge-setup) (or see the
[configuration guide](https://github.com/vikasagarwal101/scoutline/blob/main/docs/configuration.md#investigation-judge)).

### Handling Structured Partials (Exit 1)

- On `investigate --requirements` and `investigate --workflow`, **exit 1 is a valid structured partial on stdout**, not an error crash (preflight and validation failures emit error JSON on stderr instead).
- Common partial causes: judging disabled (missing `SCOUTLINE_JUDGE_TRANSMIT=1` / `transmitConsent: true`), indeterminate judgment (`support_unknown` inside the `[0.1, 0.9]` trial band or `null` classifications), a `--requirements` value field with no extractor configured, no proven `resolution` selection (a competing claim not positively refuted, or a declared `source` unread, unassessed or of unknown relevance), or incomplete coverage/deadline (`audit`).
- An unresolved classification field reports `judge_budget_exhausted` when
  the shared `limits.maxJudgeAttempts` cap prevents judgment on its
  current retained evidence. Specific reasons such as a judge failure,
  deadline, unresolved dependency, or unmet counterevidence round take precedence.
- If the CLI prints `semantic judging disabled` on stderr, effective judge transmission was off and an eligible semantic field remained unresolved. The notice does not change structured stdout.
- **What agents should do**: parse the stdout JSON (`status`, `outcomes` / `cells` / `report` / `resolution`, `evidence`, `usage`, `stopReason`). Use accepted fields and report unresolved/indeterminate reasons to the caller — **do not blindly retry the same command**.

### Experimental Status & No-Fallback Behavior

- **No fallback**: judging uses `maxAttempts: 1` and `allowFallbacks: false`. A missing key under consent, an invalid higher-priority env var, an out-of-catalog/retired model, or a rejected response model identity fails closed rather than falling back to another route or model.
- **Experimental profiles**: non-default OpenRouter profiles (Liquid, Baseten, Nace, Perplexity) are **EXPERIMENTAL** — metadata-pinned and offline-tested against fixed response snapshots. All profiles share uncalibrated trial thresholds (`>= 0.9` true, `<= 0.1` false, between unknown). Fake-HTTP fixtures never establish live account access or semantic accuracy.

### Dated Operation Compatibility Summary (2026-12-03)

Live observation run on `main` at `72be367` with explicit consent ([dated receipt](https://github.com/vikasagarwal101/scoutline/blob/main/docs/configuration.md#observed-judge-operation-compatibility-2026-12-03)); observations apply only to the pinned snapshots and tested cases that day, not as general guarantees:

| Route | Request Model | Pinned Snapshot | Claim (`--requirements`) | Candidate (`--workflow` `extraction`) |
| --- | --- | --- | --- | --- |
| `openrouter` | `typesafe/jev-1.14` | `typesafe/jev-1.14-20261014` | Pass (`supportsClaim: true`) | Complete, accepted |
| `typesafe` | `jev-1.14.0` | `jev-1.14.0` | Pass (`supportsClaim: true`) | Complete, accepted |
| `openrouter` | `nace-ai/drex-v1.5` | `nace-ai/drex-v1.5-20261009` | Pass (all true) | Complete, accepted |
| `openrouter` | `perplexity/pplx-decider-v1.2` | `perplexity/pplx-decider-v1.2-20261016` | Pass (all true) | Complete, accepted |
| `openrouter` | `liquid/d1.2` | `liquid/d1.2-20261116` | Pass (`supportsClaim: true`) | Indeterminate (`support_unknown`, `rawSupport` 0.811) |
| `openrouter` | `baseten/joey-1` | `baseten/joey-1-20261029` | All `null` | Indeterminate (`support_unknown`, `rawSupport` 0.402) |

Retired profiles (`liquid/d1`, `liquid/d1.1`, `perplexity/pplx-decider-v1.3:free`,
`perplexity/pplx-decider-flash-v1.3:free`) are historical and rejected. Other
catalog models were not exercised in that run and have no live observation.
