import { join } from 'node:path'
import { unlinkSync } from 'node:fs'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { diff, doctor, list, report, scan } from '../src/index.js'
import { library, link, markdown, populate, put, temp } from './fixture.js'

let dir: ReturnType<typeof temp>
let home: string
beforeEach(() => { dir = temp(); home = dir.home })
afterEach(() => dir.clean())

const router = '.claude/skills/magpie-skills'
const suffix = '.skills/one/SKILL.md'

test('a verified custom router keeps working after removing only the optional library', () => {
  const config = '.config/magpie/library.json'
  const real = '.config/magpie/skill-router/codex'
  const ref = '~/.codex/skills/team-tools/.skills/outline/SKILL.md'
  const src = real + '/.skills/outline/SKILL.md'
  put(home, config, { skillRouterName: 'team-tools', skillRouter: true })
  put(home, src, markdown('outline'))
  put(home, real + '/SKILL.md', markdown('team-tools', ref))
  put(home, real + '-slash/outline/SKILL.md', 'Read ' + ref)
  link(home, '.codex/skills/team-tools', real)
  link(home, '.codex/skills/outline', real + '-slash/outline')
  const before = scan({ home })
  expect(before.issues).toEqual([])
  unlinkSync(join(home, config))
  const local = scan({ home })
  expect(local.issues).toEqual([])
  expect(diff(before, local, { client: 'codex' }).changed).toBe(false)
  expect(diff(before, local, { client: 'magpie' }).changed).toBe(true)
  put(home, real + '-slash/outline/SKILL.md', 'Read ~/' + src)
  const physical = scan({ home })
  expect(physical.issues).toEqual([])
  expect(list(physical, { via: 'shortcut' }).entries).toMatchObject([{ state: 'readable', router: 'team-tools' }])
  unlinkSync(join(home, src))
  expect(doctor(scan({ home }), { client: 'codex' }).issues.map(i => i.code)).toContain('MISSING_ROUTE')
})

function routes() {
  put(home, '.config/magpie/library.json', { skills: [{ name: 'one', agents: ['claude', 'agy'] }] })
  put(home, library + '/one/SKILL.md', markdown('one'))
  link(home, router + '/.skills/one', library + '/one')
  put(home, '.gemini/config/skills.json', {
    entries: [{ path: '~/.claude/skills', include_only: ['magpie-skills'] }],
  })
}

function index(reference: string) {
  put(home, router + '/SKILL.md', markdown('magpie-skills', reference))
  return scan({ home })
}

test('requires complete index targets and reports the state change to every consuming client', () => {
  routes()
  const before = index('[one](' + suffix + ')')
  expect(list(before, { via: 'route', state: 'readable' }).count).toBe(2)
  for (const target of [suffix + '.bak', 'old' + suffix, 'none', 'https://invalid.example/' + suffix,
    join(home, 'old', router, suffix), '/outside/' + suffix, 'missing/../' + suffix, suffix + '?query']) {
    const s = index('[one](' + target + ')')
    expect(s.status).toBe('complete')
    expect(s.summary.clients.claude.routed).toBe(0)
    expect(s.summary.clients.antigravity.routed).toBe(0)
    expect(list(s, { via: 'route', state: 'unlisted' }).count).toBe(2)
    expect(s.issues.map(i => i.code).sort()).toEqual(['UNDELIVERED', 'UNDELIVERED', 'UNLISTED', 'UNLISTED'])
    const delta = diff(before, s)
    expect(delta.modified.filter(m => m.before.via === 'route').map(m => m.fields)).toEqual([['state'], ['state']])
    expect(JSON.stringify(s)).not.toContain(home)
  }
})

