#!/usr/bin/env bash
# Mechanical release driver for scoutline.
#
#   scripts/release.sh <X.Y.Z> [--dry-run] [--notes-file <path>] [--skip-ci-wait] [--prepare-only]
#
# Encodes the manual flow from RELEASING.md with fail-loud gates at
# every step that has historically failed silently:
#   - preflight must verify main branch (not detached/feature), clean
#     tree, and tag absence via successful Git queries before mutation;
#   - the CHANGELOG retitle is verified (a stranded ## [Unreleased]
#     shipped as 0.19.6 with empty release notes once);
#   - release notes are either the caller's --notes-file or the retitled
#     CHANGELOG section, and both must hold non-whitespace text BEFORE
#     the GitHub release is created (a blank successor section is not
#     release notes);
#   - the branch and tag must land on the same validated release commit,
#     be pushed atomically together, and not already exist locally or on
#     origin;
#   - after the push, and before either publication step, one run of the
#     `ci` workflow registered for the pushed release commit as a push to
#     `main` must conclude "success" (#482). --skip-ci-wait bypasses the
#     wait for a GitHub Actions outage.
#
# Prerequisites: on main with a clean tree; a `## [Unreleased]` section at
# the top of CHANGELOG.md (it is always retitled into the release heading;
# curated notes replace only the release body); gh authenticated; python3;
# node via fnm. Manual publication also requires npm authentication.
# --dry-run runs the local gates and then restores the tree (no commit, no
# tag, no push, CI lookup, or publish). --prepare-only leaves the test
# gates and tarball build to the exact release CI run.
# If a CI lookup reaches its 10-run response limit, preparation stops and
# leaves the pushed tag unpublished because the result may be truncated.
set -euo pipefail

VERSION="${1:-}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PKG="$ROOT/packages/scoutline"
TODAY="$(date +%F)"

usage() {
  echo "usage: scripts/release.sh <X.Y.Z> [--dry-run] [--notes-file <path>] [--skip-ci-wait] [--prepare-only]" >&2
}

[ -n "$VERSION" ] || { usage; exit 1; }
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "not a plain semver: $VERSION" >&2; exit 1; }
if [ $# -gt 0 ]; then shift; fi

DRY_RUN=""
NOTES_SOURCE=""
SKIP_CI_WAIT=""
PREPARE_ONLY=""
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run)
      [ -z "$DRY_RUN" ] || { echo "--dry-run may only be given once" >&2; usage; exit 1; }
      DRY_RUN="--dry-run"
      ;;
    --notes-file)
      [ $# -ge 2 ] && [ -n "$2" ] || { echo "--notes-file requires a path" >&2; usage; exit 1; }
      case "$2" in
        --*) echo "--notes-file requires a path, got option: $2" >&2; usage; exit 1 ;;
      esac
      [ -z "$NOTES_SOURCE" ] || { echo "--notes-file may only be given once" >&2; usage; exit 1; }
      NOTES_SOURCE="$2"
      shift
      ;;
    --prepare-only)
      [ -z "$PREPARE_ONLY" ] || { echo "--prepare-only may only be given once" >&2; usage; exit 1; }
      PREPARE_ONLY="--prepare-only"
      ;;
    --skip-ci-wait)
      [ -z "$SKIP_CI_WAIT" ] || { echo "--skip-ci-wait may only be given once" >&2; usage; exit 1; }
      SKIP_CI_WAIT="--skip-ci-wait"
      ;;
    *)
      echo "unknown argument: $1" >&2
      usage
      exit 1
      ;;
  esac
  shift
done

if [ -n "$PREPARE_ONLY" ] && [ -n "$DRY_RUN" ]; then
  echo "--prepare-only cannot be combined with --dry-run." >&2
  exit 1
fi

if [ -n "$PREPARE_ONLY" ] && { [ -n "$SKIP_CI_WAIT" ] || [ -n "$NOTES_SOURCE" ]; }; then
  echo "--prepare-only requires release CI and takes its notes from CHANGELOG.md." >&2
  exit 1
fi

step() { echo "== $* =="; }

