// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { bucket, kms, provider, verifier, writer } from '@dewebprotocol/malt'
import { bucket as directBucket } from '@dewebprotocol/malt/bucket'
import { kms as directKMS } from '@dewebprotocol/malt/kms'
import { provider as directProvider } from '@dewebprotocol/malt/provider'
import { verifier as directVerifier } from '@dewebprotocol/malt/verifier'
import { writer as directWriter } from '@dewebprotocol/malt/writer'

const meta = {id:'docs',tenant_id:'team',name:'Docs',state:'active',role:'writer',layout:'flat-v1'}
const push = {push_id:'first',base_revision:0,candidate_root:'bafkqaaa'}

function memory(overrides = {}) {
  return provider.memory({tenantId:'team', principalId:'alice', buckets:[{...meta,...overrides}]})
}

describe('the five module entry points', () => {
  it('exposes the same modules through the package and individual imports', () => {
    for (const [module, direct] of [[bucket,directBucket],[kms,directKMS],[provider,directProvider],
                                    [verifier,directVerifier],[writer,directWriter]]) {
      expect(module).toBe(direct)
      expect(Object.isFrozen(module)).toBe(true)
    }
    expect(writer.create).toBeTypeOf('function')
    expect(verifier.verify).toBeTypeOf('function')
  })

  it('creates and opens an ordinary Bucket without the extension or WASM', async () => {
    const remote = provider.memory()
    const metadata = await bucket.create({provider:remote,name:'Test'})
    expect(await bucket.list({provider:remote})).toEqual([metadata])
    const storage = await bucket.open(metadata.id, {provider:remote,kms:kms.builtin()})
    expect(storage.metadata.layout).toBe('flat-v1')
    expect((await storage.head()).revision).toBe(0)
    await expect(storage.signCommit(push)).rejects.toThrow('read-only')
    await expect(storage.createBranch({name:'work'})).rejects.toThrow('read-only')
    await storage.close()
    await expect(storage.branches()).rejects.toThrow('closed')
  })

  it('binds signing to one trusted app, login and Bucket', async () => {
    const remote = memory()
    const signer = kms.builtin({indexedDB:null})
    const authorize = vi.fn(async input => input.bucketId === 'docs' && input.appId === 'editor'
      ? {revision:'grant'} : null)
    const options = {provider:remote, kms:signer, authorize, access:'write'}
    await expect(bucket.open('docs',{...options,appId:'other'})).rejects.toThrow()
    const storage = await bucket.open('docs',{...options,appId:'editor'})
    const signed = await storage.signCommit(push)
    expect(signed).toMatchObject({author:'alice',bucket_id:'docs',signer:'client',root:push.candidate_root})
    expect(authorize).toHaveBeenCalledWith(storage.scope, 'write', {prompt:true})
    authorize.mockResolvedValue(null)
    await expect(storage.signCommit(push)).rejects.toThrow('permission changed')
    await storage.close()
  })

  it('does not use a KMS or load a writer when access requires the file manager or a higher role', async () => {
    const transport = {request:vi.fn(),disconnect:vi.fn()}
    for (const overrides of [{encryption:'e2ee'},{role:'reader'},{state:'read_only'},{state:'archived'}]) {
      await expect(bucket.open('docs',{provider:memory(overrides),kms:transport,access:'write'})).rejects.toThrow()
    }
    expect(transport.request).not.toHaveBeenCalled()
  })

  it('rejects login changes before use and while a custom signer is running', async () => {
    let user = 'alice'
    const remote = {...memory(),identity:async () => ({tenantId:'team',principalId:user})}
    const vault = kms.vault({indexedDB:null})
    const signer = kms.custom({publicKey:vault.publicKey, async signCommit(...args) {
      user = 'bob'
      return vault.signCommit(...args)
    }})
    const session = await bucket.open('docs',{provider:remote,kms:signer,access:'write'})
    await expect(session.signCommit(push)).rejects.toThrow('account changed')
    await expect(session.head()).rejects.toThrow()
    await session.close()
  })

  it('snapshots mutable inputs before waiting for permissions', async () => {
    const adapter = {
      publicKey: vi.fn(),
      encrypt: vi.fn(async () => ({alg:'A256GCM',iv:'iv',ciphertext:'original'})),
      decrypt: vi.fn(async () => Uint8Array.of(42))
    }
    const storage = await bucket.open('docs',{provider:memory(),kms:kms.custom(adapter),access:'write'})
    const branch = {name:'first'}
    const creation = storage.createBranch(branch)
    branch.name = 'second'
    expect((await creation).name).toBe('heads/first')
    const bytes = Buffer.from([42])
    const encryption = storage.encrypt(bytes)
    bytes[0] = 33
    const envelope = await encryption
    expect(adapter.encrypt.mock.calls[0][1]).toEqual(Uint8Array.of(42))
    const decryption = storage.decrypt(envelope)
    envelope.ciphertext = 'changed'
    await decryption
    expect(adapter.decrypt.mock.calls[0][1].ciphertext).toBe('original')
    await expect(storage.encrypt(new Uint8Array(1024 * 1024 + 1))).rejects.toThrow('1 MiB')
    await storage.close()
  })

  it('keeps a transport alive when another Bucket session closes', async () => {
    const remote = memory()
    const other = await bucket.create({provider:remote,name:'other'})
    const host = kms.host({gateway:remote.gateway,appId:'unixfs',vault:kms.vault(),authorize:()=>({revision:'active'})})
    const first = await bucket.open('docs',{provider:remote,kms:host})
    const second = await bucket.open(other.id,{provider:remote,kms:host})
    await first.close()
    expect((await second.head()).bucket_id).toBe(other.id)
    host.disconnect()
    await expect(second.head()).rejects.toThrow('closed')
  })
})
