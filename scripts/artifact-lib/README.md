# F06 artifact mechanism

This directory implements a build and verification mechanism. It does not implement providers, generate a registry, sign or publish packages, select user overlays, or declare F06/F21 business acceptance.

`preparePackage(sourceDirectory)` reads source files as bytes. The shared generated SDK consumer is the sole manifest parser: `parseLegacyManifest` for formats 1/2 and `normalizeManifestV3` for format 3. No package module or build hook runs.

Build, independent artifact verification and native registry generation all call the shared SDK's `assessPackageContributions` with contribution identity rows (including `id`, `providerId`, `providerIds` and `aliases`); legacy manifests without explicit rows use their package ID. Only `ALLOW` can build or index. Dedicated excluded aliases fail, mixed packages fail with `FILTER_REQUIRED` and retain the allowed/excluded rows in the error's assessment for independent source/resource filtering. Unattributed known wrappers remain `REVIEW_REQUIRED`. This never rewrites a signed manifest or copies a mixed package's excluded implementation, and descriptions/README text are not identity rules.

Each package requires `ofm-plugin.json` and `ofm-build.json`. The source directory name must equal the manifest ID. The build declaration has this shape:

```json
{
  "schemaVersion": 1,
  "files": ["ofm-plugin.json", "ofm-build.json", "main.mjs", "LICENSE", "NOTICE"],
  "licenseFiles": ["LICENSE"],
  "noticeFiles": ["NOTICE"]
}
```

The example is a format illustration, not a production package. `files` lists every regular source file, including metadata, code, pages, styles, images, data and licenses. Extra or missing files fail. There must be at least one nonempty license file. Every existing LICENSE/COPYING and NOTICE/THIRD-PARTY-NOTICES file must be listed in the corresponding list; a package with no notice can explicitly use `noticeFiles: []`. The payload limit is 128 files, 4 MiB per file and 64 MiB total, including its metadata. Paths are portable relative paths; symlinks, Windows device names, case aliases and traversal fail.

Dependencies in `package.json` dependencies/optionalDependencies/peerDependencies/devDependencies, legacy manifest dependencies and native runtimeDependencies must be locked. A build declaration can name `dependencyLock: "dependencies.lock.json"`; that file must itself appear in `files`. Lock shape:

```text
{
  schemaVersion: 1,
  roots: [{kind: "npm" | "runtime", name, requested, node: exactNodeId}],
  nodes: [{
    id: exactNodeId, name, version: exactSemver,
    source: {url: credentialFreeHttps, sha256? | integrity? | commit?},
    files: [vendoredRelativePath],
    inventory: [{path, bytes, sha256}],
    licenseFiles: [vendoredLicensePath],
    dependencies: [exactNodeId]
  }]
}
```

Every node must be reachable, every transitive reference must resolve, and every vendored dependency byte and license must be in the package resource closure. Compact version ranges use the shared SDK range matcher; unsupported range syntax fails. The mechanism binds source declarations and vendored hashes without making a network request. Independent upstream provenance/license review remains necessary. Nonvendored helper dependencies are deliberately refused until their exact artifact closure can be supplied; they are never ignored.

Dependency verification reports `STRUCTURAL_LOCK_AND_VENDORED_BYTES_ONLY` when no archive is supplied. To bind original archive bytes, add `source.archivePath` pointing to a local tar.gz that is itself declared in the build resource closure, lock its SHA256 and/or SRI, and add `archiveMember` to each vendored inventory row. The verifier checks raw archive integrity and exact equality between every mapped archive member and vendored file. It never extracts to disk; expanded data is capped at 64 MiB and 4096 entries. Links, unsafe/duplicate paths and unsupported extended TAR entry types fail. This reports `ARCHIVE_BYTES_AND_VENDORED_MEMBERS_VERIFIED`. Both modes retain `upstreamProvenance: "NOT_VERIFIED"`: source acquisition, original Git/npm correspondence and license review remain F19/F00 work. A source URL plus hashes alone is not proof that those bytes came from that upstream.

`buildPackage({sourceDirectory, artifactsRoot, check?, signal?, onProgress?})` writes:

```text
<artifactsRoot>/<id>/<version>/
  artifact.json
  files/<every declared source file>
```

The canonical descriptor contains `format: "ofm-artifact/1"`, ID/version, raw manifest hash, current SDK contract/artifact digest/lock-file hash, dependency lock binding, license/notice lists, and sorted `files: [{path,bytes,sha256,role}]`. Its `digest` is SHA256 of the canonical descriptor without `digest`. There are no timestamps or absolute paths in a descriptor. Payload bytes are unchanged.

For native v3, `runtimeContentSha256` is a second, distinct digest: SHA256 of canonical `{manifest: normalizeManifestV3(raw), files: {relativePath: sha256}}`, with `files` containing exactly the normalized manifest's files. Source/build/license metadata outside that declared runtime list remains in the full artifact digest. Legacy artifacts use `runtimeContentSha256: null`; adaptation is separate. `verifyArtifact()` returns `runtime: {manifest, files, runtimeContentSha256}` for the host adapter. The runtime's `artifactDigest` field should receive `descriptor.digest`; do not conflate it with the runtime content hash.

