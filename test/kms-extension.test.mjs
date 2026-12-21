// @vitest-environment node
import assert from 'node:assert/strict'
import {test} from 'vitest'
import {kms} from '@dewebprotocol/malt/kms'


// Emulate one Chromium external port. A JSON round trip drops undefined
// optional properties, as on the browser messaging path.
function externalPort(handle = () => {}) {
  const requests = []
  const connections = []
  let onMessage, onDisconnect, closed = 0
  const wire = value => JSON.parse(JSON.stringify(value))
  const reply = message => onMessage(wire(message))
  const port = {
    onMessage: { addListener(fn) { onMessage = fn } },
    onDisconnect: { addListener(fn) { onDisconnect = fn } },
    postMessage(message) {
      const request = wire(message)
      requests.push(request)
      handle(request, reply)
    },
    disconnect() { closed++ }
  }
  const runtime = { connect(id, options) { connections.push({ id, options }); return port } }
  return { runtime, requests, connections, reply, abort: () => onDisconnect(), closed: () => closed }
}

test('probe only accepts the expected extension and disposes its separate connection', async () => {
  for (const name of ['MALT Extension', 'other']) {
    const port = externalPort(({ id }, reply) => reply({ id, result: { name } }))
    assert.equal(await kms.probeExtension({ runtime: port.runtime }), name === 'MALT Extension')
    assert.deepEqual(port.connections, [{ id: kms.extensionId, options: { name: 'malt-kms' } }])
    assert.equal(port.requests[0].method, 'ping')
    assert.deepEqual(port.requests[0].params, {})
    assert.equal(port.closed(), 1)
  }
  assert.equal(await kms.probeExtension({ runtime: null }), false)
  assert.equal(await kms.probeExtension({ runtime: { connect() { throw new Error('unavailable') } } }), false)
})

test('matches replies by ID on one port and preserves permission errors', async () => {
  const port = externalPort()
  const provider = kms.extension({ runtime: port.runtime })
  const a = provider.request({ method: 'check', params: { sessionId: 'a', access: 'write' } })
  const b = provider.request({ method: 'check', params: { sessionId: 'b', access: 'read' } })
  const [first, second] = port.requests
  assert.notEqual(first.id, second.id)
  assert.equal(port.connections.length, 1)
  port.reply({ id: 'unknown', result: true })
  port.reply({ id: second.id, result: true })
  port.reply({ id: second.id, error: { code: 'LATE' } })
  port.reply({ id: first.id, error: { code: 'ACCESS_DENIED', message: 'Read only' } })
  await assert.rejects(a, { code: 'ACCESS_DENIED', message: 'Read only' })
  assert.equal(await b, true)
  provider.disconnect()
  provider.disconnect()
  assert.equal(port.closed(), 1)
})

test('a broken or timed-out connection rejects every pending call and never reconnects implicitly', async () => {
  for (const failure of ['abort', 'timeout', 'postMessage']) {
    const port = externalPort(() => {
      if (failure === 'postMessage') throw new Error('port closed')
    })
    const provider = kms.extension({ runtime: port.runtime, timeoutMs: 25 })
    const check = () => provider.request({ method: 'check', params: { sessionId: 'session', access: 'read' } })
    const pending = [check(), check()].map(result => assert.rejects(result, { code: 'DISCONNECTED' }))
    if (failure === 'abort') port.abort()
    await Promise.all(pending)
    await assert.rejects(check(), { code: 'DISCONNECTED' })
    assert.equal(port.connections.length, 1)
    assert.equal(port.closed(), 1)
  }
})

test('a matched reply without a result or error cannot resolve a request', async () => {
  const port = externalPort(({ id }, reply) => reply({ id }))
  const provider = kms.extension({ runtime: port.runtime })
  await assert.rejects(provider.request({ method: 'publicKey', params: {} }), /Invalid extension response/)
  provider.disconnect()
})

test('the same SDK session protocol works through a JSON port and a trusted host provider', async () => {
  const app = { gateway: 'https://example.org/api', tenantId: 'team', principalId: 'alice', appId: 'unixfs' }
  const host = kms.host({
    ...app,
    vault: kms.vault({ indexedDB: null }),
    authorize: (scope, access) => (access === 'identity' || scope.bucketId === 'docs') ? { revision: '1' } : null
  })
  const port = externalPort(({ id, method, params }, reply) => {
    host.request({ method, params }).then(
      result => reply({ id, result }),
      ({ code, message }) => reply({ id, error: { code, message } })
    )
  })
  const client = kms.connect({ ...app, kms: kms.extension({ runtime: port.runtime }) })
  const key = await client.publicKey()
  await assert.rejects(client.openBucket('restricted'), { code: 'ACCESS_DENIED' })
  const session = await client.openBucket('docs', { access: 'write' })
  assert.equal(await session.check('write'), true)
  const commit = await session.signCommit({ push_id: 'first', candidate_root: 'bafkqaaa', base_revision: 0 })
  assert.equal(commit.public_key, key.public_key)
  assert.equal(commit.author, 'alice')
  assert.equal(commit.bucket_id, 'docs')
  const preserved = await session.signCommit({
    push_id: 'second', candidate_root: 'bafkqaalb', base_revision: 1,
    base_commit: commit.id, base_root: commit.root, merge_policy: 'preserve'
  })
  assert.equal(preserved.merge_policy, 'preserve')
  assert.deepEqual(preserved.parents, [commit.id])
  await session.close()
  assert.equal(port.requests.at(-1).method, 'close')
  client.disconnect()
  assert.equal(port.closed(), 1)
})
