import { canonicalGateway, identifier } from './scope.mjs'
import { connect } from './kms/client.mjs'

function requireAccess(metadata, scope, access) {
  if (metadata.id !== scope.bucketId || metadata.tenant_id !== scope.tenantId) {
    throw new Error('Bucket identity mismatch')
  }
  if (metadata.encryption !== undefined && metadata.encryption !== '') {
    throw new Error('Open encrypted Buckets in the extension file manager')
  }
  if (!['active', 'read_only'].includes(metadata.state) ||
      !['owner', 'admin', 'writer', 'reader'].includes(metadata.role) ||
      (access === 'write' && (metadata.state !== 'active' || metadata.role === 'reader'))) {
    throw new Error('Bucket access denied')
  }
}

// The trusted application chooses its data provider and signer. Identity
// comes from the provider. A signing grant never replaces the server ACL.
async function open(bucketId, { provider, kms, appId = 'unixfs', access = 'read', authorize }) {
  identifier(bucketId)
  identifier(appId)
  if (!['read', 'write'].includes(access)) throw new TypeError('Invalid Bucket access')
  const gateway = canonicalGateway(provider.gateway)
  const { tenantId, principalId } = await provider.identity()
  const scope = Object.freeze({ gateway, tenantId: identifier(tenantId), principalId: identifier(principalId), bucketId, appId })
  const metadata = await provider.getBucket(bucketId)
  requireAccess(metadata, scope, access)

  let closed = false
  function live() {
    if (closed) throw new Error('Bucket session closed')
  }
  async function current(required) {
    live()
    const user = await provider.identity()
    if (user.tenantId !== tenantId || user.principalId !== principalId || canonicalGateway(provider.gateway) !== gateway) {
      throw new Error('Bucket account changed')
    }
    const value = await provider.getBucket(bucketId)
    requireAccess(value, scope, required)
    live()
    return value
  }

  const local = typeof kms?.bind === 'function'
  if (authorize && !local) throw new Error('A remote KMS manages its own grants')
  const transport = local ? kms.bind({
    gateway, appId,
    async authorize(input, required, options) {
      if (input.tenantId !== tenantId || input.principalId !== principalId ||
          (required !== 'identity' && input.bucketId !== bucketId)) return null
      await current(required)
      return authorize ? authorize(input, required, options) : { revision: 'local' }
    }
  }) : kms
  const client = connect({ ...scope, kms: transport })
  const session = await client.openBucket(bucketId, { access })

  async function check(required = 'read') {
    live()
    if (required === 'write' && access !== 'write') throw new Error('This Bucket session is read-only')
    if (!local) await current(required)
    await session.check(required)
    live()
    return true
  }
  async function operation(required, fn) {
    await check(required)
    const result = await fn()
    live()
    return result
  }

  return Object.freeze({
    bucketId, access, expiresAt: session.expiresAt, scope,
    metadata: Object.freeze({ ...metadata }),
    check,
    head: () => operation('read', () => provider.head(bucketId)),
    branches: () => operation('read', () => provider.branches(bucketId)),
    commit: id => operation('read', () => provider.commit(bucketId, id)),
    async createBranch(options) {
      const branch = structuredClone(options)
      return operation('write', () => provider.createBranch(bucketId, branch))
    },
    publicKey: () => operation('read', () => client.publicKey()),
    async signCommit(request, createdAt) {
      const push = structuredClone(request)
      return operation('write', () => session.signCommit(push, createdAt))
    },
    async encrypt(bytes) {
      // Authorization can await a user prompt. The caller may reuse the buffer.
      if (!(bytes instanceof Uint8Array) || bytes.length > 1024 * 1024) throw new TypeError('Expected at most 1 MiB of bytes')
      const plaintext = new Uint8Array(bytes)
      return operation('write', () => session.encrypt(plaintext))
    },
    async decrypt(envelope) {
      const sealed = structuredClone(envelope)
      return operation('read', () => session.decrypt(sealed))
    },
    async close() {
      if (closed) return
      closed = true
      // Only the local host is per-Bucket. One extension port can serve multiple Buckets.
      try { await session.close() } finally { if (local) client.disconnect() }
    }
  })
}

export const bucket = Object.freeze({
  open,
  list: ({ provider }) => provider.listBuckets(),
  create: ({ provider, ...options }) => provider.createBucket(options)
})
