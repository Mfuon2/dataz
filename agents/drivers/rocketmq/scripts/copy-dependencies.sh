#!/usr/bin/env bash
set -euo pipefail

fixture="${1:?fixture directory required}"
maven="${MAVEN:-mvn}"
# Resolve the exact plugin directly, without downloading Maven prefix metadata.
goal=org.apache.maven.plugins:maven-dependency-plugin:3.8.1:copy-dependencies
log=$(mktemp "${TMPDIR:-/tmp}/dataz-rocketmq-maven.XXXXXX")
trap 'rm -f "$log"' EXIT

for attempt in 1 2 3; do
  args=(-B -ntp -C -f "$fixture/pom.xml")
  # Only retry failed transfers. Force Maven to recheck cached resolution failures.
  if (( attempt > 1 )); then args+=(-U); fi
  if "$maven" "${args[@]}" "$goal" -DoutputDirectory="$fixture/lib" >"$log" 2>&1; then
    exit 0
  fi
  if (( attempt == 3 )) || ! grep -Eiq '429|50[0234]|timed out|connection reset|temporary failure|too many requests' "$log"; then
    cat "$log" >&2
    exit 1
  fi
  echo "Temporary Maven transfer failure on attempt $attempt. Retrying..." >&2
  sleep $((attempt * 10))
done
