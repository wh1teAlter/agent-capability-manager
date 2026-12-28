import { join } from 'node:path'
import { parse as toml } from 'smol-toml'
import { Fault, faultCode, label, record, safeName } from './files.js'
import { Inventory } from './inventory.js'
import { Markdown } from './markdown.js'
import { compare, transports, type Entry, type Reader, type Source, type Transport } from './model.js'

type ObjectMap = Record<string, unknown>

export function parseConfig(text: string, format: 'toml' | 'json' = 'json'): ObjectMap {
  try {
    const data: unknown = format === 'toml' ? toml(text) : JSON.parse(text)
    if (record(data)) return data
  } catch { /* parser errors can include configuration contents */ }
  throw new Fault('BAD_CONFIG')
}

export function transport(value: unknown): Transport | undefined {
  return transports.find(t => t === value)
}

export function arrayOf(value: unknown): unknown[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new Fault('BAD_CONFIG')
  if (value.length > 4096) throw new Fault('LIMIT')
  return value
}

function addLibraryEntry(inv: Inventory, md: Markdown, row: ObjectMap, kind: 'skill' | 'mcp',
  config: string, hub: boolean | undefined) {
  const name = row.name
  const location = label(config)
  if (!safeName(name)) return inv.issue('magpie', location, 'BAD_NAME')
  const e: Entry = {
    kind, name, client: 'magpie', via: kind === 'skill' ? 'library' : 'backend',
    location, state: 'registered',
  }
  if (row.agents !== undefined) {
    if (Array.isArray(row.agents) && row.agents.length <= 256 && row.agents.every(safeName)) {
      e.targets = [...new Set<string>(row.agents)].sort(compare)
    } else inv.issue('magpie', location, 'BAD_CONFIG', name)
  }
  if (kind === 'skill') {
    if (row.offHere === true) {
      e.offHere = true
      e.state = 'disabled'
    } else if (row.offHere !== undefined && typeof row.offHere !== 'boolean') {
      e.state = 'invalid'
      inv.issue('magpie', location, 'BAD_CONFIG', name)
    }
    if (row.router === 'direct') e.routing = 'direct'
    const path = join('.config/magpie/library/skills', name, 'SKILL.md')
    // A library record alone does not prove that a body was distributed to any client.
    try {
      const doc = md.read(path, e)
      e.resolved ??= label(path)
      if (doc.invalidMetadata) inv.issue('magpie', label(path), 'BAD_BODY', name, 'warning')
    } catch (error) {
      const code = faultCode(error)
      const missing = code === 'ABSENT' || code === 'BROKEN_LINK' || code === 'BAD_BODY'
      inv.issue('magpie', label(path), code === 'ABSENT' ? 'MISSING_BODY' : code, name, missing ? 'warning' : 'error')
    }
  } else {
    if (row.hub === 'direct') e.hub = 'direct'
    if (row.hub !== undefined && row.hub !== '' && row.hub !== 'direct') {
      inv.issue('magpie', location, 'BAD_CONFIG', name)
    } else if (e.hub || hub === false) e.routing = 'direct'
    else if (hub === true) e.routing = 'router'
    if (row.hidden === true) {
      e.hidden = true
      e.state = 'disabled'
    } else if (row.hidden !== undefined && typeof row.hidden !== 'boolean') {
      inv.issue('magpie', location, 'BAD_CONFIG', name)
    }
    const protocol = transport(row.transport)
    if (protocol) e.transport = protocol
  }
  inv.add(e)
}

export function magpie(inv: Inventory, md: Markdown): string {
  const path = '.config/magpie/library.json'
  const location = label(path)
  let routerName = 'magpie-skills'
  inv.observe('magpie', location, () => {
    const data = parseConfig(inv.home.config(path))
    const settings: NonNullable<Source['settings']> = {}
    if (data.skillRouterName) {
      if (safeName(data.skillRouterName)) settings.routerName = routerName = data.skillRouterName
      else inv.issue('magpie', location, 'BAD_NAME')
    }
    for (const key of ['skillRouter', 'mcpHub'] as const) {
      if (typeof data[key] === 'boolean') settings[key] = data[key]
      else if (data[key] !== undefined) inv.issue('magpie', location, 'BAD_CONFIG')
    }
    // Magpie persists this Go bool with omitempty. An invalid type is still unknown.
    if (data.mcpHub === undefined) settings.mcpHub = false
    for (const key of ['skills', 'mcp'] as const) {
      const list = data[key]
      // Only the two top-level Go slices may be serialized as null when empty.
      if (list === undefined || list === null) continue
      if (!Array.isArray(list) || list.length > 4096) {
        inv.issue('magpie', location, Array.isArray(list) ? 'LIMIT' : 'BAD_CONFIG')
        continue
      }
      for (const item of list) {
        if (record(item)) addLibraryEntry(inv, md, item, key === 'skills' ? 'skill' : 'mcp', path, settings.mcpHub)
        else inv.issue('magpie', location, 'BAD_CONFIG')
      }
    }
    return settings
  })
  return routerName
}

