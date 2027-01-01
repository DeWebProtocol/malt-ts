import { test } from 'node:test'
import assert from 'node:assert/strict'

test('binds one parent port, scopes commits to snapshots and reports queue decisions', async t => {
  const frame = new EventTarget()
  const parent = {}
  Object.assign(globalThis, {
    parent,
    addEventListener: frame.addEventListener.bind(frame),
    removeEventListener: frame.removeEventListener.bind(frame)
  })
  t.after(() => {
    delete globalThis.parent
    delete globalThis.addEventListener
    delete globalThis.removeEventListener
  })

  const { studio } = await import('../index.js')
  assert.equal(studio.hashRouterWindow, globalThis)
  await assert.rejects(studio.data.list(), /ready/)
  const messages = []
  const port = { postMessage: message => messages.push(structuredClone(message)) }
  const connect = (source, data, channel) => frame.dispatchEvent(
    Object.assign(new Event('message'), { source, data, ports: [channel] }))
  const other = {}
  connect({}, 'studio-app', other)
  connect(parent, 'unknown', other)
  frame.dispatchEvent(Object.assign(new Event('message'), {
    source: parent, data: 'studio-app', ports: [other, {}]
  }))
  connect(parent, 'studio-app', port)
  connect(parent, 'studio-app', other)
  assert.equal(other.onmessage, undefined)
  const send = data => port.onmessage({ data })
  const state = { type: 'sync', name: 'Test', root: 'first', writable: true, busy: false, status: '' }
  const received = []
  const stop = studio.subscribe(value => received.push(value))
  send({ ...state, records: { 'lists.json': [], 'tasks/1.json': { title: 'one' } } })
  assert.equal((await studio.ready).root, 'first')
  assert.equal(received.length, 1)
  assert.deepEqual(await studio.data.list('tasks/'), { root: 'first', items: [{ path: 'tasks/1.json', value: { title: 'one' } }] })
  studio.data.getCached('tasks/1.json').title = 'changed'
  assert.equal((await studio.data.get('tasks/1.json')).title, 'one')
  assert.equal(await studio.data.get('missing.json'), undefined)
  assert.deepEqual(await studio.data.getMany(['lists.json', 'missing.json']), [[], undefined])
  const result = await studio.data.query({ root: 'first', paths: ['tasks/1.json', 'missing.json'],
    subtrees: [{ prefix: 'tasks/', depth: 0 }, { prefix: '', depth: 1 }] })
  assert.deepEqual(result, { root: 'first', items: [
    { path: 'lists.json', value: [] }, { path: 'tasks/1.json', value: { title: 'one' } }
  ] })
  result.items[1].value.title = 'mutated'
  assert.deepEqual((await studio.data.query({ subtrees: [{ prefix: 'tasks/', depth: 0 }] })).items,
    [{ path: 'tasks/1.json', value: { title: 'one' } }])
  assert.deepEqual((await studio.data.query({ subtrees: [{ prefix: '', depth: 0 }] })).items,
    [{ path: 'lists.json', value: [] }])
  await assert.rejects(studio.data.query({ root: 'old', paths: ['lists.json'] }), { code: 'STALE_SNAPSHOT' })
  for (const invalid of [{}, { paths: ['../private.json'] }, { subtrees: [{ prefix: '../', depth: 0 }] },
    { subtrees: [{ prefix: '', depth: 4 }] }, { subtrees: [null] }]) {
    await assert.rejects(studio.data.query(invalid), { code: 'INVALID_CHANGE' })
  }
  await assert.rejects(studio.data.query({ paths: Array(513).fill('lists.json') }), { code: 'LIMIT_EXCEEDED' })
  const events = []
  const off = studio.theme.subscribe(theme => events.push(theme))
  send({ ...state, theme: { scheme: 'dark' } })
  send({ ...state, theme: { scheme: 'dark' } })
  off()
  send({ ...state, theme: { scheme: 'light' } })
  assert.equal(events.length, 2)
  assert.equal(events.at(-1).scheme, 'dark')
  assert.equal(studio.theme.current().scheme, 'light')
  assert.equal(received.at(-1).locale, 'en')
  for (const locale of ['zh-CN', 'ja', 'ko', 'en', 'ar']) {
    send({ ...state, locale })
    assert.equal(received.at(-1).locale, locale === 'ar' ? 'en' : locale)
  }
  assert.equal(messages.length, 0)
  const first = await studio.data.list('', { limit: 1 })
  assert.equal(first.items[0].path, 'lists.json')
  const cursor = first.nextCursor
  assert.equal(typeof cursor, 'string')
  assert.equal((await studio.data.list('', { cursor })).items[0].path, 'tasks/1.json')
  await assert.rejects(studio.data.list('tasks/', { cursor }), { code: 'STALE_SNAPSHOT' })
  await assert.rejects(studio.data.list('tasks'), { code: 'INVALID_CHANGE' })
  await assert.rejects(studio.data.list('../'), { code: 'INVALID_CHANGE' })
  await assert.rejects(studio.data.list('', { limit: 513 }), { code: 'LIMIT_EXCEEDED' })
  const iterator = studio.data.iterate()
  assert.equal((await iterator.next()).value.path, 'lists.json')
  studio.setEditing(true)
  assert.deepEqual(messages.shift(), { type: 'editing', value: true })

  const write = studio.data.put('tasks/2.json', { title: 'two' })
  const request = messages.shift()
  assert.deepEqual(request, {
    type: 'commit', root: 'first', id: request.id, changes: [{ path: 'tasks/2.json', value: { title: 'two' } }]
  })
  send({ type: 'result', id: 'not-our-request', ok: true })
  await assert.rejects(studio.data.remove('lists.json'), /progress/)
  send({ ...state, busy: true })
  send({ type: 'result', id: request.id, ok: true })
  await write
  assert.equal(received.at(-1).busy, true)
  assert.equal(await studio.data.get('tasks/2.json'), undefined)
  send({ ...state, root: 'second' })
  assert.equal(received.at(-1).root, 'first')
  send({ ...state, root: 'second', records: { 'tasks/2.json': { title: 'two' } } })
  assert.equal((await studio.data.get('tasks/2.json')).title, 'two')
  assert.equal(await studio.data.get('tasks/1.json'), undefined)
  await assert.rejects(studio.data.list('', { cursor }), { code: 'STALE_SNAPSHOT' })
  await assert.rejects(iterator.next(), { code: 'STALE_SNAPSHOT' })
  await assert.rejects(studio.data.commit([{ path: 'lists.json', value: 1 }, { path: 'lists.json', delete: true }]), { code: 'INVALID_CHANGE' })

  await assert.rejects(studio.data.put('../app.json', {}), /relative/)
  await assert.rejects(studio.data.commit([]), /changes/)
  const draft = { expectedRoot: 'first' }
  await assert.rejects(studio.data.put('tasks/2.json', 1, draft), { code: 'STALE_SNAPSHOT' })
  await assert.rejects(studio.data.remove('tasks/2.json', draft), { code: 'STALE_SNAPSHOT' })
  await assert.rejects(studio.data.commit([{ path: 'lists.json', value: [] }], draft),
    { code: 'STALE_SNAPSHOT' })
  assert.equal(messages.length, 0)
  const deletion = studio.data.remove('tasks/2.json', { expectedRoot: 'second' })
  const next = messages.shift()
  assert.equal(next.root, 'second')
  assert.deepEqual(next.changes, [{ path: 'tasks/2.json', delete: true }])
  send({ type: 'result', id: next.id, ok: false, error: 'stale edit' })
  await assert.rejects(deletion, /stale edit/)
  send({ ...state, root: 'second', writable: false })
  await assert.rejects(studio.data.remove('tasks/2.json'), /read-only/)
  assert.equal(messages.length, 0)

  assert.equal(await studio.notify('Read this'), false)
  send({ ...state, root: 'second', foregroundNotifications: true })
  assert.equal(await studio.notify(' '.repeat(4)), false)
  assert.equal(await studio.notify('x'.repeat(181)), false)
  const shown = studio.notify('Read this')
  const notice = messages.shift()
  assert.deepEqual(notice, { type: 'notify', id: notice.id, text: 'Read this' })
  send({ type: 'notificationResult', id: 'unrelated', shown: true })
  assert.equal(await studio.notify('Repeated'), false)
  send({ type: 'notificationResult', id: notice.id, shown: true })
  assert.equal(await shown, true)
  send({ ...state, root: 'second', foregroundNotifications: false })
  assert.equal(await studio.notify('Revoked'), false)

  const url = 'https://example.org/help'
  assert.equal(await studio.openExternal(url), false)
  send({ ...state, root: 'second', externalLinks: true })
  const decision = studio.openExternal(url)
  const link = messages.shift()
  assert.deepEqual(link, { type: 'openExternal', id: link.id, url })
  send({ type: 'externalResult', id: 'unrelated', approved: true })
  assert.equal(await studio.openExternal(url), false)
  send({ type: 'externalResult', id: link.id, approved: false })
  assert.equal(await decision, false)
  const second = studio.openExternal(url)
  send({ type: 'externalResult', id: messages.shift().id, approved: true })
  assert.equal(await second, true)

  stop()
  const count = received.length
  send({ ...state, root: 'second', status: 'idle' })
  assert.equal(received.length, count)

  const nested = {
    'x/y/z/item.json': 3, 'x/y/item.json': 2, 'x/item.json': 1, 'item.json': 0
  }
  send({ ...state, root: 'levels', records: nested })
  for (let depth = 0; depth <= 3; depth++) {
    const page = await studio.data.query({ root: 'levels', subtrees: [{ prefix: '', depth }] })
    assert.deepEqual(page.items.map(item => item.value), [0, 1, 2, 3].slice(0, depth + 1))
  }
  await assert.rejects(studio.data.remove('x.json', { expectedRoot: 'levels', expectedBaseId: '' }),
    { code: 'STALE_SNAPSHOT' })
  send({ ...state, root: 'levels', baseId: 'epoch-A' })
  const checked = { expectedRoot: 'levels', expectedBaseId: 'epoch-A' }
  send({ ...state, root: 'levels', baseId: 'epoch-B' })
  await assert.rejects(studio.data.remove('x.json', checked), { code: 'STALE_SNAPSHOT' })
  const guarded = studio.data.remove('x.json', { ...checked, expectedBaseId: 'epoch-B' })
  const accepted = messages.shift()
  assert.equal(accepted.baseId, 'epoch-B')
  send({ type: 'result', id: accepted.id, ok: true })
  await guarded
  const late = port.onmessage
  const interrupted = studio.data.put('tasks/2.json', 42)
  port.onmessageerror()
  await assert.rejects(interrupted, { code: 'DISCONNECTED' })
  late({ data: { ...state, records: {} } })
  await assert.rejects(studio.data.get('tasks/2.json'), { code: 'DISCONNECTED' })
})

