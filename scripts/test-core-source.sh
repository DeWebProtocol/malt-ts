#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd -P)"
source="$(realpath "${1:?expected a trusted Rust Core source checkout}")"
out="$(realpath -m "${2:-$(mktemp -d)}")"
case "$out/" in "$root/assets/"*) echo "expected an output outside assets" >&2; exit 1;; esac
node "$root/scripts/wasm.mjs" development "$source" "$out"
"$root/scripts/test-wasm.sh" "$out" "$source/tests/vectors/authentication-v1.json"
