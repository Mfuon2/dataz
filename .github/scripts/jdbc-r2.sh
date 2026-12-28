#!/usr/bin/env bash
set -euo pipefail

# The JDBC package is independent of the desktop release number.
if [[ -z "${SCCACHE_ENDPOINT:-}" || -z "${AWS_ACCESS_KEY_ID:-}" ]]; then
  exit 0
fi
export AWS_DEFAULT_REGION=auto AWS_REQUEST_CHECKSUM_CALCULATION=when_required
fingerprint=$(git ls-tree HEAD plugins/jdbc .github/scripts/ci-gradle.py | sha256sum | cut -d' ' -f1)
prefix="s3://dataz-build-artifacts/jdbc/temurin-21/$fingerprint"
package=plugins/jdbc/dist/dataz-jdbc-plugin-latest.zip
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT

transfer() {
  aws --endpoint-url "https://$SCCACHE_ENDPOINT" --cli-connect-timeout 5 --cli-read-timeout 30 s3 cp --only-show-errors "$@"
}

case "$1" in
  save)
    digest=$(sha256sum "$package" | cut -d' ' -f1)
    transfer "$package" "$prefix/$digest.zip"
    printf '%s\n' "$digest" > "$scratch/sha256"
    transfer "$scratch/sha256" "$prefix/sha256"
    ;;
  restore)
    if ! transfer "$prefix/sha256" "$scratch/sha256"; then
      echo "JDBC cache miss, building locally"
      exit 0
    fi
    read -r digest < "$scratch/sha256"
    [[ "$digest" =~ ^[0-9a-f]{64}$ ]]
    transfer "$prefix/$digest.zip" "$scratch/package.zip"
    echo "$digest  $scratch/package.zip" | sha256sum -c -
    unzip -tq "$scratch/package.zip"
    mkdir -p "$(dirname "$package")"
    mv "$scratch/package.zip" "$package"
    echo "hit=true" >> "$GITHUB_OUTPUT"
    ;;
  *) exit 2 ;;
esac
