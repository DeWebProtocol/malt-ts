export interface BucketMetadata {
  id: string
  tenant_id: string
  name: string
  layout: 'flat-v1' | 'rooted-v1'
  role: 'owner' | 'admin' | 'writer' | 'reader'
  state: 'active' | 'read_only' | 'archived'
  encryption?: '' | 'e2ee'
  created_by?: string
  quota_bytes?: number
  used_bytes?: number
  reserved_bytes?: number
  created_at?: string
  updated_at?: string
}

export interface CreateBucketOptions {
  name: string
  layout?: BucketMetadata['layout']
  quota_bytes?: number
}

export interface BucketRef {
  bucket_id: string
  name: string
  kind: 'main' | 'explicit' | 'conflict'
  state: 'open'
  revision: number
  commit_id?: string
  root?: string
  created_by?: string
  created_at?: string
  updated_at?: string
}

/** An observation. Callers must independently verify signatures and select trusted roots. */
export interface BucketCommit {
  bucket_id: string
  id: string
  root: string
  parents?: string[]
  base_root?: string
  author?: string
  created_at?: string
  message?: string
  signer?: string
  format?: string
  public_key?: string
  signature?: string
  push_id?: string
  branch?: string
  base_revision?: number
  merge_policy?: string
  change_set_cid?: string
  credential?: string
}

export interface CreateBranchOptions {
  /** A short name such as "work" without the "heads/" prefix. */
  name: string
  /** Omit to branch from the current main ref. */
  commit_id?: string
}

export interface BucketProvider {
  readonly gateway: string
  identity(): Promise<{tenantId: string, principalId: string}>
  getBucket(id: string): Promise<BucketMetadata>
  listBuckets(): Promise<BucketMetadata[]>
  createBucket(input: CreateBucketOptions): Promise<BucketMetadata>
  head(id: string, signal?: AbortSignal): Promise<BucketRef>
  streamHead?(id: string, signal: AbortSignal, emit: (head: BucketRef) => void | Promise<void>): Promise<void>
  branches(id: string): Promise<BucketRef[]>
  commit(id: string, commitId: string, signal?: AbortSignal): Promise<BucketCommit>
  createBranch(id: string, input: CreateBranchOptions): Promise<BucketRef>
}

export interface GatewayOptions {
  apiKey?: string
  /** Bare remote origins default to /api. Loopback origins default to the empty string. */
  apiPath?: '' | '/api'
  fetch?: typeof globalThis.fetch
}

export interface MemoryOptions {
  tenantId?: string
  principalId?: string
  buckets?: readonly BucketMetadata[]
  refs?: readonly BucketRef[]
  commits?: readonly BucketCommit[]
}

export interface DaemonRoot {
  alias: string
  profile?: string
  gateway?: string
  accepted?: { root: string, previous_root?: string, source?: string, accepted_at: string }
  candidates?: { root: string, base_root?: string, source?: string, observed_at: string }[]
  observed_heads?: {
    source: string, dataset_id: string, branch: string, commit_id?: string,
    root?: string, revision: number, observed_at: string
  }[]
}

export interface DaemonMount {
  spec: { id: string, mountpoint: string, [field: string]: unknown }
  active: boolean
  desired: boolean
  adapter: string
  selected_root?: string
  revision?: number
  last_error?: string
}

export interface DaemonProvider {
  health(): Promise<{status: 'ok', role: 'trusted-client'}>
  roots(): Promise<DaemonRoot[]>
  root(alias: string): Promise<DaemonRoot>
  mounts(): Promise<DaemonMount[]>
}

export const provider: Readonly<{
  gateway(url: string | URL, options?: GatewayOptions): BucketProvider
  memory(options?: MemoryOptions): BucketProvider
  /** The local host supplies a fetch bridge to the daemon's private socket or named pipe. */
  daemon(url: string | URL, options: {fetch: typeof globalThis.fetch}): DaemonProvider
}>
