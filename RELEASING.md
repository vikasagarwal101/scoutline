# Releasing Scoutline

This project uses manual releases with Git tags and release notes derived from CHANGELOG.md.

**Preferred:** run `scripts/release.sh <X.Y.Z>` (add `--dry-run` to exercise every gate without shipping). It encodes the checklist below with fail-loud gates on the steps that have historically failed silently — `main`-branch/clean-tree/absent-tag preflight, the CHANGELOG retitle, non-empty release notes, tag placement, and registry propagation. The manual checklist remains as the reference for what it does.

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

6. Create a GitHub Release and paste the matching CHANGELOG section as release notes:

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
