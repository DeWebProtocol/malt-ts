#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
exec node "$root/scripts/wasm.mjs" check writer "${1:-$root/assets/writer}"
