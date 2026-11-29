#!/usr/bin/env node
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { runBuildCLI } from './artifact-lib/cli.mjs'
export { buildPackage, buildPackages, verifyArtifact, preparePackage, sdkBinding, runtimeBinding, ARTIFACT_FORMAT, MAX_FILES, MAX_FILE_BYTES, MAX_TOTAL_BYTES } from './artifact-lib/index.mjs'
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { console.log(JSON.stringify(runBuildCLI(), null, 2)) }
  catch (error) { console.error(JSON.stringify({ mechanism: 'F06', status: 'FAIL', error: error.message })); process.exitCode = 1 }
}
