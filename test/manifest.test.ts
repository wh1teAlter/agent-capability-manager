import { chmodSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { diff, doctor, list, parseSnapshot, report, scan, type Snapshot } from '../src/index.js'
import { library, link, markdown, marker, put, temp } from './fixture.js'

let dir: ReturnType<typeof temp>
let home: string
const client = 'antigravity'
const manifest = '.gemini/config/skills.json'
const root = '.gemini/config/skills'

beforeEach(() => { dir = temp(); home = dir.home })
afterEach(() => dir.clean())

function read(config: object) {
  put(home, manifest, config)
  const s = scan({ home })
  expect(parseSnapshot(JSON.stringify(s))).toEqual(s)
  expect(diff(s, scan({ home })).changed).toBe(false)
  return s
}

function register(...names: string[]) {
  const skills = names.map(name => ({ name, agents: ['agy', 'antigravity'] }))
  put(home, '.config/magpie/library.json', { skills })
  for (const name of names) put(home, library + '/' + name + '/SKILL.md', markdown(name))
}

const undelivered = (s: Snapshot) => s.issues.filter(i => i.code === 'UNDELIVERED').map(i => i.name)

test('parent references agree when the manifest directory itself is a link', () => {
  put(home, 'custom/store/config/skills.json', {})
  link(home, '.gemini/config', 'custom/store/config')
  put(home, '.gemini/outline/SKILL.md', markdown('outline', 'unrelated'))
  put(home, 'custom/store/outline/SKILL.md', markdown('outline', 'actual'))
  for (const path of ['../outline', './../outline', '~/.gemini/config/../outline']) {
    const s = read({ entries: [{ path }] })
    expect(s.entries).toMatchObject([{ location: '~/custom/store/outline/SKILL.md' }])
  }
  const previous = scan({ home })
  put(home, 'custom/store/outline/SKILL.md', markdown('outline', 'updated'))
  expect(diff(previous, read({ entries: [{ path: '../outline' }] })).modified.map(m => m.fields)).toEqual([['sha256']])
})

test('a required SKILL.md failure is local to that declaration, including repeated references', () => {
  register('alpha', 'bravo')
  const entry = { path: '~/team/alpha/SKILL.md' }
  const file = join(home, 'team/alpha/SKILL.md')
  put(home, 'team/alpha/SKILL.md', markdown('alpha'))
  const before = read({ entries: [entry] })
  expect(undelivered(before)).toEqual(['bravo'])
  chmodSync(file, 0)
  const denied = read({ entries: [entry] })
  expect(undelivered(denied)).toEqual(['bravo'])
  expect(doctor(denied, { name: 'alpha' }).issues).toMatchObject([{ code: 'UNREADABLE' }])
  unlinkSync(file)
  const one = read({ entries: [entry] })
  expect(one.status).toBe('partial')
  expect(undelivered(one)).toEqual(['bravo'])
  expect(diff(before, one).issues.removed).toEqual([])
  const two = read({ entries: [entry, entry] })
  const issues = doctor(two, { name: 'alpha' }).issues
  expect(issues.map(i => i.code)).toEqual(['MANIFEST_MISSING', 'MANIFEST_MISSING'])
  expect(new Set(issues.map(i => i.location)).size).toBe(2)
  expect(diff(one, two).issues.added).toEqual([issues[1]])
  for (const issue of issues) expect(report(two)).toContain(issue.location)
  const excluded = read({ entries: [entry], exclude: ['alpha'] })
  expect(excluded.status).toBe('complete')
  expect(undelivered(excluded)).toEqual(['alpha', 'bravo'])
  expect(undelivered(read({ entries: [{ path: '~/team/magpie-skills/SKILL.md' }] }))).toEqual([])
})

test('a missing parent step preserves the named skill, exclusions and other delivery warnings', () => {
  register('alpha', 'bravo')
  const entries = [{ path: '~/missing/../team/alpha/SKILL.md' }]
  const failed = read({ entries })
  expect(failed.status).toBe('partial')
  expect(doctor(failed, { name: 'alpha' }).issues).toMatchObject([{ code: 'MANIFEST_MISSING' }])
  expect(undelivered(failed)).toEqual(['bravo'])
  expect(read({ entries: [{ path: '~/missing/../team/alpha/./SKILL.md' }] })).toEqual(failed)
  const excluded = read({ entries, exclude: ['alpha'] })
  expect(excluded.status).toBe('complete')
  expect(undelivered(excluded)).toEqual(['alpha', 'bravo'])
  expect(undelivered(read({ entries: [{ path: '~/missing/../team/magpie-skills/SKILL.md' }] }))).toEqual([])
})

test('unavailable collections respect the selected intersection and preserve distinct failure origins', () => {
  register('red', 'blue', 'green')
  const entries = [
    { path: '~/offline', include_only: ['red', 'green', 'team/blue'], exclude: ['red'] },
    { path: '~/other', include_only: ['blue'] },
  ]
  put(home, 'project/skills.json', { entries, exclude: ['green'] })
  const from = { path: '~/project/skills.json', include_only: ['red', 'blue', 'green'] }
  const s = read({ inherits: [from] })
  expect(s.status).toBe('partial')
  expect(undelivered(s)).toEqual(['green', 'red'])
  const affected = doctor(s, { client, name: 'blue' }).issues
  expect(affected.map(i => i.level)).toEqual(['error', 'error'])
  expect(affected.every(i => i.location.includes('project/skills.json'))).toBe(true)
  expect(new Set(affected.map(i => i.location)).size).toBe(2)
  const absent = { path: '~/unavailable/skills.json', include_only: ['red'] }
  const repeated = read({ inherits: [absent, absent] })
  expect(undelivered(repeated)).toEqual(['blue', 'green'])
  expect(doctor(repeated, { name: 'red' }).count).toBe(2)
  expect(repeated.sources.filter(i => i.status === 'failed')).toHaveLength(1)
  expect(undelivered(read({ entries: [{ path: '~/unknown' }] }))).toEqual([])
})

test('inheritance constraints apply to the union, not as individual requests at each unavailable root', () => {
  register('leaf', 'pending', 'other')
  put(home, 'ok/leaf/SKILL.md', markdown('leaf'))
  put(home, 'a/skills.json', { entries: [{ path: '~/ok' }, { path: '~/lost' }] })
  const path = '~/a/skills.json'
  const union = read({ inherits: [{ path, include_only: ['leaf', 'other'] }] })
  expect(union.status).toBe('partial')
  expect(undelivered(union)).toEqual(['pending'])
  expect(doctor(union, { name: 'leaf' }).count).toBe(0)
  expect(union.issues.filter(i => i.code === 'MANIFEST_MISSING')).toMatchObject([
    { location: expect.stringContaining('a/skills.json'), level: 'error' },
  ])
  put(home, 'b/skills.json', { entries: [{ path: '~/lost' }] })
  for (const [outer, inner] of [['group/leaf', 'leaf'], ['leaf', 'group/leaf']]) {
    put(home, 'a/skills.json', { inherits: [{ path: '~/b/skills.json', include_only: [inner] }] })
    const nested = read({ inherits: [{ path, include_only: [outer] }] })
    expect(undelivered(nested)).toEqual(['other', 'pending'])
    expect(nested.issues.filter(i => i.code === 'MANIFEST_MISSING')).toMatchObject([
      { location: expect.stringContaining('b/skills.json'), level: 'error' },
    ])
  }
})

test('failed references expose positions without echoing rejected paths or unsafe names', () => {
  const bad = ['~/api-key-' + marker + '/SKILL.md', 'https://bad.invalid/?q=' + marker,
    ...['.ssh', '.codex/memories', '.orca/bots', '..'].map(dir => '~/missing/../' + dir + '/' + marker + '/SKILL.md'),
    join(dir.root, marker, 'SKILL.md'), '~/.ssh/' + marker + '/SKILL.md', '~/broken\n' + marker]
  const s = read({
    entries: [...bad.map(path => ({ path })), null, { path: 'skills', include_only: ['../' + marker] }],
    inherits: [{ path: '~/.orca/bots/' + marker + '/skills.json' }],
  })
  expect(s.status).toBe('partial')
  expect(new Set(s.issues.map(i => i.location)).size).toBe(bad.length + 3)
  const output = JSON.stringify(s) + report(s)
  for (const raw of [marker, dir.root, 'bad.invalid', 'api-key-']) expect(output).not.toContain(raw)
})

test('only verified nested paths exempt an implicit group, never its siblings or its own body', () => {
  const entry = { path: 'skills', include_only: ['database/migrate-schema'] }
  put(home, root + '/database/migrate-schema/SKILL.md', markdown('migrate-schema'))
  const nested = read({ entries: [entry] })
  expect(nested.entries).toMatchObject([{ name: 'migrate-schema', via: 'manifest', state: 'readable' }])
  expect(nested.issues).toEqual([])
  expect(report(nested)).not.toContain('MISSING_BODY')
  put(home, 'external/database/migrate-schema/SKILL.md', markdown('migrate-schema'))
  const external = read({ entries: [{ ...entry, path: '~/external' }] })
  expect(external.issues).toMatchObject([{ code: 'MISSING_BODY', name: 'database' }])
  expect(external.entries.find(e => e.via === 'manifest')?.sha256).toEqual(nested.entries[0]?.sha256)
  for (const path of ['skills/database/migrate-schema', 'skills/database/migrate-schema/SKILL.md']) {
    expect(read({ entries: [{ path }] }).issues).toEqual([])
  }
  put(home, root + '/sibling/README.md', marker)
  link(home, root + '/broken', 'absent')
  const siblings = read({ entries: [entry] })
  expect(siblings.issues.map(i => [i.name, i.code])).toEqual([['broken', 'BROKEN_LINK'], ['sibling', 'MISSING_BODY']])
  const explicit = read({ entries: [{ ...entry, include_only: [...entry.include_only, 'database'] }] })
  expect(doctor(explicit, { name: 'database' }).issues).toMatchObject([{ code: 'MANIFEST_MISSING' }])
  const parent = root + '/database/SKILL.md'
  put(home, parent, markdown('database'))
  expect(list(read({ entries: [entry] }), { client, state: 'readable' }).count).toBe(2)
  put(home, parent, '')
  expect(doctor(read({ entries: [entry] }), { name: 'database' }).issues).toMatchObject([{ code: 'BAD_BODY' }])
  unlinkSync(join(home, parent))
  link(home, parent, 'missing/SKILL.md')
  expect(doctor(read({ entries: [entry] }), { name: 'database' }).issues).toMatchObject([{ code: 'BROKEN_LINK' }])
})

test('inherited nested selection works through a linked personal root without scanning arbitrary children', () => {
  link(home, root, 'team/skills')
  put(home, 'team/skills/group/deep/one/SKILL.md', markdown('one'))
  put(home, 'team/skills/group/deep/two/SKILL.md', markdown('two'))
  put(home, 'team/.agents/skills.json', { entries: [{ path: 'skills' }] })
  const inherits = [{ path: '~/team/.agents/skills.json', include_only: ['group/deep/one'] }]
  const s = read({ inherits })
  expect(s.entries).toMatchObject([{ name: 'one', via: 'manifest', manifest: '~/team/.agents/skills.json' }])
  expect(s.issues).toEqual([])
  expect(read({ inherits, exclude: ['one'] }).issues).toMatchObject([{ code: 'MISSING_BODY', name: 'group' }])
})
