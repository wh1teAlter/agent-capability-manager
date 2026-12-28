import { createHash } from 'node:crypto'
import {
  closeSync, constants, fstatSync, lstatSync, openSync, opendirSync, readlinkSync, readSync,
  realpathSync, statSync, type Stats,
} from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { compare, type Code } from './model.js'

export const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')
export const record = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

const privateName = /(?:^|[._ +@-])(?:token|cookie|secret|password|passwd|authorization|bearer|api[ _-]?key|access[ _-]?key)(?:[._ +@-]|$)|^(?:sk[-_]|gh[pousr]_|github_pat_|xox[baprs]-|AKIA|eyJ[A-Za-z0-9_-]{6})|[a-f0-9]{32,}|[A-Za-z0-9_-]{65,}/iu
export function safeName(v: unknown): v is string {
  return typeof v === 'string' && v.length <= 120 && v === v.trim() && !privateName.test(v)
    && /^[\p{L}\p{M}\p{N}_@+][\p{L}\p{M}\p{N}_.@+ -]*$/u.test(v)
}

export const safeItem = (v: string) => v.length <= 256 && v.split(':').every(safeName)
export function validLocation(s: string): boolean {
  return s.length <= 768 && (s === 'orca/bots' || s === 'orca/host' || s === 'orca/tools'
    || (s.startsWith('~/') && s.slice(2).split('/').every(p => safeName(p.replace(/^\./, '')))))
}

export function label(path: string) {
  const text = '~/' + path.split(sep).join('/')
  return validLocation(text) ? text : '~/redacted-' + sha256(path).slice(0, 12)
}

export class Fault extends Error {
  constructor(readonly code: Code | 'ABSENT') { super(code) }
}

export function faultCode(error: unknown): Code | 'ABSENT' {
  if (error instanceof Fault) return error.code
  if (record(error)) {
    if (error.code === 'ENOENT') return 'ABSENT'
    if (error.code === 'ELOOP') return 'LOOP'
  }
  return 'UNREADABLE'
}

export class InputError extends Error {
  constructor(readonly code: 'HOME' | 'SNAPSHOT' | 'OUTPUT' | 'OPTIONS' | 'INTERNAL') {
    super(code)
  }
}

// Bound the read itself. Never open a FIFO, follow a final symlink or assume stat.size stays valid.
export function readRegular(path: string, max: number): Buffer {
  const before = lstatSync(path)
  if (!before.isFile()) throw new Fault('UNREADABLE')
  if (before.size > max) throw new Fault('LIMIT')
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.ino !== before.ino || stat.dev !== before.dev || stat.size !== before.size) {
      throw new Fault('UNREADABLE')
    }
    const data = Buffer.alloc(stat.size)
    let offset = 0
    while (offset < data.length) {
      const amount = readSync(fd, data, offset, data.length - offset, null)
      if (!amount) throw new Fault('UNREADABLE')
      offset += amount
    }
    const after = fstatSync(fd)
    if (after.size !== data.length || after.mtimeMs !== stat.mtimeMs) throw new Fault('UNREADABLE')
    return data
  } finally {
    closeSync(fd)
  }
}

export function decode(data: Buffer, code: Code) {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(data)
    if (!text.includes('\0')) return text
  } catch { /* no raw input in exceptions */ }
  throw new Fault(code)
}

export interface Located {
  path: string
  relative: string
  stat: Stats
  linked: boolean
}

const privatePart = /^(\.ssh|\.gnupg|\.aws|\.git|\.env(?:\..*)?|\.secrets?|secrets?|auth\.json|credentials(?:\.json)?|sessions?|history(?:\.jsonl)?|chats?|cookies?)$/i

// Block client history before probing children. Normal skills such as skills/memory are allowed.
const privateTree = /(?:^|\/)\.(?:claude|codex|gemini)\/(?:(?:antigravity|antigravity-cli)\/)?(?:projects|memory|memories(?:_v\d+|_extensions)?|archived_sessions|raw_memories|rollout_summaries|conversations?|transcripts?|brain)(?:\/|$)/i

