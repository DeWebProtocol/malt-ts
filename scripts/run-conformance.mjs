// Run the actual Workers from the selected asset directory, including
// retained handles, normalized receipts and all three IPA execution policies.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Worker } from 'node:worker_threads'
import { once } from 'node:events'
import { encodeIndexLabel } from '../src/coordinate.mjs'

const [directory, corpusPath] = process.argv.slice(2)
const assets = pathToFileURL(resolve(directory) + '/')
const corpus = JSON.parse(await readFile(corpusPath))
assert.equal(corpus.schema, 'malt.conformance.authentication/1')
const verifier = new Worker(new URL('../test/fixtures/verifier-worker-harness.mjs', import.meta.url))
try {
  await once(verifier, 'message')
  let id = 0
  const send = async message => {
    const response = once(verifier, 'message')
    verifier.postMessage(message)
    return (await response)[0]
  }
  const wasmBytes = Uint8Array.from(await readFile(new URL('verifier/malt-verifier.wasm', assets))).buffer
  assert.equal((await send({ type: 'init', backend: 'all', wasmBytes })).type, 'ready')
  const verify = async (kind, value) => {
    const reply = await send({ type: 'verify', id: ++id, kind, json: JSON.stringify(value) })
    assert.equal(reply.id, id)
    if (reply.error) throw new Error(reply.error)
    return JSON.parse(reply.result)
  }
  const derive = (profile, bytes) => verify('derive', {profile, label: Buffer.from(bytes).toString('base64')})
  for (const index of [0n, 42n, 9007199254740993n, 18446744073709551615n]) {
    assert.deepEqual(await derive(1, Buffer.from(encodeIndexLabel(index), 'base64')), {kind: 'index', index: String(index)})
  }
  const key = Uint8Array.from({length: 32}, (_, i) => i)
  assert.deepEqual(await derive(1, key), {kind:'key', key: Buffer.from(key).toString('base64')})
  assert.deepEqual(await derive(2, Buffer.from('@payload')), {kind:'key', key:'WG2RKG7FVDG1oDI45hXWKHCvy9y+sUC28l0lMcxB8kc='})
  for (const profile of [0, 3, 255]) await assert.rejects(derive(profile, key))
  for (const bytes of [Buffer.alloc(0), Buffer.from('42'), Buffer.alloc(33)]) await assert.rejects(derive(1, bytes))
  await assert.rejects(derive(2, Buffer.alloc(0)))
  for (const vector of corpus.vectors) {
    const result = await verify('authentication', vector.verification)
    assert.equal(result.profile, vector.verification.request.profile, vector.id)
    assert.equal(result.valid, vector.valid, vector.id)
  }
  assert.equal((await verify('authentication', {})).valid, false)
  console.log('Rust verifier and coordinates passed', corpus.vectors.length, 'vectors')
} finally {
  await verifier.terminate()
}

const { createMaltWriterWorker } = await import(new URL('writer/malt-writer-workers.mjs', assets))
const module = await WebAssembly.compile(await readFile(new URL('writer/malt-writer.wasm', assets)))
function workerFactory({workerURL}) {
  const worker = new Worker(new URL('./run-writer-worker-node.mjs', import.meta.url), {workerData:{workerURL: String(workerURL)}})
  return {
    addEventListener: (type, fn) => worker.on(type, data => fn(type === 'message' ? { data } : {error: data})),
    postMessage: (message, transfer) => worker.postMessage(message, transfer),
    terminate: () => worker.terminate()
  }
}

for (const profile of ['', 'direct', 'compact', 'fast']) {
  const backend = profile ? 'ipa' : 'kzg'
  const worker = await createMaltWriterWorker({backend, profile, module, workerFactory,
    workerURL: new URL('writer/malt-writer-worker.mjs', assets), kzgPrecompute: profile ? undefined : 'disabled'})
  try {
    await worker.ready
    await checkWriter(worker, backend, profile)
    await checkRetained(worker, backend, profile)
    await checkBatch(worker, backend, profile)
  } finally {
    worker.terminate()
  }
}

