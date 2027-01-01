#!/usr/bin/env bash
# Usage: wait-for-workflow.sh <workflow file> [max seconds]
# Waits until no earlier-started run of the named workflow is queued or running, so the database
# backup and Supabase migrations never touch production at the same time. Only earlier runs count,
# so two workflows waiting for each other can't deadlock.
# Needs GH_TOKEN, GITHUB_REPOSITORY, GITHUB_RUN_ID and the job permission "actions: read".
set -euo pipefail

workflow=$1
max=${2:-1800}
waited=0
mine=$(gh api "repos/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID" --jq .created_at)
while :; do
  busy=0
  for status in queued in_progress waiting pending requested; do
    n=$(gh api "repos/$GITHUB_REPOSITORY/actions/workflows/$workflow/runs?status=$status&per_page=20" \
      --jq "[.workflow_runs[] | select(.id != $GITHUB_RUN_ID and .created_at < \"$mine\")] | length")
    busy=$((busy + n))
  done
  if (( busy == 0 )); then
    echo "No earlier $workflow run is active."
    exit 0
  fi
  if (( waited >= max )); then
    echo "::error::$workflow has been running for over $((max / 60)) minutes. Check Actions, then rerun this workflow."
    exit 1
  fi
  echo "Waiting for $busy active $workflow run(s)..."
  sleep 30
  waited=$((waited + 30))
done
