// The host transfers a complete verified snapshot. Pages and cursors are
// local to this application instance. A cursor never authorizes a host read.
const maxRecords = 512
const pathPattern = /^(?:[a-z0-9_-]{1,64}\/){0,3}[a-z0-9_-]{1,64}\.json$/
const prefixPattern = /^(?:[a-z0-9_-]{1,64}\/){0,3}$/

function failure(code, message) {
  return Object.assign(new Error(message), { code })
}

function validatePath(path) {
  if (typeof path !== 'string' || !pathPattern.test(path)) {
    throw failure('INVALID_CHANGE', 'Expected a relative JSON path inside data/')
  }
}

// React Router resolves route pathnames against location.origin before it
// writes the hash. about:srcdoc has no hierarchical origin. Supply a parsing
// base only to HashRouter. Keep generated links fragment-only so the browser
// resolves them against the trusted srcdoc base using the real session history.
function hashRouterWindow(view) {
  if (view.location?.href.split('#')[0] !== 'about:srcdoc') return view
  return {
    document: view.document,
    history: view.history,
    addEventListener: view.addEventListener.bind(view),
    removeEventListener: view.removeEventListener.bind(view),
    location: {
      origin: 'https://studio.invalid',
      get href() { return view.location.hash || '#' },
      get hash() { return view.location.hash },
      assign: view.location.assign.bind(view.location)
    }
  }
}

