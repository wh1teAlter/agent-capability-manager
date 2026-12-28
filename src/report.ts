import { clients, type Entry, type Snapshot } from './model.js'
import { validateSnapshot } from './snapshot.js'
import { details, orcaCoverage, readers, readingNotes, registryCoverage, sourceText, statusText, titles } from './text.js'

const css = `
:root{color-scheme:light;--ink:#152b34;--dim:#48616b;--line:#d7e2df;--bg:#f3f6f3;--sheet:#fff;--green:#006854;--mint:#def3eb;--warn:#8c4205;--sand:#ffeed6}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.6 system-ui,-apple-system,sans-serif;font-variant-numeric:tabular-nums}
main{max-width:1160px;margin:auto;padding:42px 36px 64px}header{background:#0c3038;color:white;padding:32px 36px;border-radius:20px}
nav,header>div,.metrics,summary{display:flex;align-items:center;gap:14px;flex-wrap:wrap}header>div,summary{justify-content:space-between}
nav{margin-top:26px}nav a{color:#a4f2d0;text-underline-offset:5px}h1{font-size:clamp(28px,4vw,44px);letter-spacing:-.04em;line-height:1.25;margin:22px 0 8px}
h2{font-size:22px;margin:32px 0 12px}p{margin:6px 0 12px;color:var(--dim)}header p{color:#c3d9dc;margin:0}
.eyebrow{font:600 13px ui-monospace,monospace;letter-spacing:.12em}.pill{display:inline-block;border-radius:7px;color:var(--green);background:var(--mint);padding:3px 8px;font-size:13px;font-weight:600;white-space:nowrap}
.warn{background:var(--sand);color:var(--warn)}.metrics{display:grid;grid-template-columns:repeat(4,1fr);margin-top:16px}article,.box,details{border-radius:14px;background:var(--sheet);border:1px solid var(--line)}
article{padding:16px 20px;color:var(--dim)}article b{display:block;font-size:30px;line-height:1.3;color:var(--ink)}
.box,details{overflow:hidden}.scroll{overflow-x:auto}table{border-collapse:collapse;width:100%;text-align:left;font-size:14px}td,th{padding:12px 15px;border-bottom:1px solid var(--line);vertical-align:top}
th{font-size:13px;white-space:nowrap;color:var(--dim);background:var(--bg)}tr:last-child td{border:0}tr:hover td{background:var(--bg)}
td{overflow-wrap:anywhere}td:first-child{min-width:126px}td.path{min-width:262px;max-width:470px}.matrix td:not(:first-child),.matrix th:not(:first-child){text-align:right}
.matrix b{color:var(--green);font-size:18px}code,small{font:12px/1.5 ui-monospace,Consolas,monospace;overflow-wrap:anywhere}small{display:block;color:var(--dim);margin-top:5px}
summary{cursor:pointer;padding:15px 20px;font-weight:650}summary:before{content:"+";color:var(--green);margin-right:-5px}summary span{margin-left:auto;font-weight:400;color:var(--dim)}
details[open] summary:before{content:"−"}details{margin-top:10px}.note{padding:16px 20px}.note p{margin:0}footer{margin-top:28px;color:var(--dim);font-size:13px}
@media(max-width:700px){main{padding:16px 12px 36px}header{padding:24px}.metrics{grid-template-columns:1fr 1fr;gap:8px}td,th{padding:10px}}
@media(prefers-color-scheme:dark){:root{color-scheme:dark;--ink:#e2edef;--dim:#b3c7cc;--line:#345157;--bg:#11252a;--sheet:#1a3339;--mint:#124b44;--green:#a4f2d0;--sand:#493727;--warn:#ffd0a3}}
@media print{main{padding:0}nav{display:none}header{color:var(--ink);background:none;padding:0}header p{color:var(--dim)}.scroll,.box,details{overflow:visible}tr{break-inside:avoid}td,th{font-size:10px;padding:5px}}
`

function esc(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;')
}

function pill(text: string, warning = false) {
  return `<span class="pill${warning ? ' warn' : ''}">${esc(text)}</span>`
}

