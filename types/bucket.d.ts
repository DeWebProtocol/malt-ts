import type { Access, Authorize, BucketScope, BucketSession, KMSTransport, LocalKMS, PublicKey } from './kms.js'
import type { BucketProvider, BucketMetadata, BucketRef, BucketCommit, CreateBucketOptions, CreateBranchOptions } from './provider.js'

export interface OpenBucketOptions {
  provider: BucketProvider
  kms: LocalKMS | KMSTransport
  appId?: string
  access?: Access
  /** Local grant policy. Remote transports perform their own authorization. */
  authorize?: Authorize
}

export interface OpenBucket extends BucketSession {
  readonly scope: BucketScope
  readonly metadata: Readonly<BucketMetadata>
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