// A command link can point to another command tree (including a dotfiles checkout).
const privateCommandPart = /^(?:\.orca|\.codex|\.gemini|memory|memories(?:_v\d+|_extensions)?|raw_memories|rollout_summaries|archived_sessions|conversations?|transcripts?|chats?|history|sessions?|credentials?|keys?|private[_-]?keys?)(?:\.md)?$/i
function commandSource(path: string) {
  const parts = path.split(sep)
  return parts.includes('commands') && !/(^|\/)\.claude\/projects(\/|$)/i.test(parts.join('/'))
    && !parts.some(part => privateCommandPart.test(part) || privateName.test(part))
}

type LinkPolicy = 'command' | ((destination: string) => boolean)

export class Home {
  private readonly root: string
  private readonly requested: string
  private remaining = 64 * 1024 * 1024
  private visits = 0

  constructor(home: string) {
    try {
      if (!home.trim()) throw new InputError('HOME')
      this.root = realpathSync.native(home)
      if (dirname(this.root) === this.root || !statSync(this.root).isDirectory()) throw new InputError('HOME')
    } catch { throw new InputError('HOME') }
    // A lexical parent can name a different directory when it follows a link.
    const alias = resolve(home)
    this.requested = this.root
    if (alias !== this.root) {
      try {
        if (realpathSync.native(alias) === this.root) this.requested = alias
      } catch { /* The physical home can exist even when its lexical counterpart does not. */ }
    }
  }

