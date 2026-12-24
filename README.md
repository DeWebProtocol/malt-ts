# MALT TypeScript SDK

`@dewebprotocol/malt` is the supported TypeScript/JavaScript boundary for
working with Buckets, key providers, verification and writing. It packages a
stable API, type declarations, Worker lifecycle management, reproducible WASM
assets, and Vite integration.

MALT Core remains the normative implementation and protocol source of truth.
This repository does not implement commitments, ProofLists, CID rules, or
writer semantics independently in TypeScript.

The shared key management code ships with [Apache-2.0](./LICENSE-APACHE).

## Version and Core release

The package asset binding is `0.0.9-rc.7`, built against the published
`malt-core v0.0.13` release at commit
`913a2022849ba492cae89520f0349737875a3a6d`.
[`malt-core.lock.json`](./malt-core.lock.json) binds that tag, commit, Go module
checksums. The `malt.ts-core-lock/v2` lock binds Core source only; Core WASM
assets are not required. This repository exclusively owns WASM entrypoints,
compilation, integration runners, Worker lifecycle, and distribution.

Release builds must never resolve a mutable Core branch or `latest` alias. A
new Core release is adopted through a lock-file change and conformance run
before a new npm package is published. Package versions remain `v0.0.x` until
MALT Core publishes `v0.1.0`.

## Application modules

Use one package for data access, keys, Bucket sessions and local authentication.
The five named objects are also available from individual entry points.

```ts
import { bucket, kms, provider, verifier, writer } from '@dewebprotocol/malt'
```

| Import | Purpose |
| --- | --- |
| `import { bucket } from '@dewebprotocol/malt/bucket'` | List and create ordinary Buckets, open a scoped session, inspect versions and create branches |
| `import { writer } from '@dewebprotocol/malt/writer'` | Start a WASM writer with `writer.create()` |
| `import { verifier } from '@dewebprotocol/malt/verifier'` | Load a verifier and check evidence locally with `verifier.verify()` |
| `import { kms } from '@dewebprotocol/malt/kms'` | Use local keys, a custom adapter or the MALT Extension |
| `import { provider } from '@dewebprotocol/malt/provider'` | Connect to a Gateway, an in-memory fixture or the local daemon control plane |

Importing the modules starts no Worker, opens no key store and makes no
network request. The existing low-level writer and verifier exports remain
available.

### Open an ordinary Bucket

```ts
import { bucket, kms, provider } from '@dewebprotocol/malt'

const remote = provider.gateway('https://gateway.example.com')
const signer = kms.extension()
try {
  const storage = await bucket.open('bkt_example', {provider: remote, kms: signer})
  try {
    const head = await storage.head()
    console.log(head.revision)
  } finally {
    await storage.close()
  }
} finally {
  signer.disconnect()
}
```

The trusted host selects the implementation. The default access is
`read` and the default app is `unixfs`. Pass `access: 'write'` to sign a
structured client commit or create a branch. The data provider supplies
the authenticated tenant and principal. A signature identifies a device.
The Gateway still enforces login and Bucket permissions. Commit and Head
responses are observations. Verify evidence against a root selected by the
caller before using it as trusted state.

```ts
const remote = provider.memory()
const signer = kms.builtin()
const docs = await bucket.create({provider: remote, name: 'Docs'})
const session = await bucket.open(docs.id, {
  provider: remote, kms: signer, appId: 'editor', access: 'write'
})
try {
  console.log(await session.publicKey())
  console.log(await session.branches())
} finally {
  await session.close()
}
```

- `provider.gateway(url)` uses same-origin cookies. An HTTPS site uses
  `/api` by default. Bare loopback addresses use the direct service path.
  For explicit routing, pass an API base without `/v1`, or pass
  `{apiPath: ''}` or `{apiPath: '/api'}` on a bare origin.
  `{apiKey}` selects bearer authentication and omits cookies.
- `provider.memory()` provides isolated Bucket metadata and version fixtures
  for testing. It neither persists file data nor emulates server publication.
