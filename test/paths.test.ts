import { createHash } from 'node:crypto'
import { mkdirSync, symlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { diff, doctor, list, parseSnapshot, report, scan } from '../src/index.js'
import { link, markdown, marker, put, temp } from './fixture.js'

const calls = vi.hoisted(() => ({ files: [] as string[], directories: [] as string[], probes: [] as string[] }))
vi.mock('node:fs', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs')>()
  function observe<T extends (...args: never[]) => unknown>(fn: T, log: string[]) {
    return new Proxy(fn, {
      apply(target, receiver, args) {
        log.push(String(args[0]))
        return Reflect.apply(target, receiver, args)
      },
    })
  }
  return {
    ...fs,
    openSync: observe(fs.openSync, calls.files),
    opendirSync: observe(fs.opendirSync, calls.directories),
    lstatSync: observe(fs.lstatSync, calls.probes),
  }
})

let dir: ReturnType<typeof temp>
let home: string
const commands = '.claude/commands'

beforeEach(() => {
  dir = temp()
  home = dir.home
  for (const log of Object.values(calls)) log.length = 0
})
afterEach(() => dir.clean())

test('resolves a directory link before a parent step and detects only actual body changes', () => {
  mkdirSync(join(home, 'catalog/skills'), { recursive: true })
  mkdirSync(join(home, '.codex/skills'), { recursive: true })
  link(home, 'store', 'catalog/skills')
  const actual = 'catalog/outline/SKILL.md'
  put(home, actual, markdown('outline'))
  for (const [name, raw] of [['relative', '../../store/../outline'], ['absolute', home + '/store/../outline']] as const) {
    symlinkSync(raw, join(home, '.codex/skills', name))
  }
  const first = scan({ home })
  expect(first.issues).toEqual([])
  expect(first.entries.map(e => e.resolved)).toEqual(['~/' + actual, '~/' + actual])
  put(home, 'outline/SKILL.md', markdown('outline', 'unrelated'))
  expect(diff(first, scan({ home })).changed).toBe(false)
  put(home, actual, markdown('outline', 'new version'))
  expect(diff(first, scan({ home })).modified.map(m => m.fields)).toEqual([['sha256'], ['sha256']])
  expect(calls.files).not.toContain(join(home, 'outline/SKILL.md'))
})

test('never skips private, missing or non-directory components before parent steps', () => {
  const base = join(home, '.codex/skills')
  mkdirSync(base, { recursive: true })
  put(home, 'outline/SKILL.md', markdown('outline'))
  put(home, 'ordinary', 'file')
  for (const [name, target] of Object.entries({
    private: '../../.ssh/../outline', gone: '../../gone/../outline', file: '../../ordinary/../outline',
    outside: '../../../' + home.split('/').at(-1) + '/outline',
  })) symlinkSync(target, join(base, name))
  const result = scan({ home })
  expect(result.summary.clients.codex.readable).toBe(0)
  expect(result.issues.map(i => i.code).sort()).toEqual(['BROKEN_LINK', 'OUTSIDE', 'OUTSIDE', 'UNREADABLE'])
  expect(calls.probes).not.toContain(join(home, '.ssh'))
  expect(calls.files).not.toContain(join(home, 'outline/SKILL.md'))
})

test('a home alias still accepts its own absolute skill links after a parent step', () => {
  const alias = join(dir.root, 'alias')
  symlinkSync(home, alias)
  mkdirSync(join(dir.root, 'work'))
  mkdirSync(join(home, 'work'))
  mkdirSync(join(home, '.codex/skills'), { recursive: true })
  put(home, 'catalog/outline/SKILL.md', markdown('outline'))
  symlinkSync(join(alias, 'catalog/outline'), join(home, '.codex/skills/outline'))
  const direct = scan({ home: alias })
  expect(direct.summary.clients.codex.readable).toBe(1)
  expect(scan({ home: dir.root + '/work/../alias' })).toEqual(direct)
  expect(scan({ home: alias + '/work/..' })).toEqual(direct)
})

