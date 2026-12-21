// @vitest-environment node
import assert from 'node:assert/strict'
import {test} from 'vitest'
import {kms} from '@dewebprotocol/malt/kms'


const account = { gateway: 'https://example.org/api', tenantId: 'team', principalId: 'alice' }
const app = { ...account, appId: 'unixfs' }
const scope = { ...app, bucketId: 'docs' }
const push = { push_id: 'first', candidate_root: 'bafkqaaa', base_revision: 0 }
const grant = { revision: 'permission-1' }
const write = { access: 'write' }

function setup(overrides = {}) {
  const provider = kms.host({
    gateway: app.gateway, appId: app.appId, vault: kms.vault({ indexedDB: null }),
    authorize: () => grant, ...overrides
  })
  const client = kms.connect({ ...app, kms: provider })
  const request = (method, params) => provider.request({ method, params })
  return { provider, request, client }
}

test('canonicalizes the Gateway and rejects insecure remote hosts, credentials and URL parameters', () => {
  assert.equal(kms.canonicalGateway('https://EXAMPLE.org:443/api///'), app.gateway)
  assert.equal(kms.canonicalGateway('http://127.0.0.1:8080/'), 'http://127.0.0.1:8080')
  for (const url of ['http://example.org', 'https://alice@example.org', 'https://example.org/?a', 'https://example.org/#b']) {
    assert.throws(() => kms.canonicalGateway(url), { code: 'INVALID_REQUEST' })
  }
})

test('authorizes the active login and app for the specific Bucket on open and around signing', async () => {
  const calls = []
  const { client } = setup({
    authorize(context, access, { prompt }) {
      assert.equal(Object.isFrozen(context), true)
      calls.push({ context, access, prompt })
      return grant
    }
  })
  const key = await client.publicKey()
  const bucket = await client.openBucket('docs', write)
  assert.equal(bucket.bucketId, 'docs')
  assert.equal(bucket.access, 'write')
  assert.equal(bucket.sessionId, undefined)
  const request = { ...push }
  const pending = bucket.signCommit(request, 1777000123456)
  request.push_id = 'changed'
  const signed = await pending
  assert.equal(signed.push_id, 'first')
  assert.equal(signed.public_key, key.public_key)
  assert.equal(signed.author, account.principalId)
  assert.equal(signed.bucket_id, 'docs')
  const approvals = calls.filter(c => c.access !== 'identity')
  assert.deepEqual(calls[0], { context: account, access: 'identity', prompt: false })
  assert.deepEqual(approvals, [true, false, false].map(prompt => ({ context: scope, access: 'write', prompt })))
  await assert.rejects(bucket.signCommit({ ...push, bucket_id: 'other' }))
})

test('rejects caller-supplied replacements for the host, app, session scope or signing operation', async () => {
  let authorizations = 0
  const { request } = setup({ authorize() { authorizations++; return grant } })
  for (const patch of [{ appId: 'other' }, { gateway: 'https://other.example/api' }]) {
    await assert.rejects(request('open', { ...scope, ...write, ...patch }), { code: 'SCOPE_MISMATCH' })
  }
  for (const patch of [{ tenantId: '' }, { bucketId: '../other' }, { access: 'admin' }, { token: 'other' }]) {
    await assert.rejects(request('open', { ...scope, ...write, ...patch }), { code: 'INVALID_REQUEST' })
  }
  await assert.rejects(request('signBytes', {}), { code: 'UNSUPPORTED' })
  assert.equal(authorizations, 0)
  const { sessionId } = await request('open', { ...scope, ...write })
  await assert.rejects(request('signCommit', { sessionId, request: push, bucketId: 'other' }), { code: 'INVALID_REQUEST' })
  const second = setup()
  await assert.rejects(second.request('signCommit', { sessionId, request: push }), { code: 'SESSION_EXPIRED' })
  await request('close', { sessionId })
  await assert.rejects(request('signCommit', { sessionId, request: push }), { code: 'SESSION_EXPIRED' })
})

test('a login cannot grant an app access by substituting an account or Bucket', async () => {
  const { provider, client } = setup({
    authorize(context, access) {
      if (context.tenantId !== account.tenantId || context.principalId !== account.principalId) return null
      return (access === 'identity' || (context.bucketId === 'docs' && access === 'read')) ? grant : null
    }
  })
  for (const change of [{ principalId: 'bob' }, { tenantId: 'other' }]) {
    const other = kms.connect({ ...app, ...change, kms: provider })
    await assert.rejects(other.publicKey(), { code: 'ACCESS_DENIED' })
    await assert.rejects(other.openBucket('docs'), { code: 'ACCESS_DENIED' })
  }
  await assert.rejects(client.openBucket('other'), { code: 'ACCESS_DENIED' })
  await assert.rejects(client.openBucket('docs', write), { code: 'ACCESS_DENIED' })
  assert.equal(await (await client.openBucket('docs')).check(), true)
})