function nativeTransport(client: Reader, server: ObjectMap): Transport | undefined {
  // Inspect only the shape of the endpoint. Never expand variables, resolve commands,
  // store connection strings or turn them into fingerprints.
  const fields = ['command', 'url', 'serverUrl'].filter(key => server[key] !== undefined)
  if (fields.length !== 1) return
  const field = fields[0]!
  if (field === 'serverUrl' && client !== 'antigravity') return
  const value = server[field]
  if (typeof value !== 'string' || !value.trim()) return

  const local = field === 'command'
  let protocol: Transport = local ? 'stdio' : 'http'
  if (client === 'codex') {
    // Codex rejects transport-specific options on the opposite channel.
    // Check keys only, without inspecting any credentials or their values.
    const incompatible = local
      ? ['http_headers', 'env_http_headers', 'http_headers_helper', 'bearer_token_env_var', 'oauth', 'oauth_resource', 'auth']
      : ['args', 'env', 'env_vars', 'cwd']
    if (incompatible.some(key => Object.hasOwn(server, key))) return
  }
  if (client === 'claude') {
    // Claude defaults to stdio even if a URL is supplied without a type.
    const type = server.type === undefined ? 'stdio' : transport(server.type)
    if (!type || (type === 'stdio') !== local) return
    protocol = type === 'streamable-http' ? 'http' : type
  }
  for (const hint of [server.type, server.transport]) {
    if (hint !== undefined && (hint === 'streamable-http' ? 'http' : hint) !== protocol) return
  }
  return protocol
}

function native(inv: Inventory, client: Reader, location: string, servers: unknown) {
  if (servers === undefined) return
  if (!record(servers)) throw new Fault('BAD_CONFIG')
  const items = Object.entries(servers)
  if (items.length > 4096) throw new Fault('LIMIT')
  for (const [name, server] of items) {
    if (!safeName(name)) {
      inv.issue(client, location, 'BAD_NAME')
      continue
    }
    const e: Entry = {
      kind: 'mcp', via: 'native', name, client, location, state: 'invalid',
    }
    if (record(server)) {
      const protocol = nativeTransport(client, server)
      // Claude's per-project opt-out list is outside this user-level inventory.
      const flag = client === 'codex' ? server.enabled : client === 'antigravity' ? server.disabled : undefined
      if (protocol && (flag === undefined || typeof flag === 'boolean')) {
        e.transport = protocol
        e.state = (client === 'codex' ? flag === false : flag === true) ? 'disabled' : 'configured'
      }
    }
    if (e.state === 'invalid') inv.issue(client, location, 'BAD_CONFIG', name)
    inv.add(e)
  }
}

export type CodexRule = { enabled: boolean } & ({ name: string } | { path: string })

function codexRules(inv: Inventory, value: unknown, location: string, rules: CodexRule[]) {
  if (value === undefined) return
  if (!record(value)) throw new Fault('BAD_CONFIG')
  for (const row of arrayOf(value.config)) {
    if (!record(row) || typeof row.enabled !== 'boolean' || (row.path === undefined) === (row.name === undefined)) {
      inv.issue('codex', location, 'BAD_CONFIG')
      continue
    }
    if (typeof row.name === 'string' && safeName(row.name.trim())) {
      rules.push({ name: row.name.trim(), enabled: row.enabled })
    } else if (typeof row.path === 'string' && row.path.trim()) {
      try {
        rules.push({ path: inv.home.from(row.path, '.codex'), enabled: row.enabled })
      } catch { inv.issue('codex', location, 'OUTSIDE', undefined, 'warning') }
    } else inv.issue('codex', location, 'BAD_CONFIG')
  }
}

export function nativeConfigs(inv: Inventory) {
  const rules: CodexRule[] = []
  const paths: [Reader, string][] = [
    ['claude', '.claude.json'],
    ['antigravity', '.gemini/config/mcp_config.json'],
    ['antigravity', '.gemini/antigravity/mcp_config.json'],
    ['codex', '.codex/config.toml'],
  ]
  for (const [client, path] of paths) {
    const location = label(path)
    inv.observe(client, location, () => {
      const data = parseConfig(inv.home.config(path), client === 'codex' ? 'toml' : 'json')
      if (client !== 'codex') return native(inv, client, location, data.mcpServers)
      // Both sections share a file. A broken service table must not hide valid skill switches.
      inv.observe(client, location, () => native(inv, client, location, data.mcp_servers))
      codexRules(inv, data.skills, location, rules)
    })
  }
  return rules
}