test('normalizes supported home, absolute, relative, code and Markdown paths including spaces', () => {
  routes()
  for (const ref of [suffix, './' + suffix, 'See ~/' + router + '/' + suffix,
    'Read ' + join(home, router, suffix), 'SKILL.md: `' + join(home, router, suffix) + '`',
    '[one](' + join(home, router, suffix) + ')']) {
    const s = index(ref)
    expect(doctor(s).count).toBe(0)
    expect(list(s, { via: 'route', state: 'readable' }).count).toBe(2)
  }
  const s = index('No reference')
  expect(s.summary.clients.claude.routed).toBe(0)
  put(home, router + '/SKILL.md', '---\nname: magpie-skills\ndescription: ' + suffix + '\n---\nNo reference\n')
  expect(scan({ home }).summary.clients.claude.routed).toBe(0)
})

test('an indexed path cannot certify another unlisted alias of the same file', () => {
  put(home, router + '/' + suffix, markdown('one'))
  link(home, router + '/.skills/alias', router + '/.skills/one')
  const s = index('See ' + suffix)
  expect(list(s, { via: 'route', state: 'readable' }).entries.map(e => e.name)).toEqual(['one'])
  expect(list(s, { via: 'route', state: 'unlisted' }).entries.map(e => e.name)).toEqual(['alias'])
})

test('checks shortcuts independently of a working index for both Claude and Codex', () => {
  populate(home)
  const valid = scan({ home })
  expect(list(valid, { via: 'shortcut', state: 'readable' }).count).toBe(2)
  const stubs = ['.claude/commands/outline.md', '.config/magpie/skill-router/codex-slash/outline/SKILL.md']
  for (const mutate of [(p: string) => p + '.bak', (p: string) => p.replace('/.skills/', '/old.skills/'),
    (p: string) => p.replace('~/', '~/old/'), (p: string) => p.replace('~/', '/outside/')]) {
    for (const [i, id] of ['claude', 'codex'].entries()) {
      const path = '~/.'.concat(id, '/skills/magpie-skills/.skills/outline/SKILL.md')
      put(home, stubs[i]!, 'Read `' + mutate(path) + '`')
    }
    const s = scan({ home })
    expect(s.summary.clients.claude.routed).toBe(1)
    expect(s.summary.clients.codex.routed).toBe(1)
    expect(list(s, { via: 'shortcut' }).count).toBe(2)
    expect(list(s, { via: 'shortcut', state: 'readable' }).count).toBe(0)
    expect(doctor(s).issues.map(i => i.code)).toEqual(['MISSING_ROUTE', 'MISSING_ROUTE'])
    expect(diff(valid, s).modified.filter(m => m.fields.includes('state'))).toHaveLength(2)
  }
  put(home, stubs[0]!, 'Read ../skills/magpie-skills/.skills/outline/SKILL.md')
  put(home, stubs[1]!, 'Read ../magpie-skills/.skills/outline/SKILL.md')
  expect(list(scan({ home }), { via: 'shortcut', state: 'readable' }).count).toBe(2)
})

test('a stale absolute link cannot be rescued by a local body or a same-named route', () => {
  routes()
  const stale = join(home, 'old-profile', router, suffix)
  put(home, 'old-profile/' + router + '/' + suffix, markdown('one', 'unrelated'))
  put(home, '.claude/commands/one.md', 'Read `' + stale + '`')
  const s = index('Read `' + stale + '`')
  expect(list(s, { via: 'shortcut' }).entries[0]?.state).toBe('missing')
  expect(list(s, { via: 'route', state: 'readable' }).count).toBe(0)
  expect(list(s, { via: 'route', state: 'unlisted' }).count).toBe(2)
  expect(report(s)).not.toContain('old-profile')
})