test('an explicit home or manifest uses the real parent of a linked directory', () => {
  mkdirSync(join(home, 'catalog/skills'), { recursive: true })
  link(home, 'store', 'catalog/skills')
  put(home, 'catalog/outline/.codex/skills/actual/SKILL.md', markdown('actual'))
  put(home, 'outline/.codex/skills/unrelated/SKILL.md', markdown('unrelated'))
  const raw = home + '/store/../outline'
  expect(scan({ home: raw }).entries.map(e => e.name)).toEqual(['actual'])
  symlinkSync(join(home, 'outline/catalog'), join(home, 'catalog/outline/.codex/skills/foreign'))
  put(home, 'catalog/outline/catalog/SKILL.md', markdown('unrelated'))
  expect(scan({ home: raw }).issues).toMatchObject([{ code: 'OUTSIDE', name: 'foreign' }])
  put(home, 'outline/SKILL.md', markdown('outline', 'unrelated'))
  put(home, 'catalog/outline/SKILL.md', markdown('outline', 'real'))
  put(home, '.gemini/config/skills.json', { entries: [{ path: '~/store/../outline' }] })
  const before = scan({ home })
  expect(before.entries).toMatchObject([{ client: 'antigravity', location: '~/catalog/outline/SKILL.md' }])
  put(home, 'catalog/outline/SKILL.md', markdown('outline', 'updated'))
  expect(diff(before, scan({ home })).modified.map(m => m.fields)).toEqual([['sha256']])
  put(home, '.gemini/config/skills.json', { entries: [{ path: '~/.ssh/../outline' }] })
  expect(scan({ home }).issues.map(i => i.code)).toEqual(['OUTSIDE'])
  expect(calls.probes).not.toContain(join(home, '.ssh'))
})

test('checks command file and directory link destinations before opening or enumerating them', () => {
  const forbidden = [
    '.codex/memories/MEMORY.md', '.codex/memories/rollout_summaries/summary.md',
    '.codex/memories_v2/MEMORY.md', '.codex/memories_extensions/commands/note.md',
    '.claude/projects/work/memory/MEMORY.md', '.claude/chats/log.md', '.claude/history/log.md',
    '.claude/projects/work/commands/log.md', 'archive/transcripts/commands/note.md',
    '.gemini/conversations/commands/chat.md', '.ssh/keys.md', '.gnupg/archive.md', '.aws/credentials.md',
    '.orca/bots/local/skills/role/SKILL.md', 'unrelated/folder/note.md',
  ]
  const body = markdown('PrivateDeclaration', marker)
  for (const [i, file] of forbidden.entries()) {
    put(home, file, body)
    link(home, commands + '/copy-' + i + '.md', file)
    link(home, commands + '/tree-' + i, dirname(file))
  }
  link(home, 'dotfiles/commands/relay.md', forbidden[0]!)
  link(home, commands + '/indirect.md', 'dotfiles/commands/relay.md')
  link(home, 'dotfiles/commands/archive', '.codex/memories')
  link(home, commands + '/indirect-tree', 'dotfiles/commands/archive')
  const s = scan({ home })
  expect(s.status).toBe('partial')
  expect(s.issues).toHaveLength(forbidden.length * 2 + 2)
  expect(s.issues.every(i => i.code === 'OUTSIDE')).toBe(true)
  expect(s.entries.every(e => e.state === 'inaccessible' && !e.sha256 && !e.resolved)).toBe(true)
  expect(calls.files).toEqual([])
  // The synthetic role target creates a roster root. Only the roster itself may be enumerated.
  expect(calls.directories).toEqual([join(home, commands), join(home, '.orca/bots')])
  for (const file of forbidden) expect(calls.probes).not.toContain(join(home, file))
  const output = JSON.stringify(s) + report(s)
  for (const text of [marker, 'PrivateDeclaration', createHash('sha256').update(body).digest('hex')]) {
    expect(output).not.toContain(text)
  }
})

