// @vitest-environment node
import assert from 'node:assert/strict'
import {test} from 'vitest'
import {kms} from '@dewebprotocol/malt/kms'


const account = { gateway: 'https://example.org/api', tenantId: 'tenant', principalId: 'alice' }
const scope = { ...account, appId: 'unixfs', bucketId: 'bk' }
const push = { push_id: 'put', base_revision: 0, candidate_root: 'bafkqaaa', message: '文件 <&>' }
const storedID = JSON.stringify([account.gateway, account.tenantId, account.principalId])

// Model just the IndexedDB operations used by the vault. Each queued callback
// performs one complete transaction, including the synchronous add in onsuccess.
function storage() {
  const records = new Map()
  const db = {
    close() {},
    transaction(name, mode) {
      assert.equal(name, 'keys')
      const store = {
        get(id) {
          const request = {}
          queueMicrotask(() => {
            request.result = structuredClone(records.get(id))
            request.onsuccess()
            tx.oncomplete()
          })
          return request
        },
        add(value, id) {
          assert.equal(mode, 'readwrite')
          assert.equal(records.has(id), false)
          records.set(id, structuredClone(value))
        }
      }
      const tx = { objectStore: () => store }
      return tx
    }
  }
  return {
    records,
    open(name, version) {
      assert.equal(name, 'malt-commit-keys')
      assert.equal(version, 1)
      const request = { result: db }
      queueMicrotask(() => request.onsuccess())
      return request
    }
  }
}

test('reads the account device key and matches the Go vector and a follow-up Console push', async () => {
  const indexedDB = storage()
  const raw = 'O2onvM62pC1io6jQKm8Nc2UyFXcd4kOmOsBIoYtZ2ik'
  const seed = Buffer.from('302e020100300506032b657004220420' + '00'.repeat(32), 'hex')
  indexedDB.records.set(storedID, {
    privateKey: await crypto.subtle.importKey('pkcs8', seed, 'Ed25519', false, ['sign']),
    publicKey: await crypto.subtle.importKey('raw', Buffer.from(raw, 'base64url'), 'Ed25519', true, ['verify'])
  })
  const vault = kms.vault({ indexedDB })
  assert.deepEqual(await vault.publicKey(account), {
    format: 'ed25519', public_key: raw, id: 'key_E545QOZLVJFyIIjZoNdBYo_IJuCUddNBp4Cs3jxLgHA'
  })
  const first = await vault.signCommit(scope, push, 1777000123456)
  assert.equal(first.id, 'cmt_r7T0DCYY-tZ70PvC6n_ZX-KRJ3g2_MyKPukCUyH84uQ')
  assert.equal(Object.hasOwn(first, 'merge_policy'), false)
  const preserved = await vault.signCommit(scope, { ...push, merge_policy: 'preserve' }, 1777000123456)
  assert.equal(preserved.merge_policy, 'preserve')
  assert.equal(preserved.id, 'cmt_AetVUHTZf6_4ws1m8jCCXDRXnA0q8iQCY6BRBisKiTA')
  const next = await vault.signCommit(scope, {
    push_id: 'next', base_revision: 3, base_root: first.root, candidate_root: 'bafkqaalb',
    message: 'next', base_commit: first.id
  }, '2026-04-24T03:08:43.457Z')
  assert.deepEqual(next.parents, [first.id])
  assert.equal(next.id, 'cmt_9ELixpPWD4g3aq9dMCsKPydW8wnSkc3wp2e9DT2AIuA')
  assert.equal(indexedDB.records.size, 1)
})

test('parallel signers converge on one non-exportable key, with separate accounts and gateways', async () => {
  const indexedDB = storage()
  const a = kms.vault({ indexedDB })
  const b = kms.vault({ indexedDB })
  const [key, commit] = await Promise.all([a.publicKey(account), b.signCommit(scope, push)])
  assert.equal(key.public_key, commit.public_key)
  assert.equal(indexedDB.records.get(storedID).privateKey.extractable, false)
  assert.deepEqual(await b.publicKey({ ...scope, bucketId: 'another' }), key)
  assert.notEqual((await a.publicKey({ ...account, tenantId: 'elsewhere' })).id, key.id)
  assert.notEqual((await a.publicKey({ ...account, principalId: 'bob' })).id, key.id)
  assert.notEqual((await a.publicKey({ ...account, gateway: 'https://other.org/api' })).id, key.id)
})