async function checkWriter(worker, backend, profile) {
  const id = backend === 'ipa' ? 2 : 1
  await assert.rejects(worker.prepareAuthentication(backend, new TextEncoder().encode(JSON.stringify({
    descriptor: { layout: 1, derivation_profile: 2, vc_profile: 3 - id }, entries: []
  }))), /backend/)
  const state = { descriptor: { layout: 1, derivation_profile: 2, vc_profile: id }, entries: [
    { label: 'YS9i', target: { '/': 'bafkqaaa' } },
    { label: 'QHBheWxvYWQ=', target: { '/': 'bafkqaaa' } },
    { label: 'AA==', target: { '/': 'bafkqaaa' } }
  ] }
  const candidate = JSON.parse(await worker.prepareAuthentication(backend, new TextEncoder().encode(JSON.stringify(state))))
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
  const sparseCandidate = JSON.parse(await worker.prepareAuthentication(backend, new TextEncoder().encode(JSON.stringify(sparseList))))
  const emptyCell = corpus.vectors.find(vector => vector.id === `profile-${id}.empty-list-cell`)
  assert.equal(sparseCandidate.root, emptyCell.verification.request.root, 'sparse List Root differs from Core')
  await assert.rejects(() => worker.prepareAuthentication(backend, '{}'))
  const emptyLabel = { ...state, entries: [{ label: '', target }] }
  await assert.rejects(() => worker.prepareAuthentication(backend, new TextEncoder().encode(JSON.stringify(emptyLabel))))
  state.descriptor.layout = 255
  await assert.rejects(() => worker.prepareAuthentication(backend, new TextEncoder().encode(JSON.stringify(state))))
  state.descriptor.layout = 1
  state.descriptor.derivation_profile = 255
  await assert.rejects(() => worker.prepareAuthentication(backend, new TextEncoder().encode(JSON.stringify(state))))
  console.log(`V0 WASM writer ${backend}: exact native Root and rejection checks passed`)
}

async function checkRetained(worker, backend, profile) {
  const text = value => new TextEncoder().encode(value)
  const json = value => text(JSON.stringify(value))
  const first = 'bafkqaaa'
  const second = 'bafkreigh2akiscaildcw4535x7k5vfhq56bqddhziq3p4mwfmlz4vfu2ta'
  const state = {
    descriptor: { layout: 2, derivation_profile: 1, vc_profile: backend === 'ipa' ? 2 : 1 },
    entries: Array.from({ length: 256 }, (_, i) => ({
      label: encodeIndexLabel(String(i)), target: { '/': first }
    }))
  }
  const base = JSON.parse(await worker.createAuthentication(backend, json(state)))
  assert.equal(typeof base.handle, 'string')
  assert.equal(base.nodes, undefined)
  const delta = {
    profile: 'malt.authentication-delta/2',
    changes: [{ label: encodeIndexLabel('255'), before: first, after: second }]
  }
  const next = JSON.parse(await worker.applyAuthentication(backend, text(base.handle), json(delta)))
  assert.notEqual(next.root, base.root)
  assert.equal(next.nodes, undefined)
  state.entries[255].target['/'] = second
  const fresh = JSON.parse(await worker.prepareAuthentication(backend, json(state)))
  assert.equal(next.root, fresh.root)
  const exported = JSON.parse(await worker.exportAuthentication(backend, text(next.handle)))
  assert.equal(exported.root, next.root)
  assert.equal(exported.previous, base.root)
  assert(exported.nodes.length > 0)
  const imported = JSON.parse(await worker.importAuthentication(backend, json(exported)))
  assert.equal(imported.root, next.root)
  await assert.rejects(() => worker.applyAuthentication(backend, text(next.handle), json(delta)))
  const original = JSON.parse(await worker.exportAuthentication(backend, text(base.handle)))
  assert.equal(original.root, base.root)
  await worker.discardAuthentication(backend, text(base.handle))
  await assert.rejects(() => worker.exportAuthentication(backend, text(base.handle)))
  await worker.closeAuthentication(backend)
  await assert.rejects(() => worker.exportAuthentication(backend, text(next.handle)))
  const restarted = JSON.parse(await worker.createAuthentication(backend, json(state)))
  assert.notEqual(restarted.handle, base.handle)
  assert.notEqual(restarted.handle, next.handle)
  await assert.rejects(() => worker.applyAuthentication(backend, text(restarted.handle), json({ ...delta, count: null })))
  console.log(`Retained authentication ${backend}/${profile || 'default'}: branch, export, import, rejection and release checks passed`)
}

