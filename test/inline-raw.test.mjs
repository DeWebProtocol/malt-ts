import { readFile } from 'node:fs/promises'
// @vitest-environment node
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { CID } from 'multiformats/cid'
import { identity } from 'multiformats/hashes/identity'
import { createInlineRaw } from '@dewebprotocol/malt'

const { encode: encodeInlineRaw, decode: decodeInlineRaw, verify: verifyInlineRaw } =
  createInlineRaw({ CID, identity })

test('raw identity Map targets use canonical CIDv1 and preserve empty values', () => {
  for (const [length, target] of [
    [0, 'bafkqaaa'], [1, 'bafkqaaia'], [3, 'bafkqaayaaeba'],
    [64, 'bafkqaqaaaebagbafaydqqcikbmga2dqpcaireeyuculbogazdinryhi6d4qccirdeqssmjzifevcwlbnfyxtamjsgm2dknrxha4tuoz4hu7d6']
  ]) {
    const bytes = Uint8Array.from({ length }, (_, index) => index)
    assert.equal(encodeInlineRaw(bytes), target)
    assert.deepEqual(decodeInlineRaw(target), bytes)
    assert.deepEqual(CID.parse(target).bytes, Uint8Array.of(1, 0x55, 0, length, ...bytes))
  }
  assert.throws(() => encodeInlineRaw(new Uint8Array(65)))
  assert.throws(() => encodeInlineRaw('text'))
  for (const input of ['bafkqaaaa', 'bafkqaa', 'BAFKQAAA', 'bad', undefined,
    CID.createV1(0x55, identity.digest(new Uint8Array(65))).toString(),
    CID.createV1(0x70, identity.digest(new Uint8Array())).toString()
  ]) assert.throws(() => decodeInlineRaw(input))
})

test('only the last verified Map edge can supply a file', async () => {
  const vectors = JSON.parse(await readFile(new URL('../test/fixtures/browser-vectors.json', import.meta.url)))
  const { request: selected, result: response } = vectors[0].verification
  const { root, profile, label } = selected
  const binding = response.binding
  const request = { profile, operation: 'resolve', root, steps: [label] }
  const result = { profile, resolved: binding.target['/'], traversal: { results: [binding] } }
  // Isolate post-verification policy, including a valid-looking List and
  // reserved label. The production verifier always runs Core/WASM.
  const provider = { authentication: async () => JSON.stringify({ profile, valid: true }) }
  const verify = (req, res) => verifyInlineRaw({ request: req, result: res, provider })
  const copy = structuredClone(result)
  const pending = verify(request, copy)
  copy.resolved = 'bafkqaayaaeba'
  assert.deepEqual(await pending, new Uint8Array())
  await assert.rejects(verify(request, { ...result, absent_step: '0' }))
  await assert.rejects(verify({ ...request, steps: [] }, result))
  const list = CID.createV1(0x300201, CID.parse(root).multihash).toString()
  const index = btoa(String.fromCharCode(...new Uint8Array(8)))
  const nested = parent => ({ ...result, traversal: { results: [
    { ...binding, target: { '/': parent } }, binding
  ] } })
  assert.deepEqual(await verify({ ...request, steps: [label, label] }, nested(root)), new Uint8Array())
  await assert.rejects(verify({ ...request, root: list, steps: [index] }, result), /ordinary Map/)
  await assert.rejects(verify({ ...request, steps: [label, index] }, nested(list)), /ordinary Map/)
  await assert.rejects(verify({ ...request, steps: [label, btoa('@payload')] }, nested(root)), /ordinary Map/)
  await assert.rejects(verify({ ...request, steps: [label, label] }, result), /complete inline/)
  provider.authentication = async () => JSON.stringify({ profile, valid: false })
  await assert.rejects(verify(request, result), /invalid inline raw proof/)
})
