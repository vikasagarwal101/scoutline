# Setup & Configuration

Configure provider credentials, onboarding preferences, and Investigation Judge
access through environment variables, `scoutline config`, or interactive
`scoutline init`.

When no search provider is configured and neither `--provider` nor
`SCOUTLINE_PROVIDER` is set, `search` and the plain, requirements-mode,
caller-assisted (`start`/`continue`), and workflow (`--workflow`
comparison/monitor/resolution) `investigate` paths report a setup hint before provider
dispatch. Request and contract validation still runs first. Under the same
conditions, `doctor` shows the hint and retains its provider matrix (with or
without `--no-tools`).

## Provider API Keys

Set the matching environment variable for one or more providers (or store keys
via interactive `scoutline init`). Precedence per provider is: canonical env var
> legacy env alias (`ZAI_API_KEY` for `Z_AI_API_KEY`) > file key in
`~/.scoutline/config.json` (`providers.<id>.apiKey`).

| Provider | Environment Variable | Signup / Keys | Capabilities |
| --- | --- | --- | --- |
| Z.AI (default) | `Z_AI_API_KEY` | <https://z.ai/manage-apikey/apikey-list> | Search, Reader, Vision, Repo, Raw MCP, Code Mode, Quota, Diagnostics |
| MiniMax Token Plan | `MINIMAX_API_KEY` | <https://platform.minimaxi.com/user-center/basic-information/interface-key> | Search, Vision, Quota, Diagnostics |
| Tavily | `TAVILY_API_KEY` | <https://app.tavily.com/home/api-keys> | Search, Reader, Crawl, Map, Research, Quota, Diagnostics |
| Exa | `EXA_API_KEY` | <https://dashboard.exa.ai> | Search, Reader, Research, Diagnostics |
| Brave | `BRAVE_SEARCH_API_KEY` | <https://api.search.brave.com/app/subscriptions> | Search (web/news/video), Quota, Diagnostics |
| Firecrawl | `FIRECRAWL_API_KEY` | <https://www.firecrawl.dev/signin> | Search, Reader, Crawl, Map, Quota, Diagnostics |
| Parallel AI | `PARALLEL_API_KEY` | <https://parallel.ai> | Search, Reader, Research, Diagnostics |
| Perplexity | `PERPLEXITY_API_KEY` | <https://www.perplexity.ai/settings/api> | Search, Research, Diagnostics |
| Jina AI | `JINA_API_KEY` (optional) | <https://jina.ai> | Search, Reader, Research, Quota, Diagnostics (keyless-capable) |
| You.com | `YDC_API_KEY` | <https://you.com/api> | Search, Reader, Research, Diagnostics |
| Linkup | `LINKUP_API_KEY` | <https://app.linkup.so> | Search, Reader, Research, Quota, Diagnostics |
| Spider.cloud | `SPIDER_API_KEY` | <https://spider.cloud> | Search, Reader, Crawl, Map, Quota, Diagnostics |
| Bocha AI | `BOCHA_API_KEY` | <https://open.bochaai.com> | Search, Diagnostics |
| SearchApi | `SEARCHAPI_API_KEY` | <https://www.searchapi.io> | Search, Quota, Diagnostics |
| Kagi | `KAGI_API_KEY` | <https://kagi.com/settings/api> | Search, Diagnostics |
| DeepSeek | `DEEPSEEK_API_KEY` | <https://platform.deepseek.com/api_keys> | Search, Reader, Diagnostics |
| OpenAlex / PubMed | `OPENALEX_API_KEY`, `NCBI_API_KEY` (optional) | — | Optional higher rate limits for `scoutline science` |
| arXiv / Crossref / Europe PMC | None (keyless) | — | `scoutline science` works credential-free |

### MiniMax Token Plan Environment

Scoutline does not read `~/.mmx/config.json`, reuse `mmx` OAuth state, invoke the
`mmx` executable, or persist MiniMax credentials:

| Variable | Default | Purpose |
| --- | --- | --- |
| `MINIMAX_API_KEY` | Required for MiniMax | MiniMax Token Plan API key. |
| `MINIMAX_REGION` | `global` | `global` (`https://api.minimax.io`) or `cn` (`https://api.minimaxi.com`); empty/unknown values are invalid. |
| `MINIMAX_BASE_URL` | Region URL | Optional absolute HTTPS override (one trailing slash stripped). |

### Tavily Environment

