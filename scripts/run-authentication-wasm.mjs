import assert from 'node:assert/strict'
import { webcrypto } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { encodeIndexLabel } from '../src/coordinate.mjs'

const [kind, wasm, runtime, corpusPath, backend = 'all'] = process.argv.slice(2)
assert(['verifier', 'writer'].includes(kind), 'select verifier or writer')
assert(['all', 'kzg', 'ipa'].includes(backend), 'select all, kzg, or ipa')
globalThis.crypto ??= webcrypto
await import(pathToFileURL(runtime).href)
const go = new globalThis.Go()
go.argv = ['malt.wasm', `--backend=${backend}`]
globalThis.maltVerifierBackend = backend
const { instance } = await WebAssembly.instantiate(await readFile(wasm), go.importObject)
let failure
void go.run(instance).catch(error => { failure = error })
const name = kind === 'verifier' ? 'maltVerifyAuthentication' : 'maltPrepareAuthentication'
const deadline = Date.now() + 120000
while (typeof globalThis[name] !== 'function') {
  if (failure) throw failure
  assert(Date.now() < deadline, 'WASM initialization timed out')
  await new Promise(resolve => setTimeout(resolve, 10))
}
const corpus = JSON.parse(await readFile(corpusPath, 'utf8'))
assert.equal(corpus.schema, 'malt.conformance.authentication/1')
if (kind === 'verifier') {
  const derive = (profile, bytes) => JSON.parse(globalThis.maltDeriveCoordinate(profile, bytes))
  for (const index of [0n, 42n, 9007199254740993n, 18446744073709551615n]) {
    const label = new Uint8Array(8)
    new DataView(label.buffer).setBigUint64(0, index, false)
    assert.deepEqual(derive(1, label), {kind: 'index', index: String(index)})
  }
  const key = Uint8Array.from({length: 32}, (_, i) => i)
  assert.deepEqual(derive(1, key), {kind:'key', key: Buffer.from(key).toString('base64')})
  assert.deepEqual(derive(2, new TextEncoder().encode('@payload')), {kind:'key', key: 'WG2RKG7FVDG1oDI45hXWKHCvy9y+sUC28l0lMcxB8kc='})
  for (const id of [0, 3, 255]) assert(derive(id, key).error)
  assert.match(derive(2, new Uint8Array()).error, /nonempty/)
  for (const bytes of [new Uint8Array(), new TextEncoder().encode('42'), new Uint8Array(33)]) assert(derive(1, bytes).error)
  for (const vector of corpus.vectors) {
    const result = JSON.parse(globalThis[name](JSON.stringify(vector.verification)))
    assert.equal(result.profile, vector.verification.request.profile, vector.id)
    const profile = /^profile-([12])\./.exec(vector.id)?.[1]
    assert(profile, `unknown vector profile: ${vector.id}`)
    const installed = backend === 'all' || profile === (backend === 'kzg' ? '1' : '2')
    assert.equal(result.valid, vector.valid && installed, `${vector.id}: ${result.error || ''}`)
    if (vector.valid && !installed) assert.match(result.error, /VC profile [12] is not installed/)
  }
  assert.equal(JSON.parse(globalThis[name]('{}')).valid, false)
  console.log(`V0 WASM verifier ${backend} passed: ${corpus.vectors.length} vectors`)
} else {
  const id = backend === 'ipa' ? 2 : 1
  const state = { descriptor: { layout: 1, derivation_profile: 2, vc_profile: id }, entries: [
    { label: 'YS9i', target: { '/': 'bafkqaaa' } },
    { label: 'QHBheWxvYWQ=', target: { '/': 'bafkqaaa' } },
    { label: 'AA==', target: { '/': 'bafkqaaa' } }
  ] }
  const candidate = JSON.parse(await globalThis[name](new TextEncoder().encode(JSON.stringify(state))))
  const expected = corpus.vectors.find(v => v.id === `profile-${id}.opaque-label`)
  assert.equal(candidate.root, expected.verification.request.root)
  assert.equal(candidate.profile, 'malt.authentication/6')
  assert(candidate.nodes.length > 0)
  const width = id === 1 ? 4096 : 256
  const target = { '/': 'bafkqaaa' }
  const sparseList = {
    descriptor: { layout: 2, derivation_profile: 1, vc_profile: id },
    payload_cid: target,
    entries: [0, 2 * width].map(index => ({ label: encodeIndexLabel(index), target }))
  }
  const sparseCandidate = JSON.parse(await globalThis[name](new TextEncoder().encode(JSON.stringify(sparseList))))
  const emptyCell = corpus.vectors.find(vector => vector.id === `profile-${id}.empty-list-cell`)
  assert.equal(sparseCandidate.root, emptyCell.verification.request.root, 'sparse List Root differs from Core')
  await assert.rejects(() => globalThis[name]('{}'))
  const emptyLabel = { ...state, entries: [{ label: '', target }] }
  await assert.rejects(() => globalThis[name](new TextEncoder().encode(JSON.stringify(emptyLabel))), /nonempty/)
  state.descriptor.layout = 255
  await assert.rejects(() => globalThis[name](new TextEncoder().encode(JSON.stringify(state))))
  state.descriptor.layout = 1
  state.descriptor.derivation_profile = 255
  await assert.rejects(() => globalThis[name](new TextEncoder().encode(JSON.stringify(state))))
  console.log(`V0 WASM writer ${backend}: exact native Root and rejection checks passed`)
}
process.exit(0)
