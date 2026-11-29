#!/usr/bin/env node
// Index only finalized, independently verified artifacts. Signing remains the
// existing Ed25519 sign-registry.mjs operation over its stableStringify bytes.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { normalizeManifestV3, parseLegacyManifest } from '../../sdk/index.mjs'
import { stableStringify } from '../sign-registry.mjs'
import { need, safeAbsolute, contained, readRegular, walkFiles, canonical, sha256, sdkBinding, artifactRelative, verifyArtifact, assertPackageAdmission } from './index.mjs'

export const NATIVE_REGISTRY_FORMAT = 'ofm-native-registry/1'
export const NATIVE_REGISTRY_MAX_BYTES = 16 * 1024 * 1024
const metadataDirectories = new Set(['_staging', '_journals', '_locks'])
const cmp = (a, b) => a < b ? -1 : a > b ? 1 : 0
const documentBytes = document => Buffer.from(`${JSON.stringify(document, null, 2)}\n`)
const validStamp = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value

// This is exactly the signing payload used by the current Ed25519 signer.
export const nativeRegistrySigningBytes = document => Buffer.from(stableStringify(document))

function finalizedArtifacts(artifactsRoot, sdk) {
  const root = safeAbsolute(artifactsRoot)
  need(fs.existsSync(root) && fs.lstatSync(root).isDirectory(), 'NATIVE_ARTIFACT_STORE_MISSING')
  const packages = []
  for (const entry of fs.readdirSync(root, { withFileTypes: true }).sort((a, b) => cmp(a.name, b.name))) {
    const directory = contained(root, entry.name)
    need(entry.isDirectory() && !entry.isSymbolicLink(), 'INVALID_NATIVE_ARTIFACT_PACKAGE_DIRECTORY')
    if (metadataDirectories.has(entry.name)) { walkFiles(directory); continue }
    // Also rejects portable-path aliases and invalid package IDs before reads.
    artifactRelative(entry.name, '0.0.0')
    const versions = [], seenVersions = new Set()
    for (const versionEntry of fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => cmp(a.name, b.name))) {
      const relative = artifactRelative(entry.name, versionEntry.name), versionDirectory = contained(root, relative)
      need(versionEntry.isDirectory() && !versionEntry.isSymbolicLink(), 'INVALID_NATIVE_ARTIFACT_VERSION_DIRECTORY')
      need(!seenVersions.has(versionEntry.name.toLowerCase()), 'NATIVE_ARTIFACT_VERSION_CASE_COLLISION')
      seenVersions.add(versionEntry.name.toLowerCase())
      const verified = verifyArtifact(versionDirectory, { expectedSdk: sdk }), descriptor = verified.descriptor
      need(descriptor.id === entry.name && descriptor.version === versionEntry.name, 'NATIVE_ARTIFACT_PATH_IDENTITY_MISMATCH')
      const raw = JSON.parse(verified.resources.get(descriptor.manifest.path))
      const manifest = raw.schemaVersion === 3 ? normalizeManifestV3(raw) : parseLegacyManifest(raw, { source: 'package' })
      assertPackageAdmission(raw, manifest)
      versions.push({
        version: descriptor.version,
        artifactPath: relative,
        artifactDigest: descriptor.digest,
        artifactDescriptor: { path: `${relative}/artifact.json`, bytes: verified.descriptorBytes.length, sha256: sha256(verified.descriptorBytes) },
        runtimeContentSha256: descriptor.runtimeContentSha256,
        manifestSchemaVersion: descriptor.manifest.schemaVersion,
        manifest,
        sdk: descriptor.sdk,
        dependencies: { ...descriptor.dependencies, lock: descriptor.dependencies.lockPath ? JSON.parse(verified.resources.get(descriptor.dependencies.lockPath)) : null },
        license: descriptor.license,
        licenseFiles: descriptor.licenseFiles,
        noticeFiles: descriptor.noticeFiles,
        files: descriptor.files.map(row => ({ ...row, artifactPath: `${relative}/files/${row.path}` })),
      })
    }
    need(versions.length > 0, 'NATIVE_ARTIFACT_PACKAGE_HAS_NO_VERSIONS')
    packages.push({ id: entry.name, versions })
  }
  need(packages.length > 0, 'NATIVE_REGISTRY_HAS_NO_ARTIFACTS')
  return packages
}

