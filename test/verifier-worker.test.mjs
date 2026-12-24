// @vitest-environment node
import { readFileSync } from 'node:fs'
import { once } from 'node:events'
import { Worker } from 'node:worker_threads'
import { expect, it } from 'vitest'

it('starts with only typed exports and rejects the retired artifact operation', async () => {
  const worker = new Worker(new URL('./fixtures/verifier-worker-harness.mjs', import.meta.url))
  try {
    await once(worker, 'message')
    const ready = once(worker, 'message')
    worker.postMessage({
      type: 'init',
      backend: 'all',
      wasmBytes: Uint8Array.from(readFileSync(new URL('../assets/verifier/malt-verifier.wasm', import.meta.url))).buffer
    })
    expect((await ready)[0]).toEqual({ type: 'ready', backend: 'all' })

    const rejected = once(worker, 'message')
    worker.postMessage({ type: 'verify', id: 1, kind: 'artifact', json: '{}' })
    expect((await rejected)[0]).toMatchObject({
      type: 'result', id: 1, error: 'unsupported local verifier operation "artifact"'
    })

    const current = once(worker, 'message')
    worker.postMessage({ type: 'verify', id: 2, kind: 'authentication', json: '{}' })
    const [message] = await current
    expect(message).toMatchObject({ type: 'result', id: 2 })
    expect(JSON.parse(message.result)).toMatchObject({ profile: 'malt.authentication/5', valid: false })
    const derived = once(worker, 'message')
    worker.postMessage({ type: 'verify', id: 3, kind: 'derive', json: '{"profile":1,"label":"AAAAAAAAACo="}' })
    expect(JSON.parse((await derived)[0].result)).toEqual({ kind: 'index', index: '42' })
  } finally {
    await worker.terminate()
  }
})

it('rejects a ready runtime that omitted the current authentication export', async () => {
  const worker = new Worker(new URL('./fixtures/verifier-worker-harness.mjs', import.meta.url))
  try {
    await once(worker, 'message')
    const response = once(worker, 'message')
    worker.postMessage({
      type: 'init', backend: 'all',
      wasmBytes: new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]).buffer
    })
    expect((await response)[0]).toMatchObject({
      type: 'init-error', error: expect.stringContaining('incompatible Rust Core ABI')
    })
  } finally { await worker.terminate() }
})
