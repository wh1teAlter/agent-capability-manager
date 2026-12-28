import { mkdirSync, readFileSync, rmSync, symlinkSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { diff, doctor, list, parseSnapshot, report, scan } from '../src/index.js'
import { library, link, markdown, marker, populate, put, temp } from './fixture.js'

let dir: ReturnType<typeof temp>
let home: string
beforeEach(() => { dir = temp(); home = dir.home })
afterEach(() => dir.clean())

describe('offline discovery', () => {
  test('requires a closed skill header within 32 KiB without discarding plain text', () => {
    const file = '.codex/skills/outline/SKILL.md'
    for (const partial of ['---', '---\n', '---\r\nname: outline\r\n', '---\nname: outline\n']) {
      put(home, file, partial)
      const s = scan({ home })
      expect(s.issues.map(i => i.code)).toEqual(['BAD_BODY'])
      expect(s.entries[0]?.state).toBe('invalid')
      expect(s.summary.clients.codex.readable).toBe(0)
    }
    for (const offset of [-1, 0, 1]) {
      const start = '---\nname: outline\ndescription: 中文'
      const end = '\n---'
      const header = start + 'a'.repeat(32768 + offset - Buffer.byteLength(start + end)) + end
      put(home, file, header + '\nReadable body')
      expect(scan({ home }).summary.clients.codex.readable).toBe(offset > 0 ? 0 : 1)
    }
    put(home, file, 'Plain instructions')
    put(home, '.claude/skills/magpie-skills/SKILL.md', markdown('magpie-skills', '.skills/note/SKILL.md'))
    put(home, '.claude/skills/magpie-skills/.skills/note/SKILL.md', '---\nname: note')
    const s = scan({ home })
    expect(s.summary.clients.codex.readable).toBe(1)
    expect(s.summary.clients.claude.routed).toBe(0)
    expect(list(s, { via: 'route' }).entries[0]?.state).toBe('invalid')
  })

  test('a missing client is absent and an explicit home cannot include host tools', () => {
    const s = scan({ home, orca: true })
    expect(s.status).toBe('empty')
    expect(s.entries).toEqual([])
    expect(s.issues).toEqual([])
    for (const source of s.sources) expect(source.status).toBe(source.location.startsWith('orca/') ? 'unverified' : 'absent')
    expect(report(s)).toContain('未发现名册')
    expect(report(s)).toContain('未发现清单')
    expect(list(s, { client: 'orca' }).sources.some(source => source.status === 'read')).toBe(false)
    expect(() => parseSnapshot(JSON.stringify({ ...s, entries: Array(8193).fill(null) }))).toThrow('SNAPSHOT')
    expect(() => scan({ home: join(home, 'missing') })).toThrow('HOME')
    expect(() => scan({ home: '' })).toThrow('HOME')
    expect(() => scan({ home: null as unknown as string })).toThrow('HOME')
  })

  test('separates targets, bodies, route links, commands, shortcuts and native MCP', () => {
    populate(home)
    const s = scan({ home })
    expect(s.status).toBe('complete')
    expect(s.runtimeVerified).toBe(false)
    expect(s.issues).toEqual([])
    expect(s.summary.registry).toEqual({
      skills: 3, backends: 1, targets: { claude: 2, codex: 2, antigravity: 1 },
    })
    expect(s.summary.clients).toEqual({
      claude: { readable: 2, routed: 1, direct: 1, shortcuts: 1, commands: 1, mcp: 1 },
      codex: { readable: 4, routed: 1, direct: 3, shortcuts: 1, commands: 0, mcp: 1 },
      antigravity: { readable: 2, routed: 1, direct: 1, shortcuts: 0, commands: 0, mcp: 1 },
    })
    expect(list(s, { name: 'LINE', via: 'route' }).entries.map(e => e.client)).toEqual([
      'antigravity', 'claude', 'codex',
    ])
    expect(list(s, { via: 'command' }).entries[0]?.name).toBe('work:brief')
    expect(list(s, { via: 'backend' }).entries[0]).toMatchObject({ routing: 'router', transport: 'stdio' })
    expect(list(s, { kind: 'mcp', state: 'disabled' }).entries[0]?.name).toBe('local.tools')
    expect(list(s, { client: 'antigravity', via: 'route' }).entries[0]).toMatchObject({
      manifest: '~/.gemini/config/skills.json', resolved: '~/' + library + '/outline/SKILL.md',
    })
    const serialized = JSON.stringify(s)
    expect(serialized).not.toContain(marker)
    expect(serialized).not.toContain(home)
    expect(serialized).not.toContain('invalid.example')
    expect(parseSnapshot(serialized)).toEqual(s)
    expect(diff(s, scan({ home })).changed).toBe(false)
    expect(doctor(s).count).toBe(0)
  })

  test('only distinct bodies of the same skill cause conflicts and each variant is locatable', () => {
    populate(home)
    put(home, '.gemini/config/skills/checklist/SKILL.md', markdown('checklist', marker))
    expect(scan({ home }).issues).toEqual([])
    put(home, '.gemini/config/skills/checklist/SKILL.md', markdown('checklist', 'another version'))
    const s = scan({ home })
    const conflicts = s.issues.filter(i => i.code === 'CONFLICT')
    expect(conflicts.map(i => i.client)).toEqual(['antigravity', 'claude', 'codex', 'magpie'])
    expect(conflicts.every(i => i.name === 'checklist' && i.location.endsWith('SKILL.md'))).toBe(true)
    expect(new Set(list(s, { name: 'checklist' }).entries.map(e => e.sha256)).size).toBe(2)
  })

  test('a custom router works and dangling index entries are not counted as bodies', () => {
    put(home, '.config/magpie/library.json', { skillRouterName: 'custom-hub', skills: [], mcp: [] })
    const base = '.claude/skills/custom-hub'
    put(home, base + '/SKILL.md', markdown('custom-hub', 'See .skills/present/SKILL.md and .skills/lost/SKILL.md'))
    put(home, base + '/.skills/present/SKILL.md', markdown('present'))
    put(home, base + '/.skills/extra/SKILL.md', markdown('extra'))
    const s = scan({ home })
    expect(s.summary.clients.claude.routed).toBe(1)
    expect(list(s, { state: 'unlisted' }).entries[0]?.name).toBe('extra')
    expect(doctor(s, { name: 'lost' }).issues[0]?.code).toBe('MISSING_ROUTE')
  })

  test('an empty router index and damaged generated shortcuts cannot inflate body counts', () => {
    const path = '.codex/skills/magpie-skills'
    put(home, path + '/SKILL.md', markdown('magpie-skills', 'Empty index'))
    put(home, path + '/.skills/local/SKILL.md', markdown('local'))
    put(home, '.config/magpie/skill-router/codex-slash/local/SKILL.md', 'damaged shortcut')
    link(home, '.codex/skills/local', '.config/magpie/skill-router/codex-slash/local')
    const s = scan({ home })
    expect(s.summary.clients.codex.readable).toBe(0)
    expect(s.issues.map(i => i.code).sort()).toEqual(['MISSING_ROUTE', 'UNLISTED'])
    expect(list(s, { via: 'shortcut' }).entries[0]?.state).toBe('invalid')
  })

  test('different folder aliases of the same declared name only conflict when the bytes differ', () => {
    const left = '.claude/skills/alpha'
    put(home, left + '/SKILL.md', markdown('common'))
    link(home, '.codex/skills/beta', left)
    expect(scan({ home }).issues).toEqual([])
    put(home, '.agents/skills/gamma/SKILL.md', markdown('common', 'different'))
    const s = scan({ home })
    expect(s.issues.map(i => i.client)).toEqual(['antigravity', 'claude', 'codex', 'codex'])
    expect(list(s, { name: 'common' }).count).toBe(4)
    expect(s.issues.every(i => i.code === 'CONFLICT' && i.name === 'common')).toBe(true)
  })

  test('global and inherited manifest filters cover nested paths and suppress unselected entries', () => {
    put(home, '.gemini/config/skills.json', {
      entries: [{ path: '~/external', include_only: ['books/one', 'two', 'three'], exclude: ['two'] }],
      inherits: [{ path: '~/group/skills.json', include_only: ['five'] }], exclude: ['three', 'calendar'],
    })
    put(home, 'group/skills.json', { entries: [{ path: '../extras' }] })
    for (const p of ['external/books/one', 'external/two', 'external/three', 'extras/four',
      'extras/five', '.agents/skills/calendar']) {
      put(home, p + '/SKILL.md', markdown(p.split('/').at(-1)!))
    }
    const s = scan({ home })
    expect(list(s, { client: 'antigravity' }).entries.map(e => e.name)).toEqual(['five', 'one'])
    expect(s.issues).toEqual([])
    expect(s.summary.clients.codex.readable).toBe(1)
  })

  test('explicitly disabled Codex entries stay visible but do not count as readable', () => {
    put(home, '.codex/skills/demo/SKILL.md', markdown('demo'))
    put(home, '.codex/config.toml', '[[skills.config]]\npath = "~/.codex/skills/demo/SKILL.md"\nenabled = false')
    const s = scan({ home })
    expect(s.entries[0]?.state).toBe('disabled')
    expect(s.summary.clients.codex.readable).toBe(0)
  })

  test('diff exposes distribution, loss, additions, removals and same-name content changes', () => {
    populate(home)
    const before = scan({ home })
    const file = '.config/magpie/library.json'
    const config = JSON.parse(readFileSync(join(home, file), 'utf8'))
    config.skills[0].agents = ['claude']
    config.skillRouter = false
    put(home, file, config)
    put(home, library + '/outline/SKILL.md', markdown('outline', 'new content'))
    unlinkSync(join(home, '.claude/commands/work/brief.md'))
    put(home, '.claude/commands/another.md', 'new')
    rmSync(join(home, library, 'checklist'), { recursive: true })
    const result = diff(before, scan({ home }))
    expect(result.changed).toBe(true)
    expect(result.added.map(e => e.name)).toEqual(['another'])
    expect(result.removed.map(e => e.name)).toEqual(['work:brief'])
    expect(result.modified.some(m => m.fields.includes('sha256') && m.after.via === 'route')).toBe(true)
    expect(result.modified.some(m => m.fields.includes('targets'))).toBe(true)
    expect(result.sources.modified.some(m => m.after.settings?.skillRouter === false)).toBe(true)
    expect(result.modified.some(m => m.before.state === 'readable' && m.after.state === 'missing')).toBe(true)
  })
})

describe('bounded failure and privacy', () => {
  test('denies external directory links, leaf substitutions and manifest escape attempts', () => {
    put(dir.root, 'outside/SKILL.md', markdown('external', marker))
    mkdirSync(join(home, '.claude/skills'), { recursive: true })
    symlinkSync(join(dir.root, 'outside'), join(home, '.claude/skills/external'))
    put(home, '.ssh/id_rsa', marker)
    link(home, '.claude/skills/internal/SKILL.md', '.ssh/id_rsa')
    link(home, '.codex/skills/cycle-a', '.codex/skills/cycle-b')
    link(home, '.codex/skills/cycle-b', '.codex/skills/cycle-a')
    link(home, '.codex/skills/gone', '.codex/absent')
    put(home, '.gemini/config/skills.json', {
      entries: [{ path: join(dir.root, 'outside') }, { path: '~/allowed', include_only: ['../escape'] }],
      inherits: [{ path: 'skills.json' }],
    })
    const s = scan({ home })
    expect(s.status).toBe('partial')
    expect(s.issues.map(i => i.code)).toEqual(expect.arrayContaining(['OUTSIDE', 'LOOP', 'BROKEN_LINK', 'BAD_CONFIG']))
    expect(s.entries.some(e => !!e.sha256)).toBe(false)
    expect(JSON.stringify(s)).not.toContain(marker)
    expect(JSON.stringify(s)).not.toContain(dir.root)
  })

  test('distinguishes total failure, malformed rows, bad files and oversized bodies', () => {
    put(home, '.claude.json', '{' + marker)
    expect(scan({ home }).status).toBe('failed')
    put(home, '.codex/config.toml', '[mcp_servers.' + marker)
    put(home, '.config/magpie/library.json', { skills: [null, {}, { name: 'bad\\nname' }], mcp: {} })
    put(home, '.claude/skills/huge/SKILL.md', 'x'.repeat(1024 * 1024 + 1))
    put(home, '.claude/skills/wrong/SKILL.md', Buffer.from([0xff, 0x00]))
    put(home, '.claude/skills/missing/README.md', marker)
    put(home, '.claude/skills/yaml/SKILL.md', '---\nname: [\n---\n' + marker)
    const s = scan({ home })
    expect(s.status).toBe('partial')
    expect(s.issues.map(i => i.code)).toEqual(expect.arrayContaining(['LIMIT', 'MISSING_BODY', 'BAD_BODY', 'BAD_CONFIG']))
    expect(JSON.stringify(s)).not.toContain(marker)
  })

  test('rejects active strings and credential-like identifiers, never echoes unknown snapshot fields', () => {
    const sensitive = ['<script>alert(1)</script>', '\u001b[31mbad', 'a\u202Eevil', 'sk-abc1234',
      'https://bad.invalid/?token=leak', 'Bearer abc', 'token-private', 'ghp_abcdef', 'bad\nline']
    put(home, '.claude.json', { mcpServers: Object.fromEntries(sensitive.map(k => [k, {}])) })
    const s = scan({ home })
    expect(s.entries).toEqual([])
    expect(s.issues.some(i => i.code === 'BAD_NAME')).toBe(true)
    const html = report(s)
    expect(html).toContain("default-src 'none'")
    expect(html).not.toMatch(/<script|<iframe|<link |<object|<img|onload=|https?:|url\(/i)
    for (const key of sensitive) expect(html).not.toContain(key)
    for (const value of [{ ...s, schemaVersion: 2 }, { ...s, raw: marker }, { ...s, summary: {} },
      { ...s, issues: [{ ...s.issues[0], message: marker }] }]) {
      expect(() => parseSnapshot(JSON.stringify(value))).toThrow('SNAPSHOT')
    }
    expect(() => parseSnapshot(marker)).toThrow('SNAPSHOT')
  })
})

test('a header without instructions is not a readable skill', () => {
  put(home, '.claude/skills/draft/SKILL.md', markdown('draft', ' \t'))
  put(home, '.claude/skills/plain/SKILL.md', 'Regular instructions')
  const result = scan({ home })
  expect(result.issues).toMatchObject([{ name: 'draft', code: 'BAD_BODY' }])
  expect(result.entries.map(e => e.state)).toEqual(['invalid', 'readable'])
  expect(result.summary.clients.claude.readable).toBe(1)
})
