#!/usr/bin/env bash
# Mechanical release driver for scoutline.
#
#   scripts/release.sh <X.Y.Z> [--dry-run]
#
# Encodes the manual flow from RELEASING.md with fail-loud gates at
# every step that has historically failed silently:
#   - preflight must verify main branch (not detached/feature), clean
#     tree, and tag absence via successful Git queries before mutation;
#   - the CHANGELOG retitle is verified (a stranded ## [Unreleased]
#     shipped as 0.19.6 with empty release notes once);
#   - release notes are extracted and must be non-empty BEFORE the
#     GitHub release is created;
#   - the branch and tag must land on the same validated release commit,
#     be pushed atomically together, and not already exist locally or on
#     origin.
#
# Prerequisites: on main with a clean tree; a `## [Unreleased]` section at
# the top of CHANGELOG.md; gh authenticated; npm authenticated; node via fnm.
# --dry-run runs everything through the gates and then restores the
# tree (no commit, no tag, no push, no publish).
set -euo pipefail

VERSION="${1:-}"
DRY_RUN="${2:-}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PKG="$ROOT/packages/scoutline"
TODAY="$(date +%F)"

[ -n "$VERSION" ] || { echo "usage: scripts/release.sh <X.Y.Z> [--dry-run]" >&2; exit 1; }
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "not a plain semver: $VERSION" >&2; exit 1; }
[ -z "$DRY_RUN" ] || [ "$DRY_RUN" = "--dry-run" ] || { echo "second arg must be --dry-run" >&2; exit 1; }

step() { echo "== $* =="; }

NOTES_FILE=""
PRECONDITIONS_PASSED=0
cleanup() {
  if [ "$DRY_RUN" = "--dry-run" ] && [ "$PRECONDITIONS_PASSED" -eq 1 ]; then
    git -C "$ROOT" checkout -- CHANGELOG.md packages/scoutline/package.json packages/scoutline/package-lock.json
  fi
  if [ -n "$NOTES_FILE" ] && [ -f "$NOTES_FILE" ]; then
    rm -f "$NOTES_FILE" || true
  fi
}
trap cleanup EXIT

cd "$ROOT"

step "preconditions"
BRANCH="$(git -C "$ROOT" symbolic-ref --quiet --short HEAD)" || {
  echo "release must run from main (detached HEAD or git error)" >&2
  exit 1
}
[ "$BRANCH" = "main" ] || {
  echo "release must run from main (current branch: $BRANCH)" >&2
  exit 1
}

PRE_RELEASE_COMMIT="$(git -C "$ROOT" rev-parse --verify HEAD)" || {
  echo "failed to resolve HEAD commit" >&2
  exit 1
}
MAIN_PRE_COMMIT="$(git -C "$ROOT" rev-parse --verify refs/heads/main)" || {
  echo "failed to resolve refs/heads/main" >&2
  exit 1
}
[ "$MAIN_PRE_COMMIT" = "$PRE_RELEASE_COMMIT" ] || {
  echo "HEAD ($PRE_RELEASE_COMMIT) does not match refs/heads/main ($MAIN_PRE_COMMIT)" >&2
  exit 1
}

STATUS_OUTPUT="$(git -C "$ROOT" status --porcelain)" || {
  echo "failed to check working tree status" >&2
  exit 1
}
[ -z "$STATUS_OUTPUT" ] || { echo "working tree must be clean" >&2; exit 1; }

grep -q "^## \[Unreleased\]" CHANGELOG.md || { echo "no ## [Unreleased] section to retitle" >&2; exit 1; }

LOCAL_TAG="$(git -C "$ROOT" tag -l "v$VERSION")" || {
  echo "failed to query local tags" >&2
  exit 1
}
[ -z "$LOCAL_TAG" ] || { echo "tag v$VERSION already exists locally" >&2; exit 1; }

