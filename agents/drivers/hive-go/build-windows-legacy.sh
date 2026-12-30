#!/usr/bin/env bash
set -euo pipefail

output="${1:?missing Windows x64 output path}"
[[ "$output" = /* ]] || output="$PWD/$output"
agents=$(cd "$(dirname "$0")/../.." && pwd)
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT

# Go 1.20 also parses the go.mod files of local replacements.
mkdir -p "$stage"/{drivers,go-common}
cp -R "$agents"/go-common/{gohive,gosasl,go-gssapi} "$stage/go-common/"
cp -R "$agents/drivers/hive-go" "$stage/drivers/"
cd "$stage"
for module in drivers/hive-go go-common/gohive go-common/gosasl; do
  cp "$module/go.windows-legacy.mod" "$module/go.mod"
done
cd drivers/hive-go
cp go.windows-legacy.sum go.sum
export GOTOOLCHAIN=local GOWORK=off
go test -mod=readonly ./...
CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build -mod=readonly -trimpath -ldflags="-s -w" -o "$output" .
go version -m "$output" | grep ': go1\.20\.14$'
