// @vitest-environment node
import { afterEach, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, cpSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { checkLock, checkTag, checkRelease, checkSource, lock, sha } from '../scripts/core.mjs'
import { checkAssets } from '../scripts/wasm.mjs'
import { wasmAssetSetFiles } from '../vite/index.mjs'

const temporary = []
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), 'malt-core-'))
  temporary.push(dir)
  return dir
}
afterEach(() => temporary.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true })))

it.each(Object.keys(lock))('rejects invalid or floating Core %s', field => {
  expect(() => checkLock({ ...lock, [field]: 'main' })).toThrow()
})
const tag = 'refs/tags/' + lock.version
const ref = lock.source_commit + '\t' + tag
const other = '0'.repeat(64) + '\t' + tag
it('binds lightweight and peeled annotated tags', () => {
  checkTag(ref)
  checkTag(other + '\n' + ref + '^{}')
})
it.each([other, ref + '\n' + other + '^{}', ref + '\n' + ref, ref + '^{}', ref + '-rc.1', ''])(
  'rejects missing, moved or ambiguous tag %s', refs => expect(() => checkTag(refs)).toThrow())
const release = { tagName: lock.version, isDraft: false, isPrerelease: false,
  url: 'https://github.com/DeWebProtocol/malt-core-rust/releases/tag/' + lock.version }
it('requires the published Core release', () => checkRelease(release))
it.each([{ tagName: 'main' }, { isDraft: true }, { isPrerelease: true }, { url: 'https://example.test' }])(
  'rejects an inconsistent release %j', delta => expect(() => checkRelease({ ...release, ...delta })).toThrow())
it('checks Cargo.lock before compiling', () => {
  const dir = scratch()
  writeFileSync(join(dir, 'Cargo.lock'), '')
  expect(() => checkSource(dir)).toThrow('Cargo lock mismatch')
})
it.each(['writer', 'verifier'])('checks the distributed %s asset set', kind => checkAssets(kind, 'assets/' + kind))
it.each(wasmAssetSetFiles.writer.filter(name => name !== 'SHA256SUMS'))('rejects rehashed changes to %s', name => {
  const dir = scratch()
  cpSync('assets/writer', dir, { recursive: true })
  writeFileSync(join(dir, name), 'changed')
  const files = wasmAssetSetFiles.writer.filter(file => file !== 'SHA256SUMS')
  writeFileSync(join(dir, 'SHA256SUMS'), files.map(file => sha(readFileSync(join(dir, file))) + '  ' + file + '\n').join(''))
  expect(() => checkAssets('writer', dir)).toThrow()
})
