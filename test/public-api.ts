import {
  bucket, kms, provider, writer, verifier,
  createBrowserMaltWriter,
  createBrowserVerifierLease,
  loadBrowserVerifier,
  maltCoreRelease,
  releaseBrowserVerifier,
  verifyAuthenticationLocally,
  type MaltBackend
} from '@dewebprotocol/malt'
import { maltWasmAssetsDirectory, versionedWasmAssetsPlugin } from '@dewebprotocol/malt/vite'

const backend: MaltBackend = 'kzg'
void backend
void maltCoreRelease.commit
void maltWasmAssetsDirectory()
void versionedWasmAssetsPlugin()
const lease = createBrowserVerifierLease()
void loadBrowserVerifier({ lease }).then(() => releaseBrowserVerifier(lease))
void verifyAuthenticationLocally({ request: { profile: 'malt.authentication/5', root: 'root', operation: 'resolve', steps: [] }, result: {} })
void createBrowserMaltWriter({ ipaPreference: 'auto' })
void createBrowserMaltWriter({
  wasmURL: './malt-writer.wasm',
  kzgPrecomputeURL: '../tables/kzg.bin',
  kzgPrecompute: 'background',
  onStatus(status) {
    if (status.kzgPrecompute === 'fallback') void status.precomputeError
  }
})

void createBrowserMaltWriter({}).then(async writer => {
  const encoded = new TextEncoder().encode('{}')
  const handle = new TextEncoder().encode('1')
  const created: string = await writer.createAuthentication('kzg', encoded)
  const imported: string = await writer.importAuthentication('kzg', encoded)
  const changed: string = await writer.applyAuthentication('kzg', handle, encoded)
  const exported: string = await writer.exportAuthentication('kzg', handle)
  void [created, imported, changed, exported]
  await writer.discardAuthentication('kzg', handle)
  await writer.validateAuthenticationBatch('kzg', encoded)
  await writer.validateAuthenticationReceipt('kzg', encoded, encoded)
  await writer.closeAuthentication('kzg')
})

// @ts-expect-error retired query profiles are not accepted by the public verifier
const retiredQuery: import("../types/verifier").AuthenticationRequest = { profile: "malt.authentication/4", root: "root", operation: "resolve", steps: [] }
void retiredQuery

import { bucket as directBucket } from '@dewebprotocol/malt/bucket'
import { provider as directProvider } from '@dewebprotocol/malt/provider'
import { kms as directKms } from '@dewebprotocol/malt/kms'
import { writer as directWriter } from '@dewebprotocol/malt/writer'
import { verifier as directVerifier } from '@dewebprotocol/malt/verifier'

import { watchHead, readHeadEvents } from '@dewebprotocol/malt/sync'

async function example() {
  const remote = provider.gateway('https://gateway.example.com')
  const storage = await bucket.open('docs', { provider: remote, kms: kms.extension() })
  await storage.head()
  await storage.close()
  const verified = await bucket.open('docs', {
    provider: remote, kms: kms.builtin(), access: 'write',
    sync: { mode: 'auto', verify: async ({head, commit}) => head.revision === 0 && commit === null }
  })
  const off = verified.on('headChanged', ({current}) => void current.commit_id)
  await verified.sync()
  const base = await verified.beginEdit()
  await verified.endEdit()
  void [base.root, verified.localHead, verified.remoteHead, verified.workingBase]
  off()
  await verified.close()
  const stop = watchHead({
    read: signal => remote.head('docs', signal),
    stream: async (signal, emit) => remote.streamHead?.('docs', signal, emit),
    onHead: head => void head.revision
  })
  stop()
  void readHeadEvents
  // @ts-expect-error automatic selection requires a trust policy
  void bucket.open('docs', { provider: remote, kms: kms.builtin(), sync: { mode: 'auto' } })
  const local = directProvider.memory()
  const created = await directBucket.create({provider: local, name: 'Demo'})
  const session = await directBucket.open(created.id, {provider: local, kms: directKms.builtin(), access:'write'})
  const request = {push_id: 'first', candidate_root: 'bafkqaaa', base_revision: 0}
  const signed = await session.signCommit({...request, merge_policy: 'preserve'})
  const policy: 'preserve' | undefined = signed.merge_policy
  void policy
  // @ts-expect-error only conflict preservation can be explicitly requested
  void session.signCommit({...request, merge_policy: 'other'})
  await session.createBranch({name:'work'})
  await session.close()
  const handle: typeof writer = directWriter
  const checker: typeof verifier = directVerifier
  void handle.create()
  void checker.lease()
}
void example

import { createInlineRaw } from '@dewebprotocol/malt'
import { CID } from 'multiformats/cid'
import { identity } from 'multiformats/hashes/identity'
const { encode: encodeInlineRaw, decode: decodeInlineRaw, verify: verifyInlineRaw } =
  createInlineRaw({ CID, identity })
const inlineTarget: string = encodeInlineRaw(Uint8Array.of(0))
const inlineValue: Uint8Array = decodeInlineRaw(inlineTarget)
void inlineValue
const checkedValue: Promise<Uint8Array> = verifyInlineRaw({
  request: { profile: 'malt.authentication/5', operation: 'resolve', root: 'selected', steps: ['YQ=='] },
  result: { resolved: inlineTarget }
})
void checkedValue
// @ts-expect-error only byte arrays can become inline targets
encodeInlineRaw('hello')
