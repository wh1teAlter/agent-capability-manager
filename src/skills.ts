import { basename, dirname, join } from 'node:path'
import type { CodexRule } from './config.js'
import { Fault, faultCode, label, safeName, type Located } from './files.js'
import { Inventory } from './inventory.js'
import { Markdown, type Document } from './markdown.js'
import type { Entry, Reader } from './model.js'

type Origin = 'system' | 'shared' | 'direct' | 'manifest'
export interface Selection {
  only?: string[]
  exclude: string[]
  matched?: Set<string>
  position?: (item?: string) => string
}

export function selected(path: string, rules: Selection[]) {
  const matches = (item: string) => item === path || item === basename(path)
  return rules.every(rule => (!rule.only || rule.only.some(matches)) && !rule.exclude.some(matches))
}

export class Skills {
  private readonly documents: { entry: Entry; path: string; file: string }[] = []
  private readonly routes: { entry: Entry; router: Entry; body: Document }[] = []
  private readonly targets = new Map<string, Entry>()
  private readonly checkedRouters = new Set<string>()
  private readonly nonBodies = new Set<Document>()
  private readonly groups = new Set<string>()
  private readonly candidates = new Map<Document, { entry: Entry; path: string }[]>()
  private readonly home

  constructor(
    private readonly inv: Inventory,
    private readonly md: Markdown,
    private readonly router: string,
    private readonly rules: CodexRule[],
  ) { this.home = inv.home }

  isRouterName(name: string) {
    return name === this.router || name === 'magpie-skills'
  }

  private entry(client: Reader, path: string, name: string, via: Entry['via'], manifest?: string): Entry {
    const e: Entry = { client, kind: 'skill', via, name, location: label(path), state: 'readable' }
    if (manifest) e.manifest = manifest
    return e
  }

  private failed(e: Entry, error: unknown, location = e.location) {
    const failure = faultCode(error)
    const code = failure === 'ABSENT'
      ? (e.via === 'route' ? 'MISSING_ROUTE' : e.manifest ? 'MANIFEST_MISSING' : 'MISSING_BODY')
      : failure
    const missing = ['BROKEN_LINK', 'MISSING_ROUTE', 'MISSING_BODY', 'MANIFEST_MISSING'].includes(code)
    e.state = missing ? 'missing' : code === 'BAD_BODY' ? 'invalid' : 'inaccessible'
    if (e.state === 'inaccessible' && e.via !== 'command') {
      const router = e.via !== 'route' && this.isRouterName(e.name)
      this.inv.incomplete(e.client, router ? undefined : e.name)
    }
    this.inv.issue(e.client, location, code, e.name, missing || code === 'BAD_BODY' ? 'warning' : 'error')
  }

  private body(e: Entry, path: string, command = false) {
    const doc = this.md.read(path, e, command)
    if (doc.invalidMetadata) this.inv.issue(e.client, e.location, 'BAD_BODY', e.name, 'warning')
    // Hidden .skills targets are reached through the router, not Codex's native catalog.
    if (e.client === 'codex' && e.via !== 'route') this.documents.push({ entry: e, path, file: doc.file })
    return doc
  }

  private reference(path: string | undefined, base: string) {
    if (!path) return
    try { return this.home.from(path, base) }
    catch { return } // An out-of-scope reference is never opened or emitted.
  }

  private shortcut(e: Entry, path: string, doc: Document) {
    if (!doc.references.length && !doc.file.includes('-slash/')) return
    // Markdown caches by verified physical file. Resolve all aliases together
    // after discovery, even if a manifest or alias came before the native name.
    const aliases = this.candidates.get(doc) ?? []
    aliases.push({ entry: e, path })
    this.candidates.set(doc, aliases)
  }

  private *shortcutGroups() {
    for (const [doc, aliases] of this.candidates) {
      const generated = doc.file.startsWith('.config/magpie/skill-router/') && doc.file.includes('-slash/')
      const names = new Set<string>()
      if (generated) names.add(basename(dirname(doc.file)))
      else for (const { entry } of aliases) {
        if (entry.client === 'codex' || entry.via === 'command') names.add(entry.name)
      }
      // A valid custom index can outlive its optional library registration.
      // This only selects candidates. finishRoutes still verifies the exact path.
      const refs = doc.references.filter(r => names.has(r.name) && (this.isRouterName(r.router)
        || aliases.some(({ entry, path }) => {
          if (this.checkedRouters.has(entry.client + '/' + r.router)) return true
          const file = this.reference(r.path, dirname(path))
          return file && this.targets.has(entry.client + '/' + file)
        })))
      if (!refs.length && !generated) continue
      this.nonBodies.add(doc)
      yield { aliases, refs }
    }
  }