# Shared meaningful-content gate (#445): blank lines and whitespace are not
# release notes. "Meaningful" means at least one letter, number, punctuation,
# or symbol (Unicode categories L/N/P/S). That rejects ASCII and Unicode
# whitespace (NBSP, ideographic space), controls and format characters (ZWJ,
# ZWNJ, BOM, soft hyphen), and lone combining marks, all of which render as a
# blank body but are not `isspace()`. Undecodable bytes count as content.
has_meaningful_text() {
  command -v python3 >/dev/null 2>&1 || { echo "python3 is required to validate release notes" >&2; return 2; }
  python3 - "$1" "$2" <<'PYEOF'
import sys
import unicodedata

try:
    data = open(sys.argv[1], "rb").read()
except OSError as error:
    print(f"Cannot read release notes: {error}", file=sys.stderr)
    sys.exit(2)
try:
    text = data.decode("utf-8")
except UnicodeDecodeError:
    sys.exit(0)
if not any(unicodedata.category(ch)[0] in "LNPS" for ch in text):
    print(sys.argv[2], file=sys.stderr)
    sys.exit(1)
PYEOF
}

# CI wait (#482). After the push and before either publication step, exactly
# one run of the `ci` workflow must be registered for the captured release
# commit as a push to main, and it must conclude "success". Every poll asks
# gh for that identity and then checks the commit, branch, event and workflow
# in the answer itself, so the filters alone are never trusted. The wait
# stops the release, with nothing published, when no run is registered in
# time, the runs listed are for another commit, branch, event or workflow,
# more than one run matches, gh fails or its answer cannot be read, the run
# concludes anything but success, or it is still unfinished when the wait
# ends.
CI_WORKFLOW="ci"
CI_REPO="github.com/vikasagarwal101/scoutline"
CI_BRANCH="main"
CI_EVENT="push"
CI_RUN_LIMIT=10
# Bound the number of polls in each phase and the duration of each lookup.
CI_LOOKUP_TIMEOUT=10
CI_REGISTER_POLLS=30
CI_REGISTER_INTERVAL=10
CI_OUTCOME_POLLS=30
CI_OUTCOME_INTERVAL=60
CI_STATE=""
CI_RUN_ID=""
CI_RUN_STATE=""
CI_RUN_URL=""
CI_NOTE=""

# Every CI-wait exit goes through here. The commit and the tag are already
# on origin, so the message says exactly what is and is not published.
ci_fail() {
  {
    echo "CI gate failed — release v$VERSION is pushed but NOT published."
    echo "  reason:   $1"
    echo "  pushed:   commit $RELEASE_COMMIT on refs/heads/main and tag v$VERSION (origin)"
    if [ -n "$CI_RUN_ID" ]; then
      echo "  ci run:   $CI_RUN_ID${CI_RUN_STATE:+ ($CI_RUN_STATE)}${CI_RUN_URL:+ $CI_RUN_URL}"
    else
      echo "  ci run:   none matched"
    fi
    echo "  not done: no GitHub release was created and nothing was published to npm."
    echo "  recover:  RELEASING.md, \"Pushed but not published\"."
  } >&2
  exit 1
}

# Runs one bounded `gh run list --json` lookup and prints one line of
# fields separated by the unit separator (\x1f): state, run id, status,
# conclusion, url, detail. The state is `run` when exactly one run has every
# identity field, `missing` when none does, and otherwise `ambiguous` or
# `error` with the reason in detail. An answer that cannot be read with
# certainty is an error. The unit separator is not IFS whitespace, so
# `read` keeps empty fields such as an unfinished run's conclusion.
CI_VERDICT_PY="$(cat <<'PYEOF'
import json
import subprocess
import sys

sha, limit, workflow, branch, event, repo, timeout = sys.argv[1:8]
wanted = {"headSha": sha, "workflowName": workflow, "headBranch": branch, "event": event}
text_fields = ("headSha", "headBranch", "event", "status", "conclusion", "workflowName", "url")

def report(state, run_id="", status="", conclusion="", url="", detail=""):
    print("\x1f".join((state, str(run_id), status, conclusion, url, detail)))
    sys.exit(0)

def describe(run):
    return f"#{run['databaseId']} {run['workflowName']} on {run['headBranch']} via {run['event']} for {run['headSha'][:12]}"

try:
    answer = subprocess.run(sys.argv[8:], stdout=subprocess.PIPE, timeout=int(timeout), check=True)
except subprocess.TimeoutExpired:
    report("error", detail=f"gh run list timed out after {timeout} seconds.")
except subprocess.CalledProcessError as error:
    report("error", detail=f"gh run list failed (exit {error.returncode}); its message is above.")
except OSError as error:
    report("error", detail=f"gh run list could not start ({error}).")
try:
    runs = json.loads(answer.stdout)
except ValueError as error:
    report("error", detail=f"gh run list did not return JSON ({error}).")