test('a linked command root cannot enumerate private memory directories', () => {
  put(home, '.codex/memories/rollout_summaries/note.md', marker)
  link(home, commands, '.codex/memories')
  const s = scan({ home })
  expect(s.issues.map(i => i.code)).toEqual(['OUTSIDE'])
  expect(calls.files).toEqual([])
  expect(calls.directories).toEqual([])
})

test('trusted command roots, command files, nested aliases and loops retain their normal behavior', () => {
  link(home, '.claude', 'dotfiles/claude')
  const root = 'dotfiles/claude/commands'
  put(home, root + '/work/run.md', markdown('run'))
  put(home, 'shared/commands/check.md', markdown('check'))
  link(home, root + '/team', 'shared/commands')
  link(home, root + '/copy.md', root + '/work/run.md')
  const s = scan({ home })
  expect(s.issues).toEqual([])
  expect(s.entries.map(e => e.name)).toEqual(['copy', 'team:check', 'work:run'])
  expect(s.summary.clients.claude.commands).toBe(3)
  expect(calls.files.sort()).toEqual([join(home, root, 'work/run.md'), join(home, 'shared/commands/check.md')].sort())
  link(home, root + '/cycle', root)
  expect(scan({ home }).issues.map(i => i.code)).toEqual(['LOOP'])
})

test('a manifest shortcut cannot trigger filesystem lookups from its Markdown reference', () => {
  const root = '.codex/skills'
  const index = root + '/magpie-skills'
  const target = 'unrelated/magpie-skills/.skills/example/SKILL.md'
  put(home, index + '/SKILL.md', markdown('magpie-skills', 'See .skills/example/SKILL.md'))
  put(home, index + '/.skills/example/SKILL.md', markdown('example'))
  put(home, target, markdown('example', marker))
  put(home, root + '/example/SKILL.md', markdown('example', 'Read ~/' + target))
  put(home, '.gemini/config/skills.json', { entries: [{ path: '~/' + root, include_only: ['example'] }] })
  const s = scan({ home })
  expect(list(s, { via: 'shortcut', state: 'missing' }).count).toBe(2)
  expect(doctor(s).issues.map(i => i.code)).toEqual(['MISSING_ROUTE', 'MISSING_ROUTE'])
  expect(Object.values(calls).flat().some(p => p.includes('unrelated'))).toBe(false)
  expect(JSON.stringify(s) + report(s)).not.toContain('unrelated')
})

test('only validated local index destinations can create route names, even for missing skills', () => {
  const router = '.claude/skills/magpie-skills'
  const remote = [
    'https://example.invalid/open?path=.skills/HiddenQuery93/SKILL.md',
    'https://example.invalid/#.skills/HiddenFragment94/SKILL.md',
    '.skills/valid/SKILL.md?next=.skills/HiddenLocalQuery95/SKILL.md',
    '~/' + router + '/.skills/HiddenLocal96/SKILL.md#fragment',
    '/outside/.skills/HiddenExternal97/SKILL.md', '~/old/.skills/HiddenMoved98/SKILL.md',
    '~/.codex/skills/magpie-skills/.skills/HiddenOther99/SKILL.md',
    'file://example.invalid/.skills/HiddenScheme31/SKILL.md',
    '//example.invalid/.skills/HiddenHost32/SKILL.md',
  ]
  const examples = remote.flatMap(path => ['[details](' + path + ')', 'Read `' + path + '`', path])
  put(home, router + '/SKILL.md', markdown('magpie-skills', [
    ...examples, 'SKILL.md: `.skills/valid/SKILL.md`', '[missing](.skills/missing/SKILL.md)',
  ].join('\n')))
  put(home, router + '/.skills/valid/SKILL.md', markdown('valid'))
  put(home, router + '/.skills/unlisted/SKILL.md', markdown('unlisted'))
  const s = scan({ home })
  expect(s.summary.clients.claude.routed).toBe(1)
  expect(list(s, { via: 'route' }).entries.map(e => [e.name, e.state])).toEqual([
    ['missing', 'missing'], ['unlisted', 'unlisted'], ['valid', 'readable'],
  ])
  expect(doctor(s).issues.map(i => i.code)).toEqual(['MISSING_ROUTE', 'UNLISTED'])
  expect(calls.probes.some(p => p.includes('Hidden'))).toBe(false)
  expect(calls.files.some(p => p.includes('Hidden'))).toBe(false)
  expect(JSON.stringify(s) + report(s)).not.toMatch(/Hidden|example\.invalid|fragment/)
  expect(parseSnapshot(JSON.stringify(s))).toEqual(s)
})