function connect(view) {
  const listeners = new Set()
  const themes = new Set()
  const cursors = new Map()
  const dark = view.matchMedia?.('(prefers-color-scheme: dark)')
  const reduced = view.matchMedia?.('(prefers-reduced-motion: reduce)')
  let port, current, records, paths, pending, resolveReady, rejectReady, hostTheme
  let externalLinks = false
  let linkRequest, noticeRequest
  const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject })
  // Subscribe-only consumers never await ready. Keep the original rejection
  // visible to awaiters without creating an unhandled promise on teardown.
  ready.catch(() => {})

  function snapshot() {
    if (!current) throw failure('DISCONNECTED', 'Await studio.ready before using data')
    return Object.freeze({ ...current, busy: current.busy || !!pending })
  }

  function dispatch(group, state) {
    for (const listener of group) {
      try { listener(state) } catch (err) { view.reportError?.(err) }
    }
  }

  function readTheme() {
    return Object.freeze({
      scheme: hostTheme?.scheme ?? (dark?.matches ? 'dark' : 'light'),
      density: hostTheme?.density ?? 'comfortable',
      motion: hostTheme?.motion ?? (reduced?.matches ? 'reduced' : 'normal')
    })
  }

  let theme = readTheme()
  function updateTheme() {
    const next = readTheme()
    if (next.scheme === theme.scheme && next.density === theme.density && next.motion === theme.motion) return
    theme = next
    dispatch(themes, theme)
  }
  dark?.addEventListener('change', updateTheme)
  reduced?.addEventListener('change', updateTheme)

  function receive({ data }) {
    if (data?.type === 'sync') {
      const { name, root, busy, writable, status } = data
      if (typeof root !== 'string' || !root) return
      if (data.records && typeof data.records === 'object' && !Array.isArray(data.records)) {
        if (root !== current?.root) cursors.clear()
        records = data.records
        paths = Object.keys(records).sort()
      } else if (root !== current?.root) return
      current = { name, root, busy: !!busy, writable: writable === true, status,
        baseId: typeof data.baseId === 'string' ? data.baseId : '',
        foregroundNotifications: data.foregroundNotifications === true,
        locale: ['zh-CN', 'ja', 'ko'].includes(data.locale) ? data.locale : 'en' }
      externalLinks = data.externalLinks === true
      if (data.theme) {
        hostTheme = data.theme
        updateTheme()
      }
      const state = snapshot()
      resolveReady(state)
      dispatch(listeners, state)
    } else if (data?.type === 'notificationResult' && data.id === noticeRequest?.id && noticeRequest) {
      noticeRequest.resolve(data.shown === true)
      noticeRequest = undefined
    } else if (data?.type === 'externalResult' && linkRequest && data.id === linkRequest.id) {
      linkRequest.resolve(data.approved === true)
      linkRequest = undefined
    } else if (data?.type === 'result' && pending && data.id === pending.id) {
      const request = pending
      pending = null
      if (data.ok === true) request.resolve()
      else request.reject(failure(data.code || 'REJECTED', data.error || 'Studio rejected this edit'))
      dispatch(listeners, snapshot())
    }
  }

  function disconnect() {
    if (!port) return
    port.onmessage = null
    port.onmessageerror = null
    port.close?.()
    port = current = records = paths = undefined
    cursors.clear()
    rejectReady(failure('DISCONNECTED', 'Studio closed before its first snapshot.'))
    pending?.reject(failure('DISCONNECTED', 'Studio closed this session. Recheck the saved version.'))
    pending = undefined
    noticeRequest?.resolve(false)
    noticeRequest = undefined
    linkRequest?.resolve(false)
    linkRequest = undefined
  }

  function attach(event) {
    if (event.source !== view.parent || event.data !== 'studio-app' || event.ports?.length !== 1 || !event.ports[0]) return
    view.removeEventListener('message', attach)
    port = event.ports[0]
    port.onmessage = event => { if (port) receive(event) }
    port.onmessageerror = disconnect
    port.addEventListener?.('close', disconnect, { once: true })
  }
  if (view.parent && view.parent !== view) view.addEventListener('message', attach)

  function getCached(path) {
    snapshot()
    validatePath(path)
    return structuredClone(records[path])
  }

  async function query(selection) {
    const { root } = snapshot()
    if (!selection || typeof selection !== 'object' || Array.isArray(selection)) {
      throw failure('INVALID_CHANGE', 'Expected a snapshot selection')
    }
    const { root: expected, paths: keys = [], subtrees = [] } = selection
    if (expected !== undefined && expected !== root) {
      throw failure('STALE_SNAPSHOT', 'The selected snapshot changed')
    }
    if (!Array.isArray(keys) || !Array.isArray(subtrees) || !keys.length && !subtrees.length) {
      throw failure('INVALID_CHANGE', 'Select at least one path or subtree')
    }
    if (keys.length + subtrees.length > maxRecords) {
      throw failure('LIMIT_EXCEEDED', 'Expected up to 512 selectors')
    }
    const exact = new Set()
    for (const key of keys) {
      validatePath(key)
      exact.add(key)
    }
    const limits = new Map()
    for (const subtree of subtrees) {
      const { prefix, depth } = subtree ?? {}
      if (typeof prefix !== 'string' || !prefixPattern.test(prefix) ||
          !Number.isInteger(depth) || depth < 0 || depth > 3) {
        throw failure('INVALID_CHANGE', 'Expected a directory prefix and depth of 0–3')
      }
      limits.set(prefix, Math.max(limits.get(prefix) ?? 0, depth))
    }
    const items = []
    for (const path of paths) {
      let include = exact.has(path)
      let end = path.lastIndexOf('/')
      for (let level = 0; !include; level++) {
        include = limits.get(path.slice(0, end + 1)) >= level
        if (end < 0) break
        end = path.lastIndexOf('/', end - 1)
      }
      if (include) items.push({ path, value: structuredClone(records[path]) })
    }
    return { root, items }
  }

  async function list(prefix = '', { limit = 50, cursor } = {}) {
    const { root } = snapshot()
    if (typeof prefix !== 'string' || !prefixPattern.test(prefix)) {
      throw failure('INVALID_CHANGE', 'Expected a relative directory prefix ending with /')
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > maxRecords) {
      throw failure('LIMIT_EXCEEDED', 'Expected a page size of 1–512 records')
    }
    let offset = 0
    if (cursor !== undefined) {
      const page = cursors.get(cursor)
      if (!page || page.root !== root || page.prefix !== prefix) {
        throw failure('STALE_SNAPSHOT', 'Invalid or expired cursor. Restart this listing.')
      }
      offset = page.offset
    }
    const matches = paths.filter(path => path.startsWith(prefix))
    const items = matches.slice(offset, offset + limit).map(path => ({ path, value: structuredClone(records[path]) }))
    if (offset + items.length >= matches.length) return { root, items }
    const nextCursor = crypto.randomUUID()
    if (cursors.size >= maxRecords) cursors.delete(cursors.keys().next().value)
    cursors.set(nextCursor, { root, prefix, offset: offset + items.length })
    return { root, items, nextCursor }
  }

  async function* iterate(prefix) {
    let cursor
    do {
      const page = await list(prefix, { cursor })
      for (const item of page.items) {
        if (page.root !== snapshot().root) {
          throw failure('STALE_SNAPSHOT', 'The snapshot changed. Restart this listing.')
        }
        yield item
      }
      cursor = page.nextCursor
    } while (cursor)
  }

  async function commit(changes, { expectedRoot, expectedBaseId } = {}) {
    const { writable, busy, root, baseId } = snapshot()
    if ((expectedRoot !== undefined && root !== expectedRoot) ||
        (expectedBaseId !== undefined && (!baseId || baseId !== expectedBaseId))) {
      throw failure('STALE_SNAPSHOT', 'The draft was created against another write base')
    }
    if (!writable) throw failure('READ_ONLY', 'This session is read-only')
    if (busy) throw failure('BUSY', 'A change is still in progress')
    if (!Array.isArray(changes) || !changes.length || changes.length > maxRecords) {
      throw failure('INVALID_CHANGE', 'Expected 1–512 changes')
    }
    const seen = new Set()
    for (const change of changes) {
      validatePath(change?.path)
      if (seen.has(change.path) || Object.keys(change).length !== 2 ||
          !(change.delete === true || (Object.hasOwn(change, 'value') && change.value !== undefined))) {
        throw failure('INVALID_CHANGE', 'Expected one value or deletion per path')
      }
      seen.add(change.path)
    }
    const id = crypto.randomUUID()
    return new Promise((resolve, reject) => {
      port.postMessage({ type: 'commit', id, root, changes, ...(baseId && { baseId }) })
      pending = { id, resolve, reject }
      dispatch(listeners, snapshot())
    })
  }

  return {
    ready,
    hashRouterWindow: hashRouterWindow(view),
    async notify(text) {
      if (!snapshot().foregroundNotifications || noticeRequest ||
          typeof text !== 'string' || !text.trim() || text.length > 180) return false
      const id = crypto.randomUUID()
      return new Promise(resolve => {
        port.postMessage({ type: 'notify', id, text })
        noticeRequest = { id, resolve }
      })
    },
    async openExternal(url) {
      snapshot()
      if (!externalLinks || linkRequest || typeof url !== 'string' || url.length > 2048) return false
      const id = crypto.randomUUID()
      return new Promise(resolve => {
        port.postMessage({ type: 'openExternal', id, url })
        linkRequest = { id, resolve }
      })
    },
    subscribe(listener) {
      listeners.add(listener)
      if (current) listener(snapshot())
      return () => { listeners.delete(listener) }
    },
    setEditing(value) {
      port?.postMessage({ type: 'editing', value: Boolean(value) })
    },
    theme: {
      current: () => theme,
      subscribe(listener) {
        themes.add(listener)
        listener(theme)
        return () => { themes.delete(listener) }
      }
    },
    data: {
      get: async path => getCached(path),
      async getMany(keys) {
        snapshot()
        if (!Array.isArray(keys) || keys.length > maxRecords) {
          throw failure('LIMIT_EXCEEDED', 'Expected up to 512 paths')
        }
        return keys.map(getCached)
      },
      getCached, query, list, iterate,
      put: (path, value, options) => commit([{ path, value }], options),
      remove: (path, options) => commit([{ path, delete: true }], options),
      commit
    }
  }
}

export const studio = connect(globalThis)
