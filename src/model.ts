export const clients = ['claude', 'codex', 'antigravity', 'magpie', 'orca'] as const
export const kinds = ['skill', 'mcp', 'bot'] as const
export const channels = [
  'library', 'direct', 'shared', 'system', 'router', 'route', 'shortcut', 'command',
  'manifest', 'backend', 'native', 'host', 'bot', 'role', 'inherited', 'own',
] as const
export const states = [
  'registered', 'readable', 'missing', 'inaccessible', 'invalid', 'unlisted',
  'configured', 'disabled', 'unknown',
] as const
export const statuses = ['complete', 'partial', 'failed', 'empty'] as const
export const transports = ['stdio', 'sse', 'http', 'streamable-http', 'ws'] as const
export type Client = typeof clients[number]
export type Reader = 'claude' | 'codex' | 'antigravity'
export type Kind = typeof kinds[number]
export type Channel = typeof channels[number]
export type State = typeof states[number]
export type Status = typeof statuses[number]
export type Transport = typeof transports[number]

// An observation is one piece of evidence. In particular, a shortcut is not a body.
export interface Entry {
  kind: Kind
  name: string
  client: Client
  via: Channel
  location: string
  state: State
  resolved?: string
  sha256?: string
  declaredName?: string
  targets?: string[]
  manifest?: string
  router?: string
  routing?: 'direct' | 'router'
  offHere?: boolean
  hub?: 'direct'
  hidden?: boolean
  transport?: Transport
  agent?: string
  bot?: string
  hostMcpServers?: boolean
}

export interface Source {
  client: Client
  location: string
  status: 'read' | 'absent' | 'disabled' | 'failed' | 'unverified'
  settings?: { skillRouter?: boolean; routerName?: string; mcpHub?: boolean }
}

export const advice = {
  BAD_CONFIG: '配置格式或字段类型无效，请检查该来源的语法和结构。',
  BAD_NAME: '名称不安全或为空，已忽略该项。请在原始清单核对名称。',
  LIMIT: '达到文件、目录、条目或深度上限，请缩小清单或检查异常文件。',
  UNREADABLE: '无法读取该项，请检查访问权限、文件类型及扫描期间的变动。',
  OUTSIDE: '目标超出家目录或允许的文件范围，未读取。请核对链接或清单路径。',
  LOOP: '发现循环或链接层数过深，请检查引用链。',
  BROKEN_LINK: '软链接的目标不存在，请核对分发路径。',
  MISSING_BODY: '入口缺少 SKILL.md，请检查技能目录或重新分发。',
  BAD_BODY: '正文为空、编码无效或前置元数据格式异常，请检查文件。',
  MISSING_ROUTE: '索引或快捷入口引用的技能缺失，请检查路由目录及索引。',
  UNLISTED: '路由目录中有正文，索引里未找到对应路径，未计为可达。',
  MANIFEST_MISSING: '清单指定的目录、文件或筛选项不存在，请核对引用。',
  UNDELIVERED: '登记了目标，但在已检查的入口未找到对应正文，请检查分发或自定义路径。',
  CONFLICT: '同名技能有不同的正文指纹，请比较所列来源及 SHA-256。',
  DUPLICATE: '同一来源重复声明条目，请检查名称和配置。',
  ORCA_QUERY: 'Orca 只读清单查询失败或返回异常，请检查本地应用和 CLI 兼容性。',
  ORCA_PARTIAL: 'Orca 报告有无法读取的部分，请在应用内检查 Bot 的工具配置。',
  UNTRUSTED: 'Orca 安装路径或权限不符合信任条件，已跳过执行。',
} as const
export type Code = keyof typeof advice
export type Level = 'warning' | 'error'
export interface Issue {
  client: Client
  location: string
  name?: string
  code: Code
  level: Level
  message: string
}