export function buildNativeRegistry({ artifactsRoot, outputFile, check = false } = {}) {
  need(typeof artifactsRoot === 'string' && artifactsRoot.length > 0, 'EXPLICIT_NATIVE_ARTIFACT_STORE_REQUIRED')
  need(typeof outputFile === 'string' && outputFile.length > 0, 'EXPLICIT_NATIVE_REGISTRY_OUTPUT_REQUIRED')
  const root = safeAbsolute(artifactsRoot), target = safeAbsolute(outputFile), relativeOutput = path.relative(root, target)
  need(relativeOutput && (path.isAbsolute(relativeOutput) || relativeOutput === '..' || relativeOutput.startsWith(`..${path.sep}`)), 'NATIVE_REGISTRY_OUTPUT_MUST_BE_OUTSIDE_ARTIFACT_STORE')
  const sdk = sdkBinding(), packages = finalizedArtifacts(root, sdk)
  const core = { format: NATIVE_REGISTRY_FORMAT, sdk, packages }
  let previous = null, previousBytes = null
  if (fs.existsSync(target)) {
    previousBytes = readRegular(target, NATIVE_REGISTRY_MAX_BYTES)
    try { previous = JSON.parse(previousBytes) } catch { need(!check, 'NATIVE_REGISTRY_NOT_JSON') }
  }
  if (check) need(previous, 'NATIVE_REGISTRY_NOT_BUILT')
  const sameContent = previous && canonical({ ...previous, generatedAt: undefined }) === canonical(core)
  if (check) need(sameContent && validStamp(previous.generatedAt), 'NATIVE_REGISTRY_DRIFT')
  const generatedAt = sameContent && validStamp(previous.generatedAt) ? previous.generatedAt : new Date().toISOString()
  const document = { format: core.format, generatedAt, sdk, packages }, bytes = documentBytes(document)
  need(bytes.length <= NATIVE_REGISTRY_MAX_BYTES, 'NATIVE_REGISTRY_SIZE_LIMIT')
  const summary = { path: target, digest: sha256(nativeRegistrySigningBytes(document)), generatedAt, packages: packages.length, versions: packages.reduce((sum, row) => sum + row.versions.length, 0), bytes: bytes.length }
  if (check) {
    need(previousBytes.equals(bytes), 'NATIVE_REGISTRY_SERIALIZATION_DRIFT')
    return { ...summary, status: 'CHECKED', readOnly: true, document }
  }
  if (previousBytes?.equals(bytes)) return { ...summary, status: 'UNCHANGED', document }
  // All artifacts have passed before a target directory or temporary file exists.
  fs.mkdirSync(path.dirname(target), { recursive: true })
  const temporary = safeAbsolute(`${target}.${crypto.randomUUID()}.tmp`)
  try {
    fs.writeFileSync(temporary, bytes, { flag: 'wx' })
    need(readRegular(temporary, NATIVE_REGISTRY_MAX_BYTES).equals(bytes), 'NATIVE_REGISTRY_STAGING_DRIFT')
    safeAbsolute(target)
    fs.renameSync(temporary, target)
  } finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary) }
  return { ...summary, status: 'BUILT', document }
}

export function runNativeRegistryCLI(argv = process.argv.slice(2)) {
  const options = {}, seen = new Set()
  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index]
    if (flag === '--help') return { usage: 'node scripts/artifact-lib/native-registry.mjs --artifacts DIR --out FILE.json [--check]', signing: 'node scripts/sign-registry.mjs --registry FILE.json --key PEM_OUTSIDE_REPOSITORY', check: 'read-only; missing, drifted, corrupt or unverified artifacts fail' }
    need(!seen.has(flag), `DUPLICATE_ARGUMENT:${flag}`); seen.add(flag)
    if (flag === '--check') options.check = true
    else {
      const fields = { '--artifacts': 'artifactsRoot', '--out': 'outputFile' }
      need(fields[flag] && argv[index + 1] && !argv[index + 1].startsWith('--'), `INVALID_ARGUMENT:${flag}`)
      options[fields[flag]] = path.resolve(argv[++index])
    }
  }
  const { document, ...result } = buildNativeRegistry(options)
  return result
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { console.log(JSON.stringify(runNativeRegistryCLI(), null, 2)) }
  catch (error) { console.error(JSON.stringify({ mechanism: 'F06-native-registry', status: 'FAIL', error: error.message })); process.exitCode = 1 }
}
