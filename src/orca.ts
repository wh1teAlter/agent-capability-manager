import { join, sep } from 'node:path'
import { parseConfig } from './config.js'
import { decode, Fault, faultCode, label, safeName } from './files.js'
import type { Inventory } from './inventory.js'
import { botRoot, type Entry } from './model.js'

const noLinks = () => false

// Only a role's individual skill may link out to a known skill store. Check each hop
// before traversing it. Never follow links for the roster, Bot directory or bot.json.
function skillLink(destination: string) {
  const path = destination.split(sep).join('/')
  return /^(?:\.config\/magpie\/(?:local-skills|library\/skills)|\.(?:agents|claude|codex)\/skills|\.gemini\/(?:config\/|antigravity(?:-cli)?\/)?skills)\/[^/]+(?:\/[^/]+)?(?:\/SKILL\.md)?$/.test(path)
}

function roles(inv: Inventory, dir: string, bot: string) {
  const root = join(dir, 'skills')
  inv.observe('orca', label(root), () => {
    const folder = inv.home.locate(root, noLinks)
    for (const name of inv.home.children(folder, skillLink)) {
      if (!safeName(name)) {
        inv.issue('orca', label(root), 'BAD_NAME')
        continue
      }
      const path = join(root, name)
      const file = join(path, 'SKILL.md')
      const entry: Entry = {
        name, bot, kind: 'skill', via: 'role', client: 'orca', location: label(file), state: 'configured',
      }
      try {
        const skill = inv.home.locate(path, skillLink)
        if (!skill.stat.isDirectory()) {
          if (!skill.linked) continue
          throw new Fault('OUTSIDE')
        }
        // Only verify a regular, nonempty entry point. Do not read private role instructions.
        const body = inv.home.locate(file, skillLink)
        if (!body.stat.isFile() || !body.relative.endsWith(sep + 'SKILL.md')) throw new Fault('OUTSIDE')
        if (body.stat.size === 0) throw new Fault('BAD_BODY')
        if (body.linked) entry.resolved = label(body.relative)
      } catch (error) {
        const reason = faultCode(error)
        const code = reason === 'ABSENT' ? 'MISSING_BODY' : reason
        const missing = code === 'MISSING_BODY' || code === 'BROKEN_LINK'
        entry.state = missing ? 'missing' : code === 'BAD_BODY' ? 'invalid' : 'inaccessible'
        inv.issue('orca', entry.location, code, name, missing || code === 'BAD_BODY' ? 'warning' : 'error')
      }
      inv.add(entry)
    }
  })
}

export function orca(inv: Inventory, enabled: boolean) {
  const location = label(botRoot)
  // Neither a default agent nor the client's native MCP entries establish Bot permissions.
  for (const source of ['orca/host', 'orca/tools']) {
    inv.mark('orca', source, enabled ? 'unverified' : 'disabled')
  }
  if (!enabled) return inv.mark('orca', location, 'disabled')

  inv.observe('orca', location, () => {
    const names = new Set<string>()
    const folder = inv.home.locate(botRoot, noLinks)
    for (const id of inv.home.children(folder, noLinks)) {
      if (/^groups?(?:[-_]|$)/i.test(id)) continue
      const dir = join(botRoot, id)
      const file = join(dir, 'bot.json')
      try {
        if (!inv.home.locate(dir, noLinks).stat.isDirectory()) continue
        const config = inv.home.locate(file, noLinks)
        const { name, agent } = parseConfig(decode(inv.home.read(config, 'bot.json', 128 * 1024), 'BAD_CONFIG'))
        if (!safeName(name) || !safeName(agent)) throw new Fault('BAD_CONFIG')
        if (names.has(name)) {
          inv.issue('orca', label(file), 'DUPLICATE', name, 'warning')
          continue
        }
        if (names.size >= 128) throw new Fault('LIMIT')
        names.add(name)
        inv.add({ client: 'orca', kind: 'bot', via: 'bot', state: 'registered', location: label(file), name, agent })
        roles(inv, dir, name)
      } catch (error) {
        const code = faultCode(error)
        if (code === 'LIMIT') throw error
        // Unrelated directories, e.g. groups, are not evidence of a Bot.
        if (code !== 'ABSENT') inv.issue('orca', label(file), code)
      }
    }
  })
}
