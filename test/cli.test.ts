import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { diff, doctor, list, report, scan } from '../src/index.js'
import { library, link, marker, populate, put, temp } from './fixture.js'

let dir: ReturnType<typeof temp>
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url))

beforeEach(() => {
  dir = temp()
  populate(dir.home)
  // Trap any accidental merge of the process home with the explicit sample.
  put(dir.root, '.claude.json', { mcpServers: { hostSentinel: {} } })
})
afterEach(() => dir.clean())

function run(exit: number, ...args: string[]) {
  return runWith({}, exit, ...args)
}

function runWith(env: Record<string, string>, exit: number, ...args: string[]) {
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd: dir.root, encoding: 'utf8', timeout: 8000,
    env: { HOME: dir.root, PATH: process.env.PATH, ...env },
  })
  expect(result.error).toBeUndefined()
  expect(result.status, result.stderr || result.stdout.slice(0, 200)).toBe(exit)
  expect(result.stdout + result.stderr).not.toContain(marker)
  expect(result.stdout + result.stderr).not.toContain('hostSentinel')
  expect(result.stdout + result.stderr).not.toContain(dir.root)
  return result
}

test('help uses private no-overwrite output options for all saved examples', () => {
  const help = ['--help', 'scan', 'report'].map(part =>
    run(0, ...(part === '--help' ? [part] : [part, '--help'])).stdout).join('\n')
  expect(help).not.toMatch(/^\s*acm .*\s>\s/m)
  expect(help).toContain('scan --save before.json')
  expect(help).toContain('report --snapshot before.json -o before.html')
})

test('partial registry counts are distinguished from a healthy empty library', () => {
  const home = join(dir.root, 'library-only')
  for (const [skills, rc] of [[[], 0], ['bad structure', 3], [[{ name: 'draft', agents: 'codex' }], 3]] as const) {
    put(home, '.config/magpie/library.json', { skills })
    for (const command of ['scan', 'report']) {
      expect(run(rc, command, '--home', home).stdout.includes('登记信息不完整')).toBe(rc === 3)
    }
  }
})

test('no-orca cannot silently imply that saved snapshots have been redacted', () => {
  const { home } = dir
  put(home, '.orca/bots/local/bot.json', { name: 'Local Reviewer', agent: 'codex' })
  json(0, 'scan', '--home', home, '--save', 'bots.json')
  for (const action of ['list', 'doctor', 'report']) {
    expect(json(2, action, '--snapshot', 'bots.json', '--no-orca').code).toBe('OPTIONS')
  }
  expect(json(2, 'diff', 'bots.json', 'bots.json', '--no-orca').code).toBe('OPTIONS')
  expect(json(1, 'diff', 'bots.json', '--home', home, '--no-orca').removed[0].name).toBe('Local Reviewer')
})

test('YAML debug environment cannot write ahead of JSON, HTML or explicit file output', () => {
  const { home, root } = dir
  const canary = '<em>' + marker + '</em>'
  put(home, '.claude/skills/trace/SKILL.md', '---\nname: trace\nmetadata:\n  note: "' + canary + '"\n---\n' + marker)
  const normal = run(0, 'report', '--home', home).stdout
  const snapshot = json(0, 'scan', '--home', home)
  for (const key of ['LOG_STREAM', 'LOG_TOKENS']) {
    const env = { [key]: key === 'LOG_STREAM' ? '1' : '0' }
    const scan = runWith(env, 0, 'scan', '--home', home, '--json')
    expect(scan.stderr).toBe('')
    expect(JSON.parse(scan.stdout)).toEqual(snapshot)
    const html = runWith(env, 0, 'report', '--home', home)
    expect(html.stdout).toBe(normal)
    expect(html.stderr).toBe('')
    const saved = runWith(env, 0, 'report', '--home', home, '-o', key + '.html')
    expect(saved.stderr + saved.stdout).toBe('')
    expect(readFileSync(join(root, key + '.html'), 'utf8')).toBe(normal)
  }
})