PUSH_URLS="$(git -C "$ROOT" remote get-url --push --all origin 2>/dev/null)" || {
  echo "failed to resolve push destination for origin" >&2
  exit 1
}
[ -n "$PUSH_URLS" ] || {
  echo "no push destination configured for origin" >&2
  exit 1
}
# A configured URL for this remote would take precedence over the appended
# probe URL. Reject the collision rather than query a different repository.
if git -C "$ROOT" config --get-all remote.__scoutline_push_probe.url >/dev/null 2>&1; then
  echo "release probe remote is already configured" >&2
  exit 1
else
  CONFIG_STATUS=$?
  [ "$CONFIG_STATUS" -eq 1 ] || { echo "failed to inspect release probe remote configuration" >&2; exit 1; }
fi
PROBE_INDEX="${GIT_CONFIG_COUNT:-0}"
[[ "$PROBE_INDEX" =~ ^[0-9]+$ ]] || { echo "invalid GIT_CONFIG_COUNT" >&2; exit 1; }
PROBE_INDEX=$((10#$PROBE_INDEX))
PUSH_IDX=0
while IFS= read -r PUSH_URL; do
  [ -n "$PUSH_URL" ] || continue
  PUSH_IDX=$((PUSH_IDX + 1))
  REMOTE_TAGS="$(
    export "GIT_CONFIG_COUNT=$((PROBE_INDEX + 1))"
    export "GIT_CONFIG_KEY_$PROBE_INDEX=remote.__scoutline_push_probe.url"
    export "GIT_CONFIG_VALUE_$PROBE_INDEX=$PUSH_URL"
    # get-url --push has already expanded rewrites. A second insteadOf
    # rewrite on the probe would inspect a different repository.
    PROBE_URL="$(git -C "$ROOT" ls-remote --get-url __scoutline_push_probe 2>/dev/null)" || exit 1
    [ "$PROBE_URL" = "$PUSH_URL" ] || {
      echo "push destination #$PUSH_IDX changes when resolved for the release probe" >&2
      exit 1
    }
    git -C "$ROOT" ls-remote --tags __scoutline_push_probe "refs/tags/v$VERSION" 2>/dev/null
  )" || {
    echo "failed to query remote tags on origin (push destination #$PUSH_IDX)" >&2
    exit 1
  }
  if [ -n "$REMOTE_TAGS" ] && printf '%s\n' "$REMOTE_TAGS" | grep -Eq "(^|[[:space:]])refs/tags/v${VERSION//./\\.}(\^\{\})?$"; then
    echo "tag v$VERSION already exists on origin (push destination #$PUSH_IDX)" >&2; exit 1
  fi
done <<< "$PUSH_URLS"

# Dry-run safety net (#170): retitle+bump mutate the tree and the old
# happy-path-only restore stranded them on any gate failure under set -e.
# One EXIT trap restores on normal exits, set -e failures, SIGTERM, and
# SIGINT (job control on — the real Ctrl-C case); SIGKILL cannot be
# trapped by any shell.
PRECONDITIONS_PASSED=1

step "retitle CHANGELOG Unreleased -> $VERSION (verified)"
python3 - "$VERSION" "$TODAY" <<'PYEOF'
import sys
version, today = sys.argv[1], sys.argv[2]
p = "CHANGELOG.md"
s = open(p).read()
marker = "## [Unreleased]\n"
assert marker in s, "Unreleased vanished before retitle"
s = s.replace(marker, f"## [{version}] - {today}\n", 1)
assert f"## [{version}]" in s and "## [Unreleased]" not in s, "retitle did not land"
# 0.21.1 cut: create the successor [Unreleased] stub in the SAME edit —
# science-conformance pins its existence, and the post-release
# disappearance trap has bitten twice before (MEMORY).
s = s.replace(
    "# Changelog\n\n## [" + version + "]",
    "# Changelog\n\n## [Unreleased]\n\n## [" + version + "]",
    1,
)
assert "## [Unreleased]" in s, "successor stub did not land"
open(p, "w").write(s)
PYEOF

step "bump package version (verified)"
(cd "$PKG" && fnm exec --using 24 npm version "$VERSION" --no-git-tag-version)
grep -q "\"version\": \"$VERSION\"" "$PKG/package.json" || { echo "package.json bump did not land" >&2; exit 1; }

