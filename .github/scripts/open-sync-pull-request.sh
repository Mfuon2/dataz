#!/usr/bin/env bash
# Publishes the current HEAD on a bot-owned branch and opens (or reuses) a pull
# request into the integration branch.
#
# Release workflows use this instead of pushing to a protected branch: dev
# requires a green `ci` check, and beta/stable accept changes only through
# promotion pull requests. The sync pull request carries the release commit to
# dev, from where it is promoted like any other change.
#
# Usage: open-sync-pull-request.sh <branch> <title> <body>
# Environment: GH_TOKEN (required), GITHUB_REPOSITORY (set by Actions),
#              SYNC_BASE_BRANCH (optional, defaults to dev).
#
# Pull requests opened with the default GITHUB_TOKEN do not start other
# workflows, so their required `ci` check waits for the next push. A personal
# access token in MCP_RELEASE_TOKEN avoids that.
set -euo pipefail

if [ "$#" -ne 3 ]; then
  echo "Usage: $0 <branch> <title> <body>" >&2
  exit 2
fi

branch="$1"
title="$2"
body="$3"
base="${SYNC_BASE_BRANCH:-dev}"
repository="${GITHUB_REPOSITORY:?GITHUB_REPOSITORY is required}"
: "${GH_TOKEN:?GH_TOKEN is required}"

case "$branch" in
  release-sync/*) ;;
  *)
    echo "::error::Sync branches must live under release-sync/, got '$branch'." >&2
    exit 2
    ;;
esac

# The branch belongs to this automation, so a rerun may replace it.
git push --force origin "HEAD:refs/heads/${branch}"

existing="$(gh pr list --repo "$repository" --head "$branch" --base "$base" --state open --json url --jq '.[0].url // empty')"
if [ -n "$existing" ]; then
  echo "::notice::Sync pull request already open: ${existing}"
  exit 0
fi

url="$(gh pr create --repo "$repository" --base "$base" --head "$branch" --title "$title" --body "$body")"
echo "::notice::Opened sync pull request: ${url}"