- `provider.daemon('http://malt.local', {fetch: ipcFetch})` needs a host
  bridge to the private Unix socket or Windows named pipe. It supports
  `health()`, `roots()`, `root(alias)` and `mounts()`. The daemon exposes
  a separate control plane and cannot be passed to `bucket.open`.

### Following the main Head

Opt into synchronization when opening an ordinary Bucket. This example uses
an independently selected Root and commit ID. A host following new versions
can supply an asynchronous policy that checks signatures, authorizations and
the locally reconstructed Root before approving each update.

```ts
const storage = await bucket.open('bkt_example', {
  provider: remote, kms: signer, access: 'write',
  sync: {
    mode: 'notify',
    pollInterval: 30_000,
    verify: ({ head, commit }) =>
      commit !== null && commit.id === trustedCommitId && head.root === trustedRoot,
    onError: error => console.warn('Head watch', error)
  }
})
try {
  storage.on('headChanged', ({ current }) => console.log('Observed', current.revision))
  storage.on('headSelected', ({ current }) => console.log('Selected', current.revision))
  await storage.sync()
  const base = await storage.beginEdit()
  // Keep base.revision, base.commit_id and base.root through signing and publication.
  // Call endEdit only after successful publication or an explicit discard.
  console.log(base.root)
  await storage.endEdit()
} finally {
  await storage.close()
}
```

- Omitting `sync` or choosing `manual` disables background requests.
  `refresh()` observes main and `sync()` also attempts to select it.
- `notify` (the default for `sync: {}`) updates `remoteHead` in the background.
  `auto` additionally attempts selection when there is no active edit.
- All selection requires an explicit `true` from `verify`. It receives the
  session scope, the previous local Head, the candidate Head, its matching
  commit (null on an empty main) and a cancellation signal. Stage data
  during verification and publish it to the UI on `headSelected`. The
  in-memory `localHead` stays unchanged if verification fails or a newer
  revision supersedes the candidate. Keep durable trust anchors in the host.
- `beginEdit()` pins the verified selection as `workingBase`. A competing
  publication can advance `remoteHead`, but signing still checks the original
  revision, commit ID and Root. `endEdit()` unpins the base and lets auto mode
  verify the latest observation. The application owns edits and publication.

The Gateway provider prefers server-sent events. On disconnect the watcher
checks main immediately and retries after the polling interval (30 seconds by
default). Providers without a stream use polling. A hidden page pauses the
watch. Returning to the page, focusing the window or going online checks for
updates. Call the unsubscribe function returned by `on()` to remove a listener,
or `close()` to stop the session. Hosts with their own lifecycle can import
`watchHead` and `readHeadEvents` from `@dewebprotocol/malt/sync` for transport
alone. They must validate the identity, revision and trust of each observation.

### Key management and authorization

`kms.builtin()` is for a trusted application origin. `kms.custom(adapter)`
injects the same local interface with a public key function and optional
signing and local encryption functions. The host can supply an
`authorize(scope, access, {prompt})` callback to `bucket.open` for local
providers. Verify the calling application independently. Deny by returning
null or throwing. Return `{revision}` with a nonempty string for a grant.
Change it after revocation. Only opening a session can prompt. The host
must allow identity checks when using `publicKey()`. Without a callback
the local host trusts its own application within the active account and
Bucket permissions. Keep untrusted scripts off that origin.

When a group of edits must stay together, specify `merge_policy: 'preserve'`
in the request to `session.signCommit`. Send that same policy with the
signed commit and keep both unchanged on retry. A stale push can then be
saved on a conflict branch. Check the publication result before reporting
success on main. Omit the field to use the provider's normal merge behavior.
The KMS client rejects a signer that changes the requested policy.

`kms.extension()` connects to the configured MALT Extension, which owns
its grants. A rejection or disconnect does not select another signer.
Close each session when finished. Disconnect the transport when changing
accounts or leaving the application. A trusted runtime that already manages
login and authorization can use `kms.connect`, `kms.host` and `kms.vault`
directly. See [KMS types](./types/kms.d.ts) for the host contract.