test('a single native client supports all five commands without a manager or team files', () => {
  const home = join(dir.root, 'native')
  put(home, '.codex/config.toml', '[mcp_servers.local]\ncommand = "never-run"')
  const path = '.codex/skills/outline/SKILL.md'
  put(home, path, 'Make an outline.')
  const s = json(0, 'scan', '--home', home, '--save', 'native.json')
  expect(s.status).toBe('complete')
  expect(s.sources).toContainEqual(expect.objectContaining({ client: 'magpie', status: 'absent' }))
  expect(s.summary.clients.codex).toMatchObject({ readable: 1, mcp: 1 })
  expect(run(0, 'scan', '--home', home).stdout).not.toMatch(/Magpie|登记目标/)
  expect(json(0, 'list', '--home', home, '--kind', 'skill').entries)
    .toMatchObject([{ name: 'outline', client: 'codex', via: 'direct', state: 'readable' }])
  expect(json(0, 'doctor', '--home', home).count).toBe(0)
  expect(run(0, 'doctor', '--home', home).stdout).not.toMatch(/magpie|Orca|absent/i)
  expect(run(0, 'doctor', '--home', home, '--client', 'magpie').stdout).toContain('absent  magpie')
  const html = run(0, 'report', '--snapshot', 'native.json').stdout
  expect(html).toContain('Codex 可读技能<b>1</b>')
  expect(html).not.toContain('登记目标')
  put(home, path, 'Revised instructions.')
  expect(json(1, 'diff', 'native.json', '--home', home, '--client', 'codex').modified)
    .toMatchObject([{ fields: ['sha256'] }])

  put(home, '.config/magpie/library.json', '{')
  expect(run(3, 'scan', '--home', home).stdout).toContain('Magpie 清单读取失败')
  expect(json(3, 'list', '--home', home, '--client', 'codex').count).toBe(2)
})

test('diff separates Claude shortcuts and routes from Magpie registrations across saved scans', () => {
  const home = join(dir.root, 'distribution')
  const config = '.config/magpie/library.json'
  const router = '.claude/skills/magpie-skills'
  const name = 'draft'
  const ref = `~/${router}/.skills/${name}/SKILL.md`
  const beforeIndex = '# Skills\n'
  const afterIndex = beforeIndex + ref + '\n'
  const before = 'before.json'
  const after = 'after.json'

  // Keep both sources present so the only modification is the index fingerprint.
  mkdirSync(join(home, router, '.skills'), { recursive: true })
  mkdirSync(join(home, '.claude/commands'))
  put(home, config, { skillRouter: true, skills: [] })
  put(home, router + '/SKILL.md', beforeIndex)
  put(home, '.codex/skills/local/SKILL.md', 'Local')
  run(0, 'scan', '--home', home, '--save', before)

  put(home, config, { skillRouter: true, skills: [{ name, agents: ['claude'] }] })
  put(home, `${library}/${name}/SKILL.md`, 'Draft')
  link(home, `${router}/.skills/${name}`, `${library}/${name}`)
  put(home, router + '/SKILL.md', afterIndex)
  put(home, `.claude/commands/${name}.md`, 'Read ' + ref)
  run(0, 'scan', '--home', home, '--save', after)

  const args = ['diff', before, after]
  const all = json(1, ...args)
  const claude = json(1, ...args, '--client', 'claude')
  const empty = { added: [], removed: [], modified: [] }
  const index = (content: string) => ({
    client: 'claude', via: 'router', name: 'magpie-skills', sha256: createHash('sha256').update(content).digest('hex'),
  })
  expect(claude).toMatchObject({
    changed: true, removed: [], sources: empty, issues: empty,
    added: [
      { client: 'claude', via: 'shortcut', name, state: 'readable' },
      { client: 'claude', via: 'route', name, state: 'readable' },
    ],
    modified: [{ before: index(beforeIndex), after: index(afterIndex), fields: ['sha256'] }],
  })
  const magpie = json(1, ...args, '--client', 'magpie')
  expect(magpie).toMatchObject({
    changed: true, removed: [], modified: [], sources: empty, issues: empty,
    added: [{ client: 'magpie', via: 'library', name, state: 'registered', targets: ['claude'] }],
  })
  expect(all).toEqual({ ...claude, added: [...claude.added, ...magpie.added] })
  expect(json(1, 'diff', after, before, '--client', 'claude')).toMatchObject({
    changed: true, added: [], removed: claude.added,
    modified: [{ before: index(afterIndex), after: index(beforeIndex), fields: ['sha256'] }],
  })
  for (const client of ['codex', 'antigravity', 'orca']) {
    expect(json(0, ...args, '--client', client)).toEqual({
      schemaVersion: 1, type: 'diff', status: 'complete', beforeStatus: 'complete', afterStatus: 'complete',
      changed: false, ...empty, sources: empty, issues: empty,
    })
  }
  const text = run(0, ...args, '--client', 'codex').stdout
  expect(text).toContain('比较范围  codex')
  expect(text).toContain('无观察差异')
  expect(text).toContain('记录新增 0 · 移除 0 · 修改 0')
  expect(text).not.toContain(name)
})

