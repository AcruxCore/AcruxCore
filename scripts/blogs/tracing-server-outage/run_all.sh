#!/usr/bin/env bash
# run_all.sh — every run in the post, one at a time (about six hours).
#   UP   = folder with the upstream clones (see README.md)
#   REPO = a checkout of this repository (for AcruxCore's docker-compose.local.yml)
# Each tool runs twice; the untraced app runs twice with shorter phases (nothing changes
# for it between phases). Extra runs:
#   acrux pre-r1     the SDK release before the retry fix (acruxcore 0.23.0, image 2026.11.13)
#   phoenix batch-r1    Phoenix with register(batch=True), its one non-default setting
#   acrux buffer20k-r1  max_queued_spans=20000 set by hand, run on the SDK before 20,000
#                       became the default (see NOTES.md); with 0.24.0 it equals the default
# The acrux-buf10k-r1/r2 results came from earlier commits of the fix (NOTES.md) and are not
# re-run here. The other AcruxCore runs use acruxcore 0.24.0 and image 2026.11.14, the
# releases with the fix (run.py's defaults).
set -euo pipefail
cd "$(dirname "$0")"
: "${UP:?set UP}" "${REPO:?set REPO}"
export UP REPO
PY=${PY:-python3}

# SKIP="langfuse-r1 none-r1" skips runs already in results/ (to resume after a stop).
SKIP=${SKIP:-}
run() {
  [[ " $SKIP " == *" $1-$2 "* ]] && { echo "=== skip $1 $2"; return; }
  echo "=== $(date +%H:%M:%S) $*"
  "$PY" run.py "$@" 2>&1 | grep -E '"kind": "(stack_up|stack_started|app_done|drained|stored)"|Error|Traceback' || true
}

run none r1 --phase-min 2.5
ACX_IMAGE_TAG=2026.11.13 run acrux pre-r1 --venv acrux-pre
for r in r1 r2; do
  run langfuse "$r"
  run phoenix "$r"
  run opik "$r"
  run mlflow "$r"
  run acrux "$r"
done
run phoenix batch-r1 --app-env PHOENIX_BATCH=1
run acrux buffer20k-r1 --app-env ACX_MAX_QUEUED_SPANS=20000
run none r2 --phase-min 2.5
echo "=== $(date +%H:%M:%S) all done"