export interface Summary {
  registry: { skills: number; backends: number; targets: Record<Reader, number> }
  clients: Record<Reader, {
    readable: number
    direct: number
    routed: number
    shortcuts: number
    commands: number
    mcp: number
  }>
  orca: {
    bots: number | null
    roleSkills?: number | null
    host: number | null
    inherited: number | null
    own: number | null
    hostEnabled: number | null
  }
  warnings: number
  errors: number
}

export interface Snapshot {
  schemaVersion: 1
  type: 'snapshot'
  runtimeVerified: false
  status: Status
  sources: Source[]
  entries: Entry[]
  issues: Issue[]
  summary: Summary
}

export type Filter = Partial<Pick<Entry, 'client' | 'kind' | 'via' | 'state' | 'name' | 'bot'>>

export const isBody = (e: Entry) =>
  e.kind === 'skill' && !['shortcut', 'command', 'router', 'role'].includes(e.via)

export const botRoot = '.orca/bots'

export function summarize(entries: Entry[], issues: Issue[], sources: Source[]): Summary {
  const countNames = (items: Entry[]) => new Set(items.map(e => e.name)).size
  const library = entries.filter(e => e.via === 'library')
  const target = (...agents: string[]) =>
    countNames(library.filter(e => agents.some(agent => e.targets?.includes(agent))))
  const client = (reader: Reader) => {
    const rows = entries.filter(e => e.client === reader)
    const seen = rows.filter(e => e.state === 'readable')
    const bodies = seen.filter(isBody)
    return {
      readable: countNames(bodies),
      direct: countNames(bodies.filter(e => e.via !== 'route')),
      routed: countNames(bodies.filter(e => e.via === 'route')),
      shortcuts: countNames(seen.filter(e => e.via === 'shortcut')),
      commands: countNames(seen.filter(e => e.via === 'command')),
      mcp: countNames(rows.filter(e => e.via === 'native' && e.state === 'configured')),
    }
  }
  const total = (via: Channel) => entries.filter(e => e.via === via).length
  const roster = sources.find(s => s.client === 'orca' && s.location === '~/' + botRoot)
  const rolesRead = sources.some(s => s.client === 'orca' && s !== roster && s.status === 'read')
  // Retain the original v1 counts when loading snapshots made by the former CLI adapter.
  const legacy = sources.some(s => s.client === 'orca' && s.location === 'orca/bots')
  return {
    registry: {
      skills: countNames(library),
      backends: total('backend'),
      targets: { claude: target('claude'), codex: target('codex'), antigravity: target('agy', 'antigravity') },
    },
    clients: { claude: client('claude'), codex: client('codex'), antigravity: client('antigravity') },
    orca: legacy ? {
      bots: total('bot'), host: total('host'), inherited: total('inherited'), own: total('own'),
      hostEnabled: entries.filter(e => e.via === 'bot' && e.hostMcpServers === true).length,
    } : {
      bots: roster?.status === 'read' ? total('bot') : null,
      roleSkills: rolesRead
        ? entries.filter(e => e.via === 'role' && e.state === 'configured').length : null,
      host: null, inherited: null, own: null, hostEnabled: null,
    },
    warnings: issues.filter(e => e.level === 'warning').length,
    errors: issues.filter(e => e.level === 'error').length,
  }
}

export function snapshotStatus(entries: Entry[], sources: Source[], issues: Issue[]): Status {
  if (issues.some(i => i.level === 'error') || sources.some(s => s.status === 'failed')) {
    return entries.length || sources.some(s => s.status === 'read') ? 'partial' : 'failed'
  }
  return entries.length ? 'complete' : 'empty'
}

// No locale-dependent sorting or clock values in serialized evidence.
export function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

export function identity(e: Entry): string {
  return JSON.stringify([e.client, e.kind, e.name, e.bot, e.location])
}

export function ordered<T>(rows: T[], key: (row: T) => string): T[] {
  return rows.sort((a, b) => compare(key(a), key(b)))
}
