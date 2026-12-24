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
const options = { baseURL: '/assets/writer/', ipaPreference: 'direct' }
const create = writer => writer.createAuthentication('kzg', json(state)).then(JSON.parse)

async function run() {
  const go = await createBrowserMaltWriter(options)
  const expected = await create(go)
  go.terminate()
  for (const [test, mode, outcome] of [
    ['slow', undefined, 'ready'], ['slow', 'eager', 'ready'], ['disabled', 'disabled', 'disabled'],
    ['corrupt', 'background', 'fallback'], ['short', 'eager', 'fallback'],
    ['long', 'background', 'fallback'], ['missing', 'eager', 'fallback']
  ]) {
    const settled = Promise.withResolvers()
    const writer = await createBrowserMaltWriter({
      ...options, rustKzgWasmURL: `/${test}/malt-writer-kzg-rust.wasm`, kzgPrecompute: mode,
      onStatus(s) {
        if (s.kzgPrecompute && s.kzgPrecompute !== 'loading') settled.resolve(s)
      }
    })
    if (test === 'disabled') await writer.whenReady('ipa')
    await writer.whenReady('kzg')
    if (mode === 'eager') check(writer.status('kzg').kzgPrecompute === outcome, 'eager returned early')
    const first = await create(writer)
    check(first.root === expected.root, 'Go root mismatch')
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
  check(!counts.disabled && counts.slow === 1, 'disabled or cached table fetched again')
  for (const key of ['corrupt', 'short', 'long', 'missing']) check(counts[key] === 1, key + ' fetch count')
}

try {
  await run()
  await fetch('/result?message=ok')
} catch (e) {
  await fetch('/result?message=' + encodeURIComponent(e.stack || String(e)))
}
