import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

async function fixture(t, { scope = false, exitCode = 0 } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ofm checker '))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const extensionsRoot = path.join(root, 'extensions')
  const hostRoot = path.join(root, 'host')
  await fs.mkdir(path.join(extensionsRoot, 'scripts'), { recursive: true })
  await fs.mkdir(path.join(hostRoot, 'scripts'), { recursive: true })
  const script = path.join(extensionsRoot, 'scripts', 'check-packages.mjs')
  await fs.copyFile(new URL('../scripts/check-packages.mjs', import.meta.url), script)
  // The host is a separate repository. Exercise the real CLI/subprocess boundary
  // without requiring that repository, its private evidence, or any accounts.
  await fs.writeFile(path.join(hostRoot, 'scripts', 'ofm-check.mjs'),
    `console.log(JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() })); process.exitCode = ${exitCode}\n`)
  if (scope) {
    const directory = path.join(extensionsRoot, 'catalog', 'ofm-market-01')
    await fs.mkdir(directory, { recursive: true })
    await fs.writeFile(path.join(directory, 'scope.json'), JSON.stringify({
      inventories: { 'registry-map.json': [
        { decision: 'IMPLEMENT', targetPackageId: 'example-provider', kind: 'provider' },
        { decision: 'IMPLEMENT', targetPackageId: 'example-enhancement', kind: 'enhancement' },
        { decision: 'EXCLUDE', targetPackageId: 'excluded-provider', kind: 'provider' },
      ] },
    }))
  }
  const run = args => spawnSync(process.execPath, [script, '--host-root', hostRoot, ...args], {
    cwd: root, encoding: 'utf8', timeout: 10000, windowsHide: true,
  })
  return { root, hostRoot, extensionsRoot, run }
}

test('--list reaches the host from a clean clone without generated scope.json', async t => {
  const f = await fixture(t)
  const result = f.run(['--list'])
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), {
    args: ['--extensions-root', f.extensionsRoot, '--list'], cwd: f.hostRoot,
  })
})

test('--all forwards fixtures and resolved evidence paths without generated scope.json', async t => {
  const f = await fixture(t)
  const result = f.run(['--all', '--fixtures', '--evidence-root', 'evidence files', '--report-dir', 'report files'])
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout).args, [
    '--extensions-root', f.extensionsRoot, '--all', '--fixtures',
    '--evidence-root', path.join(f.root, 'evidence files'), '--report-dir', path.join(f.root, 'report files'),
  ])
})

test('--all preserves the host failure exit code without generated scope.json', async t => {
  const f = await fixture(t, { exitCode: 7 })
  const result = f.run(['--all'])
  assert.equal(result.status, 7, result.stderr)
})

test('single-package checks retain inventory selection and kind routing', async t => {
  const f = await fixture(t, { scope: true })
  for (const [id, kind] of [['example-provider', 'provider'], ['example-enhancement', 'enhancement']]) {
    const result = f.run(['--package', id, '--fixtures'])
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(JSON.parse(result.stdout).args, [
      '--extensions-root', f.extensionsRoot, '--scope', kind, '--package', id, '--fixtures',
    ])
  }
  const excluded = f.run(['--package', 'excluded-provider'])
  assert.equal(excluded.status, 2)
  assert.equal(excluded.stdout, '')
  assert.match(JSON.parse(excluded.stderr).error, /unknown or excluded package/)
})

test('invalid mode combinations fail before launching the host', async t => {
  const f = await fixture(t)
  for (const args of [['--list', '--all'], ['--list', '--fixtures'], ['--list', '--list']]) {
    const result = f.run(args)
    assert.equal(result.status, 2)
    assert.equal(result.stdout, '')
    assert.equal(JSON.parse(result.stderr).status, 'FAIL')
  }
})
