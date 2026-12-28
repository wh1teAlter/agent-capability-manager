import { botRoot, type Client, type Entry, type Issue, type Reader, type Snapshot, type Source, type Status } from './model.js'
import type { diff, doctor, list } from './queries.js'

export const titles: Record<Client, string> = {
  claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity', magpie: 'Magpie', orca: 'Orca',
}
export const statusText: Record<Status, string> = {
  complete: '采集完成', empty: '未发现记录', partial: '部分来源失败', failed: '采集失败',
}
export const readers: Reader[] = ['claude', 'codex', 'antigravity']
const permissions = 'Bot 的继承、专属、宿主 MCP 及开关均未核实。客户端配置不能证明 Bot 有权限。'

export function sourceText(s: Source) {
  const settings = Object.entries(s.settings ?? {}).map(([k, v]) => k + '=' + String(v))
  return [s.status, ...settings].join(' · ')
}

export function orcaCoverage(snapshot: Snapshot) {
  const state = (location: string) => snapshot.sources.find(s => s.location === location)?.status
  const roster = state('~/' + botRoot)
  const data = snapshot.summary.orca
  if (roster) {
    const value = roster === 'disabled' ? '已跳过' : roster === 'absent' ? '未发现名册'
      : roster === 'failed' ? '读取失败' : String(data.bots)
    const roles = data.roleSkills == null ? '未读到岗位技能目录' : `${data.roleSkills} 个岗位技能入口（仅核对文件）`
    const detail = roster === 'read' ? `${value} 个本机登记 Bot · ${roles}` : value
    return { value, detail: detail + '。' + permissions }
  }
  // Legacy snapshots can provide actual recorded tool counts.
  const bots = state('orca/bots')
  const host = state('orca/host')
  const tools = state('orca/tools')
  const missing = bots === 'disabled' ? '未查询' : bots === 'absent' ? '未发现 CLI' : '读取失败'
  const value = bots === 'read' ? String(data.bots) : missing
  if (bots !== 'read' && host !== 'read') return { value, detail: missing }
  const hostCount = host === 'read' ? data.host + ' 个宿主 MCP' : '宿主清单未读'
  const toolsDetail = tools === 'read'
    ? `${data.inherited} 条继承 · ${data.own} 条专属 · ${data.hostEnabled} 个 Bot 开启宿主`
    : 'Bot 工具详情未核实'
  const botCount = bots === 'read' ? value + ' 个 Bot' : 'Bot ' + missing
  return { value, detail: `历史快照 · ${botCount} · ${hostCount} · ${toolsDetail}` }
}

export function registryCoverage(snapshot: Snapshot) {
  const source = snapshot.sources.find(s => s.client === 'magpie')
  if (source?.status === 'failed') return 'Magpie 清单读取失败，登记目标未知。'
  if (source?.status !== 'read') return
  const incomplete = snapshot.issues.some(i => i.client === 'magpie' && i.location === source.location
    && (i.level === 'error' || i.code === 'DUPLICATE'))
  const { skills, backends, targets } = snapshot.summary.registry
  const off = snapshot.entries.filter(e => e.via === 'library' && e.offHere).length
  const counts = readers.map(id => titles[id] + ' ' + targets[id]).join(' · ')
  const title = incomplete ? 'Magpie 登记信息不完整，仅显示已识别项。' : 'Magpie 登记'
  return `${title}  ${skills} 项技能 · ${backends} 个 MCP 后端。技能登记目标  ${counts}。`
    + (off ? `其中 ${off} 项技能在本机停用，仍保留登记目标。` : '')
}

export function readingNotes(snapshot: Snapshot) {
  const origins = new Set<string>()
  for (const e of snapshot.entries) {
    if (!e.manifest || e.kind !== 'skill' || e.via !== 'route' || e.state !== 'readable') continue
    // The logical entry identifies the selected root. A resolved file can be shared.
    const source = readers.find(id => id !== e.client && e.location.startsWith(`~/.${id}/skills/`))
    origins.add(`${titles[e.client]} 通过清单引用了${source ? ' ' + titles[source] + ' 目录中的' : ''}技能索引。`)
  }
  return [
    ...origins,
    '可读技能按客户端和名称去重。“其他可读”和“经索引可读”可能重叠。',
    '“经索引可读”仅表示 ACM 读到了索引列出的正文。未验证客户端路由支持或模型调用。',
    'MCP 只统计已启用的原生配置，未连接服务。',
  ]
}

