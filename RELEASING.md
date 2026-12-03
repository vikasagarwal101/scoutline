# Releasing Scoutline

This project uses manual releases with Git tags and release notes taken from curated notes or derived from CHANGELOG.md.

**Preferred:** run `scripts/release.sh <X.Y.Z>` (add `--dry-run` to exercise every gate without shipping). It encodes the checklist below with fail-loud gates on the steps that have historically failed silently — `main`-branch/clean-tree/absent-tag preflight, the CHANGELOG retitle, meaningful release notes, tag placement, and registry propagation. The manual checklist remains as the reference for what it does.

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

6. Create a GitHub Release with the matching release notes — the curated file, or, when using the CHANGELOG fallback, the retitled `## [X.Y.Z]` section saved to a temporary notes file first:

```bash
gh release create vX.Y.Z --title "X.Y.Z" --notes-file <notes>
```

7. Publish to npm (`prepublishOnly` runs the offline gate and ships fresh `dist/`):

```bash
cd packages/scoutline
npm publish
```

Wait for the registry to serve the new version before announcing or starting follow-on work.

## Notes

- The npm package name is `scoutline`.
- Use pre-1.0 semantic versioning until the project reaches a stable public contract.
