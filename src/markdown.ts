import { parseDocument } from 'yaml'
import { basename } from 'node:path'
import { decode, Fault, label, safeName, sha256 } from './files.js'
import type { Inventory } from './inventory.js'
import type { Entry } from './model.js'

interface Reference {
  name: string
  router: string
  // A damaged wrapper is still a wrapper, but it cannot establish reachability.
  path?: string
}

export interface Document {
  file: string
  sha256: string
  declaredName?: string
  references: Reference[]
  invalidMetadata: boolean
}

// Inspect complete link destinations, backtick paths and plain path tokens. Never open
// Markdown-supplied locations. A partial suffix such as old.skills/x/SKILL.md is not a match.
function references(text: string) {
  const result: Reference[] = []
  for (const line of text.split('\n')) {
    if (!line.includes('.skills/')) continue
    // A link may immediately follow prose. Consume URL/query tokens as a whole
    // so a bracket or backtick in one cannot begin a new local reference.
    const tokens = /`([^`\r\n]{1,2048})`|\[[^\[\]\r\n]{0,256}\]\(([^)\r\n]{1,2048})\)|([^\s`\[]*(?:[?#]|\/\/)\S*|[^\s`\[]+)/g
    // Also accept a single bare path with spaces after a conventional lead-in.
    const standalone = line.indexOf('.skills/') === line.lastIndexOf('.skills/')
      && /^(?:(?:Read|See|SKILL\.md:)\s+)?((?:~?\/|\.{1,2}\/|\.skills\/)[^`\r\n]{1,2048}\/SKILL\.md)$/.exec(line.trim())
    const paths = standalone ? [standalone[1]!]
      : Array.from(line.matchAll(tokens), token => token[1] ?? token[2] ?? token[3]!)
    for (const value of paths) {
      // Reject non-local tokens before even deriving a name. A link's query string
      // or fragment can itself look exactly like a .skills/<name>/SKILL.md path.
      if (value.length > 2048 || !value.includes('.skills/') || /[\p{C}?#$\\]/u.test(value)
          || !/^(?:\/(?!\/)|~\/|\.{1,2}\/|\.skills\/)/.test(value)) continue
      const parts = value.split('/')
      const name = parts.at(-2)
      if (!safeName(name) || !parts.at(-3)?.endsWith('.skills')) continue
      const ref: Reference = { name, router: parts.at(-4) ?? '' }
      if (parts.at(-3) === '.skills' && parts.at(-1) === 'SKILL.md'
          && !value.replace(/^(?:\.\.\/)+/, '').split('/').includes('..')) ref.path = value
      result.push(ref)
      if (result.length > 4096) throw new Fault('LIMIT')
    }
  }
  return result
}

// Keep only the digest, resolved file identity, frontmatter name and bounded router references.
function inspect(data: Buffer, file: string): Document {
  const text = decode(data, 'BAD_BODY')
  if (!text.trim()) throw new Fault('BAD_BODY')
  const doc: Document = { file, sha256: sha256(data), references: [], invalidMetadata: false }
  let body = text
  const front = /^---[ \t]*\r?\n([\s\S]*?)^---[ \t]*\r?$/m
  if (/^---[ \t]*(?:\r?\n|$)/.test(text)) {
    const limit = 32 * 1024
    // One extra character prevents a truncated delimiter from matching end of input.
    const match = front.exec(text.slice(0, limit + 1))
    if (!match || Buffer.byteLength(match[0]) > limit) {
      if (basename(file) === 'SKILL.md') throw new Fault('BAD_BODY')
      doc.invalidMetadata = true
      body = ''
    } else {
      body = text.slice(match[0].length)
      if (!body.trim() && basename(file) === 'SKILL.md') throw new Fault('BAD_BODY')
      try {
        const yaml = parseDocument(match[1]!, { schema: 'failsafe', logLevel: 'silent' })
        const value: unknown = yaml.get('name')
        if (yaml.errors.length || (value !== undefined && !safeName(value))) doc.invalidMetadata = true
        else if (safeName(value)) doc.declaredName = value
      } catch { doc.invalidMetadata = true }
    }
  }
  if (body.includes('.skills/')) doc.references = references(body)
  return doc
}

export class Markdown {
  private readonly cache = new Map<string, Document>()

  constructor(private readonly inv: Inventory) {}

  read(path: string, entry: Entry, command = false): Document {
    const file = this.inv.home.locate(path, command ? 'command' : undefined)
    if (!command && basename(file.relative) !== 'SKILL.md') throw new Fault('OUTSIDE')
    if (file.linked) entry.resolved = label(file.relative)
    let doc = this.cache.get(file.path)
    if (!doc) {
      doc = inspect(this.inv.home.read(file, command ? '*.md' : 'SKILL.md'), file.relative)
      this.cache.set(file.path, doc)
    }
    entry.sha256 = doc.sha256
    if (doc.declaredName && doc.declaredName !== entry.name) entry.declaredName = doc.declaredName
    this.inv.recordBody(entry, file)
    return doc
  }
}