if not isinstance(runs, list):
    report("error", detail="gh run list did not return a JSON array.")
if len(runs) >= int(limit):
    report("error", detail=f"gh run list returned {len(runs)} runs, the --limit {limit}; the answer may be truncated.")
matching, other = [], []
for run in runs:
    readable = (
        isinstance(run, dict)
        and all(isinstance(run.get(name), str) and run[name].isprintable() for name in text_fields)
        and type(run.get("databaseId")) is int
        and run["databaseId"] > 0
        and run["url"] == f"https://{repo}/actions/runs/{run['databaseId']}"
        and run["status"] in {"queued", "in_progress", "requested", "waiting", "pending", "completed"}
        and (run["status"] == "completed" or not run["conclusion"])
    )
    if not readable:
        report("error", detail=f"a run record is malformed: {json.dumps(run)[:200]}")
    if all(run[name] == value for name, value in wanted.items()):
        matching.append(run)
    else:
        other.append(run)
if len(matching) > 1:
    ids = ", ".join(str(run["databaseId"]) for run in matching)
    report("ambiguous", ",".join(str(run["databaseId"]) for run in matching),
           detail=f"{len(matching)} runs match commit {sha} ({workflow}, {branch}, {event}): {ids}; refusing to pick one")
if matching:
    report("run", matching[0]["databaseId"], matching[0]["status"], matching[0]["conclusion"], matching[0]["url"])
detail = ""
if other:
    detail = f"{len(other)} other run(s) ignored: " + "; ".join(describe(run) for run in other[:3])
report("missing", detail=detail)
PYEOF
)"

# Keep the last verified run details for diagnostics on lookup failure.
ci_lookup() {
  local verdict id status conclusion url
  verdict="$(python3 -c "$CI_VERDICT_PY" "$RELEASE_COMMIT" "$CI_RUN_LIMIT" \
      "$CI_WORKFLOW" "$CI_BRANCH" "$CI_EVENT" "$CI_REPO" "$CI_LOOKUP_TIMEOUT" \
      gh run list --workflow ci.yml --branch "$CI_BRANCH" --event "$CI_EVENT" \
      --commit "$RELEASE_COMMIT" --limit "$CI_RUN_LIMIT" \
      --json databaseId,headSha,headBranch,event,status,conclusion,workflowName,url \
      --repo "$CI_REPO")" \
    || ci_fail "the ci answer could not be checked (exit $?)."
  IFS=$'\x1f' read -r CI_STATE id status conclusion url CI_NOTE <<< "$verdict"
  case "$CI_STATE" in
    run)
      if [ -n "$CI_RUN_ID" ] && [ "$id" != "$CI_RUN_ID" ]; then
        ci_fail "registered run $CI_RUN_ID was replaced in the lookup by run $id ($url)."
      fi
      CI_RUN_ID="$id"
      CI_RUN_STATUS="$status"
      CI_RUN_CONCLUSION="$conclusion"
      CI_RUN_URL="$url"
      CI_RUN_STATE="$status${conclusion:+/$conclusion}"
      ;;
    missing) ;;
    *) ci_fail "${CI_NOTE:-the ci answer could not be read.}" ;;
  esac
}

wait_for_ci() {
  local poll=0 run_id
  while :; do
    poll=$((poll + 1))
    ci_lookup
    if [ "$CI_STATE" = "run" ]; then
      echo "ci: run $CI_RUN_ID is registered for $RELEASE_COMMIT ($CI_RUN_URL)"
      break
    fi
    if [ "$poll" -ge "$CI_REGISTER_POLLS" ]; then
      ci_fail "no $CI_WORKFLOW run for a $CI_EVENT to $CI_BRANCH was registered for $RELEASE_COMMIT after $CI_REGISTER_POLLS polls${CI_NOTE:+; $CI_NOTE}."
    fi
    echo "ci: run not registered yet (poll $poll of $CI_REGISTER_POLLS)"
    sleep "$CI_REGISTER_INTERVAL" || ci_fail "CI registration poll delay failed (exit $?)."
  done
  run_id="$CI_RUN_ID"
  poll=0
  while [ "$CI_RUN_STATUS" != "completed" ]; do
    if [ "$poll" -ge "$CI_OUTCOME_POLLS" ]; then
      ci_fail "run $run_id is still $CI_RUN_STATUS after $CI_OUTCOME_POLLS polls."
    fi
    echo "ci: run $run_id $CI_RUN_STATUS (poll $poll of $CI_OUTCOME_POLLS)"
    sleep "$CI_OUTCOME_INTERVAL" || ci_fail "CI completion poll delay failed (exit $?)."
    poll=$((poll + 1))
    ci_lookup
    if [ "$CI_STATE" != "run" ]; then
      ci_fail "run $run_id is no longer listed for $RELEASE_COMMIT."
    fi
  done
  [ "$CI_RUN_CONCLUSION" = "success" ] || ci_fail "run $run_id concluded \"$CI_RUN_CONCLUSION\", not success."
  echo "ci: run $run_id succeeded"
}

