#!/usr/bin/env bash
# Reports how far this fork has drifted from upstream, and whether the next
# merge would conflict — without touching the working tree.
#
# Why: this fork carries an unpublished explorer/IDE layer plus Android support
# on top of upstream. Upstream ships often (225 commits / 2129 files in the
# 2026-12-03..07 window alone), and a fork that only discovers a 2000-file merge
# when someone finally tries it has already lost the ability to review it. The
# cheap early warning is a read-only merge rehearsal: `git merge-tree` builds the
# result in the object store and reports conflicts, leaving HEAD, the index and
# the working tree untouched.
#
# Run weekly, or in CI on a schedule. Exit code is the signal:
#   0 — clean (no textual conflicts)      1 — conflicts present      2 — can't run
#
# Usage:
#   ./scripts/upstream-drift.sh                    # fetch, then report
#   ./scripts/upstream-drift.sh --no-fetch         # offline / CI cache
#   ./scripts/upstream-drift.sh --base origin/main # compare against a different ref
#   ./scripts/upstream-drift.sh --json             # machine-readable
set -eu

UPSTREAM_REMOTE="upstream"
UPSTREAM_REF="upstream/main"
BASE_REF="HEAD"
DO_FETCH=1
AS_JSON=0

while [ $# -gt 0 ]; do
  case "$1" in
    --no-fetch) DO_FETCH=0; shift ;;
    --base) BASE_REF="${2:-}"; shift 2 ;;
    --json) AS_JSON=1; shift ;;
    -h|--help) sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

cd "$(git rev-parse --show-toplevel)"

if ! git remote get-url "$UPSTREAM_REMOTE" >/dev/null 2>&1; then
  echo "FAIL: no '$UPSTREAM_REMOTE' remote. Add it:" >&2
  echo "  git remote add $UPSTREAM_REMOTE https://github.com/multica-ai/multica.git" >&2
  exit 2
fi

if [ "$DO_FETCH" -eq 1 ]; then
  # Fetch failures are reported but not fatal: a stale reference still produces
  # a useful drift number, and a network blip should not turn a schedule red.
  if ! git fetch --quiet "$UPSTREAM_REMOTE" 2>/dev/null; then
    echo "WARN: git fetch $UPSTREAM_REMOTE failed; reporting against the cached ref" >&2
  fi
fi

if ! git rev-parse --verify --quiet "$UPSTREAM_REF" >/dev/null; then
  echo "FAIL: $UPSTREAM_REF not found locally (run without --no-fetch once)." >&2
  exit 2
fi

BEHIND=$(git rev-list --count "$BASE_REF..$UPSTREAM_REF")
AHEAD=$(git rev-list --count "$UPSTREAM_REF..$BASE_REF")
UPSTREAM_HEAD=$(git rev-parse --short "$UPSTREAM_REF")
BASE_HEAD=$(git rev-parse --short "$BASE_REF")
BASE_NAME=$(git rev-parse --abbrev-ref "$BASE_REF")

# Read-only rehearsal. `--write-tree` prints the merged tree id on line 1 and
# leaves conflict paths (with --name-only) on the following lines; the exit code
# is 1 when conflicts exist. Nothing here mutates the repository.
set +e
TREE_OUT=$(git merge-tree --write-tree --name-only "$BASE_REF" "$UPSTREAM_REF" 2>/dev/null)
TREE_STATUS=$?
set -e

CONFLICT_COUNT=0
CONFLICT_FILES=""
if [ "$TREE_STATUS" -eq 1 ]; then
  CONFLICT_FILES=$(printf '%s\n' "$TREE_OUT" | tail -n +2 | sed '/^$/d')
  CONFLICT_COUNT=$(printf '%s\n' "$CONFLICT_FILES" | sed '/^$/d' | wc -l | tr -d ' ')
elif [ "$TREE_STATUS" -ne 0 ]; then
  echo "FAIL: git merge-tree exited $TREE_STATUS (bad ref or missing objects)." >&2
  exit 2
fi

if [ "$AS_JSON" -eq 1 ]; then
  # Hand-rolled JSON: no jq dependency, and the payload is three scalars plus an
  # array of paths that contain no quotes.
  printf '{"base":"%s","baseHead":"%s","upstreamHead":"%s","behind":%s,"ahead":%s,"conflicts":%s,"conflictFiles":[' \
    "$BASE_NAME" "$BASE_HEAD" "$UPSTREAM_HEAD" "$BEHIND" "$AHEAD" "$CONFLICT_COUNT"
  FIRST=1
  if [ -n "$CONFLICT_FILES" ]; then
    while IFS= read -r f; do
      [ -z "$f" ] && continue
      if [ "$FIRST" -eq 1 ]; then FIRST=0; else printf ','; fi
      printf '"%s"' "$f"
    done <<EOF
$CONFLICT_FILES
EOF
  fi
  printf ']}\n'
else
  echo "base            : $BASE_NAME ($BASE_HEAD)"
  echo "upstream        : $UPSTREAM_REF ($UPSTREAM_HEAD)"
  echo "behind upstream : $BEHIND commits"
  echo "fork-only       : $AHEAD commits"
  if [ "$CONFLICT_COUNT" -eq 0 ]; then
    echo "merge rehearsal : CLEAN (no textual conflicts)"
  else
    echo "merge rehearsal : $CONFLICT_COUNT conflicting file(s)"
    printf '%s\n' "$CONFLICT_FILES" | sed 's/^/  - /'
  fi
fi

[ "$CONFLICT_COUNT" -eq 0 ] && exit 0
exit 1
