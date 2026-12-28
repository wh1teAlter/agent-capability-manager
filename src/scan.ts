import { homedir } from 'node:os'
import { magpie, nativeConfigs } from './config.js'
import { InputError } from './files.js'
import { Inventory } from './inventory.js'
import { antigravity } from './manifest.js'
import { Markdown } from './markdown.js'
import type { Snapshot } from './model.js'
import { orca } from './orca.js'
import { Skills } from './skills.js'

export interface ScanOptions {
  /** Confine all sources, including the local Orca roster, to this directory. */
  home?: string
  orca?: boolean
}

export function scan(options: ScanOptions = {}): Snapshot {
  if (options.home !== undefined && typeof options.home !== 'string') throw new InputError('HOME')
  if (options.orca !== undefined && typeof options.orca !== 'boolean') throw new InputError('OPTIONS')
  const home = options.home ?? homedir()
  const inventory = new Inventory(home)
  const markdown = new Markdown(inventory.home)
  const router = magpie(inventory, markdown)
  const rules = nativeConfigs(inventory)
  const skills = new Skills(inventory, markdown, router, rules)
  skills.root('claude', '.claude/skills', 'direct')
  skills.commands()
  skills.root('codex', '.codex/skills', 'direct')
  skills.root('codex', '.codex/skills/.system', 'system')
  skills.root('codex', '.agents/skills', 'shared')
  antigravity(inventory, skills)
  skills.finish()
  orca(inventory, options.orca !== false)
  return inventory.finish()
}
