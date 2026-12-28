import { join } from 'node:path'
import { unlinkSync } from 'node:fs'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { diff, doctor, list, parseSnapshot, report, scan } from '../src/index.js'
import { library, link, markdown, put, temp } from './fixture.js'

let dir: ReturnType<typeof temp>
let home: string
const root = '.codex/skills'
const index = '.config/magpie/skill-router/codex'
const manifest = '.gemini/config/skills.json'
const settings = '.codex/config.toml'
const router = 'magpie-skills'

beforeEach(() => { dir = temp(); home = dir.home })
afterEach(() => dir.clean())

function populate(names: string[]) {
  const lines: string[] = []
  const skills = names.map(name => ({ name, agents: ['codex'] }))
  put(home, '.config/magpie/library.json', { skills, skillRouter: true, mcp: null })
  link(home, root + '/' + router, index)
  for (const name of names) {
    const target = join(home, root, router, '.skills', name, 'SKILL.md')
    lines.push('SKILL.md: `' + target + '`')
    put(home, library + '/' + name + '/SKILL.md', markdown(name))
    link(home, index + '/.skills/' + name, library + '/' + name)
    const stub = index + '-slash/' + name
    put(home, stub + '/SKILL.md', markdown(name, 'Read `' + target + '`'))
    link(home, root + '/' + name, stub)
  }
  put(home, index + '/SKILL.md', markdown(router, lines.join('\n')))
}

const rule = (key: 'name' | 'path', value: string, on = false) =>
  '[[skills.config]]\n' + key + ' = "' + value + '"\nenabled = ' + on + '\n'

test('101 native wrappers and 101 indexed targets have independent switches, by name and both paths', () => {
  const names = Array.from({ length: 101 }, (_, i) => 'sample-' + i)
  populate(names)
  const read = (rules: string, routes: number, shortcuts: number) => {
    put(home, settings, rules)
    const s = scan({ home })
    expect(s.issues).toEqual([])
    expect(s.summary.clients.codex).toMatchObject({ direct: 0, readable: routes, routed: routes, shortcuts })
    expect(list(s, { client: 'codex', via: 'shortcut', state: 'readable' }).count).toBe(shortcuts)
    return s
  }
  const before = read('', 101, 101)
  const disable = rule('name', router)
  const off = read(disable, 0, 101)
  const delta = diff(before, off)
  expect(delta.modified).toHaveLength(102)
  expect(delta.modified.every(m => m.before.via !== 'shortcut' && m.fields.join() === 'state')).toBe(true)
  expect(report(off)).not.toContain('MISSING_ROUTE')
  expect(parseSnapshot(JSON.stringify(off))).toEqual(off)
  for (const path of [root + '/' + router, index]) {
    expect(read(rule('path', '~/' + path + '/SKILL.md'), 0, 101)).toEqual(off)
  }
  const one = rule('name', 'sample-0')
  const stub = read(one, 101, 100)
  for (const path of [root, index + '-slash']) {
    expect(read(rule('path', '~/' + path + '/sample-0/SKILL.md'), 101, 100)).toEqual(stub)
  }
  read(disable + one, 0, 100)
  read(disable + one + rule('path', '~/' + index + '/SKILL.md', true), 101, 100)
  read(disable + rule('name', router, true), 101, 101)
  read(rule('path', '~/' + library + '/sample-0/SKILL.md'), 101, 101)
})

test('a shared wrapper can use its exact native target without selecting that index', () => {
  populate(['star'])
  const path = '~/' + root
  const options = [{ path, include_only: ['star'] }, { path, exclude: [router] },
    { path: path + '/star' }, { path: path + '/star/SKILL.md' }]
  put(home, '.config/magpie/library.json', { skills: [{ name: 'star', agents: ['codex', 'agy'] }] })
  for (const entry of options) {
    put(home, manifest, { entries: [entry] })
    for (const off of ['', rule('name', router), rule('name', 'star'), rule('name', router) + rule('name', 'star')]) {
      put(home, settings, off)
      const s = scan({ home })
      expect(s.issues).toEqual([])
      expect(s.summary.clients.antigravity).toMatchObject({ direct: 0, readable: 0, routed: 0, shortcuts: 1 })
      expect(list(s, { client: 'antigravity' }).entries)
        .toMatchObject([{ via: 'shortcut', state: 'readable', manifest: '~/' + manifest }])
    }
  }
  put(home, settings, '')
  put(home, index + '/SKILL.md', markdown(router, 'Unlisted'))
  expect(scan({ home }).summary.clients.antigravity.shortcuts).toBe(1)
  unlinkSync(join(home, index, 'SKILL.md'))
  const other = '.config/magpie/skill-router/other'
  link(home, root + '/other-index', other)
  put(home, other + '/SKILL.md', markdown('other-index', 'See .skills/other/SKILL.md'))
  put(home, other + '/.skills/other/SKILL.md', markdown('other'))
  const uncertain = scan({ home })
  expect(list(uncertain, { client: 'antigravity' }).entries).toMatchObject([{ via: 'shortcut', state: 'unknown' }])
  expect(doctor(uncertain, { client: 'antigravity' }).count).toBe(0)
  put(home, index + '/SKILL.md', markdown(router, 'See .skills/star/SKILL.md'))
  unlinkSync(join(home, library, 'star', 'SKILL.md'))
  const broken = scan({ home })
  expect(list(broken, { client: 'antigravity' }).entries).toMatchObject([{ via: 'shortcut', state: 'missing' }])
  expect(doctor(broken, { client: 'antigravity' }).issues.map(i => i.code)).toEqual(['MISSING_ROUTE', 'UNDELIVERED'])
})