Encrypted Buckets open in the extension's own file manager. Web sessions
cannot decrypt them. A local vault's optional `encrypt` and `decrypt` methods
use a separate local envelope with an installation-specific key. Clearing
browser storage can permanently remove access to those envelopes.

## Studio applications

The independent [Studio SDK](studio-sdk/README.md) is bundled into Studio
applications as `@dewebprotocol/studio-sdk`. It talks to the embedding host
over a MessagePort. The host owns verified reads, the verification pool and
the session lifecycle. The Studio package has no dependency on the WASM bundle.

## Browser API

```ts
import {
  createBrowserMaltWriter,
  createBrowserVerifierLease,
  loadBrowserVerifier,
  releaseBrowserVerifier,
  verifyAuthenticationLocally
} from '@dewebprotocol/malt'

const lease = createBrowserVerifierLease()
const verifier = await loadBrowserVerifier({
  lease,
  runtimeURL: './verifier/<asset-set>/wasm_exec.js',
  wasmURL: './verifier/<asset-set>/malt-verifier.wasm'
})

const checked = await verifyAuthenticationLocally({ request, result, provider: verifier })
if (!checked.valid) throw new Error(checked.error || 'MALT verification failed')
releaseBrowserVerifier(lease)

const writer = await createBrowserMaltWriter({
  baseURL: './writer/<asset-set>/'
})
```

All Gateway results remain untrusted until verified against a root and query
selected by the caller. Writer results are candidates; this package does not
publish or promote trusted roots.

### Rust KZG Writer (development)

Use an explicit trusted Rust Core checkout with the `wasm32-unknown-unknown`
target installed. From this repository, build into a new directory outside
the release assets and run the Chromium integration test.

```sh
node scripts/build-rust-kzg.mjs ../malt-core-rust /tmp/malt-rust-writer
node scripts/test-rust-kzg.mjs /tmp/malt-rust-writer
```

Set `CHROME` to the Chromium executable and `CHROME_PROFILE_ROOT` to a
writable parent for temporary browser profiles if needed. In a static deployment,
serve the output under `./writer/rust/` alongside the normal Writer scripts.
Keep these extra files outside the release asset set during Vite builds. The Rust
module is executable code. Use a trusted URL and deploy matched assets.
Writer and verifier directories default to `./writer/` and `./verifier/`
relative to the document base, including an HTML base element. A supplied
`browserOrigin` overrides the document base for the Writer. An explicit
root-relative or absolute URL remains supported. Resolve Rust WASM and
custom table URLs relative to the Writer asset directory.

```ts
const writer = await createBrowserMaltWriter({
  baseURL: './writer/',
  rustKzgWasmURL: './rust/malt-writer-kzg-rust.wasm',
  kzgPrecompute: 'background',
  onStatus(status) {
    if (status.kzgPrecompute === 'fallback') console.warn(status.precomputeError)
  }
})
await writer.whenReady('kzg')
```

| Mode | Behavior |
| --- | --- |
| `background` (Rust default) | Start in Direct and download the table in the same Worker. |
| `eager` | Wait for installation or fallback before reporting ready. |
| `disabled` | Use Direct without requesting the table. |

The default table filename is `kzg-precomputed.<sha256>.bin`. The Worker
looks next to the Rust module, or in the configured Writer directory for a
Blob or data URL. The builder writes the module and table together. A
redirect of the Worker script does not change the configured directory.
To host the table independently set `kzgPrecomputeURL`, for
example `'../tables/kzg.bin'`. Disabled mode skips all table resolution.
Invalid table URLs follow the same fallback path as a failed request.
Serve the 7.875 MiB content-addressed file with `Cache-Control: public, max-age=31536000, immutable`.
The digest comes from the module. Installation checks the decoded length
and SHA-256 before subsequent operations can use the table. Copying and
checking the table briefly occupies the Worker. Existing handles remain
valid. A failed download (including a 120-second timeout) or a rejected
table leaves Direct available. Inspect `writer.status('kzg').kzgPrecompute`
for `loading`, `ready`, `disabled` or `fallback`. Terminate the Worker to release
its memory. A cache hit still requires installation in each new instance.