Scoutline does not read `~/.tavily/`, invoke a `tavily` executable, or persist
Tavily credentials (endpoint is fixed at `https://api.tavily.com`):

| Variable | Default | Purpose |
| --- | --- | --- |
| `TAVILY_API_KEY` | Required for Tavily | Tavily API key. |
| `TAVILY_TIMEOUT` | `30000` (ms) | Per-request timeout; empty/non-numeric falls back to default. |

## Interactive Onboarding (`scoutline init`)

Run `scoutline init` in an interactive terminal to write `~/.scoutline/config.json`
(mode `0600`; override directory with `SCOUTLINE_CONFIG_DIR`). Bare `scoutline init`
refuses non-interactive terminals before any prompt — use `--register <agents>`
for non-interactive agent registration, and environment variables plus
`scoutline config` for headless credential/judge setup.

The wizard covers:

1. **Env import**: offers to import provider keys already set in the environment (noting env values keep winning at runtime).
2. **Agent registration**: detects supported tools under `$HOME` (`claude`, `opencode`, `codex`, `gemini`, `qwen`, `copilot`; `cursor` is detected but skipped silently — never prompted, never mentioned) and installs each row's native rules/context layer plus a real copy of this skill (`--unregister` reverses registration). The stable `gemini` choice covers Gemini CLI context/rules and the Antigravity App/IDE/CLI skill at `~/.gemini/config/skills/scoutline`; it does not claim Antigravity modular-rules delivery or write a Gemini CLI skill to its documented `~/.gemini/skills/` / `~/.agents/skills/` locations. One choice means one skill copy in a dual-harness home. Interactive detection probes `~/.gemini`; an Antigravity installation without that directory needs explicit `scoutline init --register gemini`.
3. **Provider checklist**: registry-ordered with no pre-checked defaults; takes hidden key input and runs one inline validation probe against an ephemeral environment.
4. **Fallback & journaling**: configures `fallbackEnabled` (default `true`) and local `journal` recording (default `true`).
5. **Judge access setup**: selects the judge route (`openrouter` default, or `typesafe`), SystemOne model profile (`typesafe/jev-1.14` default; non-default profiles are labeled **experimental** and not production-verified), route API key (hidden input, or leave blank to clear a stored key and rely on the route's env var), and explicit per-route transmission consent (`transmitConsent`). Declining consent saves the preference with judging disabled. Judge setup never probes the model, account, or quota — it saves preferences and reports `"saved, not live-verified"`.

Re-running `scoutline init` on an existing config opens a re-config menu (edit/add/remove provider, change fallback or journaling, edit `routing`, set up judge access, re-run full wizard, or cancel). Corrupt configs offer backup + fresh rewrite.

## Headless Setup (`scoutline config`)

Use `scoutline config` and `scoutline init --register <agents>` in scripts and
non-TTY environments (credentials are always masked on read; credential-bearing
paths `providers.<id>.apiKey` and `judge.<route>.apiKey` refuse `set` and `unset`
— pass keys via environment variables or interactive `scoutline init`):

```bash
# Non-interactive agent registration (comma-separated or repeated --register)
scoutline init --register claude,codex
# Supported targets: claude, opencode, codex, gemini, qwen, copilot
# cursor is detect-only: `scoutline init --register cursor` is rejected with
# VALIDATION_ERROR, while interactive `scoutline init` skips it silently
# Preserves existing config, judge settings/consent, and unrelated agentRules

scoutline config get                                      # full config, credentials masked
scoutline config get routing                              # inspect routing preferences
scoutline config set routing.search tavily,brave          # strict: typos FAIL, not drop
scoutline config set routing.reader parallel,linkup,jina  # first configured reader wins
scoutline config unset routing.search
scoutline config set fallbackEnabled false
scoutline config set fanout true                          # standing search fan-out
scoutline config set fusion occurrence                    # legacy ranking (default: rrf)
scoutline config set journal false                        # disable research journal
```

`routing.<capability>` sets a standing per-capability preference list: with no
`--provider` or `SCOUTLINE_PROVIDER` pin, the first configured, capable
provider in the list wins (even over quota ranking).

## Investigation Judge Setup

Requirements mode (`investigate --requirements`), caller rounds (`start`/`continue`),
and consent-gated workflow modes (`comparison`, `extraction`, `resolution`, and
semantic `monitor` ticks) use a native SystemOne semantic judge separate from
the acquisition `--provider`.

### Routes, Credentials, and Models

| Route | Credential Env Var | Selectable Request Models (non-default profiles are EXPERIMENTAL) |
| --- | --- | --- |
| `openrouter` (default) | `OPENROUTER_API_KEY` | `typesafe/jev-1.14` (default), `typesafe/jev-1.13`, `liquid/d1.2`, `liquid/d1-ultra`, `baseten/joey-1`, `baseten/elephant-1`, `baseten/mammoth-1`, `nace-ai/drex-v1.5`, `nace-ai/drex-v2.0`, `nace-ai/drex-max`, `nace-ai/drex-max-finance`, `perplexity/pplx-decider-v1.2`, `perplexity/pplx-decider-flash-v1.2` |
| `typesafe` (optional direct) | `TYPESAFE_API_KEY` | `jev-1.13.0`, `jev-1.14.0` |

- All OpenRouter profiles route through OpenRouter with `OPENROUTER_API_KEY` and OpenRouter route consent (`TYPESAFE_API_KEY` cannot activate OpenRouter profiles).
- Chat models, Sonar, moving aliases, and other authors are unsupported.
- Retired profiles (`liquid/d1`, `liquid/d1.1`, `perplexity/pplx-decider-v1.3:free`, `perplexity/pplx-decider-flash-v1.3:free`) are historical and rejected on resolution.

### Scriptable Config Setup (No TTY)

```bash
# Default OpenRouter route (Jev 1.14)
export OPENROUTER_API_KEY="your-openrouter-key"
scoutline config set judge.route openrouter
scoutline config set judge.openrouter.model typesafe/jev-1.14
scoutline config set judge.openrouter.transmitConsent true
scoutline config get judge

# Or select an experimental OpenRouter profile (for example, liquid/d1.2)
scoutline config set judge.openrouter.model liquid/d1.2

# Or direct TypeSafe route (explicit route selection required)
export TYPESAFE_API_KEY="your-typesafe-key"
scoutline config set judge.route typesafe
scoutline config set judge.typesafe.model jev-1.14.0
scoutline config set judge.typesafe.transmitConsent true
```

### Per-Invocation Environment Controls

| Control | Precedence |
| --- | --- |
| `SCOUTLINE_JUDGE` (`openrouter` \| `typesafe`) | Environment > stored `judge.route` > `openrouter` |
| `SCOUTLINE_JUDGE_MODEL` | Environment > selected route stored model > route default |
| `SCOUTLINE_JUDGE_TRANSMIT` (`1` \| `0`) | Environment > selected route consent > `false` |
| Selected route key | Route env key (`OPENROUTER_API_KEY` / `TYPESAFE_API_KEY`) > stored `judge.<route>.apiKey` |

Quick one-off invocation without persisting consent:

```bash
OPENROUTER_API_KEY="your-openrouter-key" \
SCOUTLINE_JUDGE=openrouter \
SCOUTLINE_JUDGE_MODEL=typesafe/jev-1.14 \
SCOUTLINE_JUDGE_TRANSMIT=1 \
scoutline investigate --requirements reqs.json
```

### Judge Configuration Rules

- **Keys alone are inert**: without explicit consent (`SCOUTLINE_JUDGE_TRANSMIT=1` or `transmitConsent: true`), judging is disabled, deterministic evaluation continues, and semantic fields remain unresolved (honest partial exit `1`).
- **No route or model fallback**: `allowFallbacks: false`, `maxAttempts: 1`. Blank or invalid higher-priority controls fail fast (`VALIDATION_ERROR`) rather than falling back. Enabled consent without the selected route's key refuses before dispatch.
- **Explicit direct TypeSafe selection**: setting `TYPESAFE_API_KEY` + consent no longer selects `typesafe` automatically — set `SCOUTLINE_JUDGE=typesafe` or `scoutline config set judge.route typesafe`.
- **Rejected overrides**: `TYPESAFE_MODEL`, `TYPESAFE_ENDPOINT`, and unknown `SCOUTLINE_JUDGE_*` variables are rejected before dispatch.
- **Canonical guide**: see [judge configuration](https://github.com/vikasagarwal101/scoutline/blob/main/docs/configuration.md#investigation-judge) and [observed judge operation compatibility (2026-12-03)](https://github.com/vikasagarwal101/scoutline/blob/main/docs/configuration.md#observed-judge-operation-compatibility-2026-12-03).
