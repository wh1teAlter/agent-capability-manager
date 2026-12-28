import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { diff, doctor, list, scan } from '../src/index.js'
import { link, markdown, put, temp } from './fixture.js'

let dir: ReturnType<typeof temp>
let home: string
beforeEach(() => { dir = temp(); home = dir.home })
afterEach(() => dir.clean())

const manifest = '.gemini/config/skills.json'
const config = '.codex/config.toml'

test('Codex uses the last matching name or known document path across symlinks', () => {
  const declared = 'common'
  const target = 'catalog/one/SKILL.md'
  const entry = '.codex/skills/alias/SKILL.md'
  put(home, target, markdown(declared))
  link(home, '.codex/skills/alias', 'catalog/one')
  const byName = 'name = " common "'
  const byLink = 'path = "~/' + entry + '"'
  const byResolved = 'path = "' + join(home, target) + '"'
  function read(...rules: [string, boolean][]) {
    put(home, config, rules.map(([selector, flag]) => '[[skills.config]]\n' + selector + '\nenabled = ' + flag).join('\n'))
    const result = scan({ home })
    expect(result.issues).toEqual([])
    return result
  }
  for (const selector of [byName, byLink, byResolved]) {
    const off = read([selector, false])
    expect(off.entries[0]?.state).toBe('disabled')
    expect(off.summary.clients.codex.readable).toBe(0)
    const on = read([selector, false], [selector, true])
    expect(on.entries[0]?.state).toBe('readable')
    expect(diff(off, on).modified[0]?.fields).toEqual(['state'])
  }
  expect(read([byName, false], [byLink, true], ['name = "unrelated"', false]).entries[0]?.state).toBe('readable')
  expect(read([byLink, true], [byName, false]).entries[0]?.state).toBe('disabled')
  expect(read([byLink, false], [byResolved, true]).entries[0]?.state).toBe('readable')
  expect(read(['name = "alias"', false]).entries[0]?.state).toBe('readable')
})

test('Codex rejects invalid selectors and non-boolean flags without dropping valid rules', () => {
  put(home, '.agents/skills/demo/SKILL.md', markdown('demo'))
  for (const bad of [
    'enabled = true', 'name = "demo"', 'name = "demo"\nenabled = "true"',
    'name = "  "\nenabled = true', 'name = false\nenabled = true',
    'name = "demo"\npath = "~/.agents/skills/demo/SKILL.md"\nenabled = true',
    'path = 7\nenabled = false', 'path = ""\nenabled = true',
  ]) {
    put(home, config, '[[skills.config]]\nname = "demo"\nenabled = false\n[[skills.config]]\n' + bad)
    const s = scan({ home })
    expect(s.status).toBe('partial')
    expect(s.issues.map(i => i.code)).toEqual(['BAD_CONFIG'])
    expect(s.summary.clients.codex.readable).toBe(0)
    expect(s.summary.clients.antigravity.readable).toBe(1)
  }
})

test('a confirmed link selector affects every Codex entry for that canonical file', () => {
  put(home, '.agents/skills/demo/SKILL.md', markdown('demo'))
  link(home, '.codex/skills/alias', '.agents/skills/demo')
  const off = '[[skills.config]]\npath = "~/.codex/skills/alias/SKILL.md"\nenabled = false\n'
  put(home, config, off)
  expect(list(scan({ home }), { client: 'codex', state: 'disabled' }).count).toBe(2)
  put(home, config, off + '[[skills.config]]\nname = "demo"\nenabled = true')
  expect(list(scan({ home }), { client: 'codex', state: 'readable' }).count).toBe(2)
})

test('Antigravity resolves an inherited project manifest above .agents and keeps personal paths local', () => {
  put(home, manifest, {
    entries: [{ path: 'personal' }], inherits: [{ path: '~/team/.agents/skills.json' }],
  })
  put(home, 'team/.agents/skills.json', {
    entries: [{ path: 'tools/skills' }], inherits: [{ path: 'nested/.agents/skills.json' }],
  })
  put(home, 'team/nested/.agents/skills.json', { entries: [{ path: 'tools/skills' }] })
  for (const path of ['team/tools/skills/demo', 'team/nested/tools/skills/nested', '.gemini/config/personal/personal']) {
    put(home, path + '/SKILL.md', markdown(path.split('/').at(-1)!))
  }
  const s = scan({ home })
  expect(s.issues).toEqual([])
  expect(s.entries.map(e => e.name)).toEqual(['demo', 'nested', 'personal'])
})

