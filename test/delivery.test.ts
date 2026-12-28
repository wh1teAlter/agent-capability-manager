import { join } from 'node:path'
import { linkSync, mkdirSync, unlinkSync } from 'node:fs'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { diff, doctor, list, parseSnapshot, report, scan } from '../src/index.js'
import { library, link, markdown, put, temp } from './fixture.js'

let dir: ReturnType<typeof temp>
let home: string
const config = '.config/magpie/library.json'
const draft = { name: 'draft', agents: ['claude', 'codex'] }

beforeEach(() => { dir = temp(); home = dir.home })
afterEach(() => dir.clean())

function store(name: string) {
  put(home, library + '/' + name + '/SKILL.md', markdown(name))
}

test('local suspension retains registration and independent files, and both switch directions are visible', () => {
  store('draft')
  put(home, config, { skills: [draft], mcp: null })
  link(home, '.claude/skills/draft', library + '/draft')
  const waiting = scan({ home })
  expect(waiting.issues).toMatchObject([{ client: 'codex', code: 'UNDELIVERED' }])
  put(home, config, { skills: [{ ...draft, offHere: true }], mcp: null })
  const off = scan({ home })
  expect(off.issues).toEqual([])
  expect(off.summary.registry).toEqual(waiting.summary.registry)
  expect(list(off, { via: 'library' }).entries[0]).toMatchObject({
    state: 'disabled', offHere: true, targets: draft.agents,
  })
  expect(off.summary.clients.claude.readable).toBe(1)
  expect(report(off)).toContain('本机停用')
  expect(parseSnapshot(JSON.stringify(off))).toEqual(off)
  expect(diff(waiting, off).modified.map(m => m.fields)).toEqual([['offHere', 'state']])
  put(home, config, { skills: [{ ...draft, offHere: false }] })
  const on = scan({ home })
  expect(on).toEqual(waiting)
  expect(diff(off, on).issues.added).toMatchObject([{ code: 'UNDELIVERED', client: 'codex' }])
  put(home, config, { skills: [{ ...draft, offHere: 'true' }] })
  const invalid = scan({ home })
  expect(invalid.status).toBe('partial')
  expect(invalid.issues.map(i => i.code)).toEqual(['BAD_CONFIG'])
  expect(list(invalid, { via: 'library' }).entries[0]?.state).toBe('invalid')
})

test('a declared alias must resolve to the registered body before it counts as delivered', () => {
  store('draft')
  put(home, config, { skills: [{ name: 'draft', agents: ['codex'] }] })
  const alias = '.codex/skills/local-draft'
  put(home, 'other/draft/SKILL.md', markdown('draft'))
  link(home, alias, 'other/draft')
  expect(doctor(scan({ home })).issues.map(i => i.code)).toEqual(['UNDELIVERED'])
  unlinkSync(join(home, alias))
  link(home, alias, library + '/draft')
  const good = scan({ home })
  expect(good.issues).toEqual([])
  expect(list(good, { client: 'codex', name: 'draft' }).entries).toMatchObject([{ name: 'local-draft', declaredName: 'draft' }])
  link(home, '.codex/skills/draft', library + '/draft')
  const aliases = scan({ home })
  expect(aliases.summary.clients.codex.readable).toBe(2)
  expect(parseSnapshot(JSON.stringify(aliases))).toEqual(aliases)
  put(home, library + '/draft/SKILL.md', markdown('another-name'))
  unlinkSync(join(home, '.codex/skills/draft'))
  expect(doctor(scan({ home })).issues.map(i => i.code)).toEqual(['UNDELIVERED'])
})

test('a hard-linked alias proves delivery, an identical copy does not', () => {
  store('draft')
  put(home, config, { skills: [draft] })
  mkdirSync(join(home, '.codex/skills/local-draft'), { recursive: true })
  linkSync(join(home, library, 'draft/SKILL.md'), join(home, '.codex/skills/local-draft/SKILL.md'))
  put(home, '.claude/skills/local-draft/SKILL.md', markdown('draft'))
  const s = scan({ home })
  expect(s.issues).toMatchObject([{ client: 'claude', name: 'draft', code: 'UNDELIVERED' }])
  expect(parseSnapshot(JSON.stringify(s))).toEqual(s)
})

