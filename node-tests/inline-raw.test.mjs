import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CID } from 'multiformats/cid'
import { identity } from 'multiformats/hashes/identity'
import { encodeInlineRaw, decodeInlineRaw, verifyInlineRaw } from '@dewebprotocol/malt'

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

test('a caller-selected path and Root still require independent verification', async () => {
  const profile = 'malt.authentication/5'
  const request = { profile, operation: 'resolve', root: 'caller-root', steps: ['YQ=='] }
  const result = { profile, resolved: 'bafkqaayaaeba' }
  const provider = { authentication: async json => {
    assert.deepEqual(JSON.parse(json).request, request)
    return JSON.stringify({ profile, valid: true })
  } }
  const pending = verifyInlineRaw({ request, result, provider })
  result.resolved = 'bafkqaaa'
  assert.deepEqual(await pending, Uint8Array.of(0, 1, 2))
  await assert.rejects(verifyInlineRaw({ request, provider, result: { ...result, absent_step: '0' } }))
  await assert.rejects(verifyInlineRaw({ request: { ...request, steps: [] }, result, provider }))
  provider.authentication = async () => JSON.stringify({ profile, valid: false })
  await assert.rejects(verifyInlineRaw({ request, result, provider }))
})
