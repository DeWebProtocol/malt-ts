#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
if [[ "${1:-}" == --print-source-digest ]]; then
  exec node "$root/scripts/wasm.mjs" digest
fi
out="$(realpath -m "${1:-$root/assets}")"
tmp="$(mktemp -d)"
trap 'rm -rf -- "$tmp"' EXIT
cd "$root"
# Keep repository configuration and paths from the caller out of the source selection.
node --input-type=module - "$tmp" <<'JS'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { auditTag, lock } from './scripts/core.mjs'
auditTag()
const env = { ...process.env, GIT_CONFIG_NOSYSTEM:'1', GIT_CONFIG_GLOBAL:'/dev/null', GIT_TERMINAL_PROMPT:'0' }
for (const key of ['GIT_DIR','GIT_WORK_TREE','GIT_CONFIG_COUNT','GIT_CONFIG_PARAMETERS','GIT_INDEX_FILE']) delete env[key]
const git = (...args) => execFileSync('git', args, { cwd: process.argv[2], env, encoding: 'utf8' }).trim()
git('init', '--quiet', '--object-format=sha256')
git('fetch', '--quiet', '--no-tags', '--depth=1', lock.source_repository, 'refs/tags/' + lock.version)
assert.equal(git('rev-parse', 'FETCH_HEAD^{commit}'), lock.source_commit, 'wrong Rust Core revision')
git('checkout', '--quiet', '--detach', lock.source_commit)
JS
node scripts/wasm.mjs build "$tmp" "$out"
if [[ -n "${MALT_TEST_CORPUS:-}" ]]; then
  install -m 644 "$tmp/tests/vectors/authentication-v1.json" "$MALT_TEST_CORPUS"
fi