test('both diff modes filter entries, sources and diagnostics by their own client', () => {
  const home = join(dir.root, 'distribution')
  put(home, '.config/magpie/library.json', {})
  run(0, 'scan', '--home', home, '--save', 'before.json')
  put(home, '.config/magpie/library/skills/draft/SKILL.md', 'Draft')
  put(home, '.config/magpie/library.json', { skills: [{ name: 'draft', agents: ['claude', 'codex'] }] })
  for (const client of ['claude', 'codex']) put(home, `.${client}/skills/local/SKILL.md`, 'Local')
  run(0, 'scan', '--home', home, '--save', 'after.json')
  const args = ['diff', 'before.json', '--client', 'codex']
  const delta = json(1, ...args, 'after.json')
  expect(json(1, ...args, '--home', home)).toEqual(delta)
  expect(delta).toMatchObject({
    changed: true, added: [{ client: 'codex', name: 'local' }], removed: [], modified: [],
    sources: { added: [], removed: [], modified: [{
      before: { client: 'codex', status: 'absent' }, after: { client: 'codex', status: 'read' }, fields: ['status'],
    }] },
    issues: { added: [{ client: 'codex', code: 'UNDELIVERED', name: 'draft' }], removed: [], modified: [] },
  })
  const text = run(1, ...args, '--home', home).stdout
  expect(text).toBe(run(1, ...args, 'after.json').stdout)
  expect(text).toContain('+ codex  skill  local')
  expect(text).toContain('~ codex  ~/.codex/skills  absent → read')
  expect(text).toContain('UNDELIVERED  codex  draft')
  expect(text).not.toContain('claude')
  expect(text).not.toContain('+ magpie')
  expect(json(0, 'diff', 'before.json', '--home', home, '--client', 'antigravity').changed).toBe(false)
})

test('both forms of CLI diff expose backend overrides, and doctor can locate every Codex version', () => {
  const { home } = dir
  const settings = '.config/magpie/library.json'
  put(home, settings, { mcpHub: true, mcp: [{ name: 'svc', agents: ['codex'] }] })
  run(0, 'scan', '--home', home, '--save', 'shared.json')
  put(home, settings, { mcpHub: true, mcp: [{ name: 'svc', agents: ['codex'], hub: 'direct' }] })
  run(0, 'scan', '--home', home, '--save', 'direct.json')
  const delta = json(1, 'diff', 'shared.json', 'direct.json')
  expect(delta).toEqual(json(1, 'diff', 'shared.json', '--home', home))
  expect(delta.modified[0].fields).toContain('routing')
  expect(run(0, 'list', '--snapshot', 'direct.json').stdout).toContain('分发 direct')
  put(home, '.agents/skills/demo/SKILL.md', 'Version 1')
  put(home, '.codex/skills/demo/SKILL.md', 'Version 2')
  link(home, '.claude/skills/demo', '.codex/skills/demo')
  expect(json(1, 'doctor', '--home', home, '--client', 'codex', '--name', 'demo').count).toBe(2)
  for (const alias of ['alpha', 'beta']) {
    put(home, '.claude/skills/' + alias + '/SKILL.md', '---\nname: common\n---\n' + alias)
  }
  expect(json(0, 'list', '--home', home, '--name', 'common').count).toBe(2)
})

