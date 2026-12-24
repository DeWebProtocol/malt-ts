export type MaltBackend = 'kzg' | 'ipa'
export type IPAWriterProfile = 'direct' | 'compact' | 'fast'
export type KzgPrecomputeMode = 'disabled' | 'background' | 'eager'
export type IPAWriterPreference = 'auto' | IPAWriterProfile

export interface BrowserWriterCapabilities {
  readonly hardwareConcurrency: number
  readonly deviceMemory: number
  readonly low: boolean
  readonly high: boolean
}

export interface WriterStatus {
  readonly backend: MaltBackend
  readonly state: string
  readonly profile: '' | IPAWriterProfile
  readonly error?: string
  readonly phase?: string
  readonly elapsedMs?: number
  readonly kzgPrecompute?: 'disabled' | 'loading' | 'ready' | 'fallback'
  readonly precomputeError?: string
}

export interface BrowserMaltWriterOptions {
  /** Writer asset directory relative to the document base. Defaults to ./writer/. */
  baseURL?: string | URL
  browserOrigin?: string
  navigator?: Pick<Navigator, 'hardwareConcurrency'> & { deviceMemory?: number }
  ipaPreference?: IPAWriterPreference
  /** Explicit Rust KZG module, resolved relative to the writer asset directory. */
  rustKzgWasmURL?: string | URL
  /** Requires rustKzgWasmURL. Defaults to background for Rust KZG. */
  kzgPrecompute?: KzgPrecomputeMode
  /** Optional table URL relative to the Writer directory. The WASM digest still applies. */
  kzgPrecomputeURL?: string | URL
  beforeWorkerStart?: (target: { backend: MaltBackend; profile: string; signal: AbortSignal }) => void | Promise<void>
  onStatus?: (status: WriterStatus) => void
  importController?: (url: string) => Promise<unknown>
}

export declare const defaultIPAWriterPreference: 'auto'
export declare function browserWriterCapabilities(navigator?: BrowserMaltWriterOptions['navigator']): Readonly<BrowserWriterCapabilities>
export declare function selectIPAWriterProfile(options?: {
  preference?: IPAWriterPreference
  navigator?: BrowserMaltWriterOptions['navigator']
}): IPAWriterProfile
export declare function browserWriterAssetURLs(baseURL?: string | URL, browserOrigin?: string): Readonly<{
  controller: string
  wasm: Readonly<{ kzg: string; ipa: Readonly<Record<IPAWriterProfile, string>> }>
  wasmExec: string
  worker: string
}>

export declare class BrowserMaltWriterRouter {
  constructor(options: Record<string, unknown>)
  status(backend: MaltBackend): WriterStatus
  whenReady(backend: MaltBackend): Promise<unknown>
  /** Compute a complete typed ArcSet candidate; never publishes or accepts it. */
  validateAuthenticationBatch(backend: MaltBackend, batchJSON: Uint8Array): Promise<string>
  /** Validate the exact persistence acknowledgement; never accepts a trusted Root. */
  validateAuthenticationReceipt(backend: MaltBackend, batchJSON: Uint8Array, receiptJSON: Uint8Array): Promise<string>
  prepareAuthentication(backend: MaltBackend, stateJSON: Uint8Array): Promise<string>
  /** Verify the complete base and reuse unaffected authentication paths. */
  updateAuthentication(backend: MaltBackend, candidateJSON: Uint8Array, stateJSON: Uint8Array): Promise<string>
  /** Start a retained writer and return JSON {handle, root}; full state is exported separately. */
  createAuthentication(backend: MaltBackend, stateJSON: Uint8Array): Promise<string>
  /** Consumes a candidate buffer when it occupies its complete ArrayBuffer. */
  importAuthentication(backend: MaltBackend, candidateJSON: Uint8Array): Promise<string>
  /** Handle arguments are UTF-8 bytes of the opaque handle returned by this router. */
  applyAuthentication(backend: MaltBackend, handle: Uint8Array, deltaJSON: Uint8Array): Promise<string>
  exportAuthentication(backend: MaltBackend, handle: Uint8Array): Promise<string>
  discardAuthentication(backend: MaltBackend, handle: Uint8Array): Promise<string>
  closeAuthentication(backend: MaltBackend): Promise<string>
  terminateBackend(backend: MaltBackend): void
  terminate(): void
}

export declare function createBrowserMaltWriter(options?: BrowserMaltWriterOptions): Promise<BrowserMaltWriterRouter>

export const writer: Readonly<{
  create: typeof createBrowserMaltWriter
  capabilities: typeof browserWriterCapabilities
  assets: typeof browserWriterAssetURLs
  selectIPAProfile: typeof selectIPAWriterProfile
}>
