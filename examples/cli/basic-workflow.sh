#!/usr/bin/env bash
set -euo pipefail

# Basic dataz CLI workflow.
# Replace "local" with one of your saved connection names.

CONNECTION="${DATAZ_CONNECTION:-local}"

echo "==> Checking local DBX setup"
dataz doctor

echo "==> Listing connections"
dataz connections list --json

echo "==> Listing tables"
dataz schema list "$CONNECTION" --json

echo "==> Running a read-only query"
dataz query "$CONNECTION" "select 1 as ok" --json

echo "==> Building schema context for prompts"
dataz context "$CONNECTION" --tables users,orders