  private finishRoutes() {
    // Identify wrappers before validating targets. A hidden link can point
    // back at an index or wrapper, including one discovered later in the scan.
    const groups = [...this.shortcutGroups()]
    for (const { entry, router, body } of this.routes) {
      if (this.nonBodies.has(body)) {
        delete entry.sha256
        this.failed(entry, new Fault('BAD_BODY'))
      } else if (entry.state === 'readable' && router.state === 'disabled') entry.state = 'disabled'
    }
    for (const { aliases, refs } of groups) {
      // Reuse only proofs from this physical wrapper, at the exact path its
      // native entry references. A selected foreign index cannot rescue a bad link.
      const pathsFor = (path: string) => refs.flatMap(r => this.reference(r.path, dirname(path)) ?? [])
      const codex = aliases.filter(a => a.entry.client === 'codex')
      const nativePaths = new Set(codex.flatMap(a => pathsFor(a.path)))
      for (const { entry: e, path } of aliases) {
        e.via = 'shortcut'
        const paths = pathsFor(path)
        const shared = e.client === 'antigravity' && codex.length > 0
        const reader = shared ? 'codex' : e.client
        const matches = paths.filter(p => !shared || nativePaths.has(p)).map(p => this.targets.get(reader + '/' + p))
        const target = matches.find(t => t?.sha256)
        const router = target?.router ?? matches.find(t => t?.router)?.router
          ?? refs.find(r => this.isRouterName(r.router) || this.checkedRouters.has(reader + '/' + r.router))?.router
        if (router) e.router = router
        const checked = refs.some(r => this.checkedRouters.has(reader + '/' + r.router))
        if (target) this.inv.deliveredBody(target, e.client)
        else if (paths.length && (matches.some(t => t?.state === 'inaccessible') || (!matches.some(Boolean) && !checked))) {
          if (e.state === 'readable') e.state = 'unknown'
          for (const ref of refs) this.inv.incomplete(e.client, ref.name)
        } else if (!paths.length || e.state === 'readable') {
          e.state = paths.length ? 'missing' : 'invalid'
          this.inv.issue(e.client, e.location, 'MISSING_ROUTE', e.name, 'warning')
        }
      }
    }
  }

  private isRouter(name: string, folder: Located, doc: Document) {
    if (/^\.config\/magpie\/skill-router\/[^/]+$/.test(folder.relative)) return true
    if (!this.isRouterName(name)) return false
    if (doc.references.length) return true
    try {
      return this.home.locate(join(folder.relative, '.skills')).stat.isDirectory()
    } catch (error) {
      if (faultCode(error) !== 'ABSENT') throw error
      return false
    }
  }

  private expand(client: Reader, path: string, router: Entry, index: Document) {
    this.nonBodies.add(index)
    const dir = join(path, '.skills')
    const names = new Set<string>()
    // Magpie resolves the client skill root, then appends the router by its
    // logical name. This is distinct from resolving the router link itself.
    const roots = new Set([dir])
    const parent = dirname(path)
    if (parent !== '.') roots.add(join(this.home.locate(parent).relative, router.name, '.skills'))
    const listed = new Set<string>()
    let absent = false
    try {
      const folder = this.home.locate(dir)
      roots.add(folder.relative)
      for (const name of this.home.children(folder)) {
        if (safeName(name)) names.add(name)
        else this.inv.issue(client, label(dir), 'BAD_NAME')
      }
      this.checkedRouters.add(client + '/' + router.name)
    } catch (error) {
      const code = faultCode(error)
      if (code !== 'ABSENT') this.inv.issue(client, label(dir), code)
      else {
        absent = true
        this.checkedRouters.add(client + '/' + router.name)
      }
    }
    for (const ref of index.references) {
      const target = this.reference(ref.path, path)
      if (!target || !roots.has(dirname(dirname(target)))) continue
      listed.add(ref.name)
      names.add(ref.name)
    }
    if (absent && !names.size) this.inv.issue(client, label(dir), 'MISSING_ROUTE', router.name, 'warning')
    for (const name of names) {
      const file = join(dir, name, 'SKILL.md')
      const e = this.entry(client, file, name, 'route', router.manifest)
      e.router = router.name
      try {
        const body = this.body(e, file)
        this.routes.push({ entry: e, router, body })
        if (!listed.has(name)) {
          e.state = 'unlisted'
          this.inv.issue(client, e.location, 'UNLISTED', name, 'warning')
        }
      } catch (error) { this.failed(e, error) }
      // Preserve positive and negative file evidence independently of whether
      // this client lists or enables the index. No Markdown target is opened here.
      for (const root of roots) this.targets.set(client + '/' + join(root, name, 'SKILL.md'), e)
      this.inv.add(e)
    }
  }

