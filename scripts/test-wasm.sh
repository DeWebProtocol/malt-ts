#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
assets="$(realpath "$1")"
writer="$assets/writer"
node --test node-tests/malt-writer-workers.mjs
node scripts/run-conformance.mjs "$assets" "$2"
node scripts/run-authentication-router-smoke.mjs "$writer" "$PWD/scripts/run-writer-worker-node.mjs"
node scripts/run-writer-worker-smoke.mjs "$writer/malt-writer.wasm" "$writer/malt-writer-workers.mjs" "$writer/malt-writer-worker.mjs" ipa compact