async function checkBatch(worker, backend, profile) {
  const json = value => new TextEncoder().encode(JSON.stringify(value))
  const state = { descriptor: { layout: 1, derivation_profile: 2, vc_profile: backend === 'ipa' ? 2 : 1 }, entries: [] }
  const base = JSON.parse(await worker.prepareAuthentication(backend, json(state)))
  state.entries.push({ label: 'ZmlsZQ==', target: { '/': 'bafkqaaa' } })
  const next = JSON.parse(await worker.updateAuthentication(backend, json(base), json(state)))
  // Both complete and retained no-op updates must stay materializable.
  const unchanged = JSON.parse(await worker.updateAuthentication(backend, json(next), json(state)))
  const retained = JSON.parse(await worker.importAuthentication(backend, json(next)))
  const noOpHandle = JSON.parse(await worker.applyAuthentication(backend, new TextEncoder().encode(retained.handle), json({ profile: 'malt.authentication-delta/2', changes: [] })))
  const noOp = JSON.parse(await worker.exportAuthentication(backend, new TextEncoder().encode(noOpHandle.handle)))
  for (const candidate of [unchanged, noOp]) {
    assert.equal(candidate.root, next.root)
    assert.equal(candidate.previous, next.previous)
    const noOpBatch = { profile: 'malt.authentication-batch/3', transaction_id: 'no-op', base: next.root, root: next.root, candidates: [candidate] }
    const noOpDigest = await worker.validateAuthenticationBatch(backend, json(noOpBatch))
    assert.equal(await worker.validateAuthenticationReceipt(backend, json(noOpBatch), json({ profile: 'malt.authentication-receipt/3', transaction_id: noOpBatch.transaction_id, base: next.root, root: next.root, digest: noOpDigest, durable_boundary: 'wasm-test/no-op' })), next.root)
  }
  await worker.closeAuthentication(backend)
  const batch = { profile: 'malt.authentication-batch/3', transaction_id: 'wasm-batch', base: base.root, root: next.root, candidates: [base, next] }
  const digest = await worker.validateAuthenticationBatch(backend, json(batch))
  assert.match(digest, /^[a-f0-9]{64}$/)
  const receipt = { profile: 'malt.authentication-receipt/3', transaction_id: batch.transaction_id, base: batch.base, root: batch.root, digest, durable_boundary: 'wasm-test/0' }
  assert.equal(await worker.validateAuthenticationReceipt(backend, json(batch), json(receipt)), next.root)
  for (const field of ['transaction_id', 'base', 'root', 'digest', 'durable_boundary']) {
    await assert.rejects(() => worker.validateAuthenticationReceipt(backend, json(batch), json({ ...receipt, [field]: '' })))
  }
  const changed = structuredClone(batch)
  changed.candidates[1].state.entries[0].target = { '/': 'bafkreigh2akiscaildcw4535x7k5vfhq56bqddhziq3p4mwfmlz4vfu2ta' }
  await assert.rejects(() => worker.validateAuthenticationBatch(backend, json(changed)))
  await assert.rejects(() => worker.validateAuthenticationReceipt(backend, json(changed), json(receipt)))
  await assert.rejects(() => worker.validateAuthenticationBatch(backend, json({ ...batch, candidates: [...batch.candidates].reverse() })))
  await assert.rejects(() => worker.validateAuthenticationBatch(backend, '{}'))
  console.log(`Typed WASM batch ${backend}/${profile}: candidate verification, order and exact receipt checks passed`)
}
