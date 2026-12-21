import {canonicalGateway, identifier} from '../scope.mjs'
import {decodeBytes, encodeBytes} from './host.mjs'

// The trusted runtime owns this client. Only the scoped facade from
// openBucket() should be used for Bucket work. Do not forward signCommit
// to an untrusted application or give a web page direct vault access.
export function connect({kms, gateway, tenantId, principalId, appId}) {
  if (typeof kms?.request !== 'function' || typeof kms.disconnect !== 'function') throw new TypeError('A KMS connection is required')
  identifier(tenantId)
  identifier(principalId)
  identifier(appId)
  const account = Object.freeze({gateway:canonicalGateway(gateway), tenantId, principalId})
  let connected = true
  async function call(method,params) {
    if (!connected) throw new Error('KMS client disconnected')
    const result = await kms.request({method,params})
    if (!connected) throw new Error('KMS client disconnected')
    return result
  }
  return Object.freeze({
    publicKey: () => call('publicKey', account),
    disconnect() {
      if (!connected) return
      connected = false
      kms.disconnect()
    },
    async openEncrypted(bucketId) {
      if (await call('openEncrypted', {...account, bucketId: identifier(bucketId)}) !== true) throw new Error('Unable to launch MALT Extension')
    },
    async openBucket(bucketId, {access='read'} = {}) {
      identifier(bucketId)
      if (!['read','write'].includes(access)) throw new Error('Unknown Bucket access')
      const result = await call('open', {...account, appId, bucketId, access})
      if (!result?.sessionId || !Number.isSafeInteger(result.expiresAt)) throw new Error('Invalid KMS session')
      const {sessionId, expiresAt} = result
      let closed = false
      async function invoke(method, params) {
        if (closed) throw new Error('Bucket session closed')
        const result = await call(method, {sessionId,...params})
        if (closed) throw new Error('Bucket session closed')
        return result
      }
      return Object.freeze({
        bucketId, access, expiresAt,
        async check(required='read') {
          if (await invoke('check', {access:required}) !== true) throw new Error('Bucket permission denied')
          return true
        },
        async signCommit(request, createdAt) {
          const policy = request.merge_policy
          if (policy !== undefined && policy !== 'preserve') throw new Error('Invalid merge policy')
          const signed = await invoke('signCommit', {request, createdAt})
          if (signed?.merge_policy !== policy) throw new Error('KMS returned a different commit merge policy')
          return signed
        },
        encrypt: async plaintext => invoke('encrypt', {plaintext:encodeBytes(plaintext)}),
        decrypt: async envelope => decodeBytes(await invoke('decrypt', {envelope})),
        async close() {
          if (closed) return
          closed = true
          if (connected) await call('close', {sessionId})
        }
      })
    }
  })
}
