# Releasing Scoutline

This project uses manual releases with Git tags and release notes taken from curated notes or derived from CHANGELOG.md.

**Preferred:** run `scripts/release.sh <X.Y.Z>` (add `--dry-run` to exercise the local gates without shipping; a dry run stops before the CI wait, which needs the pushed commit). It encodes the checklist below with fail-loud gates on the steps that have historically failed silently — `main`-branch/clean-tree/absent-tag preflight, the CHANGELOG retitle, meaningful release notes, tag placement, the CI wait on the pushed commit, and registry propagation. The manual checklist remains as the reference for what it does.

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
