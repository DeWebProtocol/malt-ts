import { canonicalGateway, identifier } from './scope.mjs'

// These adapters return observations. An HTTP response (even a commit carrying
// a signature) never establishes a trusted Root or proves a state transition.
const loopback = new Set(['localhost', '127.0.0.1', '[::1]'])
const layouts = ['flat-v1', 'rooted-v1']
const segment = value => encodeURIComponent(identifier(value))
const fail = (message, status) => { throw Object.assign(new Error(message), { status }) }

function transport(base, fetcher, apiKey, cookies) {
  if (typeof fetcher !== 'function') throw new TypeError('A fetch transport is required')
  if (apiKey !== undefined && (typeof apiKey !== 'string' || !/^[!-~]+$/.test(apiKey))) {
    throw new TypeError('Invalid API key')
  }
  return async (path, body) => {
    const headers = { Accept: 'application/json' }
    if (apiKey) headers.Authorization = 'Bearer ' + apiKey
    if (body) headers['Content-Type'] = 'application/json'
    const response = await fetcher(base + path, {
      method: body ? 'POST' : 'GET', headers, body: JSON.stringify(body),
      credentials: !apiKey && cookies ? 'same-origin' : 'omit',
      cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer'
    })
    if (response.redirected || response.status !== (body ? 201 : 200)) {
      await response.body?.cancel()
      fail('Unexpected provider response, HTTP ' + response.status, response.status)
    }
    return response.json()
  }
}

function list(items, key) {
  if (!Array.isArray(items) || new Set(items.map(key)).size !== items.length) {
    throw new Error('Invalid provider list or duplicate identifier')
  }
  return items
}

function metadata(b, id) {
  if (identifier(b.id) !== id || !identifier(b.tenant_id) || typeof b.name !== 'string' || !b.name.trim() ||
      !layouts.includes(b.layout) || !['owner', 'admin', 'writer', 'reader'].includes(b.role) ||
      !['active', 'read_only', 'archived'].includes(b.state) || ![undefined, '', 'e2ee'].includes(b.encryption)) {
    throw new Error('Invalid or mismatched Bucket metadata')
  }
  return b
}

function createOptions(input) {
  const { name, layout = 'flat-v1', quota_bytes: quota } = input
  if (typeof name !== 'string' || !name.trim() || !layouts.includes(layout) ||
      (quota !== undefined && (!Number.isSafeInteger(quota) || quota <= 0)) ||
      Object.keys(input).some(k => !['name', 'layout', 'quota_bytes'].includes(k))) {
    throw new TypeError('Expected an ordinary Bucket name, layout and optional quota')
  }
  return { name: name.trim(), layout, ...(quota === undefined ? {} : { quota_bytes: quota }) }
}

function branchOptions(input) {
  const { name, commit_id } = input
  if (Object.keys(input).some(key => !['name', 'commit_id'].includes(key)) ||
      typeof name !== 'string' || name.length > 128 || name === 'main' || name.includes('..') ||
      /^(heads|conflicts)\//.test(name) || !/^[\w.-]+(?:\/[\w.-]+)*$/.test(name)) {
    throw new TypeError('Expected a new branch name')
  }
  return commit_id === undefined ? { name } : { name, from_commit: identifier(commit_id) }
}

function ref(r, id, expected) {
  const validName = r.kind === 'main' ? r.name === 'main'
    : r.kind === 'explicit' ? /^heads\/.+/.test(r.name) : r.kind === 'conflict' && /^conflicts\/.+/.test(r.name)
  if (r.bucket_id !== id || !validName || typeof r.name !== 'string' || (expected && r.name !== expected) ||
      r.state !== 'open' || !Number.isSafeInteger(r.revision) || r.revision < 0 ||
      (r.revision === 0 ? r.commit_id || r.root : !identifier(r.commit_id) || !identifier(r.root))) {
    throw new Error('Invalid or mismatched Bucket ref')
  }
  return r
}

function commit(c, id, commitId) {
  if (c.bucket_id !== id || identifier(c.id) !== commitId || !identifier(c.root)) {
    throw new Error('Unexpected Bucket commit')
  }
  return c
}

function gateway(url, { fetch = globalThis.fetch?.bind(globalThis), apiKey, apiPath } = {}) {
  const base = canonicalGateway(url)
  const { hostname, origin } = new URL(base)
  if (base.endsWith('/v1') || (apiPath !== undefined && (base !== origin || !['', '/api'].includes(apiPath)))) {
    throw new TypeError('Supply a base URL without /v1. Only bare origins accept apiPath.')
  }
  const gateway = base === origin ? base + (apiPath ?? (loopback.has(hostname) ? '' : '/api')) : base
  const request = transport(gateway, fetch, apiKey, true)
  const path = id => '/v1/buckets/' + segment(id)
  return Object.freeze({
    gateway,
    async identity() {
      const account = await request('/v1/me')
      return { tenantId: identifier(account.tenant_id), principalId: identifier(account.principal_id) }
    },
    async getBucket(id) { return metadata(await request(path(id)), id) },
    async listBuckets() {
      const { buckets } = await request('/v1/buckets')
      return list(buckets, b => metadata(b, b.id).id)
    },
    async createBucket(input) {
      const options = createOptions(input)
      const b = await request('/v1/buckets', options)
      if (b.encryption || b.name !== options.name || b.layout !== options.layout) throw new Error('Unexpected created Bucket')
      return metadata(b, b.id)
    },
    async head(id) { return ref(await request(path(id) + '/head'), id, 'main') },
    async branches(id) {
      const { branches } = await request(path(id) + '/branches')
      return list(branches, r => ref(r, id).name)
    },
    async commit(id, commitId) {
      return commit(await request(path(id) + '/commits/' + segment(commitId)), id, commitId)
    },
    async createBranch(id, input) {
      const options = branchOptions(input)
      const r = await request(path(id) + '/branches', options)
      if (options.from_commit && r.commit_id !== options.from_commit) throw new Error('Unexpected branch commit')
      return ref(r, id, 'heads/' + options.name)
    }
  })
}

