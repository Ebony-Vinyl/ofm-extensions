import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { buildPackage, buildPackages, need } from './index.mjs'

export function runBuildCLI(argv = process.argv.slice(2)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
  const options = { packagesRoot: path.join(root, 'packages'), artifactsRoot: path.join(root, 'artifacts'), packageIds: [], check: false }
  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index]
    if (flag === '--check') options.check = true
    else if (['--source', '--packages-root', '--out', '--package'].includes(flag)) {
      need(argv[index + 1] && !argv[index + 1].startsWith('--'), `MISSING_ARGUMENT:${flag}`)
      const value = argv[++index]
      if (flag === '--source') options.sourceDirectory = path.resolve(value)
      if (flag === '--packages-root') options.packagesRoot = path.resolve(value)
      if (flag === '--out') options.artifactsRoot = path.resolve(value)
      if (flag === '--package') options.packageIds.push(value)
    } else if (flag === '--help') {
      return { usage: 'node scripts/build-artifacts.mjs [--source PACKAGE_DIR | --packages-root DIR --package ID ...] [--out ARTIFACT_STORE] [--check]',
        buildSpec: 'ofm-build.json: {schemaVersion:1, files:[all regular package files including ofm-plugin.json/ofm-build.json], licenseFiles:[...], noticeFiles:[...], dependencyLock?:relativePath}',
        artifact: '<store>/<id>/<version>/artifact.json + files/**; same version is immutable; no package code is executed',
        check: 'read-only; missing artifacts, changed source or changed SDK return nonzero; no registry or profile is generated',
      }
    } else throw new Error(`UNKNOWN_ARGUMENT:${flag}`)
  }
  need(!options.sourceDirectory || options.packageIds.length === 0, 'SOURCE_AND_PACKAGE_SELECTION_CONFLICT')
  // Old single-file adapters remain in the signed legacy registry. The native
  // builder defaults to directories carrying an explicit multi-file build spec.
  if (!options.packageIds.length) options.packageIds = fs.readdirSync(options.packagesRoot).filter(id => fs.existsSync(path.join(options.packagesRoot, id, 'ofm-build.json'))).sort()
  if (options.sourceDirectory) delete options.packageIds
  const artifacts = options.sourceDirectory ? [buildPackage(options)] : buildPackages(options)
  return { mechanism: 'F06', fixture: 'determined by caller source; no behavioral acceptance', artifacts, acceptance: 'NOT_RUN' }
}