test('the srcdoc router adapter reads live fragments and forwards frame events', async t => {
  const frame = new EventTarget()
  const location = new URL('about:srcdoc#tasks')
  location.assign = function (hash) { this.hash = hash }
  Object.assign(globalThis, {
    location, history: {},
    addEventListener: frame.addEventListener.bind(frame),
    removeEventListener: frame.removeEventListener.bind(frame)
  })
  t.after(() => {
    delete globalThis.location
    delete globalThis.history
    delete globalThis.addEventListener
    delete globalThis.removeEventListener
  })
  const { studio } = await import('../index.js?srcdoc')
  const view = studio.hashRouterWindow
  assert.equal(view.history, globalThis.history)
  assert.equal(view.location.href, '#tasks')
  assert.equal(new URL('/tasks', view.location.origin).pathname, '/tasks')
  view.location.assign('#next')
  assert.equal(location.href, 'about:srcdoc#next')
  assert.equal(view.location.hash, '#next')
  let changes = 0
  const onChange = () => { changes++ }
  view.addEventListener('popstate', onChange)
  frame.dispatchEvent(new Event('popstate'))
  view.removeEventListener('popstate', onChange)
  frame.dispatchEvent(new Event('popstate'))
  assert.equal(changes, 1)
})

test('closing an attached port before its first sync rejects ready', async t => {
  const parent = {}
  let accept
  Object.assign(globalThis, {
    parent, addEventListener: (_, cb) => { accept = cb }, removeEventListener() {}
  })
  t.after(() => {
    delete globalThis.parent
    delete globalThis.addEventListener
    delete globalThis.removeEventListener
  })
  const { studio } = await import('../index.js?closed')
  const port = new EventTarget()
  accept({ source: parent, data: 'studio-app', ports: [port] })
  port.dispatchEvent(new Event('close'))
  await assert.rejects(studio.ready, { code: 'DISCONNECTED' })
})

for (const event of ['messageerror', 'close']) {
  test(`iteration stops with DISCONNECTED on ${event} between items on the same page`, async t => {
    const parent = {}
    let accept
    Object.assign(globalThis, {
      parent, addEventListener: (_, cb) => { accept = cb }, removeEventListener() {}
    })
    t.after(() => {
      delete globalThis.parent
      delete globalThis.addEventListener
      delete globalThis.removeEventListener
    })
    const { studio } = await import(`../index.js?iterate-${event}`)
    const port = new EventTarget()
    accept({ source: parent, data: 'studio-app', ports: [port] })
    port.onmessage({ data: { type: 'sync', root: 'first', records: { 'a.json': 1, 'b.json': 2 } } })
    await studio.ready
    const iterator = studio.data.iterate()
    assert.equal((await iterator.next()).value.path, 'a.json')
    if (event === 'messageerror') port.onmessageerror()
    else port.dispatchEvent(new Event('close'))
    await assert.rejects(iterator.next(), { code: 'DISCONNECTED' })
  })
}
