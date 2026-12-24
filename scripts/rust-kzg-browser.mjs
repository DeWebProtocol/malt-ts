import { verifyAuthenticationLocally, loadBrowserVerifier } from '../src/verifier.mjs'
import { deriveCoordinate } from '../src/coordinate.mjs'
import { createBrowserMaltWriter } from '../src/writer.mjs'

const check = (condition, reason) => { if (!condition) throw new Error(reason) }
const text = s => new TextEncoder().encode(s)
const json = value => text(JSON.stringify(value))
const state = {
  descriptor: { layout: 1, derivation_profile: 2, vc_profile: 1 },
  entries: Array.from({ length: 64 }, (_, i) => ({
    label: btoa(String.fromCharCode(i)), target: { '/': 'bafkqaaa' }
  }))
}
const options = { ipaPreference: 'direct' }
const create = writer => writer.createAuthentication('kzg', json(state)).then(JSON.parse)

async function testBlobs(root) {
  const blob = URL.createObjectURL(await (await fetch('./blob/malt-writer.wasm')).blob())
  try {
    for (const [mode, tableURL, expected] of [
      ['disabled', 'http://[', 'disabled'],
      ['background', undefined, 'ready'],
      ['eager', '../tables/custom.bin', 'ready'],
      ['background', 'http://[', 'fallback'],
      ['eager', 'http://[', 'fallback']
    ]) {
      const settled = Promise.withResolvers()
      const writer = await createBrowserMaltWriter({
        ...options, wasmURL: blob, kzgPrecompute: mode, kzgPrecomputeURL: tableURL,
        onStatus(s) {
          if (s.kzgPrecompute && s.kzgPrecompute !== 'loading') settled.resolve(s.kzgPrecompute)
        }
      })
      try {
        await writer.whenReady('kzg')
        check(await settled.promise === expected, mode + ' Blob table status')
        check((await create(writer)).root === root, mode + ' Blob root')
      } finally {
        writer.terminate()
      }
    }
  } finally {
    URL.revokeObjectURL(blob)
  }
}

async function interop(accelerated) {
  const rust = await createBrowserMaltWriter({
    ...options, wasmURL: '../direct/malt-writer.wasm', kzgPrecompute: 'disabled'
  })
  try {
    const list = {
      descriptor: { layout: 2, derivation_profile: 1, vc_profile: 1 },
      entries: [0, 4096].map(i => {
        const bytes = new Uint8Array(8)
        new DataView(bytes.buffer).setUint32(4, i)
        return { label: btoa(String.fromCharCode(...bytes)), target: { '/': 'bafkqaaa' } }
      })
    }
    for (const input of [state, list]) {
      const a = await accelerated.prepareAuthentication('kzg', json(input))
      const b = await rust.prepareAuthentication('kzg', json(input))
      check(a === b, 'candidate encoding differs')
      const candidate = JSON.parse(a)
      for (const [writer, data] of [[accelerated, b], [rust, a]]) {
        const imported = JSON.parse(await writer.importAuthentication('kzg', text(data)))
        check(imported.root === candidate.root, 'cross-runtime import')
        await writer.closeAuthentication('kzg')
      }
      const batch = json({ profile: 'malt.authentication-batch/3', transaction_id: 'test',
        base: candidate.root, root: candidate.root, candidates: [candidate] })
      check(await accelerated.validateAuthenticationBatch('kzg', batch) ===
        await rust.validateAuthenticationBatch('kzg', batch), 'batch digest differs')
    }
    const ipa = JSON.parse(await accelerated.prepareAuthentication('ipa', json({
      descriptor: { ...state.descriptor, vc_profile: 2 }, entries: []
    })))
    const batch = json({ profile: 'malt.authentication-batch/3', transaction_id: 'ipa',
      base: ipa.root, root: ipa.root, candidates: [ipa] })
    const digest = await accelerated.validateAuthenticationBatch('ipa', batch)
    const ack = { profile: 'malt.authentication-receipt/3', transaction_id: 'ipa',
      base: ipa.root, root: ipa.root, digest, durable_boundary: 'test' }
    for (const writer of [accelerated, rust]) {
      check(await writer.validateAuthenticationReceipt('kzg', batch, json(ack)) === ipa.root, 'IPA acknowledgement')
      let rejected = false
      try {
        await writer.validateAuthenticationReceipt('kzg', batch, json({ ...ack, digest: '' }))
      } catch { rejected = true }
      check(rejected, 'incorrect digest accepted')
    }
  } finally {
    rust.terminate()
  }
}

