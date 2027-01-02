import type { AuthenticationRequest, LocalVerificationOptions } from './verifier.js'

/** Bind a trusted multiformats CID and identity implementation. */
export declare function createInlineRaw<Digest>(options: {
  CID: {
    createV1(code: 0x55, digest: Digest): { toString(): string }
    parse(target: string): {
      version: number
      code: number
      multihash: { code: number; digest: Uint8Array }
    }
  }
  identity: { code: number; digest(bytes: Uint8Array): Digest }
}): Readonly<{
  /** A public, terminal Map target for 0–64 unencrypted bytes. */
  encode(bytes: Uint8Array): string
  /** Parse a canonical target. This alone does not verify a path or Root. */
  decode(target: string): Uint8Array
  /** Verify a caller-selected resolve request and return the inline bytes. */
  verify(options: Omit<LocalVerificationOptions, 'request'> & {
    request: AuthenticationRequest & { operation: 'resolve'; steps: string[] }
  }): Promise<Uint8Array>
}>