export function summaryText(snapshot: Snapshot) {
  const { clients, warnings, errors } = snapshot.summary
  const registry = registryCoverage(snapshot)
  return [
    `ACM · 本机静态盘点  |  ${statusText[snapshot.status]}，未验证运行  |  ${errors} 错误 · ${warnings} 警告`,
    '客户端         可读技能  其他可读  经索引可读  快捷入口  独立命令  MCP 配置',
    ...readers.map(id => {
      const c = clients[id]
      const numbers = [c.readable, c.direct, c.routed, c.shortcuts, c.commands, c.mcp]
      return titles[id].padEnd(13) + numbers.map((n, i) => String(n).padStart(i === 2 ? 12 : 10)).join('')
    }), '',
    ...readingNotes(snapshot),
    ...(registry ? [registry] : []),
    ...(snapshot.sources.some(s => s.client === 'orca' && s.status !== 'absent' && s.status !== 'unverified')
      ? ['Orca  ' + orcaCoverage(snapshot).detail] : []),
    ...snapshot.sources.filter(s => s.status === 'failed' || s.settings)
      .map(s => `  ${sourceText(s)}  ${titles[s.client]}  ${s.location}`),
    ...(errors || warnings ? ['运行 acm doctor 查看诊断和来源。'] : []),
  ].join('\n')
}

export function details(e: Entry): string[] {
  return [
    e.bot && `Bot ${e.bot}`,
    e.agent && `默认 Agent ${e.agent}`,
    e.via === 'role' && '仅核对入口',
    e.hostMcpServers !== undefined && `宿主 ${e.hostMcpServers ? '开启' : '关闭'}`,
    e.targets && `目标 ${e.targets.join(', ') || '无'}`,
    e.offHere && '本机停用',
    e.transport,
    e.routing && `分发 ${e.routing}`,
    e.hub && '单独直连',
    e.hidden && '已隐藏',
    e.router && `索引 ${e.router}`,
    e.declaredName && `声明名 ${e.declaredName}`,
    e.manifest && `清单 ${e.manifest}`,
    e.resolved && `指向 ${e.resolved}`,
  ].filter((x): x is string => typeof x === 'string')
}

function line(e: Entry) {
  return [e.client, e.kind, e.name, e.via, e.state, e.location, ...details(e),
    ...(e.sha256 ? ['sha256 ' + e.sha256.slice(0, 12)] : [])].join('  ')
}

function explain(i: Issue) {
  return `${i.level}  ${i.code}  ${i.client}  ${i.name ?? ''}  ${i.location}\n  ${i.message}`
}

export function listText(data: ReturnType<typeof list>) {
  const empty = data.count ? [] : data.sources.map(s => `${s.status}  ${s.client}  ${s.location}`)
  return [`${statusText[data.status]} · ${data.count} 条证据 · 未验证运行`,
    ...permissionNote(data.sources),
    ...data.entries.map(line), ...empty].join('\n')
}

function permissionNote(sources: readonly Source[]) {
  const rosterAbsent = sources.some(s => s.location === '~/' + botRoot && s.status === 'absent')
  return !rosterAbsent && sources.some(s => s.location === 'orca/tools' && s.status === 'unverified') ? [permissions] : []
}

export function doctorText(data: ReturnType<typeof doctor>, showSources = false) {
  return [
    `${statusText[data.status]} · ${data.count} 条诊断 · 未验证运行`,
    ...permissionNote(data.sources),
    ...data.issues.map(explain),
    ...data.sources.filter(s => showSources ? s.status !== 'read' : s.status === 'failed')
      .map(s => `${s.status}  ${s.client}  ${s.location}`),
  ].join('\n')
}

export function diffText(data: ReturnType<typeof diff>, client?: string) {
  const sourceChanges = data.sources
  return [
    ...(client ? [`比较范围  ${client}`] : []),
    `${statusText[data.beforeStatus]} → ${statusText[data.afterStatus]} · ${data.changed ? '有变化' : '无观察差异'}`,
    ...(data.status === 'complete' ? [] : ['存在采集失败。缺少记录不能证明能力已移除。']),
    `记录新增 ${data.added.length} · 移除 ${data.removed.length} · 修改 ${data.modified.length}`,
    ...data.added.map(e => '+ ' + line(e)),
    ...data.removed.map(e => '- ' + line(e)),
    ...data.modified.map(m => `~ ${m.fields.join(', ')}\n  - ${line(m.before)}\n  + ${line(m.after)}`),
    ...sourceChanges.added.map(s => `+ ${s.client}  ${s.location}  ${s.status}`),
    ...sourceChanges.removed.map(s => `- ${s.client}  ${s.location}  ${s.status}`),
    ...sourceChanges.modified.map(({ before, after }) =>
      `~ ${before.client}  ${before.location}  ${sourceText(before)} → ${sourceText(after)}`),
    ...data.issues.added.map(i => '+ ' + explain(i)),
    ...data.issues.removed.map(i => '- ' + explain(i)),
    ...data.issues.modified.map(m => '~ ' + explain(m.after)),
  ].join('\n')
}