test('a target linked to the wrapper itself cannot count as a verified body', () => {
  populate(['star'])
  put(home, manifest, { entries: [{ path: '~/' + root, include_only: ['star'] }] })
  unlinkSync(join(home, index, '.skills/star'))
  link(home, index + '/.skills/star', index + '-slash/star')
  const s = scan({ home })
  expect(s.summary.clients.codex).toMatchObject({ shortcuts: 0, readable: 0, routed: 0 })
  expect(s.summary.clients.antigravity).toMatchObject({ shortcuts: 0, readable: 0, routed: 0 })
  expect(list(s, { via: 'route' }).entries).toMatchObject([{ state: 'invalid' }])
  expect(s.issues.some(i => i.code === 'CONFLICT')).toBe(false)
  expect(doctor(s, { client: 'codex' }).issues.map(i => i.code)).toContain('UNDELIVERED')
})

test('a different client index cannot validate a wrong link, even when both bodies have the same name', () => {
  populate(['star'])
  const other = '.claude/skills/' + router
  put(home, other + '/SKILL.md', markdown(router, 'See .skills/star/SKILL.md'))
  put(home, other + '/.skills/star/SKILL.md', markdown('star', 'Different source'))
  put(home, manifest, { entries: [{ path: '~/' + root + '/star' }, { path: '~/' + other }] })
  const correct = scan({ home })
  expect(correct.summary.clients.antigravity).toMatchObject({ readable: 1, routed: 1, shortcuts: 1 })
  expect(correct.issues.some(i => i.code === 'CONFLICT')).toBe(true)
  put(home, index + '-slash/star/SKILL.md', markdown('star', 'Read ~/' + other + '/.skills/star/SKILL.md'))
  const wrong = scan({ home })
  for (const client of ['codex', 'antigravity'] as const) {
    expect(list(wrong, { client, via: 'shortcut' }).entries).toMatchObject([{ state: 'missing' }])
    expect(doctor(wrong, { client }).issues.some(i => i.code === 'MISSING_ROUTE')).toBe(true)
  }
})

test('101 selected wrappers stay independent of two failed declarations and an inherited nested skill', () => {
  const names = Array.from({ length: 101 }, (_, i) => 'demo-' + i)
  populate(names)
  const entries = [{ path: '~/' + root }]
  put(home, manifest, { entries })
  const all = scan({ home })
  put(home, manifest, { entries: [{ path: '~/' + root, exclude: [router] }] })
  const narrow = scan({ home })
  expect(narrow.summary.clients.antigravity).toMatchObject({ readable: 0, routed: 0, shortcuts: 101 })
  expect(diff(all, narrow).modified).toEqual([])
  expect(narrow.issues).toEqual([])
  put(home, settings, rule('name', router) + rule('name', names[0]!))
  put(home, '.gemini/config/skills/group/leaf/SKILL.md', markdown('leaf'))
  put(home, 'team/skills.json', { entries: [{ path: '~/' + root }, { path: '~/.gemini/config/skills' }] })
  put(home, manifest, {
    inherits: [{ path: '~/team/skills.json', include_only: [...names, 'group/leaf'] }],
    entries: [{ path: '~/lost', include_only: ['green'] }, { path: '~/offline/blue/SKILL.md' }],
  })
  const s = scan({ home })
  expect(s.status).toBe('partial')
  expect(s.summary.clients.codex).toMatchObject({ routed: 0, shortcuts: 100 })
  expect(s.summary.clients.antigravity).toMatchObject({ readable: 1, direct: 1, routed: 0, shortcuts: 101 })
  expect(s.issues.map(i => [i.code, i.name])).toEqual([['MANIFEST_MISSING', 'blue'], ['MANIFEST_MISSING', 'green']])
  expect(report(s)).not.toContain('MISSING_ROUTE')
  expect(parseSnapshot(JSON.stringify(s))).toEqual(s)
})