test('a read session can decrypt but cannot encrypt, sign or upgrade itself', async () => {
  const envelope = { alg: 'A256GCM', iv: 'iv', ciphertext: 'data' }
  const bytes = Uint8Array.of(0, 1, 250, 255)
  let writes = 0
  const { client } = setup({
    vault: {
      async decrypt(context, value) {
        assert.deepEqual(context, scope)
        assert.deepEqual(value, envelope)
        return bytes
      },
      async encrypt(context, value) {
        writes++
        assert.deepEqual(context, scope)
        assert.deepEqual(value, bytes)
        return envelope
      },
      signCommit() { writes++; assert.fail('Unexpected signature') }
    }
  })
  const read = await client.openBucket('docs')
  assert.equal(read.access, 'read')
  assert.deepEqual(await read.decrypt(envelope), bytes)
  await assert.rejects(read.check('write'), { code: 'ACCESS_DENIED' })
  await assert.rejects(read.signCommit(push), { code: 'ACCESS_DENIED' })
  await assert.rejects(read.encrypt(bytes), { code: 'ACCESS_DENIED' })
  assert.equal(writes, 0)
  const writer = await client.openBucket('docs', write)
  assert.deepEqual(await writer.encrypt(bytes), envelope)
  await assert.rejects(async () => writer.encrypt(new Uint8Array(1024 * 1024 + 1)), { code: 'INVALID_REQUEST' })
  assert.equal(writes, 1)
})

test('drops a signature if the permission is revoked and reissued during confirmation', async () => {
  const started = Promise.withResolvers()
  const confirmed = Promise.withResolvers()
  let current = grant
  const { client } = setup({
    authorize: () => current,
    vault: { async signCommit() { started.resolve(); return confirmed.promise } }
  })
  const bucket = await client.openBucket('docs', write)
  const signature = bucket.signCommit(push)
  await started.promise
  current = { revision: 'permission-2' }
  confirmed.resolve({ bucket_id: scope.bucketId, author: account.principalId })
  await assert.rejects(signature, { code: 'GRANT_REVOKED' })
  await assert.rejects(bucket.check(), { code: 'SESSION_EXPIRED' })
  assert.equal(await (await client.openBucket('docs')).check(), true)
})

test('scope mismatches in a signing result are rejected even for an authorized request', async () => {
  const { client } = setup({
    vault: { async signCommit() { return { bucket_id: 'other', author: account.principalId } } }
  })
  const session = await client.openBucket('docs', write)
  await assert.rejects(session.signCommit(push), { code: 'SCOPE_MISMATCH' })
})

test('a custom signer cannot silently change the requested merge policy', async () => {
  const vault = kms.vault({ indexedDB: null })
  const { client } = setup({
    vault: { signCommit(scope, request, date) {
      const merge_policy = request.merge_policy ? undefined : 'preserve'
      return vault.signCommit(scope, { ...request, merge_policy }, date)
    } }
  })
  const session = await client.openBucket('docs', write)
  await assert.rejects(session.signCommit({ ...push, merge_policy: 'preserve' }), /different commit merge policy/)
  await assert.rejects(session.signCommit(push), /different commit merge policy/)
})

test('expiry applies at the deadline and closing one Bucket leaves other sessions usable', async () => {
  let now = 100
  const { client } = setup({ now: () => now, ttlMs: 50 })
  const first = await client.openBucket('docs')
  assert.equal(first.expiresAt, 150)
  now = 149
  assert.equal(await first.check(), true)
  const second = await client.openBucket('other')
  now = 150
  await assert.rejects(first.check(), { code: 'SESSION_EXPIRED' })
  assert.equal(await second.check(), true)
  await second.close()
  await second.close()
  await assert.rejects(second.check(), /closed/)
  client.disconnect()
  client.disconnect()
  await assert.rejects(client.publicKey(), /disconnected/)
})

test('disconnect during a pending permission check prevents session creation', async () => {
  const pending = Promise.withResolvers()
  const { client, request } = setup({ authorize: () => pending.promise })
  const opening = client.openBucket('docs')
  client.disconnect()
  pending.resolve(grant)
  await assert.rejects(opening, { code: 'DISCONNECTED' })
  await assert.rejects(request('publicKey', account), { code: 'DISCONNECTED' })
})
