import { openHost } from '../assets/writer/malt-host.mjs'

let call
let initialization
let runtimeFailure

globalThis.addEventListener('message', (event) => {
  const message = event.data
  if (!message || typeof message !== 'object') return
  if (message.type === 'init') {
    if (initialization) {
      postFailure('init-error', 'local verifier worker was initialized more than once')
      return
    }
    initialization = initialize(message)
    void initialization
      .then((module) => {
        const ready = { type: 'ready', backend: 'all' }
        if (module) {
          try {
            globalThis.postMessage({ ...ready, wasmModule: module })
            return
          } catch (error) {
            if (error.name !== 'DataCloneError') throw error
          }
        }
        globalThis.postMessage(ready)
      })
      .catch((err) => {
        postFailure('init-error', errorMessage(err))
      })
    return
  }
  if (message.type === 'verify') {
    void verify(message)
  }
})

async function initialize({ backend, wasmURL, wasmModule, wasmBytes }) {
  if (backend !== 'all') {
    throw new Error(`unsupported worker verifier backend ${JSON.stringify(backend)}`)
  }
  const instantiated = await instantiateVerifierWASM({ wasmURL, wasmModule, wasmBytes })
  call = openHost(instantiated.instance.exports, backend)
  if (wasmURL && !wasmModule && !wasmBytes) return instantiated.module
}

async function instantiateVerifierWASM({ wasmURL, wasmModule, wasmBytes }) {
  if (isWASMModule(wasmModule)) {
    return {
      instance: await WebAssembly.instantiate(wasmModule)
    }
  }
  if (wasmBytes instanceof ArrayBuffer) {
    const instantiated = await WebAssembly.instantiate(wasmBytes)
    return { instance: instantiated.instance }
  }
  if (!String(wasmURL || '').trim()) {
    throw new Error('local verifier Worker did not receive a WASM asset')
  }
  const response = await fetch(wasmURL)
  if (!response.ok) {
    throw new Error(`local verifier WASM request failed (${response.status})`)
  }
  const fallbackResponse = response.clone()
  try {
    return await WebAssembly.instantiateStreaming(response)
  } catch {
    const bytes = await fallbackResponse.arrayBuffer()
    return WebAssembly.instantiate(bytes)
  }
}

function isWASMModule(value) {
  return typeof WebAssembly?.Module === 'function' && value instanceof WebAssembly.Module
}

async function verify({ id, kind, json }) {
  try {
    if (!initialization) throw new Error('local verifier worker is not initialized')
    await initialization
    if (runtimeFailure) throw new Error(`local verifier runtime failed: ${runtimeFailure}`)
    if (!Number.isSafeInteger(id) || id < 1) throw new Error('invalid verifier request ID')
    if (typeof json !== 'string') throw new Error('local verifier request is not JSON text')
    globalThis.postMessage({ type: 'result', id, result: run(kind, json) })
  } catch (err) {
    if (err instanceof WebAssembly.RuntimeError) {
      runtimeFailure = errorMessage(err)
      postFailure('runtime-error', runtimeFailure)
      return
    }
    globalThis.postMessage({
      type: 'result',
      id,
      error: errorMessage(err)
    })
  }
}

function run(kind, json) {
  switch (kind) {
    case 'derive': {
      const { profile, label } = JSON.parse(json)
      if (!Number.isInteger(profile) || profile < 0 || profile > 255) throw new Error('invalid derivation profile')
      return call(12, [Uint8Array.of(profile), Uint8Array.from(atob(label), c => c.charCodeAt(0))])
    }
    case 'authentication':
      return call(11, [new TextEncoder().encode(json)])
    default:
      throw new Error(`unsupported local verifier operation ${JSON.stringify(kind)}`)
  }
}

function postFailure(type, error) {
  globalThis.postMessage({ type, error: String(error || 'unknown local verifier failure') })
}

function errorMessage(err) {
  return err instanceof Error ? err.message : String(err)
}
