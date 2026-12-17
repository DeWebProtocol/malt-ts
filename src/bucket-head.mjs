import { boundedRead } from './head-read.mjs'
import { identifier } from './scope.mjs'
import { watchHead } from './sync.mjs'

export function ref(r, id, expected) {
  const validName = r.kind === 'main' ? r.name === 'main'
    : r.kind === 'explicit' ? /^heads\/.+/.test(r.name) : r.kind === 'conflict' && /^conflicts\/.+/.test(r.name)
  if (r.bucket_id !== id || !validName || typeof r.name !== 'string' || (expected && r.name !== expected) ||
      r.state !== 'open' || !Number.isSafeInteger(r.revision) || r.revision < 0 ||
      (r.revision === 0 ? (r.commit_id ?? '') !== '' || (r.root ?? '') !== '' : !identifier(r.commit_id) || !identifier(r.root))) {
    throw new Error('Invalid or mismatched Bucket ref')
  }
  return r
}

// Heads and the edit base belong to this one authenticated session. The host
// decides trust and loads any data it needs before approving a new selection.
export function createHeadState({ scope, provider, check, live, sync = { mode: 'manual' } }) {
  const { mode = 'notify', verify, pollInterval, onError = () => {} } = sync
  if (!['auto', 'notify', 'manual'].includes(mode) || (mode === 'auto' && typeof verify !== 'function') ||
      (verify !== undefined && typeof verify !== 'function') || typeof onError !== 'function') {
    throw new TypeError('Invalid sync options. Auto mode requires a verify callback.')
  }
  const { bucketId } = scope
  const listeners = { headChanged: new Set(), headSelected: new Set() }
  const controller = new AbortController()
  const { signal } = controller
  let remoteHead = null, localHead = null, workingBase = null

  function notify(event, previous, current) {
    for (const listener of listeners[event]) {
      try { listener({ previous, current }) } catch (error) { onError(error) }
    }
  }

  async function read(source) {
    await check()
    source.throwIfAborted()
    return provider.head(bucketId, source)
  }

  async function observe(value) {
    const head = Object.freeze(ref(structuredClone(value), bucketId, 'main'))
    await check()
    const previous = remoteHead
    if (previous && head.revision <= previous.revision) {
      if (head.revision === previous.revision &&
          (head.root !== previous.root || head.commit_id !== previous.commit_id)) {
        throw new Error('Conflicting Bucket Heads at the same revision')
      }
      return previous
    }
    remoteHead = head
    notify('headChanged', previous, head)
    return head
  }

  // The host may use a single stateful Writer. Coalesce matching requests
  // and serialize staging across revisions, rechecking after every wait.
  let staging
  function select(head) {
    if (staging?.head === head) return staging.promise
    const previous = staging?.promise
    const job = { head }
    job.promise = Promise.resolve(previous).catch(() => {}).then(() => stage(head)).finally(() => {
      if (staging === job) staging = null
    })
    staging = job
    return job.promise
  }

  async function stage(head) {
    live()
    if (head === localHead || remoteHead !== head || workingBase) return localHead
    if (!verify) throw new Error('Selecting a Bucket Head requires a verify callback')
    const previous = localHead
    await check()
    if (remoteHead !== head || workingBase || previous !== localHead) return localHead
    const commit = head.revision ? await boundedRead(signal, 'Commit', source => provider.commit(bucketId, head.commit_id, source)) : null
    if (head.revision && (commit?.bucket_id !== bucketId || commit.id !== head.commit_id || commit.root !== head.root)) {
      throw new Error('Commit does not match the observed Bucket Head')
    }
    await check()
    if (remoteHead !== head || workingBase || previous !== localHead) return localHead
    if (await verify({ scope, previous, head, commit, signal }) !== true) {
      throw new Error('Bucket Head verification failed')
    }
    // The account, grant, observed revision or working copy may have changed
    // while the application checked the signature and staged the new Root.
    await check()
    if (remoteHead === head && !workingBase && previous === localHead) {
      localHead = head
      notify('headSelected', previous, head)
    }
    return localHead
  }

  if (mode !== 'manual') {
    watchHead({
      signal, pollInterval, read, onError,
      stream: provider.streamHead && (async (source, emit) => {
        await check()
        source.throwIfAborted()
        await provider.streamHead(bucketId, source, emit)
      }),
      async onHead(value) {
        const seen = await observe(value)
        if (mode === 'auto') await select(seen)
      }
    })
  }

  return {
    get remoteHead() { return remoteHead },
    get localHead() { return localHead },
    get workingBase() { return workingBase },
    on(event, listener) {
      live()
      if (!Object.hasOwn(listeners, event) || typeof listener !== 'function') throw new TypeError('Invalid Bucket listener')
      listeners[event].add(listener)
      return () => listeners[event].delete(listener)
    },
    async refresh() { return observe(await read(signal)) },
    async sync() { return select(await observe(await read(signal))) },
    async beginEdit() {
      const base = localHead
      await check('write')
      if (!base) throw new Error('Select a verified Bucket Head before editing')
      if (workingBase) throw new Error('An edit is already active')
      if (base !== localHead) throw new Error('Bucket Head changed before editing')
      workingBase = base
      return workingBase
    },
    async endEdit() {
      live()
      workingBase = null
      if (mode === 'auto' && remoteHead !== localHead) return select(remoteHead)
      return localHead
    },
    dispose() {
      controller.abort()
      listeners.headSelected.clear()
      listeners.headChanged.clear()
      remoteHead = localHead = workingBase = null
    }
  }
}
