// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { provider } from '@dewebprotocol/malt/provider'

const item = { id:'docs', tenant_id:'team', name:'Docs', role:'owner', state:'active', layout:'flat-v1' }
const commit = { bucket_id:'docs', id:'c1', root:'root' }
const main = { bucket_id:'docs', name:'main', kind:'main', state:'open', revision:1, commit_id:'c1', root:'root' }
const named = { ...main, name:'heads/work', kind:'explicit' }

function fixture(responses) {
  return vi.fn(async (url, options) => {
    const response = responses[options.method + ' ' + url]
    if (!response) throw new Error('Unexpected endpoint')
    return Response.json(response, { status: options.method === 'POST' ? 201 : 200 })
  })
}

describe('Gateway Bucket provider', () => {
  it('uses the hosted API, requests explicit commits and maps branch creation to the wire format', async () => {
    const fetch = fixture({
      'GET https://example.org/api/v1/me': {tenant_id:'team', principal_id:'alice'},
      'GET https://example.org/api/v1/buckets': {buckets:[item]},
      'GET https://example.org/api/v1/buckets/docs': item,
      'POST https://example.org/api/v1/buckets': item,
      'GET https://example.org/api/v1/buckets/docs/head': main,
      'GET https://example.org/api/v1/buckets/docs/branches': {branches:[main]},
      'GET https://example.org/api/v1/buckets/docs/commits/c1': commit,
      'POST https://example.org/api/v1/buckets/docs/branches': named
    })
    const remote = provider.gateway('https://example.org/', {fetch})
    expect(remote.gateway).toBe('https://example.org/api')
    expect(await remote.identity()).toEqual({tenantId:'team', principalId:'alice'})
    expect(await remote.listBuckets()).toEqual([item])
    expect(await remote.getBucket('docs')).toEqual(item)
    expect(await remote.createBucket({name:' Docs ', quota_bytes:123})).toEqual(item)
    expect(JSON.parse(fetch.mock.lastCall[1].body)).toEqual({name:'Docs', quota_bytes:123, layout:'flat-v1'})
    expect(await remote.head('docs')).toEqual(main)
    expect(await remote.branches('docs')).toEqual([main])
    expect(await remote.commit('docs','c1')).toEqual(commit)
    expect(await remote.createBranch('docs',{name:'work',commit_id:'c1'})).toEqual(named)
    expect(JSON.parse(fetch.mock.lastCall[1].body)).toEqual({name:'work',from_commit:'c1'})
    for (const [,options] of fetch.mock.calls) {
      expect(options.credentials).toBe('same-origin')
      expect(options.redirect).toBe('error')
      expect(options.headers.Authorization).toBeUndefined()
    }
  })

  it('distinguishes custom prefixes, loopback and explicit bare origins and never sends ambient cookies with a key', async () => {
    const fetch = fixture({'GET http://127.0.0.1:1234/v1/me':{tenant_id:'t', principal_id:'u'}})
    const dev = provider.gateway('http://127.0.0.1:1234',{fetch,apiKey:'example-token'})
    await dev.identity()
    const [,options] = fetch.mock.lastCall
    expect(options.headers.Authorization).toBe('Bearer example-token')
    expect(options.credentials).toBe('omit')
    expect(options.redirect).toBe('error')
    expect(provider.gateway('https://example.org',{fetch,apiPath:''}).gateway).toBe('https://example.org')
    expect(provider.gateway('https://example.org/prefix/',{fetch}).gateway).toBe('https://example.org/prefix')
    expect(provider.gateway('http://localhost:1234',{fetch,apiPath:'/api'}).gateway).toBe('http://localhost:1234/api')
    expect(() => provider.gateway('https://example.org/api/v1')).toThrow()
    expect(() => provider.gateway('https://example.org/prefix',{apiPath:''})).toThrow()
    expect(() => provider.gateway('https://example.org',{apiKey:''})).toThrow()
    expect(() => provider.gateway('http://example.org',{apiKey:'key'})).toThrow()
  })

  it('rejects invalid coordinates and never silently creates a plaintext Bucket for an encryption request', async () => {
    const fetch = vi.fn()
    const remote = provider.gateway('https://example.org',{fetch})
    for (const id of ['.', '..', 'other/docs','%2e%2e','x?redirect','x\\y']) {
      await expect(remote.head(id)).rejects.toThrow()
      await expect(remote.commit('docs',id)).rejects.toThrow()
    }
    await expect(remote.createBucket({name:'Private',encryption:'e2ee'})).rejects.toThrow()
    await expect(remote.createBranch('docs',{name:'main'})).rejects.toThrow()
    await expect(remote.createBranch('docs',{name:'work',from_commit:'other'})).rejects.toThrow()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('rejects duplicate identities, wrong scopes, branch substitutions and opaque request failures', async () => {
    const remote = provider.gateway('https://example.org',{fetch:fixture({
      'GET https://example.org/api/v1/buckets':{buckets:[item,item]},
      'GET https://example.org/api/v1/buckets/elsewhere':item,
      'GET https://example.org/api/v1/buckets/docs/head':named,
      'GET https://example.org/api/v1/buckets/docs/branches':{branches:[main,main]},
      'GET https://example.org/api/v1/buckets/docs/commits/other':commit,
      'POST https://example.org/api/v1/buckets/docs/branches':{...named,commit_id:'other'}
    })})
    await expect(remote.listBuckets()).rejects.toThrow()
    await expect(remote.getBucket('elsewhere')).rejects.toThrow()
    await expect(remote.head('docs')).rejects.toThrow()
    await expect(remote.branches('docs')).rejects.toThrow()
    await expect(remote.commit('docs','other')).rejects.toThrow()
    await expect(remote.createBranch('docs',{name:'work',commit_id:'c1'})).rejects.toThrow()
    const denied = provider.gateway('https://example.org',{fetch:async () => new Response('hidden reason',{status:403})})
    await expect(denied.identity()).rejects.toMatchObject({status:403,message:'Unexpected provider response, HTTP 403'})
  })
})

describe('isolated memory provider', () => {
  it('creates, opens and branches from an empty main ref without mutating caller data', async () => {
    const remote = provider.memory()
    const other = provider.memory()
    expect(other.gateway).not.toBe(remote.gateway)
    const created = await remote.createBucket({name:'Test'})
    expect(created.layout).toBe('flat-v1')
    const empty = await remote.head(created.id)
    expect(empty.revision).toBe(0)
    const branch = await remote.createBranch(created.id,{name:'empty'})
    expect(branch.revision).toBe(0)
    expect(await remote.branches(created.id)).toEqual([empty,branch])
    created.name = 'Other'
    expect((await remote.getBucket(created.id)).name).toBe('Test')
    await expect(other.getBucket(created.id)).rejects.toMatchObject({status:404})
  })

  it('branches only from an observed commit of the same Bucket', async () => {
    const initial = {...commit}
    const remote = provider.memory({tenantId:'team',buckets:[item],commits:[initial],refs:[main]})
    initial.root = 'changed'
    expect(await remote.commit('docs','c1')).toEqual(commit)
    expect(await remote.createBranch('docs',{name:'work',commit_id:'c1'})).toEqual(named)
    expect(await remote.head('docs')).toEqual(main)
    await expect(remote.createBranch('docs',{name:'work'})).rejects.toMatchObject({status:409})
    await expect(remote.createBranch('docs',{name:'other',commit_id:'unknown'})).rejects.toMatchObject({status:404})
    const readOnly = provider.memory({tenantId:'team',buckets:[{...item,role:'reader'}]})
    await expect(readOnly.createBranch('docs',{name:'work'})).rejects.toMatchObject({status:403})
  })
})

it('uses an explicit local bridge for the daemon control plane without inventing Bucket endpoints', async () => {
  const root = {alias:'work'}
  const mount = {spec:{id:'test',mountpoint:'/mnt/work'},desired:true,active:true,adapter:'local'}
  const fetch = fixture({
    'GET http://malt.local/health':{status:'ok',role:'trusted-client'},
    'GET http://malt.local/v1/roots':{roots:[root]},
    'GET http://malt.local/v1/roots/work':root,
    'GET http://malt.local/v1/mounts':{mounts:[mount]}
  })
  const daemon = provider.daemon('http://malt.local',{fetch})
  expect((await daemon.health()).role).toBe('trusted-client')
  expect(await daemon.roots()).toEqual([root])
  expect(await daemon.root('work')).toEqual(root)
  expect(await daemon.mounts()).toEqual([mount])
  expect(daemon.getBucket).toBeUndefined()
  expect(fetch.mock.calls.every(([,options])=>options.credentials==='omit')).toBe(true)
  expect(() => provider.daemon('http://malt.local')).toThrow()
  expect(() => provider.daemon('https://example.org',{fetch})).toThrow()
})