test('an additional failed manifest row is visible in saved snapshots, filtered doctor, both diffs and HTML', () => {
  const home = join(dir.root, 'absent-clients')
  put(home, '.gemini/config/skills/local/SKILL.md', 'Local')
  const entries = [{ path: '~/.claude/skills', include_only: ['magpie-skills'] }]
  const capture = (file: string) => {
    put(home, '.gemini/config/skills.json', { entries })
    const s = json(3, 'scan', '--home', home, '--save', file)
    expect(s.status).toBe('partial')
    expect(s.entries).toMatchObject([{ name: 'local', state: 'readable' }])
    return s
  }
  const before = capture('one.json')
  entries.push({ path: '~/.codex/skills', include_only: ['extra'] })
  const after = capture('two.json')
  expect(before.issues).toHaveLength(1)
  expect(after.issues).toHaveLength(2)
  const filter = ['--client', 'antigravity', '--name', 'extra']
  const check = json(3, 'doctor', '--snapshot', 'two.json', ...filter)
  expect(check.issues).toMatchObject([{ code: 'MANIFEST_MISSING', name: 'extra', level: 'error' }])
  expect(json(3, 'doctor', '--home', home, ...filter)).toEqual(check)
  const delta = json(3, 'diff', 'one.json', 'two.json')
  expect(delta).toEqual(json(3, 'diff', 'one.json', '--home', home))
  expect(delta).toMatchObject({ changed: true, issues: { added: check.issues, removed: [] } })
  const location = check.issues[0].location
  expect(run(3, 'diff', 'one.json', 'two.json').stdout).toContain(location)
  expect(run(3, 'report', '--snapshot', 'two.json').stdout).toContain(location)
  expect(run(3, 'report', '--snapshot', 'one.json').stdout).not.toContain(location)
})

test('local suspension and unrelated service errors stay distinct in saved and live CLI comparisons', () => {
  const home = join(dir.root, 'suspension')
  const settings = '.config/magpie/library.json'
  const draft = { name: 'draft', agents: ['claude'] }
  put(home, '.config/magpie/library/skills/draft/SKILL.md', 'Draft')
  put(home, settings, { skills: [{ ...draft, offHere: true }], mcp: null })
  const off = json(0, 'scan', '--home', home, '--save', 'off.json')
  expect(off.issues).toEqual([])
  expect(run(0, 'list', '--snapshot', 'off.json', '--state', 'disabled').stdout).toContain('本机停用')
  expect(run(0, 'report', '--snapshot', 'off.json').stdout).not.toContain('UNDELIVERED')
  put(home, settings, { skills: [draft], mcp: [] })
  run(0, 'scan', '--home', home, '--save', 'on.json')
  const changed = json(1, 'diff', 'off.json', 'on.json')
  expect(changed).toEqual(json(1, 'diff', 'off.json', '--home', home))
  expect(changed.modified).toMatchObject([{ fields: ['offHere', 'state'] }])
  expect(changed.issues.added).toMatchObject([{ code: 'UNDELIVERED', name: 'draft' }])
  expect(json(1, 'diff', 'on.json', 'off.json', '--client', 'claude')).toMatchObject({
    changed: true, added: [], removed: [], modified: [], issues: { removed: changed.issues.added },
  })
  put(home, '.claude.json', { mcpServers: { service: { args: [] } } })
  const filtered = json(3, 'doctor', '--home', home, '--client', 'claude', '--name', 'draft')
  expect(filtered.issues).toMatchObject([{ code: 'UNDELIVERED' }])
  expect(json(3, 'diff', 'on.json', '--home', home).issues).toMatchObject({
    added: [{ code: 'BAD_CONFIG', name: 'service' }], removed: [],
  })
})

function json(exit: number, ...args: string[]) {
  const r = run(exit, ...args, '--json')
  expect(r.stderr).toBe('')
  return JSON.parse(r.stdout)
}

test('URL query and fragment text cannot supply synthetic routes or reach any output format', () => {
  const { home, root } = dir
  const token = 'HiddenQueryValue93'
  const fake = '.skills/' + token + '/SKILL.md'
  put(home, '.config/magpie/skill-router/claude/SKILL.md', [
    '[source](https://invalid.example/open?path=' + fake + ')',
    'https://invalid.example/#' + fake,
    'SKILL.md: \`.skills/outline/SKILL.md\`',
  ].join('\n'))
  for (const args of [['scan', '--json'], ['list'], ['doctor'], ['report'], ['report', '--format', 'text'],
    ['report', '--json'], ['scan', '--save', 'clean.json'], ['report', '-o', 'clean.html']]) {
    const r = run(0, ...args, '--home', home)
    expect(r.stdout + r.stderr).not.toContain(token)
  }
  for (const file of ['clean.json', 'clean.html']) expect(readFileSync(join(root, file), 'utf8')).not.toContain(token)
  expect(json(0, 'list', '--snapshot', 'clean.json', '--via', 'route').count).toBe(3)
})

