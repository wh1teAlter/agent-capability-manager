import { createHash } from 'node:crypto'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { diff, doctor, list, parseSnapshot, report, scan } from '../src/index.js'
import { marker, put, temp } from './fixture.js'

let dir: ReturnType<typeof temp>
let home: string
beforeEach(() => { dir = temp(); home = dir.home })
afterEach(() => dir.clean())

const command = 'local-' + marker
const url = 'https://invalid.example/path?value=' + marker + '#fragment'

function native(claude: unknown, codex: string, agy: unknown) {
  put(home, '.claude.json', { mcpServers: { demo: claude } })
  put(home, '.codex/config.toml', '[mcp_servers.demo]\n' + codex + '\n')
  put(home, '.gemini/config/mcp_config.json', { mcpServers: { demo: agy } })
  const s = scan({ home })
  const output = JSON.stringify(s) + report(s)
  expect(parseSnapshot(JSON.stringify(s))).toEqual(s)
  for (const value of [command, url, marker]) {
    expect(output).not.toContain(value)
    expect(output).not.toContain(createHash('sha256').update(value).digest('hex'))
  }
  expect(s.entries.every(e => !e.sha256 && !e.resolved)).toBe(true)
  return s
}

test('native transport follows each client schema and transport-only changes are visible to diff', () => {
  const local = native({ command }, 'command = "' + command + '"', { command })
  const remote = native({ type: 'http', url }, 'url = "' + url + '"', { serverUrl: url })
  for (const [s, transport] of [[local, 'stdio'], [remote, 'http']] as const) {
    expect(s.status).toBe('complete')
    expect(s.issues).toEqual([])
    expect(s.entries).toHaveLength(3)
    expect(s.entries.every(e => e.state === 'configured' && e.transport === transport)).toBe(true)
    expect(Object.values(s.summary.clients).map(c => c.mcp)).toEqual([1, 1, 1])
  }
  const changes = diff(local, remote)
  expect(changes.modified.map(m => m.fields)).toEqual([['transport'], ['transport'], ['transport']])
  const same = native({ type: 'streamable-http', url }, 'url = "' + url + '"', { url })
  expect(diff(remote, same).changed).toBe(false)
  const disabled = native({ type: 'http', url }, 'url = "' + url + '"\nenabled = false', { serverUrl: url, disabled: true })
  expect(list(disabled, { state: 'disabled' }).entries.map(e => e.client)).toEqual(['antigravity', 'codex'])
  expect(diff(remote, disabled).modified.map(m => m.fields)).toEqual([['state'], ['state']])
  expect(Object.values(disabled.summary.clients).map(c => c.mcp)).toEqual([1, 0, 0])
})

test('raw command and endpoint changes within the same transport leave no observable fingerprint', () => {
  const before = native({ command }, 'command = "' + command + '"', { serverUrl: url })
  const after = native({ type: 'stdio', command: 'different' }, 'command = "changed"', { url: 'https://elsewhere.invalid' })
  expect(after).toEqual(before)
  expect(diff(before, after).changed).toBe(false)
})

test('missing, ambiguous or mistyped native declarations keep a location and never count as configured', () => {
  const cases: [unknown, string, unknown][] = [
    [{ url }, 'args = ["' + marker + '"]', { args: [marker] }],
    [{ command: '  ' }, 'command = ""', { serverUrl: '   ' }],
    [{ type: 'http', url: 123 }, 'url = false', { command: [] }],
    [{ type: 'stdio', command, url }, 'command = "x"\nurl = "' + url + '"', { command, serverUrl: url }],
    [{ type: 'http', command }, 'url = "' + url + '"\nenabled = "false"', { command, disabled: 1 }],
    [{ type: 'sse' }, 'enabled = false', { url, serverUrl: url }],
    [{ type: 'unknown', url }, 'serverUrl = "' + url + '"', { httpUrl: url }],
    [null, 'url = "https://invalid.example"\ntype = "stdio"', { type: 'sse', url }],
  ]
  for (const example of cases) {
    const s = native(...example)
    expect(s.status).toBe('partial')
    expect(s.summary.errors).toBe(3)
    expect(s.entries).toHaveLength(3)
    expect(s.entries.every(e => e.state === 'invalid' && e.via === 'native')).toBe(true)
    expect(Object.values(s.summary.clients).map(c => c.mcp)).toEqual([0, 0, 0])
    for (const e of s.entries) {
      expect(doctor(s, { client: e.client, name: e.name }).issues).toMatchObject([
        { location: e.location, name: e.name, code: 'BAD_CONFIG' },
      ])
    }
  }
})