// Isolated test state. A new instance must never inherit a persisted device
// key or a remembered grant from a different in-memory data set.
function memory({ tenantId = 'memory', principalId = 'local', buckets = [], commits = [], refs = [] } = {}) {
  identifier(tenantId)
  identifier(principalId)
  const records = new Map()
  function find(id) {
    return records.get(identifier(id)) ?? fail('Unknown Bucket', 404)
  }
  function add(b) {
    if (records.has(b.id) || tenantId !== b.tenant_id) throw new Error('Duplicate Bucket or different tenant')
    records.set(b.id, { bucket: metadata(b, b.id), commits: new Map(), refs: new Map() })
  }
  for (const b of structuredClone(buckets)) add(b)
  for (const c of structuredClone(commits)) {
    const record = find(c.bucket_id)
    if (record.commits.has(c.id)) throw new Error('Duplicate commit')
    record.commits.set(c.id, commit(c, c.bucket_id, c.id))
  }
  for (const r of structuredClone(refs)) {
    const record = find(r.bucket_id)
    if (record.refs.has(r.name) || (r.revision && record.commits.get(r.commit_id)?.root !== r.root)) {
      throw new Error('Duplicate branch or mismatched commit')
    }
    record.refs.set(r.name, ref(r, r.bucket_id))
  }
  function read(id) {
    const record = find(id)
    if (record.bucket.state === 'archived') fail('Archived Bucket', 403)
    if (!record.refs.has('main')) {
      record.refs.set('main', { bucket_id: id, name: 'main', kind: 'main', state: 'open', revision: 0 })
    }
    return record
  }
  return Object.freeze({
    gateway: 'https://memory.invalid/' + crypto.randomUUID(),
    async identity() { return { tenantId, principalId } },
    async getBucket(id) { return structuredClone(find(id).bucket) },
    async listBuckets() { return structuredClone(Array.from(records.values(), r => r.bucket)) },
    async createBucket(input) {
      const b = { ...createOptions(input), id: 'bkt_' + crypto.randomUUID(), tenant_id: tenantId, role: 'owner', state: 'active' }
      add(b)
      return structuredClone(b)
    },
    async head(id) { return structuredClone(read(id).refs.get('main')) },
    async branches(id) { return structuredClone([...read(id).refs.values()]) },
    async commit(id, commitId) {
      return structuredClone(read(id).commits.get(identifier(commitId)) ?? fail('Unknown commit', 404))
    },
    async createBranch(id, input) {
      const record = read(id)
      if (record.bucket.role === 'reader' || record.bucket.state !== 'active') fail('Bucket is read-only', 403)
      const options = branchOptions(input)
      const name = 'heads/' + options.name
      if (record.refs.has(name)) fail('Branch exists', 409)
      const commitId = options.from_commit ?? record.refs.get('main').commit_id
      const r = { bucket_id: id, name, kind: 'explicit', state: 'open', revision: 0 }
      if (commitId) {
        const { root } = record.commits.get(commitId) ?? fail('Unknown commit', 404)
        Object.assign(r, { commit_id: commitId, root, revision: 1 })
      }
      record.refs.set(name, r)
      return structuredClone(r)
    }
  })
}

// The daemon has its own local control plane on a Unix socket or named pipe.
// The host supplies a bridge. No ambient browser credentials or HTTP fallback.
function daemon(url, { fetch } = {}) {
  const address = new URL(url).href
  const base = address === 'http://malt.local/' ? 'http://malt.local' : canonicalGateway(address)
  if (base !== 'http://malt.local' && !loopback.has(new URL(base).hostname)) {
    throw new TypeError('Expected a local daemon address')
  }
  const request = transport(base, fetch, undefined, false)
  return Object.freeze({
    async health() {
      const value = await request('/health')
      if (value?.status !== 'ok' || value?.role !== 'trusted-client') throw new Error('Expected a MALT daemon')
      return value
    },
    async roots() { return list((await request('/v1/roots')).roots, r => identifier(r.alias)) },
    async root(alias) {
      const state = await request('/v1/roots/' + segment(alias))
      if (state.alias !== alias) throw new Error('Unexpected root alias')
      return state
    },
    async mounts() { return list((await request('/v1/mounts')).mounts, m => identifier(m.spec.id)) }
  })
}

export const provider = Object.freeze({ gateway, memory, daemon })