  // A manifest may spell an internal path using ~, an absolute path or a relative path.
  from(value: string, base = ''): string {
    if (/[?#$]/.test(value)) throw new Fault('OUTSIDE')
    return this.localPath(value, base)
  }

  // Only manifest entries authorize directory probes. Resolve each prefix before
  // applying its parent step. Selectors and Markdown references stay lexical.
  manifestPath(value: string, base: string): string {
    if (value.length > 2048 || /[?#$\p{C}]/u.test(value)) throw new Fault('OUTSIDE')
    // "../x" and "./../x" both take the parent of the real manifest directory.
    if (value === '..' || value.startsWith('..' + sep)) value = '.' + sep + value
    for (;;) {
      const parent = value.indexOf(sep + '..' + sep)
      const end = parent >= 0 ? parent : value.endsWith(sep + '..') ? value.length - 3 : -1
      if (end < 0) return this.from(value, base)
      try {
        const dir = this.locate(this.from(value.slice(0, end), base))
        if (!dir.stat.isDirectory()) throw new Fault('UNREADABLE')
        base = dir.relative
      } catch (error) {
        // Check the unseen suffix before a failed lookup can expose its name.
        if (faultCode(error) === 'LIMIT') throw error
        const target = this.from(value, base)
        if (target.split(sep)[0]?.toLowerCase() === '.orca') throw new Fault('OUTSIDE')
        throw error
      }
      value = value.slice(end + 1)
    }
  }

  private localPath(value: string, base = ''): string {
    if (!value || value.length > 2048 || /\p{C}/u.test(value)
        || /^[a-z]+:\/\//i.test(value)) throw new Fault('OUTSIDE')
    const path = value === '~' || value.startsWith('~/')
      ? resolve(this.root, value.slice(2)) : resolve(this.root, base, value)
    for (const root of [this.root, this.requested]) {
      const rel = relative(root, path)
      if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) continue
      if (privateTree.test(rel.split(sep).join('/')) || rel.split(sep).some(p => privatePart.test(p))) throw new Fault('OUTSIDE')
      return rel
    }
    throw new Fault('OUTSIDE')
  }

  // Resolve each hop inside the chosen home, including intermediates of a directory link.
  locate(input: string, policy?: LinkPolicy): Located {
    return this.follow(input, policy, false)
  }

  private follow(input: string, policy: LinkPolicy | undefined, typeOnly: boolean): Located {
    if (++this.visits > 32_768) throw new Fault('LIMIT')
    // Only classification of real directory entries may use literal filename
    // punctuation. References and all paths opened for contents stay strict.
    const rel = typeOnly ? this.localPath(input) : this.from(input)
    // Only the local roster reader may enter Orca's tree. Markdown and manifests cannot opt in.
    if (!rel || (typeof policy !== 'function' && rel.split(sep)[0]?.toLowerCase() === '.orca')) throw new Fault('OUTSIDE')
    let todo = rel.split(sep).map(part => ({ part, target: false }))
    let cursor = this.root
    let hops = 0
    let stat: Stats | undefined
    while (todo.length) {
      const { part, target } = todo.shift()!
      if (part === '..' && cursor === this.root) throw new Fault('OUTSIDE')
      cursor = join(cursor, part)
      if (hops) {
        const walked = relative(this.root, cursor).split(sep).join('/')
        if (privatePart.test(part) || privateTree.test(walked)
            || (typeof policy !== 'function' && /^\.orca(?:\/|$)/i.test(walked))
            || (policy === 'command' && (privateCommandPart.test(part) || privateName.test(part)))) {
          throw new Fault('OUTSIDE')
        }
      }
      try { stat = lstatSync(cursor) } catch (error) {
        if (target && faultCode(error) === 'ABSENT') throw new Fault('BROKEN_LINK')
        throw error
      }
      if (stat.isSymbolicLink()) {
        if (++hops > 32) throw new Fault('LOOP')
        let raw = readlinkSync(cursor)
        if (!raw || raw.length > 2048 || /\p{C}/u.test(raw) || (!typeOnly && /[?#$]/.test(raw))) throw new Fault('OUTSIDE')
        cursor = dirname(cursor)
        if (isAbsolute(raw)) {
          const prefix = [this.root, this.requested].find(root => raw.startsWith(root + sep))
          if (!prefix) throw new Fault('OUTSIDE')
          cursor = this.root
          raw = raw.slice(prefix.length + 1)
        }
        // A policy can reject a destination before we probe it. Never use its
        // normalized spelling for traversal: a link in "dir/.." changes the parent.
        if (policy) {
          const dest = relative(this.root, join(cursor, raw))
          const allowed = policy === 'command' ? commandSource(join(dest, ...todo.map(p => p.part))) : policy(dest)
          if (!allowed) throw new Fault('OUTSIDE')
        }
        todo = [...raw.split(sep).map(part => ({ part, target: true })), ...todo]
      } else if (todo.length && !stat.isDirectory()) throw new Fault('UNREADABLE')
    }
    const resolved = relative(this.root, cursor)
    if (!stat || !resolved) throw new Fault('OUTSIDE')
    if (hops && policy && !(policy === 'command' ? commandSource(resolved) : policy(resolved))) throw new Fault('OUTSIDE')
    return { path: cursor, relative: resolved, stat, linked: hops > 0 }
  }

  // Only command collections admit ordinary Markdown files. Apply the same rule
  // to links, using the caller's link policy, before validating candidate names.
  children(dir: Located, policy?: LinkPolicy) {
    if (!dir.stat.isDirectory()) throw new Fault('UNREADABLE')
    const stream = opendirSync(dir.path)
    const names: string[] = []
    try {
      let visited = 0
      for (let child = stream.readSync(); child; child = stream.readSync()) {
        if (++visited > 4096) throw new Fault('LIMIT')
        if (child.name.startsWith('.')) continue
        if (policy !== 'command' || !child.name.endsWith('.md')) {
          if (child.isFile()) continue
          if (child.isSymbolicLink()) {
            try {
              if (this.follow(join(dir.relative, child.name), policy, true).stat.isFile()) continue
            } catch (error) {
              // Keep damaged or disallowed links for the ordinary per-entry diagnostic.
              if (faultCode(error) === 'LIMIT') throw error
            }
          }
        }
        names.push(child.name)
      }
    } finally { stream.closeSync() }
    return names.sort(compare)
  }

  read(file: Located, expected: string, max = 1024 * 1024) {
    const leaf = basename(file.relative)
    if (expected === '*.md' ? !leaf.endsWith('.md') : leaf !== expected) throw new Fault('OUTSIDE')
    const data = readRegular(file.path, Math.min(max, this.remaining))
    this.remaining -= data.length
    return data
  }

  config(path: string) {
    return decode(this.read(this.locate(path), basename(path), 4 * 1024 * 1024), 'BAD_CONFIG')
  }
}
