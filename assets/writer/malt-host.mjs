// The two Workers own independent contexts and serialize calls within each.
export function openHost(api, backend, profile = '') {
  const constructor = { all: 'malt_new', kzg: 'malt_new_kzg', ipa: 'malt_new_ipa' }[backend]
  if (api.malt_abi?.() !== 1 || !(api.memory instanceof WebAssembly.Memory) ||
      ![constructor, 'malt_input', 'malt_call', 'malt_output', 'malt_size', 'malt_free']
        .every(name => typeof api[name] === 'function')) {
    throw new Error('incompatible Rust Core ABI')
  }
  const ctx = backend === 'ipa' ? api.malt_new_ipa(['direct', 'compact', 'fast'].indexOf(profile)) : api[constructor]()
  if (!ctx) throw new Error('cannot initialize Rust Core context')
  const decoder = new TextDecoder('utf-8', { fatal: true })
  return (op, args) => {
    if (!args.every(arg => arg instanceof Uint8Array && arg.byteLength <= 0x7fffffff)) {
      throw new Error('expected byte arguments representable by a wasm32 Rust slice')
    }
    // wasm32 pointers cross the JS boundary as signed i32 values. Each
    // allocation can grow memory, invalidating the previous buffer.
    for (const [slot, bytes] of args.entries()) {
      const ptr = api.malt_input(ctx, slot, bytes.byteLength) >>> 0
      if (!ptr) throw new Error('cannot allocate Rust Core input')
      new Uint8Array(api.memory.buffer, ptr, bytes.byteLength).set(bytes)
    }
    const status = api.malt_call(ctx, op)
    const ptr = api.malt_output(ctx) >>> 0
    const result = decoder.decode(new Uint8Array(api.memory.buffer, ptr, api.malt_size(ctx)))
    if (status !== 0) throw new Error(result)
    return result
  }
}
