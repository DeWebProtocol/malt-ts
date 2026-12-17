// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bucket, kms, provider } from '@dewebprotocol/malt'
import { watchHead, readHeadEvents } from '@dewebprotocol/malt/sync'

const main = revision => ({
  bucket_id:'docs', kind:'main', name:'main', state:'open', revision,
  ...(revision && { commit_id:'c' + revision, root:'r' + revision })
})
const meta = { id:'docs', tenant_id:'team', name:'Docs', state:'active', role:'writer', layout:'flat-v1' }
const commit = (id, key) => ({ bucket_id:id, id:key, root:'r' + key.slice(1) })
const tick = () => vi.advanceTimersByTimeAsync(0)
const hold = signal => new Promise(resolve => signal.addEventListener('abort', () => resolve(), {once:true}))
const data = head => 'event: head\r\ndata: ' + JSON.stringify(head) + '\r\n\r\n'
const headers = { 'content-type':'text/event-stream; charset=utf-8' }
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('watchHead', () => {
  it('recovers after a stalled fallback read and ignores late results', async () => {
    vi.useFakeTimers()
    const pending = Promise.withResolvers()
    const read = vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValue(main(2))
    const onHead = vi.fn(), onError = vi.fn()
    const stop = watchHead({stream: async () => {}, read, onHead, onError, pollInterval: 1000})
    await vi.advanceTimersByTimeAsync(31_000)
    expect(read.mock.calls[0][0].aborted).toBe(true)
    expect(onError.mock.calls[0][0].message).toContain('timed out')
    pending.resolve(main(1))
    await tick()
    expect(onHead.mock.calls).toEqual([[main(2)]])
    stop()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('consumes split events, ignores pings, and uses the configured request credentials', async () => {
    const chunk = data(main(1)) + 'event: ping\ndata: {}\n\n' + data(main(2))
    const fetch = vi.fn(async () => new Response(new ReadableStream({
      start(controller) {
        for (const s of [chunk.slice(0,7), chunk.slice(7,14), chunk.slice(14)]) controller.enqueue(Buffer.from(s))
        controller.close()
      }
    }), { headers }))
    const remote = provider.gateway('https://host.example',{fetch, apiKey:'test-key'})
    const onHead = vi.fn()
    const signal = new AbortController().signal
    await remote.streamHead('docs',signal,onHead)
    expect(onHead.mock.calls).toEqual([[main(1)],[main(2)]])
    expect(fetch).toHaveBeenCalledWith('https://host.example/api/v1/buckets/docs/head/events',expect.objectContaining({
      signal, redirect:'error', credentials:'omit', headers:{ Accept:'text/event-stream', Authorization:'Bearer test-key' }
    }))
  })

  it('rejects oversized frames and wrong Bucket events', async () => {
    const onHead = vi.fn()
    await expect(readHeadEvents(new Response('A'.repeat(65537),{headers}),undefined,onHead)).rejects.toThrow('size')
    const remote = provider.gateway('https://host.example',{fetch:async () => new Response(data(main(2)),{headers})})
    await expect(remote.streamHead('elsewhere',new AbortController().signal,onHead)).rejects.toThrow('ref')
    expect(onHead).not.toHaveBeenCalled()
  })

  it('prefers a live stream and reads immediately after a disconnect or denied stream', async () => {
    vi.useFakeTimers()
    const read = vi.fn(async () => main(2))
    const onHead = vi.fn()
    const stream = vi.fn().mockImplementationOnce(async (_signal,emit) => emit(main(1)))
      .mockRejectedValueOnce({status:403}).mockImplementation(hold)
    const onError = vi.fn()
    const stop = watchHead({stream, read, onHead, onError})
    expect(read).not.toHaveBeenCalled()
    await tick()
    expect(onHead.mock.calls).toEqual([[main(1)],[main(2)]])
    await vi.advanceTimersByTimeAsync(30_000)
    expect(read).toHaveBeenCalledTimes(2)
    expect(onError).toHaveBeenCalledWith({status:403})
    await vi.advanceTimersByTimeAsync(30_000)
    expect(stream).toHaveBeenCalledTimes(3)
    stop()
    expect(stream.mock.lastCall[0].aborted).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('falls back on missing headers or stalled heartbeats and stops on a denied read', async () => {
    vi.useFakeTimers()
    const stream = vi.fn().mockImplementationOnce(hold).mockImplementationOnce((signal,emit) =>
      readHeadEvents(new Response(new ReadableStream({
        start(controller) { controller.enqueue(Buffer.from(data(main(2)))) }
      }),{headers}),signal,emit))
    const read = vi.fn().mockResolvedValueOnce(main(1)).mockRejectedValueOnce({status:403})
    const onHead = vi.fn()
    watchHead({read, stream, onHead})
    await vi.advanceTimersByTimeAsync(30_000)
    expect(onHead).toHaveBeenCalledWith(main(1))
    await vi.advanceTimersByTimeAsync(30_000)
    expect(onHead).toHaveBeenCalledWith(main(2))
    await vi.advanceTimersByTimeAsync(45_000)
    expect(read).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('pauses while hidden, refreshes on return, focus and online, and fences stale completions', async () => {
    vi.useFakeTimers()
    const page = Object.assign(new EventTarget(),{hidden:false})
    const win = new EventTarget()
    vi.stubGlobal('document',page)
    vi.stubGlobal('window',win)
    const onHead = vi.fn()
    const first = Promise.withResolvers()
    const read = vi.fn(async () => main(2)).mockReturnValueOnce(first.promise)
    const controller = new AbortController()
    watchHead({read, onHead, signal:controller.signal})
    await tick()
    page.hidden = true
    page.dispatchEvent(new Event('visibilitychange'))
    expect(read.mock.lastCall[0].aborted).toBe(true)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(read).toHaveBeenCalledTimes(1)
    page.hidden = false
    page.dispatchEvent(new Event('visibilitychange'))
    await tick()
    first.resolve(main(1))
    win.dispatchEvent(new Event('focus'))
    await tick()
    win.dispatchEvent(new Event('online'))
    await tick()
    controller.abort()
    win.dispatchEvent(new Event('focus'))
    await tick()
    expect(onHead.mock.calls).toEqual([[main(2)],[main(2)],[main(2)]])
    expect(vi.getTimerCount()).toBe(0)
  })
})

function fixture() {
  const state = { head:main(1) }
  const remote = {
    ...provider.memory({tenantId:'team',principalId:'alice',buckets:[meta]}),
    head:vi.fn(async () => state.head), commit:vi.fn(async (...args) => commit(...args))
  }
  const verify = vi.fn(async () => true)
  const open = (sync = {mode:'manual',verify}) => bucket.open('docs',{
    provider:remote, kms:kms.builtin({indexedDB:null}), access:'write', sync
  })
  return {state,remote,open,verify}
}

describe('session-scoped verified Head state', () => {
  it('shares the same in-flight selection with manual sync', async () => {
    vi.useFakeTimers()
    const {open,verify,remote} = fixture()
    const gate = Promise.withResolvers()
    verify.mockReturnValue(gate.promise)
    const session = await open({mode:'auto',verify})
    const requested = session.sync()
    await tick()
    expect(remote.commit).toHaveBeenCalledTimes(1)
    expect(verify).toHaveBeenCalledTimes(1)
    gate.resolve(true)
    expect(await requested).toEqual(main(1))
    await session.close()
  })

  it('recovers on the next poll when the Commit request stalls', async () => {
    vi.useFakeTimers()
    const {open,state,verify,remote} = fixture()
    const pending = Promise.withResolvers()
    const onError = vi.fn()
    remote.commit.mockReturnValueOnce(pending.promise)
    const session = await open({mode:'auto',verify,pollInterval:1000,onError})
    await tick()
    state.head = main(2)
    await vi.advanceTimersByTimeAsync(31_000)
    expect(remote.commit.mock.calls[0][2].aborted).toBe(true)
    expect(onError.mock.calls[0][0].message).toContain('Commit read timed out')
    pending.resolve(commit('docs','c1'))
    await tick()
    expect(verify).toHaveBeenCalledTimes(1)
    expect(session.localHead).toEqual(main(2))
    await session.close()
  })

  it('checks the account before fetching a deferred commit after editing', async () => {
    vi.useFakeTimers()
    const {open,state,verify,remote} = fixture()
    const session = await open({mode:'auto',verify})
    await tick()
    await session.beginEdit()
    state.head = main(2)
    await session.refresh()
    remote.identity = async () => ({tenantId:'team',principalId:'bob'})
    await expect(session.endEdit()).rejects.toThrow('account changed')
    expect(remote.commit).toHaveBeenCalledTimes(1)
    await session.close()
  })

  it('does not observe in manual mode and requires explicit host verification to select even an empty Head', async () => {
    const {open,remote,state} = fixture()
    await expect(open({mode:'auto'})).rejects.toThrow('verify')
    const storage = await open({mode:'manual'})
    expect(remote.head).not.toHaveBeenCalled()
    state.head = main(0)
    expect(await storage.refresh()).toEqual(main(0))
    expect(storage.localHead).toBeNull()
    await expect(storage.sync()).rejects.toThrow('verify')
    await storage.close()
  })

  it('notifies without selecting, rejects revision conflicts and ignores replays', async () => {
    vi.useFakeTimers()
    const {open,state,verify} = fixture()
    const storage = await open({mode:'notify',verify,pollInterval:50})
    const listener = vi.fn()
    const off = storage.on('headChanged',listener)
    await tick()
    expect(storage.remoteHead).toEqual(main(1))
    expect(storage.localHead).toBeNull()
    expect(verify).not.toHaveBeenCalled()
    await storage.sync()
    expect(storage.localHead).toEqual(main(1))
    state.head = main(2)
    await vi.advanceTimersByTimeAsync(50)
    expect(listener.mock.lastCall[0]).toEqual({ previous:main(1), current:main(2) })
    off()
    expect(storage.localHead).toEqual(main(1))
    state.head = {...main(2),root:'other'}
    await expect(storage.refresh()).rejects.toThrow('Conflicting')
    state.head = main(1)
    expect(await storage.refresh()).toEqual(main(2))
    state.head = {...main(3),bucket_id:'other'}
    await expect(storage.refresh()).rejects.toThrow('ref')
    expect(listener).toHaveBeenCalledTimes(2)
    await storage.close()
    expect(storage.remoteHead).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('holds a verified base through remote changes and signs only against the pinned revision', async () => {
    vi.useFakeTimers()
    const {open,state,verify} = fixture()
    const storage = await open({mode:'auto',verify})
    const onSelect = vi.fn()
    storage.on('headSelected',onSelect)
    await tick()
    expect(await storage.beginEdit()).toEqual(main(1))
    state.head = main(2)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(storage.remoteHead).toEqual(main(2))
    expect(storage.localHead).toEqual(main(1))
    expect(storage.workingBase).toEqual(main(1))
    await storage.sync()
    expect(verify).toHaveBeenCalledTimes(1)
    const push = {base_revision:1,base_commit:'c1',base_root:'r1',candidate_root:'r3',push_id:'first'}
    await expect(storage.signCommit({...push,base_revision:2})).rejects.toThrow('working base')
    expect((await storage.signCommit(push)).parents).toEqual(['c1'])
    await storage.endEdit()
    expect(storage.localHead).toEqual(main(2))
    expect(onSelect).toHaveBeenCalledTimes(2)
    await storage.close()
  })

  it('keeps the last verified selection on mismatch or rejection and rechecks the login after verification', async () => {
    const {open,state,verify,remote} = fixture()
    const storage = await open()
    await storage.sync()
    state.head = main(2)
    remote.commit.mockResolvedValueOnce(commit('docs','substitution'))
    await expect(storage.sync()).rejects.toThrow('does not match')
    verify.mockResolvedValueOnce(false)
    await expect(storage.sync()).rejects.toThrow('verification failed')
    verify.mockImplementationOnce(async () => {
      remote.identity = async () => ({tenantId:'team',principalId:'bob'})
      return true
    })
    await expect(storage.sync()).rejects.toThrow('account changed')
    expect(storage.localHead).toEqual(main(1))
    await storage.close()
  })

  it('discards slow verification on a newer observation or a new edit', async () => {
    const {open,state,verify} = fixture()
    const storage = await open()
    await storage.sync()
    const entered = Promise.withResolvers(), resume = Promise.withResolvers()
    state.head = main(2)
    verify.mockImplementationOnce(() => { entered.resolve(); return resume.promise })
    const pending = storage.sync()
    await entered.promise
    state.head = main(3)
    await storage.refresh()
    resume.resolve(true)
    await pending
    expect(storage.localHead).toEqual(main(1))
    verify.mockImplementationOnce(async () => { await storage.beginEdit(); return true })
    await storage.sync()
    expect(storage.localHead).toEqual(main(1))
    expect(storage.workingBase).toEqual(main(1))
    await storage.close()
  })
})