test('CLI detects transport-only changes in both comparisons and flags invalid native definitions', () => {
  const { home } = dir
  const config = '.codex/config.toml'
  const remote = '.gemini/config/mcp_config.json'
  const url = 'https://invalid.example/rpc?marker=' + marker
  put(home, config, '[mcp_servers.demo]\ncommand = "' + marker + '"')
  put(home, remote, { mcpServers: { demo: { command: marker } } })
  run(0, 'scan', '--home', home, '-o', 'local.json')
  put(home, config, '[mcp_servers.demo]\nurl = "' + url + '"')
  put(home, remote, { mcpServers: { demo: { serverUrl: url } } })
  run(0, 'scan', '--home', home, '-o', 'remote.json')
  const delta = json(1, 'diff', 'local.json', 'remote.json')
  expect(delta).toEqual(json(1, 'diff', 'local.json', '--home', home))
  expect(delta.modified).toMatchObject([
    { fields: ['transport'], after: { client: 'antigravity', transport: 'http' } },
    { fields: ['transport'], after: { client: 'codex', transport: 'http' } },
  ])
  put(home, config, '[mcp_servers.demo]\nargs = []')
  put(home, remote, { mcpServers: { demo: {} } })
  put(home, '.claude.json', { mcpServers: { demo: { url } } })
  expect(json(3, 'doctor', '--home', home).count).toBe(3)
  expect(json(3, 'list', '--home', home, '--via', 'native', '--state', 'invalid').count).toBe(3)
})

function fingerprint(path: string): string {
  const stat = lstatSync(path)
  const content = stat.isDirectory()
    ? readdirSync(path).sort().map(n => [n, fingerprint(join(path, n))])
    : stat.isSymbolicLink() ? readlinkSync(path) : createHash('sha256').update(readFileSync(path)).digest('hex')
  return JSON.stringify([stat.mode, stat.mtimeMs, content])
}

test('the bin and API agree from outside the project, including snapshots, doctor and HTML', () => {
  const { home, root } = dir
  const original = fingerprint(home)
  const s = scan({ home })
  expect(json(0, '--home', home, 'scan', '--save', 'before.json')).toEqual(s)
  expect(JSON.parse(readFileSync(join(root, 'before.json'), 'utf8'))).toEqual(s)
  expect(json(0, 'list', '--snapshot', 'before.json', '--kind', 'mcp', '--client', 'codex'))
    .toEqual(list(s, { kind: 'mcp', client: 'codex' }))
  expect(json(0, 'doctor', '--home', home)).toEqual(doctor(s))
  expect(json(0, 'diff', 'before.json', '--home', home)).toEqual(diff(s, s))
  expect(json(0, 'diff', 'before.json', 'before.json').changed).toBe(false)
  expect(run(0, 'report', '--snapshot', 'before.json', '-o', 'offline.html').stdout).toBe('')
  expect(readFileSync(join(root, 'offline.html'), 'utf8')).toBe(report(s) + '\n')
  expect(run(0, 'report', '--home', home, '--format', 'text').stdout).toContain('未验证运行')
  expect(json(0, 'report', '--home', home)).toEqual(s)
  expect(fingerprint(home)).toBe(original)
  expect(readdirSync(root).sort()).toEqual(['.claude.json', 'before.json', 'isolated home', 'offline.html'])
})

test('text and HTML explain indexed files using only the manifest and logical source', () => {
  const { home } = dir
  const manifest = '.gemini/config/skills.json'
  for (const output of [run(0, 'scan', '--home', home).stdout, report(scan({ home }))]) {
    expect(output).toContain('本机静态盘点')
    expect(output).toContain('Magpie 登记')
    expect(output).toContain('技能登记目标')
    expect(output).toContain('其他可读')
    expect(output).toContain('经索引可读')
    expect(output).toContain('Antigravity 通过清单引用了 Claude Code 目录中的技能索引。')
    expect(output).not.toContain('客户端可见性')
  }
  link(home, 'team/skills', '.claude/skills')
  put(home, manifest, { entries: [{ path: '~/team/skills', include_only: ['magpie-skills'] }] })
  expect(report(scan({ home }))).toContain('Antigravity 通过清单引用了技能索引。')
  put(home, manifest, { entries: [] })
  expect(report(scan({ home }))).not.toContain('通过清单引用')
})

