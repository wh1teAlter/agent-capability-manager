import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { marker, populate, put, temp } from './fixture.ts'

const project = fileURLToPath(new URL('..', import.meta.url))
const { root, home, clean } = temp()
const prefix = join(root, 'fresh prefix')
const env = {
  HOME: root, PATH: process.env.PATH, TMPDIR: root,
  npm_config_cache: join(root, 'cache'), npm_config_update_notifier: 'false',
}

function run(file, args, cwd = prefix, extra = {}) {
  const result = spawnSync(file, args, { cwd, env: { ...env, ...extra }, encoding: 'utf8', timeout: 30000 })
  if (result.error) throw result.error
  assert.equal(result.status, 0, result.stderr)
  assert.ok(!result.stdout.includes(marker))
  return result.stdout
}

try {
  mkdirSync(prefix)
  assert.deepEqual(readdirSync(prefix), [])
  const [pkg] = JSON.parse(run('npm', [
    'pack', '--offline', '--ignore-scripts', '--json', '--pack-destination', root,
  ], project))
  assert.ok(pkg.files.every(f => /^(dist\/[^/]+\.([t]s|js)|package\.json|README\.md|docs\/reference\.md|THIRD_PARTY_NOTICES\.md)$/.test(f.path)))
  assert.ok(pkg.files.some(f => f.path === 'docs/reference.md'))
  const archive = join(root, pkg.filename)
  const flags = ['--offline', '--ignore-scripts']
  const npmGlobal = join(root, 'npm-global')
  run('npm', ['install', '-g', '--prefix', npmGlobal, ...flags, '--no-audit', '--no-fund', archive])
  const pnpmHome = join(root, 'pnpm')
  const pnpmBin = join(pnpmHome, 'bin')
  mkdirSync(pnpmBin, { recursive: true })
  run('pnpm', ['add', '-g', ...flags, archive], prefix, {
    PNPM_HOME: pnpmHome, PATH: `${pnpmBin}:${env.PATH}`,
  })
  for (const dir of [join(npmGlobal, 'bin'), pnpmBin]) {
    const acm = join(dir, 'acm')
    assert.equal(run(acm, ['--version']).trim(), pkg.version)
    assert.equal(JSON.parse(run(acm, ['scan', '--home', home, '--json'])).status, 'empty')
  }
  run('npm', ['install', '--prefix', prefix, ...flags, '--no-audit', '--no-fund', archive])
  const manifest = JSON.parse(readFileSync(join(prefix, 'node_modules', pkg.name, 'package.json'), 'utf8'))
  assert.ok(!manifest.private, 'The package must be publishable to npm')
  const bin = join(prefix, 'node_modules/.bin/acm')
  assert.equal(run(bin, ['--version']).trim(), pkg.version)
  const command = (...args) => JSON.parse(run(bin, [...args, '--json']))
  assert.equal(command('scan', '--home', home).status, 'empty')
  populate(home)
  put(home, '.orca/bots/local/bot.json', { name: 'Demo Bot', agent: 'codex', own: [{ command: marker }] })
  put(home, '.orca/bots/local/skills/outline/SKILL.md', marker)
  put(home, '.claude/skills/metadata/SKILL.md', '---\nname: metadata\ndescription: ' + marker + '\n---\nDemo\n')
  const snapshot = command('scan', '--home', home, '--save', 'snapshot.json')
  assert.equal(snapshot.summary.orca.bots, 1)
  assert.equal(snapshot.summary.orca.roleSkills, 1)
  assert.equal(snapshot.summary.orca.own, null)
  assert.equal(snapshot.summary.clients.antigravity.routed, 1)
  assert.equal(command('list', '--snapshot', 'snapshot.json', '--via', 'route').count, 3)
  assert.equal(command('doctor', '--home', home).count, 0)
  assert.equal(command('diff', 'snapshot.json', '--home', home).changed, false)
  assert.match(run(bin, ['report', '--snapshot', 'snapshot.json']), /^<!doctype html>/)
  const guard = ['--permission', '--allow-fs-read=*', '--import', join(project, 'test/guard.mjs')]
  const debug = { HOME: home, LOG_TOKENS: '0', LOG_STREAM: '1', ORCA_CLI_COMMAND: marker, ORCA_ENVIRONMENT: marker }
  const offline = (...args) => run(process.execPath, [...guard, bin, ...args], prefix, debug)
  assert.deepEqual(JSON.parse(offline('scan', '--json')), snapshot)
  assert.equal(JSON.parse(offline('list', '--bot', 'Demo Bot', '--json')).count, 2)
  assert.equal(JSON.parse(offline('doctor', '--json')).count, 0)
  assert.equal(JSON.parse(offline('diff', 'snapshot.json', '--json')).changed, false)
  assert.match(offline('report'), /^<!doctype html>/)
  assert.equal(JSON.parse(offline('scan', '--no-orca', '--json')).summary.orca.bots, null)
  const consumer = `import assert from 'node:assert/strict'
const globals = [console.log, console.warn, console.error, process.stdout.write, process.env]
const { scan, diff, report, loadSnapshot } = await import('agent-capability-manager')
const a = scan({ home: process.argv[2] })
const b = loadSnapshot('snapshot.json')
if (diff(a, b).changed || !report(b).includes('Content-Security-Policy')) throw new Error('API mismatch')
assert.deepEqual([console.log, console.warn, console.error, process.stdout.write, process.env], globals)
assert.equal(process.env.LOG_TOKENS, '0')
assert.equal(process.env.LOG_STREAM, '1')
`
  writeFileSync(join(prefix, 'consumer.mjs'), consumer)
  assert.equal(run(process.execPath, [...guard, 'consumer.mjs', home], prefix, debug), '')
  writeFileSync(join(prefix, 'types.mts'), `import { scan, list, type Snapshot } from 'agent-capability-manager'
const s: Snapshot = scan({ home: 'sample' })
const count: number = list(s, { client: 'codex' }).count
`)
  run(process.execPath, [join(project, 'node_modules/typescript/bin/tsc'), '--noEmit', '--strict',
    '--module', 'nodenext', '--target', 'es2023', 'types.mts'])
  put(home, '.claude/skills/added/SKILL.md', 'New instructions')
  const filtered = command('diff', 'snapshot.json', '--home', home, '--client', 'codex')
  assert.equal(filtered.changed, false)
  writeFileSync(join(prefix, 'client.mjs'), `import assert from 'node:assert/strict'
import { diff, scan, loadSnapshot } from 'agent-capability-manager'
const old = loadSnapshot('snapshot.json')
const now = scan({ home: process.argv[2] })
assert.equal(diff(old, now, { client: 'codex' }).changed, false)
assert.equal(diff(old, now, { client: 'claude' }).added[0].name, 'added')`)
  run(process.execPath, [...guard, 'client.mjs', home])
  const sha = createHash('sha256').update(readFileSync(archive)).digest('hex')
  console.log(`${process.version} OK · ${pkg.filename} · ${pkg.size} bytes · sha256 ${sha}`)
  console.log('Offline npm and pnpm global installs, npm local install, five commands, ESM and TypeScript declarations passed.')
  console.log('No child, network or write access needed by the five commands or ESM. YAML output clean.')
} finally {
  clean()
}
