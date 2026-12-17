#!/usr/bin/env bash
set -euo pipefail

output_file=$(mktemp)
node_path=$(command -v node)
set +e
env -i "$node_path" dist/index.cjs >"$output_file" 2>&1
exit_code=$?
set -e

output=$(cat "$output_file")
rm -f "$output_file"

if [[ $exit_code -eq 0 ]]; then
  echo "Smoke test failed: bundled action exited successfully without a GitHub event or api-key."
  exit 1
fi

if [[ "$output" == *"Dynamic require"* ]] ||
  [[ "$output" == *"Cannot find module"* ]] ||
  [[ "$output" != *"No issue payload"* &&
     "$output" != *"Input required and not supplied: api-key"* ]]; then
  echo "Smoke test failed: unexpected bundled action output:"
  echo "$output"
  exit 1
fi

echo "Bundle smoke passed: bundled action failed with a SignalKiln startup error."
