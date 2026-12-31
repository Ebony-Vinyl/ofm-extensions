#!/usr/bin/env node
// Acceptance orchestration uses the host authority, not a second parser.
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const extensionsRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const options = { hostRoot: path.resolve(extensionsRoot, '../dsh-our-free-model') }
const seen = new Set()
try {
  for (let index = 2; index < process.argv.length; index++) {
    const flag = process.argv[index]
    if (seen.has(flag)) throw new Error(`duplicate argument: ${flag}`)
    seen.add(flag)
    if (['--list', '--all', '--fixtures'].includes(flag)) options[flag.slice(2)] = true
    else if (['--host-root', '--package', '--evidence-root', '--report-dir'].includes(flag)) {
      const value = process.argv[++index]
      if (!value || value.startsWith('--')) throw new Error(`missing value: ${flag}`)
      options[flag.slice(2)] = value
    } else throw new Error(`unknown argument: ${flag}`)
  }
  if (options['host-root']) options.hostRoot = path.resolve(options['host-root'])
  if ([options.list, options.all, !!options.package].filter(Boolean).length !== 1) throw new Error('select exactly one of --list, --all or --package')
  if (options.list && options.fixtures) throw new Error('--fixtures requires an execution target')
  let args = [path.join(options.hostRoot, 'scripts', 'ofm-check.mjs'), '--extensions-root', extensionsRoot]
  if (options.list) args.push('--list')
  else if (options.all) args.push('--all')
  else {
    const scopePath = path.join(extensionsRoot, 'catalog', 'ofm-market-01', 'scope.json')
    const scope = JSON.parse(fs.readFileSync(scopePath, 'utf8'))
    const packages = scope.inventories['registry-map.json'].filter(row => row.decision === 'IMPLEMENT')
    const target = packages.find(row => row.targetPackageId === options.package)
    if (!target) throw new Error(`unknown or excluded package: ${options.package}`)
    args.push('--scope', target.kind === 'provider' ? 'provider' : 'enhancement', '--package', target.targetPackageId)
  }
  if (options.fixtures) args.push('--fixtures')
  for (const name of ['evidence-root', 'report-dir']) if (options[name]) args.push(`--${name}`, path.resolve(options[name]))
  const child = spawn(process.execPath, args, { cwd: options.hostRoot, shell: false, windowsHide: true, stdio: 'inherit' })
  const terminate = () => {
    if (!child.pid) return
    if (process.platform === 'win32') {
      const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { shell: false, windowsHide: true, stdio: 'ignore' })
      killer.on('error', () => child.kill())
    } else child.kill('SIGTERM')
  }
  const timer = setTimeout(terminate, 30 * 60 * 1000)
  process.once('SIGINT', terminate); process.once('SIGTERM', terminate)
  child.on('error', error => { clearTimeout(timer); console.error(JSON.stringify({ status: 'FAIL', error: error.message })); process.exitCode = 1 })
  child.on('exit', code => { clearTimeout(timer); process.exitCode = code ?? 1 })
} catch (error) { console.error(JSON.stringify({ status: 'FAIL', error: error.message })); process.exitCode = 2 }
