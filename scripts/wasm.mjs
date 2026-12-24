import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { checkSource, features, lock, root, sha, target } from './core.mjs'
import { maltCoreRelease, maltTSVersion } from '../src/release.mjs'
import { wasmAssetSetFiles } from '../vite/index.mjs'
import { openHost } from '../assets/writer/malt-host.mjs'

const wrappers = ['malt-host.mjs', 'malt-writer-worker.mjs', 'malt-writer-workers.mjs']
const inputs = ['package.json', 'malt-core.lock.json', 'scripts/build-wasm.sh', 'scripts/core.mjs',
  'scripts/wasm.mjs', 'src/malt-verifier.worker.mjs', 'src/release.mjs', 'vite/index.mjs',
  ...wrappers.map(name => 'assets/writer/' + name)]
const digest = sha(inputs.map(file => sha(readFileSync(join(root, file))) + '  ' + file + '\n').join(''))
const json = value => JSON.stringify(value, null, 2) + '\n'
const tableName = hash => 'kzg-precomputed.' + hash + '.bin'
const wasmName = kind => 'malt-' + kind + '.wasm'

function provenance(kind) {
  return { schema: 'malt.ts-' + kind + '.provenance/v1', package_version: maltTSVersion,
    build_inputs_sha256: digest, core: lock, target, features, abi: 1 }
}
function checkPackage() {
  assert.equal(maltTSVersion, JSON.parse(readFileSync(join(root, 'package.json'))).version)
  assert.deepEqual(maltCoreRelease, { version: lock.version, commit: lock.source_commit,
    cargoLockSha256: lock.cargo_lock_sha256, wasmSha256: lock.wasm_sha256, tableSha256: lock.table_sha256 })
}

function checkModule(wasm, table) {
  const module = new WebAssembly.Module(wasm)
  assert.deepEqual(WebAssembly.Module.imports(module), [])
  const api = new WebAssembly.Instance(module).exports
  for (const fn of ['malt_new','malt_new_ipa','malt_new_kzg']) assert.equal(typeof api[fn], 'function')
  const meta = JSON.parse(openHost(api, 'kzg')(16, []))
  assert.equal(meta.format, 'malt.kzg4096.shifted-12')
  assert.equal(meta.installed, false)
  assert.equal(meta.length, 4096 * 21 * 96)
  if (table) {
    assert.equal(table.length, meta.length)
    assert.equal(sha(table), meta.sha256)
  }
  return meta.sha256
}

function manifest(files) {
  return [...files.keys()].sort().map(name => sha(files.get(name)) + '  ' + name + '\n').join('')
}

export function checkAssets(kind, dir) {
  checkPackage()
  const names = wasmAssetSetFiles[kind]
  assert.deepEqual(readdirSync(dir).sort(), names, 'unexpected files in ' + dir)
  const files = new Map()
  for (const name of names) {
    const file = join(dir, name)
    assert(lstatSync(file).isFile(), 'not a regular file: ' + name)
    files.set(name, readFileSync(file))
  }
  const sums = files.get('SHA256SUMS').toString()
  files.delete('SHA256SUMS')
  assert.equal(manifest(files), sums, 'asset checksums differ')
  assert.equal(files.get('PROVENANCE.json').toString(), json(provenance(kind)), 'incorrect provenance')
  const wasm = files.get(wasmName(kind))
  assert.equal(sha(wasm), lock.wasm_sha256, 'WASM differs from Core lock')
  const table = files.get(tableName(lock.table_sha256))
  if (kind === 'writer') {
    assert(table)
    for (const name of wrappers) {
      assert(files.get(name).equals(readFileSync(join(root,'assets/writer',name))), 'unexpected wrapper ' + name)
    }
  }
  assert.equal(checkModule(wasm, table), lock.table_sha256)
}

function build(source, out, development) {
  if (!development) {
    checkSource(source)
    checkPackage()
  }
  const env = { ...process.env, RUSTFLAGS: '--remap-path-prefix=' + source + '=/core --remap-path-prefix=' +
    (process.env.CARGO_HOME || join(homedir(), '.cargo')) + '=/cargo -C strip=debuginfo' }
  delete env.CARGO_ENCODED_RUSTFLAGS
  const messages = execFileSync('cargo', ['+' + lock.rust_version, 'build', '--locked', '--release', '--target', target,
    '-p', 'malt-host', '--features', features.join(','), '--message-format=json'],
  { cwd: source, env, encoding: 'utf8', maxBuffer: 32 << 20 }).trim().split('\n').map(line => JSON.parse(line))
  const artifact = messages.find(m => m.reason === 'compiler-artifact' && m.target.name === 'malt_host')
  const generator = messages.find(m => m.reason === 'build-script-executed' && m.env.some(([key]) => key === 'MALT_KZG_SHA256'))
  const wasm = readFileSync(artifact.filenames.find(name => name.endsWith('.wasm')))
  const table = readFileSync(join(generator.out_dir, 'kzg-wasm.bin'))
  const hash = checkModule(wasm, table)
  if (!development) {
    assert.equal(sha(wasm), lock.wasm_sha256, 'non-reproducible WASM build')
    assert.equal(hash, lock.table_sha256)
  }
  for (const kind of ['writer', 'verifier']) {
    const dir = join(out, kind)
    const files = new Map([[wasmName(kind), wasm]])
    if (kind === 'writer') {
      files.set(tableName(hash), table)
      for (const name of wrappers) files.set(name, readFileSync(join(root, 'assets/writer', name)))
    }
    files.set('PROVENANCE.json', json(development ? { development: true, kind, target } : provenance(kind)))
    files.set('SHA256SUMS', manifest(files))
    mkdirSync(dir, { recursive: true })
    assert(lstatSync(dir).isDirectory())
    for (const name of readdirSync(dir)) {
      assert(files.has(name) && lstatSync(join(dir, name)).isFile(), 'unexpected destination entry ' + name)
    }
    for (const [name, data] of files) writeFileSync(join(dir, name), data)
    if (!development) checkAssets(kind, dir)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , action, a, b] = process.argv
  if (action === 'digest') console.log(digest)
  else if (action === 'check') checkAssets(a, b)
  else if (action === 'build' || action === 'development') {
    if (action === 'development') assert(!existsSync(b) || readdirSync(b).length === 0)
    build(resolve(a), resolve(b), action === 'development')
  } else throw new Error('unknown WASM command')
}