test('distinguishes changes, warnings, source errors and incomplete results', () => {
  const { home } = dir
  run(0, 'scan', '--home', home, '-o', 'before.json')
  link(home, '.codex/skills/gone', '.codex/absent')
  expect(json(1, 'doctor', '--home', home).issues[0].code).toBe('BROKEN_LINK')
  expect(json(0, 'doctor', '--home', home, '--client', 'claude').count).toBe(0)
  expect(json(1, 'diff', 'before.json', '--home', home).changed).toBe(true)
  put(home, '.claude.json', '{' + marker)
  expect(json(3, 'scan', '--home', home, '--save', 'partial.json').status).toBe('partial')
  expect(json(3, 'diff', 'partial.json', 'partial.json').changed).toBe(false)
  expect(json(3, 'doctor', '--snapshot', 'partial.json').status).toBe('partial')
  put(dir.root, 'bad/.claude.json', '{' + marker)
  expect(json(2, 'scan', '--home', 'bad').status).toBe('failed')
})

test('client diff counts source-only changes and keeps global collection failures', () => {
  const { home } = dir
  run(0, 'scan', '--home', home, '--save', 'before.json')
  const args = ['diff', 'before.json', '--home', home, '--client', 'orca']
  const skipped = json(1, ...args, '--no-orca')
  expect(skipped).toMatchObject({ changed: true, added: [], removed: [], modified: [] })
  expect(skipped.sources.modified).toHaveLength(3)
  put(home, '.claude.json', '{' + marker)
  run(3, 'scan', '--home', home, '--save', 'partial.json')
  expect(json(3, ...args)).toMatchObject({
    status: 'partial', beforeStatus: 'complete', afterStatus: 'partial', changed: false,
  })
  expect(run(3, ...args).stdout).toContain('采集完成 → 部分来源失败 · 无观察差异')
  put(dir.root, 'bad/.claude.json', '{' + marker)
  run(2, 'scan', '--home', 'bad', '--save', 'failed.json')
  expect(json(2, 'diff', 'failed.json', 'partial.json', '--client', 'orca')).toMatchObject({
    status: 'failed', beforeStatus: 'failed', afterStatus: 'partial', changed: false,
  })
})

test('never overwrites existing files or symlinks, never leaks invalid input', () => {
  put(dir.root, 'existing', marker)
  symlinkSync('existing', join(dir.root, 'linked'))
  for (const target of ['existing', 'linked']) {
    expect(json(2, 'scan', '--home', dir.home, '--save', target).code).toBe('OUTPUT')
    expect(json(2, 'report', '--home', dir.home, '-o', target).code).toBe('OUTPUT')
  }
  expect(readFileSync(join(dir.root, 'existing'), 'utf8')).toBe(marker)
  expect(json(2, 'diff', 'existing').code).toBe('SNAPSHOT')
  expect(json(2, 'diff', 'existing', '--client', marker).code).toBe('OPTIONS')
  expect(json(2, 'diff', 'existing', '--name', 'draft').code).toBe('OPTIONS')
  expect(json(2, 'diff', 'existing', 'existing', '--home', dir.home, '--client', 'codex').code).toBe('OPTIONS')
  expect(json(2, 'scan', '--home', marker).code).toBe('HOME')
  expect(json(2, 'list', '--client', marker).code).toBe('OPTIONS')
  expect(json(2, 'doctor', '--snapshot', 'existing', '--home', dir.home).code).toBe('OPTIONS')
  expect(json(2, 'unknown-' + marker).code).toBe('OPTIONS')
  const result = run(2, 'scan', '--invalid-' + marker)
  expect(result.stderr).toContain('--help')
  expect(result.stdout).toBe('')
})

test('help, version, examples and filters work on all commands', () => {
  for (const cmd of ['scan', 'list', 'diff', 'doctor', 'report']) {
    const help = run(0, cmd, '--help').stdout
    expect(help).toContain('acm ' + cmd)
    if (cmd === 'diff') expect(help).toContain('--client <client>')
  }
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  expect(run(0, '--version').stdout.trim()).toBe(pkg.version)
  expect(run(0).stdout).toContain('快速开始')
  expect(run(0, 'list', '--home', dir.home, '--via', 'route', '--name', 'LINE').stdout).toContain('3 条证据')
  expect(json(0, 'list', '--home', dir.home, '--state', 'disabled').count).toBe(1)
})
