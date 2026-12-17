import type { Access, Authorize, BucketScope, BucketSession, KMSTransport, LocalKMS, PublicKey } from './kms.js'
import type { BucketProvider, BucketMetadata, BucketRef, BucketCommit, CreateBucketOptions, CreateBranchOptions } from './provider.js'

export type HeadChange = {
  previous: Readonly<BucketRef> | null
  current: Readonly<BucketRef>
}

export type VerifyHead = (input: {
  scope: Readonly<BucketScope>
  previous: Readonly<BucketRef> | null
  head: Readonly<BucketRef>
  commit: BucketCommit | null
  signal: AbortSignal
}) => boolean | Promise<boolean>

export type HeadSyncOptions = {
  pollInterval?: number
  onError?(error: unknown): void
} & ({ mode: 'auto', verify: VerifyHead } | { mode?: 'notify' | 'manual', verify?: VerifyHead })

export interface OpenBucketOptions {
  provider: BucketProvider
  kms: LocalKMS | KMSTransport
  appId?: string
  access?: Access
  /** Local grant policy. Remote transports perform their own authorization. */
  authorize?: Authorize
  /** Omit to disable background activity. An empty options object opts into notification only. */
  sync?: HeadSyncOptions
}

export interface OpenBucket extends BucketSession {
  readonly scope: BucketScope
  readonly metadata: Readonly<BucketMetadata>
  readonly remoteHead: Readonly<BucketRef> | null
  readonly localHead: Readonly<BucketRef> | null
  readonly workingBase: Readonly<BucketRef> | null
  on(event: 'headChanged' | 'headSelected', listener: (change: HeadChange) => void): () => void
  /** Observe main without selecting its Root. */
  refresh(): Promise<Readonly<BucketRef>>
  /** Check the current Head and select it only if verification succeeds and no edit is active. */
  sync(): Promise<Readonly<BucketRef> | null>
  beginEdit(): Promise<Readonly<BucketRef>>
  endEdit(): Promise<Readonly<BucketRef> | null>
  head(): Promise<BucketRef>
  branches(): Promise<BucketRef[]>
  commit(id: string): Promise<BucketCommit>
  createBranch(options: CreateBranchOptions): Promise<BucketRef>
  publicKey(): Promise<PublicKey>
}

export const bucket: Readonly<{
  open(id: string, options: OpenBucketOptions): Promise<OpenBucket>
  list(options: { provider: BucketProvider }): Promise<BucketMetadata[]>
  create(options: CreateBucketOptions & { provider: BucketProvider }): Promise<BucketMetadata>
}>