step "gates (offline + glob)"
(cd "$PKG" && fnm exec --using 24 npm run test:offline 2>&1 | grep -E "^ℹ (tests|pass|fail)")
(cd "$PKG" && fnm exec --using 24 node --test tests/*.test.js 2>&1 | grep -E "^ℹ (tests|pass|fail)")

step "extract release notes (must be non-empty)"
NOTES_FILE="$(mktemp "${TMPDIR:-/tmp}/scoutline-release-notes.XXXXXX")"
awk -v sec="## [$VERSION]" 'index($0, sec)==1 {f=1; next} f && /^## /{exit} f' CHANGELOG.md > "$NOTES_FILE"
[ -s "$NOTES_FILE" ] || { echo "empty release notes — aborting" >&2; exit 1; }
echo "notes: $(wc -c < "$NOTES_FILE") bytes"

if [ "$DRY_RUN" = "--dry-run" ]; then
  step "dry run — restoring tree"
  echo "dry run complete — tree restored, nothing committed/shipped"
  exit 0
fi

step "release commit + tag"
git -C "$ROOT" add CHANGELOG.md "$PKG/package.json" "$PKG/package-lock.json"
git -C "$ROOT" commit -m "chore(release): $VERSION"
RELEASE_COMMIT="$(git -C "$ROOT" rev-parse --verify HEAD)" || {
  echo "failed to resolve release commit" >&2
  exit 1
}
[ "$RELEASE_COMMIT" != "$PRE_RELEASE_COMMIT" ] || {
  echo "release commit did not advance from $PRE_RELEASE_COMMIT" >&2
  exit 1
}
MAIN_COMMIT="$(git -C "$ROOT" rev-parse --verify refs/heads/main)" || {
  echo "failed to resolve refs/heads/main after commit" >&2
  exit 1
}
[ "$MAIN_COMMIT" = "$RELEASE_COMMIT" ] || {
  echo "refs/heads/main ($MAIN_COMMIT) does not match release commit ($RELEASE_COMMIT)" >&2
  exit 1
}
git -C "$ROOT" tag --no-sign "v$VERSION" "$RELEASE_COMMIT"
TAG_OBJECT="$(git -C "$ROOT" rev-parse --verify "refs/tags/v$VERSION")" || {
  echo "failed to resolve tag object for v$VERSION" >&2
  exit 1
}
[ "$TAG_OBJECT" = "$RELEASE_COMMIT" ] || {
  echo "tag v$VERSION ($TAG_OBJECT) is not a lightweight tag on release commit ($RELEASE_COMMIT)" >&2
  exit 1
}
TAG_COMMIT="$(git -C "$ROOT" rev-parse --verify "refs/tags/v$VERSION^{commit}")" || {
  echo "failed to resolve tag v$VERSION" >&2
  exit 1
}
[ "$TAG_COMMIT" = "$RELEASE_COMMIT" ] || {
  echo "tag v$VERSION ($TAG_COMMIT) does not point to release commit ($RELEASE_COMMIT)" >&2
  exit 1
}
POINTS_AT_RELEASE="$(git -C "$ROOT" tag --points-at "$RELEASE_COMMIT")" || {
  echo "failed to inspect tags on release commit $RELEASE_COMMIT" >&2
  exit 1
}
printf '%s\n' "$POINTS_AT_RELEASE" | grep -Fxq "v$VERSION" || {
  echo "tag v$VERSION not on release commit $RELEASE_COMMIT" >&2
  exit 1
}

step "push branch + tag"
git -C "$ROOT" push --atomic origin "$RELEASE_COMMIT:refs/heads/main" "$TAG_OBJECT:refs/tags/v$VERSION"

step "github release"
gh release create "v$VERSION" --title "$VERSION" --notes-file "$NOTES_FILE"

step "npm publish"
(cd "$PKG" && fnm exec --using 24 npm publish)

step "registry check"
sleep 20
[ "$(npm view scoutline dist-tags.latest)" = "$VERSION" ] || { echo "registry does not serve $VERSION yet (lag)" >&2; exit 1; }
echo "RELEASED scoutline@$VERSION"