test('only the two top-level Magpie collections normalize null, omitted and empty', () => {
  store('draft')
  const read = (value: unknown) => { put(home, config, value); return scan({ home }) }
  for (const base of [{ mcp: [{ name: 'service', transport: 'stdio' }] }, { skills: [{ name: 'draft' }] }, {}]) {
    const empty = read({ skills: [], mcp: [], ...base })
    expect(empty.issues).toEqual([])
    expect(read({ skills: null, mcp: null, ...base })).toEqual(empty)
    expect(read(base)).toEqual(empty)
  }
  for (const bad of [{ skills: {} }, { mcp: '' }, { mcp: [null] }, { skills: [false] },
    { skills: [{ name: 'draft', agents: null }] }, { skills: [{ name: 'draft', offHere: null }] }]) {
    const s = read(bad)
    expect(s.issues.map(i => i.code)).toContain('BAD_CONFIG')
    expect(s.status).toBe('partial')
  }
})

test('an Antigravity shortcut inherits the same verified alias evidence as its Codex source', () => {
  store('draft')
  put(home, config, { skills: [{ name: 'draft', agents: ['codex', 'agy'] }] })
  const index = '.codex/skills/magpie-skills'
  const alias = index + '/.skills/local-draft'
  const ref = '~/' + alias + '/SKILL.md'
  link(home, alias, library + '/draft')
  put(home, index + '/SKILL.md', markdown('magpie-skills', ref))
  put(home, '.codex/skills/local-draft/SKILL.md', 'Read ' + ref)
  put(home, '.gemini/config/skills.json', { entries: [{ path: '~/.codex/skills', include_only: ['local-draft'] }] })
  const s = scan({ home })
  expect(s.summary.clients.antigravity).toMatchObject({ shortcuts: 1, readable: 0 })
  expect(doctor(s).issues).toEqual([])
})

test('unrelated failures do not erase undelivered findings, including a native MCP with the same name', () => {
  store('draft')
  put(home, config, { skills: [{ ...draft, agents: [...draft.agents, 'agy', 'antigravity'] }] })
  for (const c of ['.claude', '.codex', '.gemini/config']) mkdirSync(join(home, c, 'skills'), { recursive: true })
  const clean = scan({ home })
  expect(clean.issues.map(i => i.client)).toEqual(['antigravity', 'claude', 'codex'])
  put(home, '.claude.json', { mcpServers: { draft: { args: [] } } })
  put(home, '.codex/config.toml', '[mcp_servers.draft]\nargs = []')
  put(home, '.gemini/config/mcp_config.json', { mcpServers: { draft: {} } })
  const mixed = scan({ home })
  expect(mixed.status).toBe('partial')
  expect(diff(clean, mixed).issues.removed).toEqual([])
  for (const client of ['claude', 'codex', 'antigravity'] as const) {
    expect(doctor(mixed, { client, name: 'draft' }).issues.map(i => i.code)).toEqual(['BAD_CONFIG', 'UNDELIVERED'])
  }
  put(home, '.claude.json', '{')
  const badSource = scan({ home })
  expect(doctor(badSource, { client: 'claude', name: 'draft' }).issues.map(i => i.code)).toEqual(['UNDELIVERED'])
  link(home, '.codex/skills/draft', library + '/draft')
  expect(diff(mixed, scan({ home })).issues.removed.filter(i => i.code === 'UNDELIVERED'))
    .toMatchObject([{ client: 'codex', name: 'draft' }])
})

test('coverage gaps are bounded by the reader and the affected skill or manifest selection', () => {
  const skills = ['draft', 'review'].map(name => ({ name, agents: ['claude', 'codex', 'agy'] }))
  for (const skill of skills) store(skill.name)
  put(home, config, { skills })
  link(home, '.claude/skills/draft', '.claude/skills/draft')
  link(home, '.codex/skills', '.codex/skills')
  put(home, '.gemini/config/skills.json', { entries: [{ path: '~/unavailable', include_only: ['review'] }] })
  const s = scan({ home })
  expect(s.status).toBe('partial')
  const missing = s.issues.filter(i => i.code === 'UNDELIVERED')
  expect(missing.map(i => [i.client, i.name])).toEqual([['antigravity', 'draft'], ['claude', 'review']])
  unlinkSync(join(home, '.claude/skills/draft'))
  link(home, '.claude/skills/draft', 'missing')
  const broken = scan({ home })
  expect(doctor(broken, { client: 'claude', name: 'draft' }).issues.map(i => i.code)).toEqual(['BROKEN_LINK', 'UNDELIVERED'])
  // A filter on an unavailable router gives no information about the names behind it.
  put(home, '.gemini/config/skills.json', { entries: [{ path: '~/unavailable', include_only: ['magpie-skills'] }] })
  const unknown = doctor(scan({ home }), { client: 'antigravity' })
  expect(unknown.issues.map(i => i.code)).toEqual(['MANIFEST_MISSING'])
})
