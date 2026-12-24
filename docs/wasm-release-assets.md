# WASM release assets

The SDK builds `malt-host` from the exact Rust Core source release and
distributes the compiled module with its JavaScript Workers. The verifier
and writer have independent asset directories. Both use ABI 1 and the
same module bytes. Only the KZG Writer requests the acceleration table.

## Source binding

`malt-core.lock.json` uses `malt.ts-core-lock/v3`. The resolver checks the
remote tag and the fetched Git SHA-256 commit, Cargo.lock, the workspace
version and the authentication corpus. `make audit-core-release` also
checks the published GitHub Release. The build uses the locked Rust
toolchain, the wasm32-unknown-unknown target, Cargo's locked release mode
and the wasm-kzg-precompute feature. Source and Cargo paths are remapped.
Install the locked toolchain and target with rustup before rebuilding.

Each directory contains `PROVENANCE.json` and `SHA256SUMS`. The checker
compares the complete file set, the bindings and Worker sources, the module
SHA-256, and the length and hash of the table against its WASM descriptor.
The build rejects a changed binary even if a local manifest was regenerated.
When adopting another release, review a source build first, update the lock
and public release metadata together, and rebuild both asset sets.

## Reproducible archives

Run sequentially under the workspace resource limits, from clean source:

```bash
make audit-core-release
make test-wasm
make test-wasm-release
npm pack --dry-run
```

The archive builder snapshots the exact malt-ts Git commit, derives its
release version from `package.json`, rebuilds through `scripts/build-wasm.sh`,
and verifies the assets before packaging them. If a tag with that package
version already exists, it must select the same commit. The output directory
must be empty. Building archives does not publish npm, create tags, or publish
a GitHub Release.

`dist/wasm-release` contains exactly two component archives, one
`malt-wasm-release-<package-tag>-<manifest-sha256>.json`, and `SHA256SUMS`.
The manifest schema is `malt.ts-wasm-release/v1`; it binds the malt-ts source
commit, package version, build inputs, Core source identity, portable corpus
digest, and each component's asset-set and archive-byte SHA-256 values.

Archives contain `verifier/<asset-set-sha256>/` or
`writer/<asset-set-sha256>/`. The asset-set digest hashes that component's
`SHA256SUMS`. Archive names bind both this digest and the digest of the complete
compressed archive. Ustar ordering, metadata, timestamps, ownership, modes,
padding, and gzip headers are normalized and checked at the byte level.
Adversarial tests rehash malformed archives and require the checker to reject
them rather than trusting a self-consistent outer checksum.

Archive verification is relative to the checked-out malt-ts commit, its
package version, source-input digest, and Core lock. Formal releases must use
the final merged commit and publish every emitted artifact without changes.
Historical Core-owned manifests retain their original schema and meaning;
this publisher does not accept or relabel them.
