// Exercise the actual browser Workers and their deployable asset paths.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const directory = process.argv[2]
if (!directory) throw new Error('expected the writer asset directory')
const wasm = 'malt-writer.wasm'
const name = (await readdir(directory)).find(n => /^kzg-precomputed\.[0-9a-f]{64}\.bin$/.test(n))
const binary = await readFile(join(directory, wasm))
const table = await readFile(join(directory, name))
const root = fileURLToPath(new URL('../', import.meta.url))
const scripts = ['/scripts/rust-kzg-browser.mjs', '/src/writer.mjs', '/src/verifier.mjs',
  '/src/verification-pool.mjs', '/src/coordinate.mjs', '/src/malt-verifier.worker.mjs', '/assets/verifier/malt-verifier.wasm', '/assets/writer/malt-writer-worker.mjs',
  '/assets/writer/malt-writer-workers.mjs', '/assets/writer/malt-host.mjs']
const files = new Map(await Promise.all(scripts.map(async path => [path, await readFile(join(root, path))])))
const vectors = JSON.parse(await readFile(join(root, 'test/fixtures/browser-vectors.json')))
const requests = {}
const barrier = Promise.withResolvers()
const result = Promise.withResolvers()
const server = createServer(async (req, res) => {
  // The public Writer directory remains the URL base after a redirect.
  if (req.url === '/app/writer/malt-writer-worker.mjs') {
    return res.writeHead(302, { Location: '/static/v1/malt-writer-worker.mjs' }).end()
  }
  const url = req.url
    .replace(/^\/static\/v1\/malt-writer-worker\.mjs$/, '/assets/writer/malt-writer-worker.mjs')
    .replace(/^\/app\/verifier\//, '/assets/verifier/')
    .replace(/^\/app\/writer\//, '/assets/writer/')
    .replace(/^\/app\//, '/')
  if (url === '/') {
    res.setHeader('Content-Type', 'text/html')
    return res.end('<base href="./app/"><script type="module" src="/scripts/rust-kzg-browser.mjs"></script>')
  }
  if (url === '/release') {
    barrier.resolve()
    return res.end()
  }
  if (url === '/vectors') return res.end(JSON.stringify(vectors))
  if (url === '/counts') return res.end(JSON.stringify(requests))
  if (url.startsWith('/result?')) {
    const outcome = new URLSearchParams(url.slice(8)).get('message')
    if (outcome === 'ok') result.resolve()
    else result.reject(new Error(outcome))
    return res.end()
  }
  if (files.has(url)) {
    res.setHeader('Content-Type', url.endsWith('.wasm') ? 'application/wasm' : 'text/javascript')
    return res.end(files.get(url))
  }
  const [, test, file] = url.split('/')
  if (file === wasm || url === '/assets/writer/' + wasm) {
    res.setHeader('Content-Type', 'application/wasm')
    return res.end(binary)
  }
  if (url === '/assets/writer/' + name || url === '/tables/custom.bin') {
    const key = url.endsWith('/custom.bin') ? 'custom' : 'sibling'
    requests[key] = (requests[key] || 0) + 1
    return res.end(table)
  }
  if (file === name) {
    requests[test] = (requests[test] || 0) + 1
    if (test === 'slow') await barrier.promise
    if (test === 'corrupt') {
      const bad = Buffer.from(table)
      bad[0] ^= 1
      return res.end(bad)
    }
    if (test === 'short') return res.end(table.subarray(1))
    if (test === 'long') return res.end(Buffer.concat([table, Buffer.of(0)]))
    if (test !== 'missing') {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
      return res.end(table)
    }
  }
  res.writeHead(404).end()
})
const profile = await mkdtemp(join(process.env.CHROME_PROFILE_ROOT || tmpdir(), 'malt-kzg-'))
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const browser = spawn(process.env.CHROME || 'chromium', [
  '--headless', '--disable-gpu', '--no-first-run', '--disable-background-networking',
  '--disable-dev-shm-usage', '--disable-extensions', '--user-data-dir=' + profile,
  'http://127.0.0.1:' + server.address().port
])
browser.stderr.resume()
const exit = once(browser, 'close')
const timeout = setTimeout(() => result.reject(new Error('browser test timed out')), 90_000)
try {
  await Promise.race([result.promise, exit.then(() => { throw new Error('browser exited early') })])
  console.log('Chromium Rust KZG passed. Table requests:', requests)
} finally {
  clearTimeout(timeout)
  barrier.resolve()
  server.close()
  server.closeAllConnections()
  browser.kill()
  await exit.catch(() => {})
  await rm(profile, { recursive: true, force: true, maxRetries: 3 })
}
