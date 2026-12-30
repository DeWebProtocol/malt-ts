# AGENTS.md

## Scope

This repository owns the stable TypeScript/JavaScript distribution of MALT:
public client modules, type declarations, Worker lifecycle, reproducible browser
WASM packaging, npm documentation, and bundler integration.

This repository owns browser compilation, conformance runners and WASM
release archives. `DeWebProtocol/malt-core-rust` provides the Rust SDK,
malt-host ABI and portable vectors. Build the exact published source with
the locked Rust toolchain. Keep browser runtime selection and distribution here.

Follow the local workspace guide when present.

## Boundaries

- `DeWebProtocol/malt-core` remains the normative source of truth for protocol,
  proof, CID, schema, commitment, and writer semantics. Do not reimplement
  those semantics in TypeScript.
- Build distributable assets only from the exact published Core release
  recorded in `malt-core.lock.json`. Never resolve `main`, `HEAD`, `latest`,
  a branch, or a floating module version for a release build.
- Keep the raw Rust/WASM ABI internal. The supported consumer contract is
  the package export surface and its TypeScript declarations.
- Keep generic Bucket sessions, data provider clients, KMS adapters and their
  public types here. The authenticated host supplies app identity and grants.
  Gateway policy, account administration, deployment, trusted-root selection,
  UnixFS projection, extension UI and product caches stay in their owners.
- Preserve fail-closed verification against a caller-selected root and query.
  Writer results are candidates, not publication, freshness, or trust proofs.

## Versioning

- Keep this repository on `v0.0.x` while MALT Core remains below `v0.1.0`.
- Package SemVer is independent from Core SemVer. Every package release must
  expose and validate its exact Core release binding.
- A Core release update should arrive as a reviewed lock-file change and pass
  conformance before a package release. It must not publish automatically from
  a mutable latest-version lookup.

## Validation

- Verify the checkout, branch and working tree before editing. The browser
  build uses the Rust Core source, toolchain and checksums selected by
  `malt-core.lock.json`. A local Go workspace does not select these inputs.
- For explicit development checks run
  `./scripts/test-core-source.sh /absolute/path/to/malt-core-rust` with a
  trusted Rust Core checkout. The script defaults to a temporary output
  directory and tests against that checkout's authentication vectors.
  Record both revisions and dirty states. Keep these outputs outside `assets/`
  and separate from published artifacts and release provenance.
- Run `npm test`, `npm run typecheck`, and `npm run check:assets` for package
  changes.
- Run `make audit-core-release` when changing or validating the Core lock.
  Verify the exact tag and published release, then check `Cargo.lock` and
  asset hashes during the build.
- Run `make test-wasm` for Rust/WASM ABI or asset changes. On the shared 8-CPU
  host, use the workspace resource-limited transient scope for this heavy
  workload.
- Verify `npm pack --dry-run` before publishing. Publishing an npm version,
  Git tag, or GitHub Release is a separate action from committing source.
- For documentation-only changes check affected references and commands
  and run `git diff --check`.
- Push and review package changes here. Update Studio's dependency on
  `@dewebprotocol/malt` and its npm lock in `DeWebProtocol/malt-web` under
  `studio/`. Each Gateway branch selects a reviewed web commit in its own `malt-web.lock`.