function table(headings: string[], rows: string[], matrix = false) {
  return `<div class="scroll" tabindex="0"><table${matrix ? ' class="matrix"' : ''}><thead><tr>${headings
    .map(h => `<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`
}

function entryRow(e: Entry) {
  const note = details(e).map(esc).join(' · ')
  const warning = ['missing', 'invalid', 'inaccessible', 'unlisted'].includes(e.state)
  return `<tr><td><strong>${esc(e.name)}</strong><small>${esc(e.kind)}</small></td>
    <td>${esc(e.via)}</td><td>${pill(e.state, warning)}</td>
    <td class="path"><code>${esc(e.location)}</code>${note ? '<br>' + note : ''}
    ${e.sha256 ? '<small>SHA-256 ' + esc(e.sha256) + '</small>' : ''}</td></tr>`
}

/** Self-contained static HTML. Untrusted values are never interpolated into CSS, attributes or URLs. */
export function report(input: Snapshot): string {
  const snapshot = validateSnapshot(input)
  const { registry, clients: summary, warnings, errors } = snapshot.summary
  const orca = orcaCoverage(snapshot)
  const unavailable = registryCoverage(snapshot)
  const cards = [
    ['Magpie 登记技能', unavailable ?? registry.skills], ['登记 MCP 后端', unavailable ?? registry.backends],
    ['Orca Bot', orca.value], ['警告 / 错误', warnings + ' / ' + errors],
  ]
  const matrix = readers.map(id => {
    const n = summary[id]
    return `<tr><td>${titles[id]}</td><td>${unavailable ? '—' : registry.targets[id]}</td><td><b>${n.readable}</b></td>
      <td>${n.direct}</td><td>${n.routed}</td><td>${n.shortcuts}</td><td>${n.commands}</td><td>${n.mcp}</td></tr>`
  })
  const findings = snapshot.issues.map(i => `<tr><td>${pill(i.level, true)}<small>${esc(i.code)}</small></td>
    <td>${titles[i.client]}<br><strong>${esc(i.name ?? '')}</strong></td>
    <td class="path">${esc(i.message)}<small>${esc(i.location)}</small></td></tr>`)
  const groups = clients.map(client => {
    const rows = snapshot.entries.filter(e => e.client === client)
    if (!rows.length) return ''
    return `<details${rows.length <= 20 ? ' open' : ''}><summary>${titles[client]}<span>${rows.length} 条记录</span></summary>
      ${table(['名称 / 类型', '入口', '状态', '来源与证据'], rows.map(entryRow))}</details>`
  })
  const sources = snapshot.sources.map(s => `<tr><td>${titles[s.client]}</td>
    <td>${pill(s.status, s.status === 'failed')}</td><td class="path"><code>${esc(s.location)}</code>
    ${s.settings ? '<small>' + esc(sourceText(s)) + '</small>' : ''}</td></tr>`)
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>ACM · 本地能力清单</title><style>${css}</style></head>
<body><main><header><div><span class="eyebrow">ACM / INVENTORY 01</span>${pill(statusText[snapshot.status], !!errors)}</div>
<h1>本地能力清单</h1><p>静态发现 · 未验证运行。未执行技能、调用模型或启动 MCP 服务。</p>
<nav aria-label="报告分区"><a href="#coverage">客户端</a><a href="#issues">诊断</a><a href="#inventory">证据</a><a href="#sources">采集范围</a></nav></header>
<div class="metrics">${cards.map(([key, value]) => `<article>${key}<b>${value}</b></article>`).join('')}</div>
<section id="coverage"><h2>本机静态盘点</h2>
<div class="box">${table(['客户端', '登记目标', '可读技能', '其他可读', '经索引可读', '快捷入口', '独立命令', 'MCP 配置'], matrix, true)}</div>
<p>${esc(readingNotes(snapshot).join(''))}</p>
<p>Magpie 登记目标保留本机停用项。其他可读包括直连、共享、系统目录及清单直引。快捷入口另核对包装自身和目标文件。</p>
<div class="box note"><strong>Orca 本机证据</strong><p>${esc(orca.detail)}</p></div></section>
<section id="issues"><h2>诊断</h2>${findings.length ? '<div class="box">' + table(['等级 / 编码', '客户端 / 条目', '建议与位置'], findings) + '</div>'
    : '<div class="box note">已检查的来源未发现异常。请同时核对采集范围。</div>'}</section>
<section id="inventory"><h2>逐项证据</h2>
<p>展开查看入口、位置及正文指纹。快捷入口只记录包装文件指纹，登记和配置不代表已运行。</p>
${groups.join('') || '<p>当前没有可列出的条目。</p>'}</section>
<section id="sources"><h2>采集范围</h2><p>read 已读 · absent 未发现 · disabled 已跳过 · unverified 未核实 · failed 读取失败</p>
<div class="box">${table(['客户端', '采集状态', '清单或目录'], sources)}</div></section>
<footer>ACM · 快照格式 v1 · 离线报告。名称、路径与指纹也可能属于私有信息，请妥善保管。</footer>
</main></body></html>`
}