  private skill(client: Reader, dir: string, via: Origin, manifest?: string, optional = false, location?: string) {
    const name = basename(dir)
    if (!safeName(name)) return this.inv.issue(client, label(dirname(dir)), 'BAD_NAME')
    const file = join(dir, 'SKILL.md')
    const e = this.entry(client, file, name, via, manifest)
    try {
      const folder = this.home.locate(dir)
      if (!folder.stat.isDirectory()) throw new Fault('UNREADABLE')
      const doc = this.body(e, file)
      if (manifest) {
        this.recordGroups(dir)
        this.recordGroups(folder.relative)
      }
      if (this.isRouter(name, folder, doc)) {
        e.via = 'router'
        this.expand(client, dir, e, doc)
      } else this.shortcut(e, file, doc)
    } catch (error) {
      const code = faultCode(error)
      if (optional && code === 'ABSENT') return
      if (manifest && code === 'OUTSIDE') {
        this.inv.incomplete(client, this.isRouterName(name) ? undefined : name)
        this.inv.issue(client, location ?? manifest, code)
        return true // Account for inherited selectors without disclosing the rejected name.
      }
      this.failed(e, error, location)
    }
    this.inv.add(e)
    return true
  }

  // Only ancestors of observed manifest entries can be grouping directories.
  // The default scan still examines their own body and reports damaged links.
  private recordGroups(dir: string) {
    for (let group = dirname(dir); group !== '.' && !this.groups.has(group); group = dirname(group)) {
      this.groups.add(group)
    }
  }

  // An entry selector names files in one collection. Inherited filters can
  // constrain those files by either basename or nested path across roots.
  candidatesFor(rules: Selection[], names: string[]) {
    const local = rules[0]
    if (local?.only && !local.matched) return new Set(local.only)
    const paths = new Set(names)
    for (const rule of rules) {
      for (const item of rule.only ?? []) if (item.includes('/')) paths.add(item)
    }
    return paths
  }

  private collection(client: Reader, path: string, folder: Located, via: Origin, rules: Selection[], manifest?: string) {
    const explicit = rules[0]?.only
    for (const name of this.candidatesFor(rules, explicit ?? this.home.children(folder))) {
      if (!selected(name, rules)) continue
      const dir = join(path, name)
      const group = client === 'antigravity' && (this.groups.has(dir) || this.groups.has(join(folder.relative, name)))
      if (this.skill(client, dir, via, manifest, !explicit && (!!manifest || group), rules[0]?.position?.(name))) {
        this.accountFor(name, rules)
      }
    }
  }

  accountFor(name: string, rules: Selection[]) {
    for (const rule of rules) {
      rule.matched?.add(name)
      rule.matched?.add(basename(name))
    }
  }

  root(client: Reader, path: string, via: Origin, rules: Selection[] = []) {
    const complete = this.inv.observe(client, label(path), () => {
      this.collection(client, path, this.home.locate(path), via, rules)
    })
    if (!complete) this.inv.incomplete(client)
  }

  manifestEntry(path: string, manifest: string, rules: Selection[]) {
    const item = this.home.locate(path)
    let single = item.stat.isFile()
    if (single && basename(path) !== 'SKILL.md') throw new Fault('OUTSIDE')
    if (!single) {
      try { single = this.home.locate(join(path, 'SKILL.md')).stat.isFile() }
      catch (error) { if (faultCode(error) !== 'ABSENT') throw error }
    }
    if (!single) return this.collection('antigravity', path, item, 'manifest', rules, manifest)
    const dir = item.stat.isFile() ? dirname(path) : path
    const name = basename(dir)
    if (selected(name, rules) && this.skill('antigravity', dir, 'manifest', manifest, false, rules[0]?.position?.(name))) {
      this.accountFor(name, rules)
    }
  }

  commands(path = '.claude/commands', prefix = '', parents: string[] = []) {
    this.inv.observe('claude', label(path), () => {
      const folder = this.home.locate(path, 'command')
      if (parents.includes(folder.path)) throw new Fault('LOOP')
      if (parents.length >= 8) throw new Fault('LIMIT')
      for (const leaf of this.home.children(folder, 'command')) {
        const file = join(path, leaf)
        const md = leaf.endsWith('.md')
        const slug = md ? leaf.slice(0, -3) : leaf
        if (!safeName(slug) || prefix.length + slug.length > 256) {
          this.inv.issue('claude', label(path), 'BAD_NAME')
          continue
        }
        const e = this.entry('claude', file, prefix + slug, 'command')
        try {
          if (this.home.locate(file, 'command').stat.isDirectory()) {
            this.commands(file, e.name + ':', [...parents, folder.path])
            continue
          }
          if (!md) continue
          this.shortcut(e, file, this.body(e, file, true))
        } catch (error) { this.failed(e, error) }
        this.inv.add(e)
      }
    })
  }

  finish() {
    // Only canonicalize selectors through files actually observed during the scan.
    // Resolving arbitrary config paths would probe unrelated parts of the home directory.
    const known = new Map(this.documents.map(({ path, file }) => [path, file]))
    const rules = this.rules.map(r => 'name' in r ? r : { ...r, path: known.get(r.path) ?? r.path })
    for (const { entry, file } of this.documents) {
      if (entry.state !== 'readable') continue
      const rule = rules.findLast(r => 'name' in r ? r.name === (entry.declaredName ?? entry.name) : r.path === file)
      if (rule && !rule.enabled) entry.state = 'disabled'
    }
    this.finishRoutes()
  }
}