test('Antigravity preserves CLI roots despite manifest exclusions', () => {
  put(home, manifest, { exclude: ['demo'] })
  for (const root of ['.gemini/config', '.gemini/antigravity', '.agents', '.gemini', '.gemini/antigravity-cli']) {
    put(home, root + '/skills/demo/SKILL.md', markdown('demo'))
  }
  const s = scan({ home })
  expect(list(s, { client: 'antigravity' }).entries.map(e => e.location)).toEqual([
    '~/.gemini/antigravity-cli/skills/demo/SKILL.md', '~/.gemini/skills/demo/SKILL.md',
  ])
  expect(s.summary.clients.antigravity.readable).toBe(1)
})

test('inherited selectors match once across several roots and nested manifests', () => {
  put(home, manifest, {
    inherits: [{ path: '~/project/skills.json', include_only: ['demo', 'books/one', 'other', 'skip'], exclude: ['skip'] }],
  })
  put(home, 'project/skills.json', {
    entries: [{ path: '~/A' }, { path: '~/B' }], inherits: [{ path: '~/more/skills.json' }],
  })
  put(home, 'more/skills.json', { entries: [{ path: '~/C' }] })
  for (const path of ['A/demo', 'B/books/one', 'B/unused', 'C/other']) {
    put(home, path + '/SKILL.md', markdown(path.split('/').at(-1)!))
  }
  const success = scan({ home })
  expect(success.issues).toEqual([])
  expect(success.entries.map(e => e.name)).toEqual(['demo', 'one', 'other'])
  put(home, manifest, { inherits: [{ path: '~/project/skills.json', include_only: ['missing'] }] })
  const failure = scan({ home })
  expect(failure.entries).toEqual([])
  expect(failure.issues).toMatchObject([{ code: 'MANIFEST_MISSING', name: 'missing' }])
})

test('keeps one conflict per client and fingerprint and matches declared names from both aliases', () => {
  put(home, '.agents/skills/demo/SKILL.md', markdown('demo', 'v1'))
  put(home, '.codex/skills/demo/SKILL.md', markdown('demo', 'v2'))
  link(home, '.claude/skills/demo', '.codex/skills/demo')
  link(home, '.codex/skills/.system/demo', '.codex/skills/demo')
  put(home, '.claude/skills/alpha/SKILL.md', markdown('common', 'v1'))
  put(home, '.codex/skills/beta/SKILL.md', markdown('common', 'v2'))
  const s = scan({ home })
  const issues = doctor(s, { client: 'codex', name: 'demo' }).issues
  expect(issues.map(i => i.code)).toEqual(['CONFLICT', 'CONFLICT'])
  expect(new Set(issues.map(i => s.entries.find(e => e.location === i.location)?.sha256)).size).toBe(2)
  expect(doctor(s, { name: 'common' }).count).toBe(2)
  expect(list(s, { name: 'COMMon' }).entries.map(e => e.name)).toEqual(['alpha', 'beta'])
})

test('invalid MCP and skill tables do not erase evidence from the other section', () => {
  put(home, '.codex/skills/review/SKILL.md', markdown('review'))
  const rules = '[[skills.config]]\nname = "review"\nenabled = false\n'
  put(home, config, rules)
  const before = scan({ home })
  put(home, config, 'mcp_servers = []\n' + rules)
  const after = scan({ home })
  expect(after.status).toBe('partial')
  expect(after.issues).toMatchObject([{ code: 'BAD_CONFIG' }])
  expect(after.entries[0]?.state).toBe('disabled')
  expect(diff(before, after).modified).toEqual([])
  put(home, config, 'skills = []\n[mcp_servers.example]\ncommand = "local"')
  expect(scan({ home })).toMatchObject({ status: 'partial', entries: expect.arrayContaining([
    expect.objectContaining({ name: 'example', state: 'configured' }),
  ]) })
})
