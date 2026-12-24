import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

export const root = fileURLToPath(new URL('../', import.meta.url))
export const sha = data => createHash('sha256').update(data).digest('hex')
export const repository = 'DeWebProtocol/malt-core-rust'
export const lock = JSON.parse(readFileSync(join(root, 'malt-core.lock.json')))
export const target = 'wasm32-unknown-unknown'
export const features = ['wasm-kzg-precompute']

export function checkLock(pin) {
  assert.equal(pin.schema, 'malt.ts-core-lock/v3')
  assert.equal(pin.source_repository, 'https://github.com/' + repository + '.git')
  assert.match(pin.version, /^v0\.0\.\d+(?:-[\w.-]+)?$/)
  assert.match(pin.rust_version, /^\d+\.\d+\.\d+$/)
  for (const field of ['source_commit', 'cargo_lock_sha256', 'corpus_sha256', 'wasm_sha256', 'table_sha256']) {
    assert.match(pin[field], /^[a-f0-9]{64}$/, 'invalid ' + field)
  }
}
checkLock(lock)

export function checkTag(refs) {
  const tag = 'refs/tags/' + lock.version
  const lines = refs.trim().split('\n').map(line => line.split('\t'))
  const ids = new Map(lines.map(([id, ref]) => [ref, id]))
  assert.equal(ids.size, lines.length)
  assert(ids.has(tag) && [...ids.keys()].every(ref => ref === tag || ref === tag + '^{}'))
  for (const id of ids.values()) assert.match(id, /^[a-f0-9]{64}$/)
  assert.equal(ids.get(tag + '^{}') ?? ids.get(tag), lock.source_commit, 'Core tag moved')
}
export function auditTag() {
  checkTag(execFileSync(join(root, 'scripts/resolve-core-tag.sh'), [lock.source_repository, lock.version], { encoding: 'utf8' }))
}
export function checkRelease(release) {
  assert.equal(release.tagName, lock.version)
  assert.equal(release.isDraft, false)
  assert.equal(release.isPrerelease, lock.version.includes('-'))
  assert.equal(release.url, 'https://github.com/' + repository + '/releases/tag/' + lock.version)
}
export function checkSource(source) {
  assert.equal(sha(readFileSync(join(source, 'Cargo.lock'))), lock.cargo_lock_sha256, 'Cargo lock mismatch')
  assert.equal(sha(readFileSync(join(source, 'tests/vectors/authentication-v1.json'))), lock.corpus_sha256, 'corpus mismatch')
  const version = /^version = "([^"]+)"$/m.exec(readFileSync(join(source, 'Cargo.toml'), 'utf8'))?.[1]
  assert.equal('v' + version, lock.version)
}