test('collection enumeration skips ordinary files but explicit items and broken links remain diagnosable', () => {
  for (const name of ['README.md', 'LICENSE', 'a&b.txt']) put(home, 'team/' + name, marker)
  put(home, 'team/demo/SKILL.md', markdown('demo'))
  link(home, '.codex/skills', 'team')
  link(home, '.claude/skills', 'team')
  put(home, '.gemini/config/skills.json', { entries: [{ path: '~/team' }] })
  const s = scan({ home })
  expect(s.status).toBe('complete')
  expect(s.issues).toEqual([])
  expect(s.entries.map(e => e.name)).toEqual(['demo', 'demo', 'demo'])
  expect(calls.files.some(p => /README|LICENSE|a&b/.test(p))).toBe(false)
  link(home, 'team/gone', 'nowhere')
  put(home, 'team/broken/README.md', 'No skill body')
  put(home, '.gemini/config/skills.json', { entries: [{ path: '~/team', include_only: ['README.md', 'gone', 'broken'] }] })
  const bad = scan({ home })
  expect(bad.issues.map(i => i.code)).toEqual(expect.arrayContaining([
    'UNREADABLE', 'BROKEN_LINK', 'MISSING_BODY', 'MANIFEST_MISSING',
  ]))
  expect(list(bad, { name: 'README' }).entries).toMatchObject([{ client: 'antigravity', state: 'inaccessible' }])
})

test('classifies mixed files and safe links before validating entry names without opening their contents', () => {
  put(home, 'dotfiles/README.md', marker)
  put(home, 'dotfiles/README #1.md', marker)
  put(home, 'dotfiles/commands/notes.txt', marker)
  put(home, '.agents/skills/README.md', marker)
  put(home, '.codex/skills/magpie-skills/SKILL.md', markdown('magpie-skills', '.skills/demo/SKILL.md'))
  put(home, '.codex/skills/magpie-skills/.skills/demo/SKILL.md', markdown('demo'))
  put(home, '.claude/commands/review.md', 'Read the brief')
  put(home, '.orca/bots/test/bot.json', { name: 'Test', agent: 'codex' })
  put(home, '.orca/bots/test/skills/desk/SKILL.md', marker)
  put(home, '.gemini/config/skills.json', { entries: [{ path: '~/.codex/skills' }] })
  const before = scan({ home })
  expect(before.issues).toEqual([])
  for (const root of ['.codex/skills', '.codex/skills/magpie-skills/.skills', '.claude/skills', '.agents/skills']) {
    put(home, root + '/notes (1).txt', marker)
    link(home, root + '/README (1).md', 'dotfiles/README.md')
    link(home, root + '/README #1.md', 'dotfiles/README #1.md')
  }
  put(home, '.claude/commands/notes (1).txt', marker)
  link(home, '.claude/commands/notes (2).txt', 'dotfiles/commands/notes.txt')
  put(home, '.orca/bots/test/skills/README (1).md', marker)
  link(home, '.orca/bots/test/skills/README (2).md', '.agents/skills/README.md')
  const after = scan({ home })
  expect(after.issues).toEqual([])
  expect(after.entries).toEqual(before.entries)
  expect(after.summary).toEqual(before.summary)
  expect(calls.files.some(path => /README|notes|desk/.test(path))).toBe(false)
  put(home, '.codex/skills/not valid (1)/SKILL.md', marker)
  link(home, '.codex/skills/dangling', 'dotfiles/missing')
  link(home, '.codex/skills/loop', '.codex/skills/loop')
  link(home, '.codex/skills/escape', '../somewhere')
  expect(scan({ home }).issues.map(i => i.code)).toEqual(expect.arrayContaining([
    'BAD_NAME', 'BROKEN_LINK', 'LOOP', 'OUTSIDE',
  ]))
})