test('retains valid sibling entries, legacy Antigravity config, Claude SSE and WebSocket transports', () => {
  put(home, '.claude.json', {
    mcpServers: {
      valid: { command }, events: { type: 'sse', url }, socket: { type: 'ws', url: 'wss://invalid.example' },
      bad: { url },
    },
    projects: { ignored: { disabledMcpServers: ['valid'] } },
  })
  put(home, '.gemini/antigravity/mcp_config.json', {
    mcpServers: { old: { url, disabled: false }, unsupported: { sseUrl: url } },
  })
  const s = scan({ home })
  expect(s.status).toBe('partial')
  expect(s.summary.clients.claude.mcp).toBe(3)
  expect(s.summary.clients.antigravity.mcp).toBe(1)
  expect(list(s, { state: 'configured' }).entries.map(e => e.transport)).toEqual(['http', 'sse', 'ws', 'stdio'])
  expect(s.issues.map(i => i.name)).toEqual(['unsupported', 'bad'])
})

test('Codex reports conflicting transport options without exposing their values', () => {
  put(home, '.codex/config.toml', [
    '[mcp_servers.local]', 'command = "local"', 'http_headers = { Private = "' + marker + '" }',
    '[mcp_servers.remote]', 'url = "' + url + '"', 'args = ["' + marker + '"]',
    '[mcp_servers.ok]', 'url = "' + url + '"', 'http_headers = { Private = "' + marker + '" }',
  ].join('\n'))
  const s = scan({ home })
  expect(s.issues.map(i => i.name)).toEqual(['local', 'remote'])
  expect(s.summary.clients.codex.mcp).toBe(1)
  expect(JSON.stringify(s) + report(s)).not.toContain(marker)
})

test('Magpie omits a disabled hub without changing its semantics, but a missing library is distinct', () => {
  const absent = scan({ home })
  function backend(settings: object) {
    put(home, '.config/magpie/library.json', {
      ...settings, mcp: [
        { name: 'a', agents: ['codex'] }, { name: 'b', hub: 'direct' }, { name: 'c', hidden: true },
      ],
    })
    return scan({ home })
  }
  const omitted = backend({})
  const explicit = backend({ mcpHub: false })
  const enabled = backend({ mcpHub: true })
  expect(omitted).toEqual(explicit)
  expect(diff(omitted, explicit).changed).toBe(false)
  expect(omitted.sources.find(s => s.client === 'magpie')?.settings).toEqual({ mcpHub: false })
  expect(absent.sources.find(s => s.client === 'magpie')?.status).toBe('absent')
  expect(diff(absent, omitted).changed).toBe(true)
  expect(omitted.entries.map(e => e.routing)).toEqual(['direct', 'direct', 'direct'])
  expect(enabled.entries.map(e => e.routing)).toEqual(['router', 'direct', 'router'])
  expect(enabled.entries[2]?.state).toBe('disabled')
  const wrong = backend({ mcpHub: 'false' })
  expect(wrong.issues.map(i => i.code)).toEqual(['BAD_CONFIG'])
  expect(wrong.entries[0]?.routing).toBeUndefined()
  expect(wrong.entries[1]?.routing).toBe('direct')
})
