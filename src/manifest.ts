import { basename, dirname, sep } from 'node:path'
import { arrayOf, parseConfig } from './config.js'
import { Fault, faultCode, label, record, safeName } from './files.js'
import { Inventory } from './inventory.js'
import type { Code } from './model.js'
import { selected, Skills, type Selection } from './skills.js'

const main = '.gemini/config/skills.json'
function patterns(value: unknown): string[] {
  const rows = arrayOf(value)
  if (!rows.every((s): s is string => typeof s === 'string' && s.length <= 320 && s.split('/').every(safeName))) {
    throw new Fault('BAD_CONFIG')
  }
  return rows
}

export function antigravity(inv: Inventory, skills: Skills) {
  let globalRules: Selection[] = []
  let visits = 0

  function failed(location: string, code: Code, rules: Selection[], single?: string) {
    const local = rules[0]
    const only = rules.find(r => r.only)?.only
    if (!single && !only) inv.incomplete('antigravity')
    const items = single ? [single] : skills.candidatesFor(rules, only ?? [])
    let named = false
    for (const item of items) {
      if (!selected(item, rules)) continue
      const name = basename(item)
      // Do not report a second, definite miss for an unverified inherited selection.
      skills.accountFor(item, rules)
      inv.incomplete('antigravity', skills.isRouterName(name) ? undefined : name)
      // Ancestor filters narrow coverage, but request no particular item at this root.
      if (code === 'OUTSIDE' || (!single && !local?.only)) continue
      inv.issue('antigravity', local?.position?.(item) ?? location, code, name)
      named = true
    }
    if (!named) inv.issue('antigravity', location, code)
  }

  function visit(path: string, parents: string[], filters: Selection[], trace = '') {
    const source = label(path)
    const inherited = filters[0]
    const origin = inherited?.position?.()
    if (++visits > 128 || parents.length >= 8) throw new Fault('LIMIT')
    const complete = inv.observe('antigravity', source, () => {
      const target = inv.home.locate(path).path
      if (parents.includes(target)) throw new Fault('LOOP')
      const data = parseConfig(inv.home.config(path))
      const base = [{ exclude: patterns(data.exclude) }, ...filters]
      const parent = dirname(path)
      const baseDir = basename(parent) === '.agents' ? dirname(parent) : parent
      if (path === main) globalRules = base
      for (const key of ['entries', 'inherits']) {
        for (const [index, row] of arrayOf(data[key]).entries()) {
          // A v1-safe, one-based position works even for duplicate or rejected paths.
          const address = source.slice(2) + ' @ ' + trace + key + '.' + (index + 1)
          let rules = base
          let single: string | undefined
          try {
            if (!record(row) || typeof row.path !== 'string') throw new Fault('BAD_CONFIG')
            const rule: Selection = { exclude: patterns(row.exclude) }
            if (row.include_only !== undefined) rule.only = patterns(row.include_only)
            rule.position = name => {
              const i = name ? rule.only?.indexOf(name) ?? -1 : -1
              return label(address + (i < 0 ? '' : '.include_only.' + (i + 1)))
            }
            rules = [rule, ...base]
            // A missing intermediate folder must not turn a named file into a failed collection.
            if (key === 'entries' && row.path.length <= 2048 && basename(row.path) === 'SKILL.md') {
              const name = row.path.split(sep).filter(part => part && part !== '.').at(-2)
              if (safeName(name)) {
                if (!selected(name, rules)) continue
                single = name
              }
            }
            const item = inv.home.manifestPath(row.path, baseDir)
            if (key === 'inherits') {
              if (basename(item) !== 'skills.json') throw new Fault('OUTSIDE')
              if (rule.only) rule.matched = new Set()
              visit(item, [...parents, target], rules, trace + (index + 1) + '.')
            } else {
              // A relative name such as ../SKILL.md needs the resolved parent.
              if (!single && basename(item) === 'SKILL.md') {
                const name = basename(dirname(item))
                if (!safeName(name)) throw new Fault('BAD_NAME')
                if (!selected(name, rules)) continue
                single = name
              }
              skills.manifestEntry(item, source, rules)
            }
          } catch (error) {
            const code = faultCode(error)
            if (code === 'LIMIT') throw error
            failed(label(address), code === 'ABSENT' ? 'MANIFEST_MISSING' : code, rules, single)
          }
        }
      }
      // A parent selector constrains the combined result, including nested inherits.
      for (const name of inherited?.only ?? []) {
        if (!inherited?.matched?.has(name) && selected(name, base)) {
          skills.accountFor(name, filters)
          inv.issue('antigravity', inherited?.position?.(name) ?? source, 'MANIFEST_MISSING', basename(name), 'warning')
        }
      }
    }, origin ? code => failed(origin, code, filters) : undefined)
    if (!complete && !origin) inv.incomplete('antigravity')
  }

  visit(main, [], [])
  for (const dir of ['.gemini/config', '.gemini/antigravity']) {
    skills.root('antigravity', dir + '/skills', 'direct', globalRules)
  }
  for (const dir of ['.gemini/antigravity-cli', '.gemini']) {
    skills.root('antigravity', dir + '/skills', 'direct')
  }
  skills.root('antigravity', '.agents/skills', 'shared', globalRules)
}
