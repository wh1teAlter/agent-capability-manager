import { Fault, faultCode, Home, type Located } from './files.js'
import {
  advice, identity, isBody, ordered, snapshotStatus, summarize,
  type Client, type Code, type Entry, type Issue, type Level, type Reader, type Snapshot, type Source,
} from './model.js'

export class Inventory {
  readonly home: Home
  private readonly entries = new Map<string, Entry>()
  private readonly issues = new Map<string, Issue>()
  private readonly sources = new Map<string, Source>()
  private readonly incompleteSkills = new Set<string>()
  private readonly delivered = new Set<string>()
  private readonly registeredFiles = new Map<string, string>()
  private readonly verifiedAliases = new WeakSet<Entry>()

  constructor(home: string) {
    this.home = new Home(home)
  }

  issue(client: Client, location: string, code: Code, name?: string, level: Level = 'error') {
    const row: Issue = { client, location, code, level, message: advice[code] }
    if (name) row.name = name
    if (this.issues.size >= 4096) {
      const capped: Issue = { client, location, code: 'LIMIT', level: 'error', message: advice.LIMIT }
      this.issues.set('limit', capped)
      return
    }
    this.issues.set(JSON.stringify(row), row)
  }

  mark(client: Client, location: string, status: Source['status'], settings?: Source['settings']) {
    const key = client + '/' + location
    if (this.sources.size >= 8192 && !this.sources.has(key)) {
      this.issue(client, location, 'LIMIT')
      return
    }
    if (this.sources.get(key)?.status === 'failed') return
    const source: Source = { client, location, status }
    if (settings && Object.keys(settings).length) source.settings = settings
    this.sources.set(key, source)
  }

  observe(client: Client, location: string, read: () => void | Source['settings'], required?: (code: Code) => void) {
    try {
      const settings = read()
      this.mark(client, location, 'read', settings || undefined)
      return true
    } catch (error) {
      const code = faultCode(error)
      if (code === 'ABSENT' && !required) {
        this.mark(client, location, 'absent')
        return true
      }
      // Rejected manifest targets are identified only by their referring row.
      if (!required || code !== 'OUTSIDE') this.mark(client, location, 'failed')
      const reason = code === 'ABSENT' ? 'MANIFEST_MISSING' : code
      if (required) required(reason)
      else this.issue(client, location, reason)
      return false
    }
  }

  // A failed collection can hide multiple skills. A single failed body cannot.
  incomplete(client: Client, name?: string) {
    this.incompleteSkills.add(name ? client + '/' + name : client)
  }

  // Registration is read first. Keep file identities private to this scan.
  recordBody(e: Entry, file: Located) {
    const { dev, ino } = file.stat
    const id = ino > 0 && Number.isSafeInteger(ino) ? dev + '/' + ino : file.path
    if (e.via === 'library') this.registeredFiles.set(e.name, id)
    else if (e.declaredName && this.registeredFiles.get(e.declaredName) === id) this.verifiedAliases.add(e)
  }

  deliveredBody(e: Entry, client = e.client) {
    if (!e.sha256 || !isBody(e)) return
    this.delivered.add(client + '/' + e.name)
    if (e.declaredName && this.verifiedAliases.has(e)) {
      this.delivered.add(client + '/' + e.declaredName)
    }
  }

  add(entry: Entry) {
    const key = identity(entry)
    const previous = this.entries.get(key)
    if (previous) {
      // An explicit manifest and a default root can describe the same physical entry.
      if (previous.manifest || entry.manifest) {
        if (entry.manifest && !previous.manifest) previous.manifest = entry.manifest
        return
      }
      this.issue(entry.client, entry.location, 'DUPLICATE', entry.name, 'warning')
      return
    }
    if (this.entries.size >= 8192) throw new Fault('LIMIT')
    this.entries.set(key, entry)
  }

  private diagnose(entries: Entry[]) {
    const versions = new Map<string, Map<string, Map<Client, Entry>>>()
    for (const e of entries) {
      if (!isBody(e) || !e.sha256) continue
      if (e.state === 'readable' || e.state === 'disabled') this.deliveredBody(e)
      for (const name of new Set([e.name, e.declaredName ?? e.name])) {
        const group = versions.get(name) ?? new Map<string, Map<Client, Entry>>()
        const clients = group.get(e.sha256) ?? new Map<Client, Entry>()
        if (!clients.has(e.client)) clients.set(e.client, e)
        group.set(e.sha256, clients)
        versions.set(name, group)
      }
    }
    for (const [name, group] of versions) {
      if (group.size < 2) continue
      for (const clients of group.values()) {
        for (const e of clients.values()) {
          const location = e.via === 'library' ? e.resolved ?? e.location : e.location
          this.issue(e.client, location, 'CONFLICT', name, 'warning')
        }
      }
    }
    for (const e of entries) {
      if (e.via !== 'library' || e.state !== 'registered') continue
      for (const target of e.targets ?? []) {
        const reader = target === 'agy' ? 'antigravity' : target
        if (!['claude', 'codex', 'antigravity'].includes(reader)) continue
        const client = reader as Reader
        const key = client + '/' + e.name
        if (!this.incompleteSkills.has(client) && !this.incompleteSkills.has(key) && !this.delivered.has(key)) {
          this.issue(client, e.location, 'UNDELIVERED', e.name, 'warning')
        }
      }
    }
  }

  finish(): Snapshot {
    const entries = ordered([...this.entries.values()], identity)
    this.diagnose(entries)
    const sources = ordered([...this.sources.values()], s => s.client + '/' + s.location)
    const issues = ordered([...this.issues.values()], i => JSON.stringify([i.level, i.client, i.code, i.name, i.location]))
    return {
      schemaVersion: 1, type: 'snapshot', runtimeVerified: false,
      status: snapshotStatus(entries, sources, issues), sources, entries, issues, summary: summarize(entries, issues, sources),
    }
  }
}
