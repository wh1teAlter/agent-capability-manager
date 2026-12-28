import { isDeepStrictEqual } from 'node:util'
import { identity, ordered, type Entry, type Filter, type Issue, type Snapshot, type Source } from './model.js'

function matches(e: Entry, f: Filter) {
  const query = f.name?.toLowerCase()
  return (!f.client || e.client === f.client) && (!f.kind || e.kind === f.kind)
    && (!f.via || e.via === f.via) && (!f.state || e.state === f.state)
    && (!f.bot || e.bot === f.bot || (e.kind === 'bot' && e.name === f.bot))
    && (!query || e.name.toLowerCase().includes(query) || e.declaredName?.toLowerCase().includes(query))
}

export function list(snapshot: Snapshot, filter: Filter = {}) {
  const entries = snapshot.entries.filter(row => matches(row, filter))
  const sources = snapshot.sources.filter(s => !filter.client || s.client === filter.client)
  return {
    schemaVersion: 1, type: 'list', status: snapshot.status, runtimeVerified: false,
    count: entries.length, entries, sources,
  } as const
}

export function doctor(snapshot: Snapshot, filter: Pick<Filter, 'client' | 'name'> = {}) {
  const issues = snapshot.issues.filter(i =>
    (!filter.client || filter.client === i.client) &&
    (!filter.name || i.name?.toLowerCase().includes(filter.name.toLowerCase())))
  const sources = snapshot.sources.filter(s => !filter.client || s.client === filter.client)
  return { schemaVersion: 1, type: 'doctor', status: snapshot.status, count: issues.length, issues, sources } as const
}

function changes<T extends object>(before: T[], after: T[], id: (row: T) => string) {
  const a = new Map(before.map(e => [id(e), e]))
  const b = new Map(after.map(e => [id(e), e]))
  const added = ordered(after.filter(e => !a.has(id(e))), id)
  const removed = ordered(before.filter(e => !b.has(id(e))), id)
  const modified: { before: T; after: T; fields: string[] }[] = []
  for (const [key, next] of b) {
    const previous = a.get(key)
    if (!previous || isDeepStrictEqual(previous, next)) continue
    const fields = Object.keys({ ...previous, ...next }).sort()
      .filter(k => !isDeepStrictEqual(previous[k as keyof T], next[k as keyof T]))
    modified.push({ before: previous, after: next, fields })
  }
  ordered(modified, m => id(m.before))
  return { added, removed, modified }
}

export function diff(before: Snapshot, after: Snapshot, filter: Pick<Filter, 'client'> = {}) {
  const forClient = <T extends Entry | Source | Issue>(rows: T[]) =>
    filter.client === undefined ? rows : rows.filter(row => row.client === filter.client)
  const sourceKey = (s: Source) => s.client + '/' + s.location
  const issueKey = (i: Issue) => JSON.stringify([i.client, i.location, i.name, i.code])
  const entries = changes(forClient(before.entries), forClient(after.entries), identity)
  const sources = changes(forClient(before.sources), forClient(after.sources), sourceKey)
  const issues = changes(forClient(before.issues), forClient(after.issues), issueKey)
  const changed = [entries, sources, issues].some(group =>
    group.added.length + group.removed.length + group.modified.length > 0)
  const pair = [before.status, after.status]
  const status = pair.includes('failed') ? 'failed' : pair.includes('partial') ? 'partial' : 'complete'
  return {
    schemaVersion: 1, type: 'diff', status, changed, beforeStatus: before.status, afterStatus: after.status,
    ...entries, sources, issues,
  } as const
}