test('a shared Codex wrapper keeps manifest evidence and never contributes a second body', () => {
  populate(['star'])
  const share = (only?: string[]) => put(home, manifest, { entries: [{ path: '~/' + root, include_only: only }] })
  share([router])
  const narrow = scan({ home })
  share()
  const wide = scan({ home })
  expect(wide.issues).toEqual([])
  expect(wide.summary.clients.antigravity).toMatchObject({ readable: 1, direct: 0, routed: 1, shortcuts: 1 })
  expect(diff(narrow, wide).added).toMatchObject([{ via: 'shortcut', client: 'antigravity', manifest: '~/' + manifest }])
  const [first, second] = list(wide, { via: 'shortcut' }).entries
  expect(first?.location).toBe(second?.location)
  expect(first?.resolved).toBe(second?.resolved)
  expect(first?.sha256).toBe(second?.sha256)
  put(home, settings, rule('name', router) + rule('name', 'star'))
  const disabled = scan({ home })
  expect(disabled.summary.clients.codex).toMatchObject({ routed: 0, shortcuts: 0 })
  expect(disabled.summary.clients.antigravity).toEqual(wide.summary.clients.antigravity)
  expect(disabled.issues).toEqual([])
  unlinkSync(join(home, library, 'star', 'SKILL.md'))
  const broken = scan({ home })
  expect(broken.summary.clients.antigravity).toMatchObject({ readable: 0, direct: 0, routed: 0, shortcuts: 0 })
  expect(list(broken, { client: 'antigravity', via: 'shortcut' }).entries[0]?.state).toBe('missing')
  expect(list(broken, { via: 'route' }).entries.every(e => e.state === 'missing')).toBe(true)
  expect(doctor(broken, { client: 'antigravity' }).issues.some(i => i.code === 'MISSING_ROUTE')).toBe(true)
  expect(report(broken)).not.toContain('CONFLICT')
})

test('same-source aliases stay distinct from real changes and unrelated native bodies with the same name', () => {
  populate(['star'])
  put(home, manifest, { entries: [{ path: '~/' + root }] })
  link(home, '.gemini/config/skills/star', library + '/star')
  link(home, '.gemini/config/skills/alias', index + '-slash/star')
  const same = scan({ home })
  expect(same.issues).toEqual([])
  expect(same.summary.clients.antigravity).toMatchObject({ direct: 1, routed: 1, readable: 1 })
  expect(list(same, { via: 'shortcut', name: 'alias' }).entries).toMatchObject([{ state: 'readable' }])
  unlinkSync(join(home, '.gemini/config/skills/star'))
  put(home, '.gemini/config/skills/star/SKILL.md', markdown('star', 'Another implementation'))
  const conflict = scan({ home })
  const found = doctor(conflict, { client: 'antigravity', name: 'star' }).issues
  expect(found.map(i => i.code)).toEqual(['CONFLICT', 'CONFLICT'])
  expect(found.every(i => !list(conflict, { via: 'shortcut' }).entries.some(e => e.location === i.location))).toBe(true)
})

test('an alias that sorts before a plain native wrapper gets the same classification, but a copy does not', () => {
  put(home, root + '/' + router + '/SKILL.md', markdown(router, 'See .skills/star/SKILL.md'))
  put(home, root + '/' + router + '/.skills/star/SKILL.md', markdown('star'))
  const body = markdown('star', 'Read ~/.codex/skills/magpie-skills/.skills/star/SKILL.md')
  put(home, root + '/star/SKILL.md', body)
  link(home, root + '/alias', root + '/star')
  link(home, root + '/zulu', root + '/star')
  put(home, manifest, { entries: [{ path: '~/' + root }] })
  const s = scan({ home })
  expect(s.issues).toEqual([])
  for (const client of ['antigravity', 'codex'] as const) {
    expect(s.summary.clients[client]).toMatchObject({ readable: 1, direct: 0, routed: 1, shortcuts: 3 })
  }
  put(home, '.gemini/config/skills/other/SKILL.md', body)
  const copy = scan({ home })
  expect(list(copy, { name: 'other' }).entries[0]?.via).toBe('direct')
  expect(doctor(copy, { name: 'star' }).count).toBeGreaterThan(0)
})

test('unlisted and disabled targets remain distinguishable from wrong paths and actual loss', () => {
  populate(['star'])
  put(home, index + '/SKILL.md', markdown(router, 'No listed skills'))
  const unlisted = scan({ home })
  expect(list(unlisted, { via: 'route' }).entries[0]?.state).toBe('unlisted')
  expect(unlisted.summary.clients.codex.shortcuts).toBe(1)
  expect(unlisted.issues.map(i => i.code)).toEqual(['UNLISTED'])
  put(home, settings, rule('name', router))
  put(home, index + '-slash/star/SKILL.md', markdown('star', 'Read ~/.codex/old/magpie-skills/.skills/star/SKILL.md'))
  const stale = scan({ home })
  expect(stale.summary.clients.codex.shortcuts).toBe(0)
  expect(stale.issues.some(i => i.code === 'MISSING_ROUTE')).toBe(true)
  expect(stale.issues.some(i => i.code === 'UNDELIVERED')).toBe(true)
  unlinkSync(join(home, index, '.skills/star'))
  expect(scan({ home }).summary.clients.codex.shortcuts).toBe(0)
})