test('uses the real client root while keeping the logical Magpie router path for both index and shortcut', () => {
  const selected = '.gemini/config/skills.json'
  put(home, selected, { entries: [{ path: '~/.claude/skills', include_only: ['magpie-skills'] }] })
  put(home, library + '/one/SKILL.md', markdown('one'))
  for (const client of ['codex', 'claude']) {
    const real = 'dotfiles/' + client + ' skills'
    const generated = '.config/magpie/skill-router/' + client
    const dest = join(home, real, 'magpie-skills', suffix)
    link(home, '.' + client + '/skills', real)
    link(home, real + '/magpie-skills', generated)
    link(home, generated + '/.skills/one', library + '/one')
    put(home, generated + '/SKILL.md', markdown('magpie-skills', 'SKILL.md: \`' + dest + '\`'))
    const stub = markdown('one', 'Read \`' + dest + '\`')
    if (client === 'claude') put(home, '.claude/commands/one.md', stub)
    else {
      put(home, generated + '-slash/one/SKILL.md', stub)
      link(home, real + '/one', generated + '-slash/one')
    }
  }
  const s = scan({ home })
  expect(s.issues).toEqual([])
  expect(list(s, { via: 'route', state: 'readable' }).count).toBe(3)
  expect(list(s, { via: 'shortcut', state: 'readable' }).count).toBe(2)
  // Even when both links lead to the same physical document, a different client's path is stale.
  put(home, '.claude/commands/one.md', 'Read \`' + join(home, 'dotfiles/codex skills/magpie-skills', suffix) + '\`')
  const cross = scan({ home })
  expect(doctor(cross, { client: 'claude' }).issues.map(i => i.code)).toEqual(['MISSING_ROUTE'])
  expect(cross.summary.clients.codex.shortcuts).toBe(1)
})

test('Codex selectors apply to native stubs and routers, never directly to hidden index targets', () => {
  populate(home)
  const path = '.codex/config.toml'
  const rule = (selector: string, enabled: boolean) => '[[skills.config]]\n' + selector + '\nenabled = ' + enabled + '\n'
  const measure = (rules: string) => {
    put(home, path, rules)
    const s = scan({ home })
    const entries = list(s, { client: 'codex' }).entries
    return ['router', 'shortcut', 'route'].map(via => entries.find(e => e.via === via)?.state)
  }
  const off = rule('name = "outline"', false)
  const stub = 'path = "~/.codex/skills/outline/SKILL.md"'
  expect(measure(off)).toEqual(['readable', 'disabled', 'readable'])
  expect(measure(rule(stub, false))).toEqual(['readable', 'disabled', 'readable'])
  expect(measure(off + rule(stub, true))).toEqual(['readable', 'readable', 'readable'])
  expect(measure(rule('path = "~/.codex/skills/magpie-skills/.skills/outline/SKILL.md"', false)))
    .toEqual(['readable', 'readable', 'readable'])
  expect(measure(rule('name = "magpie-skills"', false))).toEqual(['disabled', 'readable', 'disabled'])
})

test('Magpie backend overrides and hidden state survive list, report and diff', () => {
  function backend(extra: object, mcpHub = true) {
    put(home, '.config/magpie/library.json', {
      mcpHub, mcp: [{ name: 'sample', agents: ['codex'], transport: 'stdio', ...extra }],
    })
    return scan({ home })
  }
  const shared = backend({})
  const direct = backend({ hub: 'direct' })
  expect(list(shared, { via: 'backend' }).entries[0]?.routing).toBe('router')
  expect(direct.entries[0]).toMatchObject({ routing: 'direct', hub: 'direct', state: 'registered' })
  expect(diff(shared, direct).modified[0]?.fields).toEqual(['hub', 'routing'])
  expect(report(direct)).toContain('分发 direct')
  expect(report(direct)).not.toContain('分发 router')
  const dormant = backend({ agents: [] })
  const hidden = backend({ agents: [], hidden: true })
  expect(hidden.entries[0]).toMatchObject({ state: 'disabled', hidden: true, targets: [] })
  expect(hidden.summary.registry.backends).toBe(1)
  expect(diff(dormant, hidden).modified[0]?.fields).toEqual(['hidden', 'state'])
  expect(report(hidden)).toContain('已隐藏')
  expect(backend({}, false).entries[0]?.routing).toBe('direct')
  expect(backend({ hub: 'direct' }, false).entries[0]?.hub).toBe('direct')
  for (const invalid of [{ hidden: 1 }, { hub: 'invalid' }, { hub: false }]) {
    expect(backend(invalid).issues.map(i => i.code)).toEqual(['BAD_CONFIG'])
  }
})