test('adjacent Chinese links are recognized without treating parts of URLs as local links', () => {
  const root = '.claude/skills/magpie-skills'
  const target = '.skills/handbook/SKILL.md'
  put(home, root + '/' + target, markdown('handbook'))
  put(home, '.gemini/config/skills.json', { entries: [{ path: '~/.claude/skills' }] })
  const bait = '.skills/QueryFixture/SKILL.md'
  const remote = [
    '参见[说明](https://example.invalid/?path=' + bait + ')',
    '参见[内容](https://example.invalid/#' + bait + ')',
    'https://example.invalid/?next=[局部](' + bait + ')',
    'https://example.invalid/#`' + bait + '`',
    'https://example.invalid/foo[局部](' + bait + ')',
    '//example.invalid/foo[局部](' + bait + ')',
    '查阅[外部](/other/' + bait + ')',
    '查阅[别处](~/.codex/skills/magpie-skills/' + bait + ')',
    '查阅[查询](' + bait + '?q=1)和[片段](' + bait + '#details)',
    '链接[' + bait + '](https://example.invalid/)',
  ]
  put(home, root + '/SKILL.md', markdown('magpie-skills', ['请查阅[手册](' + target + ')。', ...remote].join('\n')))
  put(home, '.claude/commands/handbook.md', '请查阅[手册](../skills/magpie-skills/' + target + ')。')
  const s = scan({ home })
  expect(s.issues).toEqual([])
  expect(s.summary.clients.claude).toMatchObject({ routed: 1, shortcuts: 1, commands: 0 })
  expect(s.summary.clients.antigravity.routed).toBe(1)
  expect(calls.probes.some(p => p.includes('QueryFixture'))).toBe(false)
  expect(JSON.stringify(s) + report(s)).not.toMatch(/QueryFixture|example\.invalid/)
})

test('skip client history before probing, listing or reading any child, even through aliases', () => {
  const roots = ['.codex/memories', '.claude/projects/work/memory', '.gemini/conversations']
  for (const path of roots) put(home, path + '/restricted-note/SKILL.md', markdown('UnrelatedTitle', marker))
  link(home, '.claude/skills', roots[2]!)
  link(home, 'aliases/personal', '.codex')
  put(home, '.gemini/config/skills.json', { entries: [
    { path: '~/.claude/projects/work/memory' }, { path: '~/aliases/personal/memories' },
  ] })
  put(home, '.agents/skills/memory/SKILL.md', markdown('memory'))
  const snapshot = scan({ home })
  expect(snapshot.issues.filter(i => i.code === 'OUTSIDE')).toHaveLength(3)
  expect(snapshot.summary.clients.codex.readable).toBe(1)
  const output = JSON.stringify(snapshot) + report(snapshot)
  expect(output).not.toMatch(/restricted-note|UnrelatedTitle|conversations|\.claude\/projects|\.codex\/memories/)
  expect(output).not.toContain(createHash('sha256').update(markdown('UnrelatedTitle', marker)).digest('hex'))
  for (const log of Object.values(calls)) {
    expect(log.some(file => roots.some(path => file.includes('/' + path)))).toBe(false)
  }
})

test('rejected manifest selections reveal only the selector position and keep valid siblings', () => {
  put(home, '.codex/memories/private-note/SKILL.md', markdown('InternalNote'))
  put(home, '.codex/skills/review/SKILL.md', markdown('review'))
  put(home, '.gemini/config/skills.json', {
    entries: [{ path: '~/.codex', include_only: ['memories/private-note', 'skills/review'] }],
  })
  const snapshot = scan({ home })
  expect(snapshot.issues).toMatchObject([{ code: 'OUTSIDE', location: expect.stringContaining('entries.1.include_only.1') }])
  expect(JSON.stringify(snapshot) + report(snapshot)).not.toMatch(/private-note|InternalNote|memories/)
  expect(snapshot.summary.clients.antigravity.readable).toBe(1)
})