async function run() {
  const provider = await loadBrowserVerifier()
  try {
    for (const vector of await (await fetch('/vectors')).json()) {
      const answer = await verifyAuthenticationLocally({ ...vector.verification, provider })
      check(answer.valid === vector.valid, 'browser verifier ' + vector.id)
    }
    const coordinate = await deriveCoordinate({ profile: 1, label: new Uint8Array(8).fill(255), provider })
    check(coordinate.index === 18446744073709551615n, 'browser coordinate mismatch')
  } finally { provider.terminate() }
  const accelerated = await createBrowserMaltWriter({ ...options, kzgPrecompute: 'eager' })
  const expected = await create(accelerated)
  check(accelerated.status('kzg').kzgPrecompute === 'ready', 'default table missing')
  await accelerated.closeAuthentication('kzg')
  await interop(accelerated)
  const switched = await createBrowserMaltWriter({
    ...options, wasmURL: '../direct/malt-writer.wasm', kzgPrecompute: 'disabled'
  })
  try {
    await switched.whenReady('kzg')
    const bytes = json(state)
    const view = new Uint8Array(bytes.length + 4096).subarray(4096)
    view.set(bytes)
    const frame = document.createElement('iframe')
    document.documentElement.append(frame)
    const foreign = new frame.contentWindow.Uint8Array(view)
    const [prepared, ipa, created] = await Promise.all([
      switched.prepareAuthentication('kzg', foreign),
      switched.prepareAuthentication('ipa', json({ descriptor: { ...state.descriptor, vc_profile: 2 }, entries: [] })),
      switched.createAuthentication('kzg', view)
    ])
    const session = JSON.parse(created)
    check(JSON.parse(prepared).root === session.root && JSON.parse(ipa).root, 'switch before session')
    await switched.exportAuthentication('kzg', new frame.contentWindow.Uint8Array(text(session.handle)))
    const full = new frame.contentWindow.Uint8Array(text(prepared))
    const part = new frame.contentWindow.Uint8Array(full.length + 1).subarray(1)
    part.set(full)
    for (const data of [full, part]) {
      const imported = JSON.parse(await switched.importAuthentication('kzg', data))
      check(imported.root === session.root, 'iframe import root')
    }
    check(full.buffer.byteLength === 0 && part.buffer.byteLength > 0, 'iframe import ownership')
    await switched.closeAuthentication('kzg')
    frame.remove()
    const pending = switched.prepareAuthentication('kzg', view)
    const switching = switched.whenReady('ipa')
    const [result] = await Promise.all([pending, switching])
    check(JSON.parse(result).root === expected.root && switched.status('ipa').state === 'ready',
      'backend switch interrupted a KZG request')
  } finally {
    switched.terminate()
  }
  accelerated.terminate()
  await testBlobs(expected.root)
  for (const [test, mode, outcome] of [
    ['slow', undefined, 'ready'], ['slow', 'eager', 'ready'], ['disabled', 'disabled', 'disabled'],
    ['corrupt', 'background', 'fallback'], ['short', 'eager', 'fallback'],
    ['long', 'background', 'fallback'], ['missing', 'eager', 'fallback']
  ]) {
    const settled = Promise.withResolvers()
    const writer = await createBrowserMaltWriter({
      ...options, wasmURL: `../${test}/malt-writer.wasm`, kzgPrecompute: mode,
      onStatus(s) {
        if (s.kzgPrecompute && s.kzgPrecompute !== 'loading') settled.resolve(s)
      }
    })
    if (test === 'disabled') await writer.whenReady('ipa')
    await writer.whenReady('kzg')
    if (mode === 'eager') check(writer.status('kzg').kzgPrecompute === outcome, 'eager returned early')
    const first = await create(writer)
    check(first.root === expected.root, 'Direct root mismatch')
    if (test === 'slow' && !mode) {
      check(writer.status('kzg').kzgPrecompute === 'loading', 'expected nonblocking Direct')
      await fetch('/release')
    }
    const status = await settled.promise
    check(status.kzgPrecompute === outcome && status.state === 'ready', test + ' wrong status')
    if (outcome === 'fallback') check(status.precomputeError, test + ' missing error')
    check((await create(writer)).root === expected.root, test + ' changed root')
    const candidate = await writer.exportAuthentication('kzg', text(first.handle))
    check(JSON.parse(candidate).root === expected.root, test + ' lost handle')
    const imported = JSON.parse(await writer.importAuthentication('kzg', text(candidate)))
    check(imported.root === expected.root, test + ' import')
    const change = { label: 'eA==', after: 'bafkqaaa' }
    const next = JSON.parse(await writer.applyAuthentication('kzg', text(first.handle),
      json({ profile: 'malt.authentication-delta/2', changes: [change] })))
    const updated = { ...state, entries: [...state.entries, { label: change.label, target: { '/': change.after } }] }
    const full = JSON.parse(await writer.prepareAuthentication('kzg', json(updated)))
    check(next.root === full.root, test + ' delta')
    const branch = JSON.parse(await writer.updateAuthentication('kzg', text(candidate), json(updated)))
    check(next.root === branch.root, test + ' update')
    const batch = { profile: 'malt.authentication-batch/3', transaction_id: 'test', base: first.root,
      root: next.root, candidates: [JSON.parse(candidate), branch] }
    const digest = await writer.validateAuthenticationBatch('kzg', json(batch))
    const receipt = { profile: 'malt.authentication-receipt/3', transaction_id: 'test',
      base: first.root, root: next.root, digest, durable_boundary: 'local' }
    check(await writer.validateAuthenticationReceipt('kzg', json(batch), json(receipt)) === next.root, test + ' receipt')
    await writer.discardAuthentication('kzg', text(imported.handle))
    await writer.closeAuthentication('kzg')
    writer.terminate()
  }
  const counts = await (await fetch('/counts')).json()
  check(counts.sibling === 3 && counts.custom === 1, 'Default and Blob table URL resolution')
  check(!counts.disabled && !counts.direct && counts.slow === 1, 'disabled or cached table fetched again')
  for (const key of ['corrupt', 'short', 'long', 'missing']) check(counts[key] === 1, key + ' fetch count')
}

try {
  await run()
  await fetch('/result?message=ok')
} catch (e) {
  await fetch('/result?message=' + encodeURIComponent(e.stack || String(e)))
}