`verifyArtifact(directory, {expectedDigest?, expectedSdk?})` verifies descriptor identity/canonical form, SDK, resource closure, sizes/hashes, entrypoints, license/notice lists and dependency closure. `buildPackages({packagesRoot, artifactsRoot, packageIds?, check?})` preflights the full source selection before building. `--check` performs the same checks and compares against the current source-derived digest; it creates no directory, lock, journal or file. Unbuilt artifacts and source/SDK drift fail.

Same ID/version with another digest fails. SDK lock changes also change the digest; these scripts never bump versions to hide that conflict. Journals and stages live under `_journals` and `_staging` in the explicitly selected output root. A per-version process lock blocks live writers and reclaims a lock only after its process has exited. Bytes copy into staging, the entire stage verifies, then a directory rename activates it. Interruption leaves a nonactivated stage; replay with identical inputs verifies and reuses existing bytes. A different pending digest or corrupted stage fails. A failed operation never replaces an existing artifact. A completed older version remains available.

Build entry points:

```text
node scripts/build-packages.mjs --packages-root DIR --package ID --out STORE
node scripts/build-artifacts.mjs --source PACKAGE_DIR --out STORE
node scripts/build-artifacts.mjs --source PACKAGE_DIR --out STORE --check
```

The host's `scripts/sync-ofm-native.mjs` consumes the same verified artifacts. It requires an explicit output root, a profile and a matching lock. Profile shape is `{schemaVersion:1, fixture?:true, packages:[20 unique IDs]}` and must contain `autoclaw`, `raccoon` and `sensenova`. Lock shape is `{schemaVersion:1, profileSha256, sdk:{contract,artifactDigest,lockSha256}, packages:[{id,version,digest}]}`. The lock must match all 20 IDs. SDK bytes must also match the host authority. Missing real artifacts fail.

Host output is an immutable `bundles/<digest>/` directory with the original profile/lock, `bundle.json` and exact market artifact bytes under `packages/<id>/<version>/`. There is no handwritten builtin implementation and no mutable activation pointer. The integration layer can activate the returned bundle directory in its existing transaction service. User overlay selection and installed versions are not touched.

`native-registry.mjs` exports `buildNativeRegistry({artifactsRoot, outputFile, check?})` and `runNativeRegistryCLI(argv?)`. Both input store and output file are explicit. It discovers all finalized `<id>/<version>/` directories, runs `verifyArtifact` over every one, checks that path identity matches manifest identity, then writes `format: "ofm-native-registry/1"`, `generatedAt`, the current SDK binding and `packages: [{id,versions:[...]}]`. Package IDs and versions sort lexically; multiple versions are retained. Each version contains its normalized shared-SDK manifest, full artifact digest, distinct runtime content hash, descriptor-byte hash, SDK and dependency information including the original dependency lock, licenses/notices, and every payload path/size/SHA256. Legacy manifests remain explicitly legacy with a null runtime hash; indexing does not adapt their behavior.

No source directories or placeholder counts can substitute for an artifact. Empty or absent stores fail. Reserved artifact transaction directories are excluded from package enumeration, with their path safety still checked. Artifact roots, members, output roots and existing ancestors reject symlinks. The output must be outside the immutable artifact store. Every artifact verifies before output creation; writing uses a temporary file and atomic rename. A rebuild with unchanged index content retains `generatedAt` and leaves the existing file untouched. `--check` creates nothing and fails for a missing index, source version changes, corrupt artifacts, content drift or serialization drift. The native index has an explicit 16 MiB ceiling, separate from the legacy registry's existing limit.

```text
node scripts/artifact-lib/native-registry.mjs --artifacts STORE --out OUTPUT.json
node scripts/artifact-lib/native-registry.mjs --artifacts STORE --out OUTPUT.json --check
node scripts/sign-registry.mjs --registry OUTPUT.json --key EXTERNAL_ED25519_PEM
```

The native index uses the existing `sign-registry.mjs` Ed25519 operation over its exact `stableStringify` payload; this mechanism does not load a signing key or write a signature. `nativeRegistrySigningBytes(document)` exposes those same bytes for consumers/tests. Production registry/signature paths are never chosen implicitly. The frontend owner can route `build-registry.mjs --native` to `runNativeRegistryCLI` without changing the legacy flow.

Integration points for the frontend owner:

- Run the mechanism tests through F00: `node --test scripts/acceptance/artifacts.test.mjs` from the host repository. These are explicitly contract fixtures.
- The native registry builder consumes verified descriptors and their complete per-file inventories instead of rebuilding package bytes or assuming `main.mjs` is the only resource. Tracked registry CLI integration, schema, signing policy and validator changes remain separate frontend-owned work.
- Generate/review the real builtin profile and exact lock once real sources exist; these scripts do not generate substitutes. F21 verifies the final real 20 and full market set.
- SDK generation must complete before artifact building and host synchronization. Call `sdkBinding()` for the current lock instead of hardcoding its digest.
- Import `buildPackage`, `buildPackages`, `preparePackage`, `verifyArtifact` and `sdkBinding` from `scripts/build-artifacts.mjs`, or import the lower-level transaction and canonical helpers from this directory.