Omit both options to use the release-pinned Go writer. IPA and verifier
Workers keep their original assets. The Rust files are development outputs
and are excluded from the npm package, Vite release asset set and Core lock.

### Shared verification pool

One SDK module shares a FIFO queue across verifier providers. The pool uses
half of the reported logical processors (rounded down), with a minimum of one
Worker, a maximum of four and a fallback of two. Loading a provider warms one
Worker. Concurrent requests can start additional Workers, sharing the compiled
WASM module within that provider when the browser supports cloning it. Each
Worker has its own runtime and processes one call at a time. Named channels
keep separate Workers under the same limit. Idle Workers can be replaced for
another channel. After 30 seconds of inactivity the pool retains at most one
warm Worker.

Up to 64 calls may wait. Excess calls reject with a queue-full error. The
high-level verification helper reports failures as invalid results. Aborting
a queued call removes it. Aborting a running call stops waiting for the result
but keeps the slot occupied until the synchronous operation finishes or the
Worker fails. The pool distributes independent authentication and coordinate
calls. A single authentication request stays intact for Core to verify.

## Vite assets

The package contains coordinated verifier and writer asset sets. Consumers can
serve them from digest-versioned same-origin paths with the included plugin:

```js
import {
  maltWasmAssetsDirectory,
  versionedWasmAssetsPlugin
} from '@dewebprotocol/malt/vite'

export default {
  publicDir: maltWasmAssetsDirectory(),
  plugins: [versionedWasmAssetsPlugin()]
}
```

Only the resulting full SHA-256 paths are suitable for immutable HTTP caching.
The package does not download executable assets during `postinstall`.

## Development

```bash
npm ci
npm test
npm run typecheck
npm run check:assets
```

For a Core release or Go/WASM ABI update, run the resource-limited workspace
equivalent of:

```bash
make audit-core-release
make test-wasm
npm pack --dry-run
```

Publishing an npm version, Git tag, or GitHub Release is intentionally separate
from committing source.


## Authentication API

`verifyAuthenticationLocally({request, result, ...options})` verifies the
caller-selected Root, label steps and binding/range operation through Core.
`malt.authentication/5` also authenticates early path absence. Labels are
base64-encoded opaque bytes. `encodeIndexLabel(bigint)` serializes Direct
indices as eight unsigned big-endian bytes, and `encodeKeyLabel(Uint8Array)`
serializes Direct 32-byte keys. `deriveCoordinate({profile, label})` executes
Core derivation in the verifier Worker and returns a key or a bigint index.
JavaScript performs no label hashing or application path normalization.
Map layout 1 authenticates original label bytes and targets. Labels must contain
at least one byte. A single zero byte is valid, and applications define any
separator restrictions. Distinct labels at
the same full coordinate are errors. List layout 2 authenticates indexed
bindings and permits empty cells below the count. Both use Root V=0.
When upgrading from layouts 4/3, rebuild both kinds of tree from the original
inputs, then rebuild dependent parents and regenerate proofs. Complete candidates
use `malt.authentication/6`.

`prepareAuthentication(backend, stateJSON)` builds a complete candidate.
`updateAuthentication(backend, candidateJSON, stateJSON)` verifies a complete
base and applies the current Core writer. Inputs are UTF-8 JSON `Uint8Array`s;
returned JSON follows Core's authentication candidate schema.

### Retained writers

`createAuthentication` and `importAuthentication` return JSON `{handle, root}`.
Handles are opaque identities bound to this router, backend and Worker.
`importAuthentication` transfers a candidate's complete ArrayBuffer when
possible; pass a copy if the caller needs those bytes afterwards.

`applyAuthentication` takes a handle and a `malt.authentication-delta/2`
change set. It returns a new independent handle and leaves its base usable.
`exportAuthentication` explicitly exports a complete candidate. Retained
updates do not resend or export the complete base.

