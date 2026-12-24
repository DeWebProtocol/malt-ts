// Development builds only. Leave Go release assets and Core provenance intact.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const [source, destination] = process.argv.slice(2)
if (!source || !destination) throw new Error('usage: node scripts/build-rust-kzg.mjs <rust-checkout> <new-directory>')
const output = join(await realpath(dirname(resolve(destination))), basename(resolve(destination)))
const assets = await realpath(fileURLToPath(new URL('../assets', import.meta.url)))
if (output === assets || output.startsWith(assets + sep)) throw new Error('use a directory outside release assets')

const cwd = await realpath(source)
const messages = execFileSync('cargo', [
  'build', '--locked', '--release', '--target', 'wasm32-unknown-unknown', '-p', 'malt-host',
  '--features', 'wasm-kzg-precompute', '--message-format=json'
], { cwd, encoding: 'utf8', maxBuffer: 16 << 20 }).trim().split('\n').map(line => JSON.parse(line))
const artifact = messages.find(m => m.reason === 'compiler-artifact' && m.target.name === 'malt_host')
const generator = messages.find(m => m.reason === 'build-script-executed' &&
  m.env.some(([key]) => key === 'MALT_KZG_SHA256'))
if (!artifact || !generator) throw new Error('expected a Rust writer and its WASM table build output')
const wasm = await readFile(artifact.filenames.find(name => name.endsWith('.wasm')))
const table = await readFile(join(generator.out_dir, 'kzg-wasm.bin'))
const hash = data => createHash('sha256').update(data).digest('hex')
const { instance: { exports: api } } = await WebAssembly.instantiate(wasm)
if (api.malt_abi() !== 1) throw new Error('unexpected Rust ABI')
const ctx = api.malt_new_kzg()
try {
  if (api.malt_call(ctx, 16) !== 0) throw new Error('missing table descriptor')
  const meta = JSON.parse(new TextDecoder().decode(new Uint8Array(api.memory.buffer, api.malt_output(ctx), api.malt_size(ctx))))
  if (meta.format !== 'malt.kzg4096.shifted-12' || meta.installed !== false ||
      meta.length !== table.length || meta.sha256 !== hash(table)) throw new Error('mismatched KZG assets')
} finally {
  api.malt_free(ctx)
}
const files = [['malt-writer-kzg-rust.wasm', wasm], [`kzg-precomputed.${hash(table)}.bin`, table]]
await mkdir(output)
for (const [name, bytes] of files) await writeFile(join(output, name), bytes, { flag: 'wx' })
await writeFile(join(output, 'SHA256SUMS'), files.map(([name, bytes]) => `${hash(bytes)}  ${name}\n`).join(''), { flag: 'wx' })
console.log('Rust KZG development assets:', output)
