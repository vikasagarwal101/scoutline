# Releasing Scoutline

Scoutline releases use Git tags and release notes from CHANGELOG.md. The manual release path also accepts curated notes.

For a manual release, run `scripts/release.sh <X.Y.Z>` (add `--dry-run` to exercise the local gates without shipping; a dry run stops before the CI wait, which needs the pushed commit). It encodes the checklist below with fail-loud gates on the steps that have historically failed silently — `main`-branch/clean-tree/absent-tag preflight, the CHANGELOG retitle, meaningful release notes, tag placement, the CI wait on the pushed commit, and registry propagation. The manual checklist remains as the reference for what it does.

## Trusted publishing with GitHub Actions

One-time setup requires an npm maintainer signed in with 2FA. In the settings for [scoutline on npm](https://www.npmjs.com/package/scoutline), add a GitHub Actions trusted publisher with these values. Enable direct publishing to allow the workflow to run `npm publish`.

| Field | Value |
| --- | --- |
| Owner | `vikasagarwal101` |
| Repository | `scoutline` |
| Workflow filename | `publish.yml` |
| Environment | `npm-release` |

In GitHub, configure the `npm-release` environment to allow deployment from release tags (`v*`). The workflow file must be on `main` before creating a tag for this path. See [npm's trusted publishing guide](https://docs.npmjs.com/trusted-publishers/) for the provider settings.

For each release, prepare it from a clean, current `main`:

```bash
version=0.28.0
scripts/release.sh "$version" --prepare-only
gh workflow run publish.yml --ref "v$version" --repo vikasagarwal101/scoutline
```

Set `version` to the chosen release number. Preparation pushes the version commit and tag together and waits for that commit's `main` CI. CI recognizes the release from the version bump and matching CHANGELOG heading in that commit. It builds the package once, runs the smoke check and both test suites, then packs the tested build. CI uploads the tarball, the tagged CHANGELOG notes, and a manifest binding their checksums to the commit, run ID, and attempt.

Dispatch `publish.yml` from the tag so npm provenance identifies the release source. The workflow downloads the artifact from the exact successful `main` CI push attempt, checks the manifest and tarball, then publishes that tarball with OIDC. Because [npm's publish-time malware scanning](https://blog.github.com/changelog/2026-07-28-npm-publish-time-malware-scanning-and-dual-use-metadata/#packages-are-scanned-before-they-become-available) can delay public visibility after upload (typically minutes, and longer at peak as seen on `v0.27.1`), `github-release` waits up to 20 minutes on a 15-second cadence (with short per-request timeouts and cache-revalidation headers) for unauthenticated public readiness of `https://registry.npmjs.org/scoutline/<version>` and `https://registry.npmjs.org/scoutline/-/scoutline-<version>.tgz`, independent of `dist-tags.latest`, before re-checking the release tag SHA and creating the GitHub release.

Use `--dry-run` by itself to rehearse. `--prepare-only` rejects `--dry-run`, `--skip-ci-wait`, and `--notes-file`. If a [CI lookup](#ci-wait-before-publishing) reaches the 10-run response limit, preparation stops with the tag pushed and publication pending because the results may be truncated.

If the CI artifact is missing or expired before publication, open the existing CI run for the tagged commit and choose **Re-run all jobs**. You can also run `gh run rerun <ci-run-id> --repo vikasagarwal101/scoutline`. After the new attempt succeeds and uploads the artifact, redispatch `publish.yml` from the same tag.
If the [30-day GitHub rerun window](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs) has closed, prepare a new version and tag.

If a job fails, inspect the run before restarting. Missing (`404`), request-timeout (`408`), rate-limit (`429`), and transient `5xx`/transport responses are retried within the 20-minute window; authorization errors (`401`/`403`/`407`), malformed or unexpected metadata, or other terminal HTTP/transport responses fail fast, and a tag mismatch fails after the visibility wait ends. Once the `npm` job has uploaded the package, **do not** re-run `npm` or re-tag: wait for visibility if needed and use GitHub Actions' **Re-run failed jobs** to retry only `github-release`. The manual release path remains available for releases that have yet to be prepared.

## Release notes

The release body is either curated or extracted, and both paths share one gate: **the notes must contain at least one visible character** (a letter, number, punctuation, or symbol) before any commit, tag, push, or GitHub release. Whitespace, zero-width/format characters (ZWJ, ZWNJ, BOM, soft hyphen), and lone combining marks do not count.

- **Curated (preferred):** pass `--notes-file <path>`.

  ```bash
  scripts/release.sh 0.25.0 --notes-file docs/plans/release-notes/0.25.0.md
  ```

  At argument parsing the driver copies the file once, byte for byte, into its own temporary snapshot and hands that snapshot to `gh release create`. The retitle and version bump therefore cannot change what ships, even when the path names `CHANGELOG.md`, a symlink, or a hard link. The notes step reads the source and cleans up its own snapshot. If the source names a file the release driver rewrites, directly or through an alias, the ordinary retitle or version bump can change what that path contains. The release body still uses the original snapshot. A missing path, a directory, an unreadable file, or a whitespace-only, invisible-only, or empty body aborts before the tree is touched. `docs/plans/` is gitignored, so a notes file kept there does not dirty the release worktree.

- **CHANGELOG fallback:** with no `--notes-file`, the retitled `## [X.Y.Z]` section is the body (the pre-`0.25` behavior). The driver writes a blank `## [Unreleased]` successor after every release; that blank successor is **not** release notes. A whitespace-only or zero-byte section aborts before the retitle mutates anything, and the temporary notes file is removed on every exit path.

`--dry-run` restores the working tree on success and on failure, and removes only driver-owned temporary files.

## Checklist

1. Make sure you are on `main`, the working tree is clean, and tag `vX.Y.Z` does not already exist locally or on `origin`.
2. Update `CHANGELOG.md` with the new version and date (retitled from the shared `## [Unreleased]` section).
3. Build and test the CLI (tests import `dist/` — build before test):

```bash
cd packages/scoutline
npm run build
npm test          # full glob: node --test tests/*.test.js
npm run test:offline   # publish gate
```

4. Commit and tag: run `npm version X.Y.Z --no-git-tag-version` from `packages/scoutline/`, commit the version bump together with the CHANGELOG retitle, and tag the release commit `vX.Y.Z`. Tags are plain `v*` (npm's default), matching every existing release tag.

```bash
git tag vX.Y.Z
```

5. Push the branch and tag together (`git tag vX.Y.Z` creates a lightweight tag, which `--follow-tags` skips, so name both refs explicitly):

```bash
git push --atomic origin main refs/tags/vX.Y.Z
```

6. Wait for the `ci` run of the pushed commit to succeed before publishing anything. The workflow runs for pushes to `main`, and a newer push cancels the run in progress.

```bash
gh run list --commit "$(git rev-parse 'vX.Y.Z^{commit}')" --workflow ci.yml --branch main --event push --repo github.com/vikasagarwal101/scoutline
gh run watch <run-id> --exit-status --repo github.com/vikasagarwal101/scoutline
```

   Watch the run only when exactly one result matches. Stop if you cannot confirm success. The driver performs this wait by default. See [CI wait before publishing](#ci-wait-before-publishing).

7. Create a GitHub Release with the matching release notes — the curated file, or, when using the CHANGELOG fallback, the retitled `## [X.Y.Z]` section saved to a temporary notes file first:

```bash
gh release create vX.Y.Z --verify-tag --title "X.Y.Z" --notes-file <notes> --repo github.com/vikasagarwal101/scoutline
```

8. Publish to npm (`prepublishOnly` runs the offline gate and ships fresh `dist/`):

```bash
cd packages/scoutline
npm publish
```

Wait for the registry to serve the new version before announcing or starting follow-on work.

## Optional live judge verification

The judge matrix is a separate, account-backed operator action. It is not part
of `npm test`, `test:offline`, `test:live:release`, `prepublishOnly`, or CI, and
it refuses to execute when `CI` is enabled. Build first from `packages/scoutline`.
Every selected route must already have its own credential in the operator's
secure environment (`OPENROUTER_API_KEY` and/or `TYPESAFE_API_KEY`). Do not put
credentials in command arguments or report files.

Run the full matrix only after reviewing the synthetic fixture content,
selected profiles, route consent, and possible charges:

```bash
cd packages/scoutline && node scripts/live-judge-check.mjs --run --consent-transmit \
  > /var/tmp/scoutline-judge-matrix.json
```

Both flags are required before any command or transport starts. The default
matrix is three profiles × three operations:

| Profile | Operations |
| --- | --- |
| `openrouter:typesafe/jev-1.14` | `requirements`, `extraction`, `comparison` |
| `openrouter:liquid/d1.2` | `requirements`, `extraction`, `comparison` |
| `typesafe:jev-1.14.0` | `requirements`, `extraction`, `comparison` |

Repeat `--profile` and `--operation` to narrow the matrix. For example:

```bash
cd packages/scoutline && node scripts/live-judge-check.mjs --run --consent-transmit \
  --profile openrouter:liquid/d1.2 \
  --operation extraction \
  > /var/tmp/scoutline-judge-extraction.json
```

Profile IDs are validated against the compiled authoritative judge catalog;
there is no route or model fallback. Requirements and comparison use local
synthetic Tavily search/read responses, and extraction uses a synthetic retained
manifest. Only the selected judge endpoint is forwarded to the real transport;
unexpected network destinations are refused. The fixture text is transmitted to
that judge. No live acquisition Provider request or quota refresh is needed.
`--help` prints the interface without invoking the matrix.

Stdout is one schema-version-1 JSON object with a `rows` array. Each row names
its `route`, `model`, and `operation`, then records:

| Field | Meaning |
| --- | --- |
| `outcome` / `exitCode` | `complete`, honest `partial`, or `failed`, with the normal command's exit code; invocation failures use `exitCode: null`. |
| `acceptance` | Actual trusted/unaccepted judgment-record counts, any non-acceptance reasons, and `accepted`, `not-accepted`, `partial`, or `unavailable`. This is an observation, not a semantic-quality guarantee. |
| `rawSupport` | Observed candidate scores. Requirements and comparison report `not-applicable`; extraction reports `available` with values or `unavailable` with an empty list. |
| `latencyMs` | Measured command `wall` time plus the sum of reported judge `elapsedMs` in `judge`. `judgeStatus` is `available`, `partial`, or `unavailable`; absent telemetry is `null`, never zero. |
| `tokenUsage` | Sums of reported numeric `inputTokens`, `outputTokens`, and `reasoningTokens`. `status` distinguishes available, partial, and unavailable coverage; missing values are `null`. |
| `error` | On failed rows only, a sanitized code/message. Later rows still run. Raw stdout is not copied into the report; diagnostics are limited to sanitized error codes/messages. |

Exit 0 means the matrix completed, including partial or indeterminate judgments;
it does not assert acceptance or calibrated quality. Exit 1 means at least one
row failed. Exit 2 means usage, consent, CI, profile, or credential preflight
failed before the matrix ran. Development validation uses fake judge transport
only; running the command above with real credentials is always a separate
operator decision.

## CI wait before publishing

After the push, the driver queries `ci.yml` in `vikasagarwal101/scoutline` for the captured commit. It checks that the returned run belongs to that repository and workflow and was triggered by a push to `main`. Once one run is registered, both publication steps require that same run to conclude `success`. The driver makes up to 30 registration lookups spaced 10 seconds apart and up to 30 completion lookups spaced 60 seconds apart. Each lookup times out after 10 seconds.

The wait stops the release before either publication in these cases.

- No matching run is registered in time, or more than one run matches.
- A later lookup omits the registered run or returns a different run for the same commit.
- A lookup fails, times out, or returns an unreadable response.
- A lookup reaches the 10-run response limit. Additional runs may have been omitted.
- The run finishes with a conclusion other than `success` or is still running when the wait ends.
- A polling delay fails or the wait receives `SIGINT`, `SIGTERM`, or `SIGHUP`.

The recovery message names the pushed commit and tag and includes run details when available.

A newer push to `main` cancels the run in progress (the workflow's concurrency setting), so do not merge other pull requests while a release is waiting on CI.

`--skip-ci-wait` skips the wait and publishes without a CI result, and says so in its output. Use it only when GitHub Actions cannot deliver a run at all, and only for a commit you have confirmed another way (the driver has already run both local gates on that tree). It is not a way past a failed or cancelled run: re-run or fix the run instead.

## Pushed but not published

When the CI wait stops the release, `main` and `vX.Y.Z` are already on `origin` at the release commit, there is no GitHub release, and npm does not have the version.

1. Inspect the run the message names (`gh run view <id>`), or list what GitHub has for the commit:

```bash
gh run list --commit "$(git rev-parse 'vX.Y.Z^{commit}')" --workflow ci.yml --branch main --event push --repo github.com/vikasagarwal101/scoutline
```

2. A failed or cancelled run needs a re-run or a fix before anything is published. A fix that changes code goes out as a new patch version: `main` and the tag already carry `X.Y.Z`, so the tag is not moved or reused.
3. Once the commit has a successful `ci` run, verify the remote tag still points to that SHA and check GitHub and npm for any publication since the gate stopped. Use a clean checkout of the tagged commit for the remaining checklist steps. Take the notes from that commit's `## [X.Y.Z]` section of `CHANGELOG.md`, or reuse your curated file. The driver deletes its snapshot on exit.

Running the driver again for the same version stops at preflight, because the tag already exists, so a stopped release cannot publish twice.

## Notes

- The npm package name is `scoutline`.
- Use pre-1.0 semantic versioning until the project reaches a stable public contract.