```ts
import { encodeIndexLabel } from '@dewebprotocol/malt'

const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value))
const handleBytes = (handle: string) => new TextEncoder().encode(handle)
const base = JSON.parse(await writer.createAuthentication('kzg', encode(state)))
const next = JSON.parse(await writer.applyAuthentication('kzg', handleBytes(base.handle), encode({
  profile: 'malt.authentication-delta/2',
  changes: [{ label: encodeIndexLabel(0n), before: oldCID, after: newCID }]
})))
const candidate = JSON.parse(await writer.exportAuthentication('kzg', handleBytes(next.handle)))
await writer.discardAuthentication('kzg', handleBytes(base.handle))
await writer.closeAuthentication('kzg')
```

Discard, close and Worker termination invalidate the associated handles.
Consecutive operations on one backend can run concurrently. Backend switches
are queued in submission order and wait for all earlier calls. A retained session
rejects switches until explicitly closed. Fatal runtime loss retires the Worker and
cancels pending operations; a subsequent request creates a new generation.

The router copies only the requested byte range of a subarray. The pinned
Go runtime accepts up to 96 MiB per JSON argument. Rust Writer inputs must
fit a wasm32 slice and available memory. Bound local work in the host and
check the destination service's request policy before uploading a batch.

### Materialization batches and receipts

`validateAuthenticationBatch(backend, batchJSON)` verifies all candidates and
returns Core's digest of the exact `malt.authentication-batch/3` batch.
Candidates appear before parents and lineage successors. A bootstrap batch
includes its newly constructed base.

`validateAuthenticationReceipt(backend, batchJSON, receiptJSON)` checks the
`malt.authentication-receipt/3` transaction ID, base, final Root, digest and
durable boundary. It returns the final Root without modifying retained state.
Receipts acknowledge persistence; they neither prove a portable state
transition nor publish a head or grant client trust. Applications own durable
journals, snapshots, transport and publication.

### Source integration and release adoption

The current source removes Map/List, Resolve/Read, client-root, update-view and
session snapshot compatibility APIs. Worker readiness requires the complete
current ABI. There are no forwarding aliases or optional old-runtime exports.

The `malt-core.lock.json` and packaged binary assets identify the published
Core `v0.0.13` release. Its current host and batch APIs are bound to the
exact release tag, source commit, and module checksums.
Source integration checks remain separate from this published release binding.

Validate both source checkouts under the workspace CPU scope:

```bash
./scripts/test-core-source.sh /absolute/path/to/core-checkout /tmp/malt-ts-source-wasm
```

The output directory must be new and empty. The script creates a temporary
Go workspace, builds outside `assets/`, checks backend isolation, runs typed
Core conformance and retained-writer/batch tests for all committer profiles,
and exercises the real browser router against a Worker. These are development
artifacts, separate from a package release. `make test-wasm` applies the same
current contracts to the exact release selected by the lock.

### WASM ownership and archives

Core provides the Go SDK, cryptographic parameter metadata, and portable
`conformance/authentication-v1.json` corpus. All JavaScript/WASM runners live
in this repository; tests never execute a Core-owned browser build or runner.
`make test-wasm` tests the pinned published Core release. For a proposed Core
source change, use the explicit non-release `scripts/test-core-source.sh`.

`make wasm-release` builds reproducible archives from a clean, exact malt-ts
commit. `make test-wasm-release` also checks adversarial archive fixtures. The
manifest uses `malt.ts-wasm-release/v1`, identifies this package and source
commit, and separately binds the exact Core dependency and corpus digest.
See [WASM release assets](docs/wasm-release-assets.md).

`maltCoreRelease` exposes the Core version, commit, `moduleSum`, and `goModSum`.
The former Core WASM manifest/asset-set properties are removed. Consumers use
this package's asset checksums and build provenance for the WASM it distributes.

The package uses root-only List metadata: `count` plus an optional
opaque `payload_cid`. A List can contain empty cells below its authenticated
count. The verifier checks a zero-scalar opening for an empty cell or subtree.
Range bounds are element indices, and non-root vectors
have no reserved metadata slot. Application JSON decoding stays in consumers.
The packaged verifier and writer assets are built from the exact audited Core
release above and pass its `authentication-v1.json` conformance corpus.
