import { afterEach, expect, it, vi } from 'vitest'

const workers = []
const module = new WebAssembly.Module(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0))

class ControlledWorker {
  constructor() {
    workers.push(this)
    this.calls = []
  }
  postMessage(message) {
    if (message.type === 'init') {
      this.init = message
      queueMicrotask(() => this.onmessage({ data: { type: 'ready', backend: 'all', wasmModule: module } }))
    } else {
      if (this.active) throw Error('overlapping synchronous calls')
      this.active = message
      this.calls.push(message.json)
    }
  }
  finish() {
    const { id, json } = this.active
    this.active = null
    this.onmessage({ data: { type: 'result', id, result: json } })
  }
  terminate() { this.closed = true }
}

async function setup(cpus = 8) {
  vi.stubGlobal('Worker', ControlledWorker)
  vi.stubGlobal('navigator', { hardwareConcurrency: cpus })
  return import('../src/verifier.mjs')
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.resetModules()
  workers.length = 0
})

it('warms one slot, reuses the compiled module and dispatches FIFO across four slots', async () => {
  const sdk = await setup(24)
  const v = await sdk.loadBrowserVerifier()
  expect(workers).toHaveLength(1)
  const jobs = ['a', 'b', 'c', 'd', 'e', 'f'].map(x => v.authentication(x))
  await vi.waitFor(() => expect(workers.filter(w => w.active)).toHaveLength(4))
  expect(workers.slice(1).every(w => w.init.wasmModule === module)).toBe(true)
  workers[2].finish()
  await vi.waitFor(() => expect(workers[2].active?.json).toBe('e'))
  workers[0].finish()
  await vi.waitFor(() => expect(workers[0].active?.json).toBe('f'))
  workers.forEach(w => w.finish())
  expect(await Promise.all(jobs)).toEqual(['a', 'b', 'c', 'd', 'e', 'f'])
  v.terminate()
})

it('keeps aborted active work busy, drops aborted queued work and bounds admission', async () => {
  const sdk = await setup(2)
  const v = await sdk.loadBrowserVerifier()
  const a = new AbortController(), b = new AbortController()
  const running = v.authentication('running', a.signal)
  await vi.waitFor(() => expect(workers[0].active).toBeTruthy())
  const cancelled = v.authentication('queued', b.signal)
  a.abort()
  b.abort()
  await expect(running).rejects.toMatchObject({ name: 'AbortError' })
  await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' })
  const jobs = Array.from({ length: 64 }, (_, i) => v.derive(String(i)))
  const pending = Promise.allSettled(jobs)
  await expect(v.authentication('overflow')).rejects.toThrow('queue is full')
  expect(workers[0].calls).toEqual(['running'])
  workers[0].finish()
  await vi.waitFor(() => expect(workers[0].calls).toEqual(['running', '0']))
  v.terminate()
  expect((await pending).every(job => job.status === 'rejected')).toBe(true)
  expect(await sdk.loadBrowserVerifier()).not.toBe(v)
})

it('limits channels together without cross-channel execution and releases only the owner', async () => {
  const sdk = await setup(4)
  const a = await sdk.loadBrowserVerifier()
  const b = await sdk.loadBrowserVerifier({ channel: 'explorer' })
  const pending = Promise.allSettled([a.authentication('a'), a.authentication('b')])
  const other = b.authentication('other')
  await vi.waitFor(() => expect(workers.filter(w => w.active)).toHaveLength(2))
  expect(workers.filter(w => !w.closed)).toHaveLength(2)
  expect(workers[1].closed).toBe(true)
  a.terminate()
  expect((await pending).every(r => r.status === 'rejected')).toBe(true)
  await vi.waitFor(() => expect(workers.at(-1).active?.json).toBe('other'))
  workers.at(-1).finish()
  await expect(other).resolves.toBe('other')
  b.terminate()
})

it('retires spare Workers after a burst', async () => {
  vi.useFakeTimers()
  const sdk = await setup()
  const v = await sdk.loadBrowserVerifier()
  const jobs = [v.authentication('a'), v.authentication('b')]
  await vi.advanceTimersByTimeAsync(1)
  workers.forEach(w => w.finish())
  await Promise.all(jobs)
  await vi.advanceTimersByTimeAsync(30001)
  expect(workers.filter(w => !w.closed)).toHaveLength(1)
  v.terminate()
})

it('frees a single slot if a start guard stalls and ignores late approval', async () => {
  vi.useFakeTimers()
  const sdk = await setup(2)
  const gate = Promise.withResolvers()
  const blocked = sdk.loadBrowserVerifier({ beforeWorkerStart: () => gate.promise })
  const failure = expect(blocked).rejects.toThrow('start guard timed out')
  const next = sdk.loadBrowserVerifier({ channel: 'explorer' })
  await vi.advanceTimersByTimeAsync(120001)
  await failure
  const provider = await next
  gate.resolve()
  await vi.advanceTimersByTimeAsync(1)
  expect(workers).toHaveLength(1)
  provider.terminate()
})
