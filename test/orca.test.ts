import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { diff, list, parseSnapshot, report, scan } from '../src/index.js'
import { link, marker, markdown, put, temp } from './fixture.js'

const opened = vi.hoisted(() => [] as string[])
vi.mock('node:fs', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs')>()
  return {
    ...fs,
    openSync: (...args: Parameters<typeof fs.openSync>) => {
      opened.push(String(args[0]))
      return fs.openSync(...args)
    },
  }
})

const root = '.orca/bots'
let dir: ReturnType<typeof temp>
let home: string
beforeEach(() => {
  dir = temp()
  home = dir.home
  opened.length = 0
})
afterEach(() => {
  dir.clean()
  vi.unstubAllEnvs()
})

function bot(id: string, name: string, agent = 'codex') {
  put(home, root + '/' + id + '/bot.json', {
    name, agent, specialty: marker, instructions: marker, chats: [marker], paused: false,
    hostMcpServers: true, own: [{ name: 'Private MCP', command: marker }], inherited: [marker],
  })
}

test('uses only the selected local roster and role metadata without inferring MCP access or activity', () => {
  const base = root + '/bot-id'
  bot('bot-id', 'Demo Bot')
  bot('other-id', '协作', 'antigravity')
  bot('group-chat', 'Group')
  bot('.hidden', 'Hidden')
  put(home, root + '/unused/README.md', marker)
  put(home, base + '/SOUL.md', marker)
  put(home, base + '/chats/chat.json', marker)
  put(home, base + '/skills/local/SKILL.md', markdown(marker))
  put(home, '.config/magpie/local-skills/team/linked/SKILL.md', markdown(marker))
  link(home, base + '/skills/linked', '.config/magpie/local-skills/team/linked')
  put(home, '.codex/config.toml', '[mcp_servers.native]\ncommand = "fixture"\nenabled = true')
  put(home, '.orca/paired/peer/bots/remote/bot.json', { name: 'Demo Bot', agent: 'claude' })
  put(dir.root, root + '/local/bot.json', { name: 'Outside', agent: 'codex' })
  vi.stubEnv('HOME', dir.root)
  for (const key of ['ORCA_ENVIRONMENT', 'ORCA_CLI_COMMAND', 'ORCA_PAIRING_CODE']) vi.stubEnv(key, marker)

  const s = scan({ home })
  expect(s.status).toBe('complete')
  expect(s.summary.orca).toEqual({ bots: 2, roleSkills: 2, inherited: null, own: null, host: null, hostEnabled: null })
  expect(s.summary.clients.codex.mcp).toBe(1)
  expect(list(s, { client: 'orca', kind: 'mcp' }).count).toBe(0)
  expect(list(s, { bot: 'Demo Bot' }).count).toBe(3)
  expect(list(s, { via: 'role' }).entries.every(e => e.state === 'configured' && !e.sha256)).toBe(true)
  expect(list(s, { via: 'bot' }).entries.map(e => [e.name, e.agent, e.state])).toEqual([
    ['Demo Bot', 'codex', 'registered'], ['协作', 'antigravity', 'registered'],
  ])
  expect(opened.sort()).toEqual(['.codex/config.toml', base + '/bot.json', root + '/other-id/bot.json']
    .map(p => join(home, p)).sort())
  expect(s.sources.filter(r => r.status === 'unverified').map(r => r.location)).toEqual(['orca/host', 'orca/tools'])
  expect(report(s)).toContain('未核实')
  expect(report(s)).not.toContain('0 条继承')
  expect(JSON.stringify(s) + report(s)).not.toContain(marker)
  expect(JSON.stringify(s)).not.toContain('Private MCP')
  expect(parseSnapshot(JSON.stringify(s))).toEqual(s)
  expect(diff(s, scan({ home })).changed).toBe(false)
  bot('bot-id', 'Demo Bot', 'claude')
  expect(diff(s, scan({ home })).modified.map(m => m.fields)).toEqual([['agent']])
})

