// @vitest-environment node
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { Worker } from 'node:worker_threads'
import { expect, it } from 'vitest'
import { openHost } from '../assets/writer/malt-host.mjs'

const module = new WebAssembly.Module(readFileSync(new URL('../assets/writer/malt-writer.wasm', import.meta.url)))

it.each([true, false])('initializes only with the Rust Core ABI (compatible %s)', async compatible => {
  const worker = new Worker(new URL('./fixtures/writer-worker-harness.mjs', import.meta.url))
  try {
    await once(worker, 'message')
    const response = once(worker, 'message')
    worker.postMessage({
      type: 'initialize', backend: 'kzg', profile: '',
      hostURL: new URL('../assets/writer/malt-host.mjs', import.meta.url).href,
      module: compatible ? module : new WebAssembly.Module(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0))
    })
    expect((await response)[0]).toEqual(compatible
      ? { type: 'ready', backend: 'kzg', profile: '', kzgPrecompute: 'disabled' }
      : { type: 'failed', backend: 'kzg', profile: '', error: 'incompatible Rust Core ABI' })
  } finally { await worker.terminate() }
})

it.each(['malt_new_kzg', 'malt_input', 'malt_call', 'malt_size', 'malt_output', 'malt_free'])(
  'rejects a missing %s export before startup', name => {
    const api = { ...new WebAssembly.Instance(module).exports, [name]: undefined }
    expect(() => openHost(api, 'kzg')).toThrow('incompatible Rust Core ABI')
  })

it('reads and writes high wasm32 addresses as unsigned offsets', () => {
  const api = new WebAssembly.Instance(module).exports
  // Grow the address space before the allocator starts. Only touch a small state.
  api.memory.grow(32769 - api.memory.buffer.byteLength / 65536)
  const call = openHost(api, 'kzg')
  const state = { descriptor: { layout: 1, derivation_profile: 2, vc_profile: 1 }, entries: [] }
  expect(JSON.parse(call(3, [new TextEncoder().encode(JSON.stringify(state))])).root).toMatch(/^b/)
})
