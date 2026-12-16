import { canonicalGateway } from './scope.mjs'
import { connect } from './kms/client.mjs'
import { createExtension, extensionId, probeExtension } from './kms/extension.mjs'
import { createHost } from './kms/host.mjs'
import { createVault } from './kms/vault.mjs'

// A vault is only usable inside a trusted host. Defer binding its connection
// until bucket.open has checked the authenticated account and Bucket metadata.
function custom(adapter) {
  if (typeof adapter?.publicKey !== 'function') throw new TypeError('A KMS adapter must provide publicKey')
  return Object.freeze({
    bind: options => createHost({ ...options, vault: adapter })
  })
}

export const kms = Object.freeze({
  builtin: options => custom(createVault(options)),
  custom,
  extension: createExtension,
  probeExtension,
  extensionId,
  // Lower-level primitives for trusted hosts that own their login lifecycle.
  vault: createVault,
  host: createHost,
  connect,
  canonicalGateway
})
