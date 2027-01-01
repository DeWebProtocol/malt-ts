import { CID } from 'multiformats/cid'
import { identity } from 'multiformats/hashes/identity'
import { verifyAuthenticationLocally } from './verifier.mjs'

// An ordinary Map target. The locked Core still owns ArcSet and proof semantics.
export function encodeInlineRaw(bytes) {
  if (!(bytes instanceof Uint8Array)) throw new TypeError('inline value must be Uint8Array')
  if (bytes.byteLength > 64) throw new RangeError('inline value exceeds 64 bytes')
  return CID.createV1(0x55, identity.digest(bytes)).toString()
}

export function decodeInlineRaw(target) {
  if (typeof target !== 'string' || !/^b[a-z2-7]{7,109}$/.test(target)) {
    throw new TypeError('expected canonical inline raw CID')
  }
  const cid = CID.parse(target)
  const bytes = cid.multihash.digest
  if (cid.version !== 1 || cid.code !== 0x55 || cid.multihash.code !== identity.code ||
      bytes.length > 64 || encodeInlineRaw(bytes) !== target) {
    throw new TypeError('expected canonical inline raw CID')
  }
  return bytes.slice()
}

export async function verifyInlineRaw({ request, result, ...options }) {
  if (request?.operation !== 'resolve' || !Array.isArray(request.steps) || !request.steps.length ||
      result?.absent_step != null) throw new TypeError('expected a resolved Map target')
  // Keep the exact value bound to the proof even if the caller reuses the result.
  const evidence = structuredClone({ request, result })
  const bytes = decodeInlineRaw(evidence.result.resolved)
  const checked = await verifyAuthenticationLocally({ ...options, ...evidence })
  options.signal?.throwIfAborted()
  if (!checked.valid) throw new Error(checked.error || 'invalid inline raw proof')
  return bytes
}
