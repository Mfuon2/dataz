#!/usr/bin/env bash
set -euo pipefail
tag=${1:?release tag required}
signed=${2:?signed manifest required}
[[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-beta\.[0-9]{8}\.[0-9]+)?$ ]] || exit 1
base=https://github.com/Mfuon2/dataz/releases
endpoint="$base/latest/download/latest.json"
if [[ "$tag" == *-beta.* ]]; then endpoint="$base/download/$tag/latest.json"; fi
# The signing job already verified each binary. Require the public document
# to match it byte-for-byte, including signatures and every platform URL.
jq -e --arg version "${tag#v}" --arg prefix "$base/download/$tag/" '
  .version == $version and (.platforms | length > 0) and
  ([.platforms[], .jdbc_plugin] | all((.url | startswith($prefix)) and (.signature | type == "string" and length > 0)))
' "$signed" >/dev/null
tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT
for delay in 0 3 6 12 24; do
  sleep "$delay"
  if curl -fsSL --proto '=https' --max-time 20 "$endpoint" -o "$tmp" && cmp -s "$tmp" "$signed"; then
    exit 0
  fi
done
echo "Published metadata does not match signed $tag at $endpoint" >&2
exit 1
