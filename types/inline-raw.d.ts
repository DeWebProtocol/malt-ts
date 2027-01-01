import type { AuthenticationRequest, LocalVerificationOptions } from './verifier.js'

/** A public, terminal Map target for 0–64 unencrypted bytes. */
export declare function encodeInlineRaw(bytes: Uint8Array): string
/** Parse a canonical target. This alone does not verify a path or Root. */
export declare function decodeInlineRaw(target: string): Uint8Array
/** Verify a caller-selected resolve request and return the inline bytes. */
export declare function verifyInlineRaw(options: Omit<LocalVerificationOptions, 'request'> & {
  request: AuthenticationRequest & { operation: 'resolve'; steps: string[] }
}): Promise<Uint8Array>