# Anchor TMPDIR to the caller's cwd once. A relative TMPDIR would otherwise be
# resolved against different directories before and after the `cd`, so the
# snapshot would be written in one place and validated/unlinked in another.
NOTES_TMPDIR="${TMPDIR:-/tmp}"
case "$NOTES_TMPDIR" in
  /*) ;;
  *) NOTES_TMPDIR="$PWD/$NOTES_TMPDIR" ;;
esac

NOTES_FILE=""
NOTES_TEMP=""
PRECONDITIONS_PASSED=0
cleanup() {
  if [ "$DRY_RUN" = "--dry-run" ] && [ "$PRECONDITIONS_PASSED" -eq 1 ]; then
    git -C "$ROOT" checkout -- CHANGELOG.md packages/scoutline/package.json packages/scoutline/package-lock.json
  fi
  # Remove only the driver-owned file. A --notes-file path belongs to the
  # caller and must survive failure, dry-run, and success (#481).
  if [ -n "$NOTES_TEMP" ] && [ -f "$NOTES_TEMP" ]; then
    rm -f "$NOTES_TEMP" || true
  fi
}
trap cleanup EXIT

# Resolve a caller-relative --notes-file before any `cd`, then freeze its bytes
# once into a driver-owned temporary file. The retitle and version bump rewrite
# CHANGELOG.md and the package files before gh runs; snapshotting here means an
# aliased path (CHANGELOG.md itself, a symlink, or a hard link) can never change
# what gh reads. Release-owned paths still undergo the usual retitle or bump.
if [ -n "$NOTES_SOURCE" ]; then
  case "$NOTES_SOURCE" in
    /*) ;;
    *) NOTES_SOURCE="$PWD/$NOTES_SOURCE" ;;
  esac
  [ -e "$NOTES_SOURCE" ] || { echo "release notes file not found: $NOTES_SOURCE" >&2; exit 1; }
  [ -f "$NOTES_SOURCE" ] || { echo "release notes path is not a regular file: $NOTES_SOURCE" >&2; exit 1; }
  [ -r "$NOTES_SOURCE" ] || { echo "release notes file is not readable: $NOTES_SOURCE" >&2; exit 1; }
  NOTES_TEMP="$(mktemp "$NOTES_TMPDIR/scoutline-release-notes.XXXXXX")"
  NOTES_FILE="$NOTES_TEMP"
  cp -- "$NOTES_SOURCE" "$NOTES_FILE" || {
    echo "failed to read release notes file: $NOTES_SOURCE" >&2
    exit 1
  }
  has_meaningful_text "$NOTES_FILE" "release notes file has no meaningful content (whitespace-only): $NOTES_SOURCE"
fi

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

# Refuse a blank CHANGELOG fallback BEFORE the retitle mutates anything. The
# [Unreleased] body becomes the release section verbatim, so this is the same
# content the post-retitle gate re-checks (#445). Curated notes skip this:
# their own path/content is validated at argument parsing.
if [ -z "$NOTES_SOURCE" ]; then
  NOTES_FILE="$(mktemp "$NOTES_TMPDIR/scoutline-release-notes.XXXXXX")"
  NOTES_TEMP="$NOTES_FILE"
  awk 'index($0, "## [Unreleased]")==1 {f=1; next} f && /^## /{exit} f' CHANGELOG.md > "$NOTES_FILE"
  has_meaningful_text "$NOTES_FILE" "empty release notes — aborting (CHANGELOG [Unreleased] has no non-whitespace content)"
fi

# Dry-run safety net (#170): retitle+bump mutate the tree and the old
# happy-path-only restore stranded them on any gate failure under set -e.
# One EXIT trap restores on normal exits, set -e failures, SIGTERM, and
# SIGINT (job control on — the real Ctrl-C case); SIGKILL cannot be
# trapped by any shell.
PRECONDITIONS_PASSED=1

step "retitle CHANGELOG Unreleased -> $VERSION (verified)"
python3 - "$VERSION" "$TODAY" <<'PYEOF'
import re
import sys
version, today = sys.argv[1], sys.argv[2]
p = "CHANGELOG.md"
s = open(p).read()
# Headings only: the Unreleased body may legitimately quote the literal
# "## [Unreleased]" string inline (e.g. describing the release-notes gate).
heading = re.compile(r"^## \[Unreleased\][ \t]*$", re.M)
assert heading.search(s), "Unreleased vanished before retitle"
s, count = heading.subn(f"## [{version}] - {today}", s, count=1)
assert count == 1, "retitle did not land"
assert re.search(r"^## \[" + re.escape(version) + r"\] - " + re.escape(today) + r"$", s, re.M), "retitle did not land"
assert not heading.search(s), "retitle did not land"
# 0.21.1 cut: create the successor [Unreleased] stub in the SAME edit —
# science-conformance pins its existence, and the post-release
# disappearance trap has bitten twice before (MEMORY).
s = s.replace(
    "# Changelog\n\n## [" + version + "]",
    "# Changelog\n\n## [Unreleased]\n\n## [" + version + "]",
    1,
)
assert heading.search(s), "successor stub did not land"
open(p, "w").write(s)
PYEOF

step "bump package version (verified)"
(cd "$PKG" && fnm exec --using 24 npm version "$VERSION" --no-git-tag-version)
grep -q "\"version\": \"$VERSION\"" "$PKG/package.json" || { echo "package.json bump did not land" >&2; exit 1; }

if [ -n "$PREPARE_ONLY" ]; then
  step "release CI will run both test gates and pack the artifact"
else
  step "gates (offline + glob)"
  (cd "$PKG" && fnm exec --using 24 npm run test:offline 2>&1 | grep -E "^ℹ (tests|pass|fail)")
  (cd "$PKG" && fnm exec --using 24 node --test tests/*.test.js 2>&1 | grep -E "^ℹ (tests|pass|fail)")
fi

step "resolve release notes (must contain non-whitespace text)"
if [ -n "$NOTES_SOURCE" ]; then
  NOTES_ORIGIN="curated --notes-file (frozen at validation)"
else
  NOTES_ORIGIN="CHANGELOG section"
  awk -v sec="## [$VERSION]" 'index($0, sec)==1 {f=1; next} f && /^## /{exit} f' CHANGELOG.md > "$NOTES_FILE"
fi
# Re-check after the retitle/gates: this is the exact file gh will read. The
# curated path is the byte-for-byte snapshot taken at argument parsing, so a
# later edit to the caller's file, or an alias of a release-rewritten file,
# cannot change what ships.
has_meaningful_text "$NOTES_FILE" "empty release notes — aborting ($NOTES_ORIGIN has no non-whitespace content)"
echo "notes: $(wc -c < "$NOTES_FILE") bytes ($NOTES_ORIGIN)"

if [ "$DRY_RUN" = "--dry-run" ]; then
  step "dry run — restoring tree"
  echo "dry run complete — tree restored, nothing committed/shipped"
  echo "the CI wait is not exercised: it needs the pushed release commit"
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

if [ -n "$SKIP_CI_WAIT" ]; then
  step "CI wait skipped (--skip-ci-wait)"
  echo "WARNING: --skip-ci-wait given: publishing $RELEASE_COMMIT without a successful ci run."
else
  trap 'ci_fail "CI wait interrupted by SIGINT."' INT
  trap 'ci_fail "CI wait interrupted by SIGTERM."' TERM
  trap 'ci_fail "CI wait interrupted by SIGHUP."' HUP
  step "wait for CI on the pushed commit (workflow ci, branch main, event push)"
  wait_for_ci
  trap - INT TERM HUP
fi

if [ -n "$PREPARE_ONLY" ]; then
  echo "Prepared scoutline@$VERSION. To publish with npm OIDC:"
  echo "  gh workflow run publish.yml --ref v$VERSION --repo $CI_REPO"
  exit 0
fi

step "github release"
gh release create "v$VERSION" --repo "$CI_REPO" --verify-tag --title "$VERSION" --notes-file "$NOTES_FILE"

step "npm publish"
(cd "$PKG" && fnm exec --using 24 npm publish)

step "registry check"
sleep 20
[ "$(npm view scoutline dist-tags.latest)" = "$VERSION" ] || { echo "registry does not serve $VERSION yet (lag)" >&2; exit 1; }
echo "RELEASED scoutline@$VERSION"
