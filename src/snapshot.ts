import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { decode, InputError, readRegular, record, safeItem, safeName, validLocation } from './files.js'
import {
  advice, channels, clients, identity, kinds, snapshotStatus, states, statuses, summarize, transports,
  type Code, type Entry, type Issue, type Snapshot, type Source,
} from './model.js'

const name = z.string().refine(safeName)
const item = z.string().refine(safeItem)
const location = z.string().refine(validLocation)
const client = z.enum(clients)
const source = z.strictObject({
  client, location, status: z.enum(['read', 'absent', 'disabled', 'failed', 'unverified']),
  settings: z.strictObject({
    skillRouter: z.boolean().optional(), routerName: name.optional(), mcpHub: z.boolean().optional(),
  }).optional(),
})
const entry = z.strictObject({
  client, name: item, location, kind: z.enum(kinds), via: z.enum(channels), state: z.enum(states),
  resolved: location.optional(), sha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  declaredName: name.optional(), targets: z.array(name).max(256).optional(),
  manifest: location.optional(), router: name.optional(), routing: z.enum(['direct', 'router']).optional(),
  hub: z.literal('direct').optional(), hidden: z.boolean().optional(), offHere: z.boolean().optional(),
  transport: z.enum(transports).optional(), agent: name.optional(), bot: name.optional(),
  hostMcpServers: z.boolean().optional(),
})
const issue = z.strictObject({
  client, location, name: item.optional(), level: z.enum(['error', 'warning']),
  code: z.enum(Object.keys(advice) as Code[]), message: z.string().max(200),
}).refine(row => row.message === advice[row.code])
const schema = z.strictObject({
  schemaVersion: z.literal(1), type: z.literal('snapshot'), runtimeVerified: z.literal(false),
  status: z.enum(statuses), sources: z.array(source).max(8192), entries: z.array(entry).max(8192),
  issues: z.array(issue).max(4097), summary: z.unknown(),
})

export function validateSnapshot(input: unknown): Snapshot {
  try {
    // Check quotas before constructing a validation error for every element of an oversized array.
    if (!record(input) || !Array.isArray(input.entries) || input.entries.length > 8192
        || !Array.isArray(input.sources) || input.sources.length > 8192
        || !Array.isArray(input.issues) || input.issues.length > 4097
        || input.entries.some(e => record(e) && Array.isArray(e.targets) && e.targets.length > 256)) {
      throw new InputError('SNAPSHOT')
    }
    const result = schema.parse(input)
    // All optional values here originated in JSON. Strict schemas strip no unknown fields.
    const entries = result.entries as Entry[]
    const issues = result.issues as Issue[]
    const sources = result.sources as Source[]
    const summary = summarize(entries, issues, sources)
    if (!isDeepStrictEqual(summary, result.summary)
      || snapshotStatus(entries, sources, issues) !== result.status
      || new Set(entries.map(identity)).size !== entries.length
      || new Set(sources.map(s => s.client + '/' + s.location)).size !== sources.length) {
      throw new InputError('SNAPSHOT')
    }
    return { ...result, entries, issues, sources, summary }
  } catch { throw new InputError('SNAPSHOT') }
}

export function parseSnapshot(text: string): Snapshot {
  try { return validateSnapshot(JSON.parse(text)) }
  catch { throw new InputError('SNAPSHOT') }
}

export function loadSnapshot(file: string): Snapshot {
  try { return parseSnapshot(decode(readRegular(file, 24 * 1024 * 1024), 'BAD_CONFIG')) }
  catch { throw new InputError('SNAPSHOT') }
}
