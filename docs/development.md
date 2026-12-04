# Development

The publishable package is `packages/scoutline`. Run package commands from that directory.

Development requires Node.js 24 or later.

## Setup

```bash
cd packages/scoutline
npm ci
npm run build
npm test
```

`npm run build` compiles `src/` to `dist/`. Tests import the compiled package, so a successful build is required before `npm test`.

## Useful Commands

| Command | Purpose |
| --- | --- |
| `npm run build` | Type-check and compile with TypeScript. |
| `npm run dev` | Rebuild on source changes. |
| `npm test` | Run the full offline test suite (build + offline tests). |
| `npm run test:offline` | Build and run every offline test file. |
| `npm run test:smoke` | Build and run the executable smoke suite (`cli-smoke.test.js`). |
| `npm run test:live` | Build and run every opt-in live test (requires credentials). |
| `npm run test:live:release` | Build and run the release live test (requires both `Z_AI_API_KEY` and `MINIMAX_API_KEY`). |
| `node bin/scoutline.js --help` | Smoke-test the compiled command dispatcher. |
| `node scripts/bench-tools.mjs` | Compare tool-discovery performance with cache enabled and disabled. |

Live modes set `SCOUTLINE_LIVE_TESTS=1` in the spawned child and require
explicit credentials. Offline and smoke modes clear the variable to keep
live Provider tests disabled. The offline suite's
[tarball installation test](#package-and-publication) can still access the
configured npm registry when the cache lacks required data.

Batch and vision CLI output-success tests need an owned ext4 fixture. If
`TMPDIR` is on an unsupported filesystem such as XFS, set
`SCOUTLINE_TEST_OUTPUT_ROOT` to an
owned, writable ext4 directory so those tests can run. Dedicated XFS controls
still use `TMPDIR` to verify pre-dispatch refusal; without a supported
fixture, the affected success tests report explicit skips.

| Mode | Behavior |
| --- | --- |
| Offline | Every test except the smoke and live files. The tarball install can contact the configured npm registry, which may require npm authentication. |
| Smoke | Only `cli-smoke.test.js` (executable spawn + CLI parsing). |
| Live | Both opt-in live files (`mcp-live.test.js`, `provider-live.test.js`). Unconfigured Providers may skip. |
| Live-release | Only `provider-live.test.js`. Both `Z_AI_API_KEY` and `MINIMAX_API_KEY` required (the runner preflight exits 2 if either is missing); fail-on-skip enforcement is gated on `SCOUTLINE_LIVE_MODE=release`, which `test:live:release` does not set. |

The standalone `scripts/live-judge-check.mjs` release judge matrix is not
selected by any mode above, by the default test command, or by CI. It has its
own explicit `--run --consent-transmit` gate, refuses `CI`, and uses fake judge
transport in its offline tests. Operators can inspect its interface with
`node scripts/live-judge-check.mjs --help`; the account-backed procedure and
matrix contract are documented in [RELEASING.md](../RELEASING.md#optional-live-judge-verification).

## Test Layout

| File | Coverage |
| --- | --- |
| `tests/cli.test.js` | Help text, parsing, and CLI error behavior. |
| `tests/cli-smoke.test.js` | Executable spawn behavior (smoke only). |
| `tests/errors.test.js` | Typed error contracts and error serialization. |
| `tests/output.test.js` | Output mode and response envelope behavior. |
| `tests/redact.test.js` | Recursive credential redaction. |
| `tests/cache.test.js` | Provider-partitioned cache keys, unified root resolver, call-time env aliasing, and on-disk behavior (response cache + tool cache). |
| `tests/tool-cache.test.js` | Tool-discovery cache (`src/lib/tool-cache.ts`): enable granularity, vision profile keying, version mismatch handling, redaction on write, and TTL semantics. |
| `tests/tools-vision-cache.test.js` | Compiled-CLI tool-discovery cache isolation across vision command/args/cwd, `--no-vision` / `Z_AI_VISION_MCP`, legacy entries, and secret masking. |
| `tests/cache-command.test.js` | `scoutline cache stats` / `cache clear` command handlers and CLI surface (format helpers, exit codes, isolated `SCOUTLINE_CACHE_DIR`). |
| `tests/provider-selection.test.js` | Provider precedence and validation. |
| `tests/provider-boundary.test.js` | Adapter boundary rules and capability ownership. |
| `tests/provider-errors.test.js` | Provider-specific failure normalization. |
| `tests/adapter-conformance.test.js` | Shared search/vision conformance suite. |
| `tests/quota-conformance.test.js` | Normalized quota Interface and ADR-0001 conformance. |
| `tests/doctor.test.js` | Provider-aware diagnostics report and exit semantics. |
| `tests/vision-capability.test.js` | Vision capability contract and Provider mapping. |
| `tests/zai-adapter.test.js` | Z.AI Adapter mapping, media, and cache identity. |
| `tests/minimax-adapter.test.js` | MiniMax Adapter mapping, media, and SDK isolation. |
| `tests/execution.test.js` | Shared execution retry and policy. |
| `tests/invocation.test.js` | Command invocation seam and output envelope. |
| `tests/mcp-client.test.js` | Z.AI MCP client lifecycle and tool resolution. |
| `tests/package.test.js` | Pack contents, root export safety, and tarball install. |
| `tests/mcp-live.test.js` | Opt-in live MCP behavior when `Z_AI_API_KEY` is available. |
| `tests/provider-live.test.js` | Opt-in live Provider behavior; required for release. |
| `tests/repository-capability.test.js` | Provider-neutral repository request/result contracts and total decoders. |
| `tests/repository-execution.test.js` | Shared `executeRepositoryOperation` cache/retry ordering and event log. |
| `tests/zai-repository-adapter.test.js` | Z.AI Adapter parsing, encoded MCP error taxonomy, and per-attempt close. |
| `tests/repository-explorer.test.js` | Provider-neutral Explorer canonical paths, BFS, and max-chars projection. |
| `tests/repository-command.test.js` | Thin command routing, selection, validation, and v1 outputs. |
| `tests/repository-conformance.test.js` | Cross-Adapter conformance with a fake second Adapter plus legacy-cache and credential-clean matrix. |
| `tests/reader-capability.test.js` | Provider-neutral Reader request/result contracts and total decoders. |
| `tests/zai-reader-adapter.test.js` | Z.AI Reader Adapter URL rewrite, parsing, encoded MCP error taxonomy, and per-attempt close. |
| `tests/reader-command.test.js` | Thin read handler routing, selection, validation, and v1 envelope projection (content + extract). |
| `tests/reader-conformance.test.js` | Cross-Adapter byte-parity conformance with a fake second Reader Adapter, plus legacy-cache, retry, transport, close, selection, and credential-clean matrix. |
| `tests/provider-live.test.js` | Opt-in live Provider behavior; required for release. |

## Change Checklist

1. Keep command handlers thin and put transport behavior in the Adapters or shared execution.
2. Preserve the data-only default and JSON error contract for scripting users.
3. Close every created client in a `finally` block.
4. Update command help, the root README, and relevant files under `docs/` when public behavior changes. Update `CHANGELOG.md` for release-visible behavior changes.
5. Keep Provider field names, response shapes, and media rules inside the matching Adapter. Commands consume Capability interfaces only.
6. Repository exploration is a Provider Capability. Participation in selection follows descriptor metadata: only the Z.AI descriptor advertises `repository-exploration`; the others do not. Provider fallback is **always-on by default** (0.11.0+): selecting any non-supplier emits a stderr notice and silently reroutes to Z.AI. The preflight still runs capability metadata → configuration → adapter handle on the effective provider in order, so the strict ordering is preserved. **Do not add an additional implicit fallback path beyond the executor** — `--no-fallback` (or `SCOUTLINE_NO_FALLBACK=1`) is the documented opt-out that restores the previous `UNSUPPORTED_CAPABILITY` behavior under the same preflight.
7. Repository results are schema-version-1 structured values (`{schemaVersion, repository, ...}`). The breaking migration from v0.2 raw strings and the depth-dependent raw Tree shape is intentional. Any new repo subcommand must use the same contract; raw Provider grammar stays inside the Z.AI Adapter.
8. Reader is a Provider Capability. Participation in selection follows descriptor metadata: Z.AI, Tavily, Exa, Firecrawl, Parallel AI, Jina AI, Linkup, You.com, Spider.cloud, and DeepSeek advertise `reader`; MiniMax, Brave, Perplexity, Bocha, SearchApi, and Kagi do not. Provider fallback is **always-on by default** (0.11.0+): selecting a non-supplier emits a stderr notice and silently reroutes to the next eligible Provider. The preflight still runs capability metadata → configuration → adapter handle on the effective provider in order. **Do not add an additional implicit fallback path beyond the executor** — `--no-fallback` (or `SCOUTLINE_NO_FALLBACK=1`) is the documented opt-out that restores the previous `UNSUPPORTED_CAPABILITY` behavior under the same preflight. Reader has no Explorer module — projection lives in the thin `commands/read.ts` handler.
9. Reader results are schema-version-1 structured values (`{schemaVersion, url, finalUrl, ...}`). The breaking migration from v0.2 raw content strings and bare extract arrays is intentional. The four `--extract` modes and their item shapes are unchanged from v0.2. `--full-envelope` is silently deprecated; `--max-chars` is a whole-envelope Output Budget on both shapes (extract reads trim field values only and report `originalItemCount`).
10. Run `npm run build`, `npm run test:offline`, `npm run test:smoke`, and `npm pack --dry-run` before release. For P6 and P7 also run `env -u Z_AI_API_KEY -u ZAI_API_KEY -u MINIMAX_API_KEY npm run test:offline` to confirm the credential-clean matrix. Do not run live tests unless you have explicitly opted in.

## Package and Publication

The package manifest declares `"files": ["bin", "dist", "skills", "!dist/lib/lean-jev-adapter.*", "!dist/lib/lean-candidate-transport.*", "LICENSE-MPL-2.0", "src/lib/code-mode-interfaces.ts"]` — tests, fixtures, local planning artifacts, and credential-shaped files are excluded from the tarball. `prepublishOnly` runs the full offline suite, so publishing without a
green offline build fails fast.

`tests/package.test.js` verifies the pack contents, the root export, the
`mmx-cli@1.0.16` pin, and a generated-tarball install. The install test uses
`--prefer-offline --ignore-scripts --no-audit --no-fund`. `--prefer-offline`
prefers cached data and skips staleness checks. npm can still fetch missing
data from the configured registry. Even after `npm ci` caches dependency
tarballs, this install can need missing registry packuments (package metadata)
to resolve the dependency tree. An `npm install <tgz> --offline` control fails
with `ENOTCACHED` while the required metadata is missing.

The test uses the caller's npm registry configuration, including `.npmrc` and
npm environment settings. It removes `npm_config_allow_scripts` from the
install's child environment. The public registry can serve this metadata
anonymously. A configured registry may require npm authentication. This lookup
is independent of Provider credentials and opt-in live Provider tests.

## MiniMax transport

The MiniMax Adapter uses a direct HTTP transport
(`src/providers/minimax/coding-plan-client.ts`) that POSTs to the MiniMax
Coding Plan endpoints; the transitional `mmx-cli/sdk` runtime dependency was
removed from the Adapter's call path in 0.6.0. `mmx-cli` remains a
devDependency pinned to exactly `1.0.16` so the live envelope-parity test can
compare the direct transport against the legacy SDK. No source file imports
`mmx-cli/sdk`; the former `src/providers/minimax/sdk-client.ts` was deleted
when the Adapter moved to the direct transport (only the live envelope-parity
test still loads the SDK).

Quota uses a narrow Adapter-local transport
(`src/providers/minimax/quota-client.ts`) against
`<baseUrl>/v1/api/openplatform/coding_plan/remains`.

See [RELEASING.md](../RELEASING.md) for the publish checklist and
[CONTRIBUTING.md](../CONTRIBUTING.md) for repository contribution guidance.
