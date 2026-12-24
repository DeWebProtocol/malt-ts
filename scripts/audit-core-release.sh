#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
node --input-type=module <<'JS'
import { execFileSync } from 'node:child_process'
import { auditTag, checkRelease, lock, repository } from './scripts/core.mjs'
auditTag()
checkRelease(JSON.parse(execFileSync('gh', ['release', 'view', lock.version, '--repo', repository, '--json', 'tagName,isDraft,isPrerelease,url'])))
console.log('Verified published Rust Core', lock.version, lock.source_commit)
JS