test('invalid, duplicate and linked Bot metadata cannot create additional Bots', () => {
  bot('a', 'First')
  bot('b', 'First')
  bot('c', 'bad\nname')
  put(home, root + '/d/bot.json', { name: 'Missing Agent' })
  put(home, root + '/e/bot.json', '{' + marker)
  link(home, root + '/copy', root + '/a')
  link(home, root + '/f/bot.json', root + '/a/bot.json')
  put(home, root + '/f/skills/unused/SKILL.md', marker)
  const s = scan({ home })
  expect(s.status).toBe('partial')
  expect(s.entries.map(e => e.name)).toEqual(['First'])
  expect(s.issues.map(i => i.code)).toEqual(expect.arrayContaining(['OUTSIDE', 'BAD_CONFIG', 'DUPLICATE']))
  expect(opened.filter(p => p.endsWith('/a/bot.json'))).toHaveLength(1)
  expect(JSON.stringify(s)).not.toContain(marker)
})

test('restricts roster and role links before reading targets and diagnoses damaged entries', () => {
  bot('roster', 'Demo')
  const base = root + '/roster/skills'
  put(home, 'arbitrary/item/SKILL.md', marker)
  link(home, base + '/unsafe', 'arbitrary/item')
  link(home, base + '/gone', '.agents/skills/gone')
  put(home, base + '/empty/SKILL.md', '')
  put(home, base + '/no-body/README.md', marker)
  put(home, '.agents/skills/shared/SKILL.md', markdown('shared'))
  link(home, base + '/shared', '.agents/skills/shared')
  const s = scan({ home })
  expect(s.summary.orca.roleSkills).toBe(1)
  expect(s.issues.map(i => i.code)).toEqual(expect.arrayContaining(['BROKEN_LINK', 'OUTSIDE', 'BAD_BODY', 'MISSING_BODY']))
  expect(opened.some(p => p.includes('arbitrary') || p.includes('/skills/empty'))).toBe(false)
  expect(JSON.stringify(s)).not.toContain(marker)
  link(dir.root, root, 'isolated home/' + root)
  expect(scan({ home: dir.root }).summary.orca.bots).toBeNull()
})

test('the opt-out also protects indirect links through a client root', () => {
  bot('a', 'Demo')
  put(home, root + '/a/skills/role/SKILL.md', marker)
  link(home, '.codex/skills/linked', root + '/a/skills/role')
  const s = scan({ home, orca: false })
  expect(opened).toEqual([])
  expect(s.entries.some(e => e.client === 'orca')).toBe(false)
  expect(s.sources.filter(x => x.client === 'orca').every(x => x.status === 'disabled')).toBe(true)
  expect(s.summary.orca.bots).toBeNull()
  expect(s.issues.map(i => i.code)).toEqual(['OUTSIDE'])
})

test('missing role evidence stays unknown and a former v1 tool snapshot remains offline-readable', () => {
  bot('record', 'Local')
  const local = scan({ home })
  expect(local.summary.orca.roleSkills).toBeNull()
  expect(report(local)).toContain('未读到岗位技能目录')

  const legacy = scan({ home, orca: false })
  legacy.sources = legacy.sources.filter(s => s.client !== 'orca')
  for (const location of ['orca/bots', 'orca/tools', 'orca/host']) {
    legacy.sources.push({ client: 'orca', location, status: 'read' })
  }
  legacy.entries = [
    { client: 'orca', kind: 'bot', via: 'bot', name: 'Local', location: 'orca/bots', state: 'configured', hostMcpServers: true },
    { client: 'orca', kind: 'mcp', via: 'host', name: 'Host', location: 'orca/host', state: 'configured' },
    { client: 'orca', kind: 'mcp', via: 'own', name: 'Own', location: 'orca/tools', state: 'configured', bot: 'Local' },
    { client: 'orca', kind: 'mcp', via: 'inherited', name: 'Bridge', location: 'orca/tools', state: 'configured', bot: 'Local' },
  ]
  legacy.summary.orca = { bots: 1, inherited: 1, own: 1, host: 1, hostEnabled: 1 }
  legacy.status = 'complete'
  const restored = parseSnapshot(JSON.stringify(legacy))
  expect(restored).toEqual(legacy)
  expect(report(restored)).toContain('历史快照')
  expect(list(restored, { bot: 'Local' }).count).toBe(3)
  expect(diff(restored, local).changed).toBe(true)
})
