import { verifyAuthenticationLocally } from './verifier.mjs'

// Use the host's multiformats implementation. No CID parser or multihash
// implementation ships in the SDK, including for callers that only use WASM.
export function createInlineRaw({ CID, identity }) {
  // An ordinary Map target. The locked Core still owns ArcSet and proof semantics.
  function encodeInlineRaw(bytes) {
    if (!(bytes instanceof Uint8Array)) throw new TypeError('inline value must be Uint8Array')
    if (bytes.byteLength > 64) throw new RangeError('inline value exceeds 64 bytes')
    return CID.createV1(0x55, identity.digest(bytes)).toString()
  }

  function decodeInlineRaw(target) {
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

  async function verifyInlineRaw({ request, result, ...options }) {
    if (request?.operation !== 'resolve' || !Array.isArray(request.steps) || !request.steps.length ||
        result?.absent_step != null) throw new TypeError('expected a resolved Map target')
    // Keep the exact value bound to the proof even if the caller reuses the result.
    const evidence = structuredClone({ request, result })
    const checked = await verifyAuthenticationLocally({ ...options, ...evidence })
    options.signal?.throwIfAborted()
    if (!checked.valid) throw new Error(checked.error || 'invalid inline raw proof')
    // Core authenticated every step. Only interpret an ordinary Map terminal,
    // never an indexed List cell or a reserved application metadata label.
    const { steps, root } = evidence.request
    const { resolved, traversal } = evidence.result
    const path = traversal?.results
    if (!Array.isArray(path) || path.length !== steps.length || path.at(-1)?.target?.['/'] !== resolved) {
      throw new TypeError('expected a complete inline traversal')
    }
    const parent = steps.length === 1 ? root : path.at(-2)?.target?.['/']
    const label = steps.at(-1)
    const codec = CID.parse(parent).code
    if ((codec !== 0x300101 && codec !== 0x300102) || typeof label !== 'string' ||
        !label || atob(label).startsWith('@')) throw new TypeError('expected an ordinary Map terminal')
    return decodeInlineRaw(resolved)
  }

  return Object.freeze({ encode: encodeInlineRaw, decode: decodeInlineRaw, verify: verifyInlineRaw })
}
