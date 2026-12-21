export type Access = 'read' | 'write'

export interface AccountScope {
  readonly gateway: string
  readonly tenantId: string
  readonly principalId: string
}

export interface BucketScope extends AccountScope {
  readonly appId: string
  readonly bucketId: string
}

export interface PublicKey {
  format: 'ed25519'
  public_key: string
  id: string
}

export interface PushRequest {
  push_id: string
  candidate_root: string
  base_revision: number
  base_commit?: string
  base_root?: string
  message?: string
  /** Keep a stale candidate on a conflict branch instead of auto-merging. */
  merge_policy?: 'preserve'
}

export interface SignedCommit {
  id: string
  signer: 'client'
  format: 'ed25519'
  public_key: string
  signature: string
  bucket_id: string
  author: string
  created_at: string
  push_id: string
  base_revision: number
  root: string
  base_root: string
  parents: string[]
  message: string
  merge_policy?: 'preserve'
}

export interface Envelope {
  alg: 'A256GCM'
  iv: string
  ciphertext: string
}

/** Trusted host only. The provider supplies the authenticated scope. */
export interface Vault {
  publicKey(scope: AccountScope): Promise<PublicKey>
  signCommit(scope: BucketScope, request: PushRequest, createdAt?: string | number): Promise<SignedCommit>
  encrypt(scope: BucketScope, plaintext: Uint8Array): Promise<Envelope>
  decrypt(scope: BucketScope, envelope: Envelope): Promise<Uint8Array>
}

export interface SessionInfo {
  readonly sessionId: string
  readonly expiresAt: number
}

/** Transport values use unpadded base64url for plaintext bytes. */
export interface KMSMethods {
  openEncrypted: { params: AccountScope & { bucketId: string }, result: true }
  publicKey: { params: AccountScope, result: PublicKey }
  open: { params: BucketScope & { access: Access }, result: SessionInfo }
  close: { params: { sessionId: string }, result: null }
  check: { params: { sessionId: string, access: Access }, result: true }
  signCommit: {
    params: { sessionId: string, request: PushRequest, createdAt?: string | number }
    result: SignedCommit
  }
  encrypt: { params: { sessionId: string, plaintext: string }, result: Envelope }
  decrypt: { params: { sessionId: string, envelope: Envelope }, result: string }
}

export type KMSRequest<M extends keyof KMSMethods = keyof KMSMethods> = {
  [K in M]: { method: K, params: KMSMethods[K]['params'] }
}[M]

export interface KMSTransport {
  request<M extends keyof KMSMethods>(input: KMSRequest<M>): Promise<KMSMethods[M]['result']>
  disconnect(): void
}

/** Change the revision whenever a grant is revoked or replaced. */
export interface Grant {
  revision: string
}

/** Identity checks omit the app and Bucket. Only opening a session can prompt. */
export type Authorize = (
  scope: AccountScope & Partial<Pick<BucketScope, 'bucketId' | 'appId'>>,
  access: 'identity' | Access,
  options: { prompt: boolean }
) => Grant | null | false | Promise<Grant | null | false>

export interface KMSHostOptions {
  gateway: string
  appId: string
  vault: Pick<Vault, 'publicKey'> & Partial<Omit<Vault, 'publicKey'>>
  authorize: Authorize
  ttlMs?: number
  now?: () => number
}

/** Minimal surface of Chromium's external messaging runtime. */
export interface ExtensionRuntime {
  readonly lastError?: { message?: string }
  connect(id: string, options: { name: string }): {
    onDisconnect: { addListener(listener: () => void): void }
    onMessage: { addListener(listener: (message: unknown) => void): void }
    postMessage(message: unknown): void
    disconnect(): void
  }
}

export interface ExtensionOptions {
  runtime?: ExtensionRuntime | null
  timeoutMs?: number
}

export interface BucketSession {
  readonly bucketId: string
  readonly access: Access
  readonly expiresAt: number
  check(required?: Access): Promise<true>
  signCommit(request: PushRequest, createdAt?: string | number): Promise<SignedCommit>
  encrypt(plaintext: Uint8Array): Promise<Envelope>
  decrypt(envelope: Envelope): Promise<Uint8Array>
  close(): Promise<void>
}

export interface KMSClient {
  publicKey(): Promise<PublicKey>
  openEncrypted(bucketId: string): Promise<void>
  openBucket(bucketId: string, options?: { access?: Access }): Promise<BucketSession>
  disconnect(): void
}

export interface VaultOptions {
  indexedDB?: IDBFactory | null
  crypto?: Crypto
}

export interface LocalKMS {
  bind(options: Omit<KMSHostOptions, 'vault'>): KMSTransport
}

export const kms: Readonly<{
  builtin(options?: VaultOptions): LocalKMS
  custom(adapter: KMSHostOptions['vault']): LocalKMS
  extension(options?: ExtensionOptions): KMSTransport
  probeExtension(options?: ExtensionOptions): Promise<boolean>
  extensionId: string
  vault(options?: VaultOptions): Vault
  host(options: KMSHostOptions): KMSTransport
  connect(options: AccountScope & { appId: string, kms: KMSTransport }): KMSClient
  canonicalGateway(url: string | URL): string
}>