test('signs only structured client pushes and snapshots arguments before async key access', async () => {
  const vault = kms.vault({ indexedDB: null })
  for (const extra of ['author', 'bucket_id', 'signer', 'branch', 'parents', 'bytes', 'format']) {
    await assert.rejects(vault.signCommit(scope, { ...push, [extra]: 'bad' }), /Unexpected fields/)
  }
  for (const merge_policy of ['', null, false, 'unknown', ' preserve', ['preserve']]) {
    await assert.rejects(vault.signCommit(scope, { ...push, merge_policy }), /Invalid merge policy/)
  }
  for (const patch of [
    { push_id: ['wrong'] }, { push_id: '字'.repeat(86) }, { candidate_root: '' }, { message: '\ud800' },
    { base_root: 'prior' }, { base_revision: 1 }, { base_revision: Number.MAX_VALUE }, { base_commit: null }
  ]) await assert.rejects(vault.signCommit(scope, { ...push, ...patch }))
  await assert.rejects(vault.signCommit(account, push))
  await assert.rejects(vault.signCommit(scope, push, NaN))
  const context = { ...scope }
  const request = { ...push }
  const result = vault.signCommit(context, request)
  context.bucketId = 'other'
  request.candidate_root = 'other'
  const signed = await result
  assert.equal(signed.public_key, (await vault.publicKey(account)).public_key)
  assert.equal(signed.root, push.candidate_root)
  assert.equal(signed.bucket_id, scope.bucketId)
  assert.equal(signed.author, scope.principalId)
  assert.equal(signed.signer, 'client')
})

test('encryption shares a bucket key across apps and tabs, with fresh IVs and serialized envelopes', async () => {
  const indexedDB = storage()
  const a = kms.vault({ indexedDB })
  const b = kms.vault({ indexedDB })
  const plaintext = new Uint8Array(150000).fill(223)
  const [one, two] = await Promise.all([a.encrypt(scope, plaintext), b.encrypt(scope, plaintext)])
  assert.equal(indexedDB.records.size, 1)
  const [key] = indexedDB.records.values()
  assert.equal(key.extractable, false)
  assert.equal(key.algorithm.length, 256)
  assert.equal(one.alg, 'A256GCM')
  assert.notEqual(one.iv, two.iv)
  assert.equal(Buffer.from(one.iv, 'base64url').length, 12)
  assert.equal(Buffer.from(one.ciphertext, 'base64url').length, plaintext.length + 16)
  assert.deepEqual(await b.decrypt({ ...scope, appId: 'notes' }, JSON.parse(JSON.stringify(one))), plaintext)
  assert.deepEqual(await a.decrypt(scope, two), plaintext)
  const empty = await a.encrypt(scope, new Uint8Array())
  assert.deepEqual(await b.decrypt(scope, empty), new Uint8Array())
})

test('decrypt authenticates the scope and rejects malformed or modified envelopes', async () => {
  const indexedDB = storage()
  const vault = kms.vault({ indexedDB })
  const envelope = await vault.encrypt(scope, Uint8Array.of(1, 2, 3))
  const [key] = indexedDB.records.values()
  const flip = s => (s[0] === 'A' ? 'B' : 'A') + s.slice(1)
  for (const patch of [
    { alg: 'other' }, { iv: flip(envelope.iv) }, { ciphertext: flip(envelope.ciphertext) },
    { ciphertext: envelope.ciphertext + '=' }, { iv: 'AA' }, { extra: true }
  ]) await assert.rejects(vault.decrypt(scope, { ...envelope, ...patch }))
  for (const field of ['gateway', 'tenantId', 'principalId', 'bucketId']) {
    const other = { ...scope, [field]: 'other' }
    const count = indexedDB.records.size
    await assert.rejects(vault.decrypt(other, envelope), /key is unavailable/)
    assert.equal(indexedDB.records.size, count)
    await vault.encrypt(other, new Uint8Array())
    const otherID = [...indexedDB.records.keys()].at(-1)
    // Even if the same CryptoKey is stored under a different scope, AAD differs.
    indexedDB.records.set(otherID, key)
    await assert.rejects(vault.decrypt(other, envelope), { name: 'OperationError' })
  }
})

test('no volatile encryption or silent fallback from a storage failure', async () => {
  const vault = kms.vault({ indexedDB: null })
  await assert.rejects(vault.encrypt(scope, new Uint8Array()), /requires IndexedDB/)
  const denied = kms.vault({ indexedDB: { open() { throw new Error('storage denied') } } })
  await assert.rejects(denied.publicKey(scope), /storage denied/)
  await assert.rejects(denied.encrypt(scope, new Uint8Array()), /storage denied/)
})
