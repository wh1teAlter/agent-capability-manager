#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs'
import { Command, CommanderError, Option } from 'commander'
import { InputError } from './files.js'
import { channels, clients, kinds, states, type Filter, type Snapshot, type Status } from './model.js'
import { diff, doctor, list } from './queries.js'
import { report } from './report.js'
import { scan } from './scan.js'
import { loadSnapshot } from './snapshot.js'
import { diffText, doctorText, listText, summaryText } from './text.js'

type Options = Filter & {
  json?: boolean
  format?: 'json' | 'text' | 'html'
  home?: string
  orca?: boolean
  snapshot?: string
  save?: string
  output?: string
}

const cli = new Command()
  .name('acm')
  .version(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version, '-V, --version', '显示版本')
  .description('Agent Capability Manager · 只读盘点本地技能、MCP 配置和 Orca Bot')
  .option('--home <dir>', '仅扫描指定家目录内的文件和本地 Bot 名册')
  .option('--no-orca', '仅在本次扫描时跳过本地 Bot 名册，不过滤旧快照')
  .option('-j, --json', '仅输出版本化 JSON，等同 --format json')
  .addOption(new Option('--format <type>', '输出格式，html 仅用于 report').choices(['text', 'json', 'html']))
  .helpOption('-h, --help', '显示帮助')
  .helpCommand('help [command]', '查看指定命令的帮助')
  .configureOutput({ writeErr: () => {} })
  .exitOverride()
  .addHelpText('after', `
快速开始
  acm scan
  acm scan --save before.json
  acm list --client codex --kind skill
  acm doctor --json
  acm diff before.json
  acm report --snapshot before.json -o inventory.html

退出码  0 成功或无变化   1 有差异或诊断   2 输入、保存或采集失败   3 部分来源失败
仅检查本机文件，不运行其他命令、技能、模型或 MCP。Bot 工具权限未核实。子命令后加 --help 查看示例。`)

const messages = {
  HOME: '家目录无效或不可读，请使用 --home 指定现有目录。',
  OPTIONS: '用法或选项无效。运行 acm --help 或 acm <命令> --help 查看示例。',
  SNAPSHOT: '快照不可读、过大、版本不兼容或结构不一致。请使用 acm scan --json 生成 v1 快照。',
  OUTPUT: '无法新建输出文件。请检查父目录和权限，或改用尚不存在的文件名。',
  INTERNAL: '处理失败，未输出原始错误。请检查输入来源或使用 --no-orca 重试。',
}

function options(command: Command): Options {
  const o = command.optsWithGlobals<Options>()
  if ((o.json && o.format && o.format !== 'json') || (o.format === 'html' && command.name() !== 'report')
      || (o.snapshot !== undefined && (o.home !== undefined || o.orca === false))) throw new InputError('OPTIONS')
  return o
}

function current(o: Options) {
  return o.snapshot === undefined ? scan(o) : loadSnapshot(o.snapshot)
}

function code(status: Status, finding = false) {
  process.exitCode = status === 'failed' ? 2 : status === 'partial' ? 3 : finding ? 1 : 0
}

function emit(o: Options, value: unknown, text: () => string) {
  process.stdout.write((o.json || o.format === 'json' ? JSON.stringify(value) : text()) + '\n')
}

function save(file: string, content: string) {
  try { writeFileSync(file, content + '\n', { flag: 'wx', mode: 0o600 }) }
  catch { throw new InputError('OUTPUT') }
}

function snapshotCommand(name: string, desc: string) {
  return cli.command(name).description(desc)
    .option('--snapshot <file>', '只读取现有 v1 快照，不扫描主机')
}

function clientOption() {
  return new Option('--client <client>', '按客户端或平台筛选').choices([...clients])
}

function filters(command: Command) {
  return command.addOption(clientOption())
    .option('--name <text>', '按名称片段筛选，list 同时匹配声明名，忽略大小写')
}

function help(examples: string[]) {
  return '\n通用选项  --home <dir>（完全离线）  --no-orca  --json  --format <type>\n示例\n  '
    + examples.join('\n  ')
}

cli.command('scan').description('扫描来源，显示去重统计或生成可比较的快照')
  .option('-o, --output <file>', '新建 JSON 快照，拒绝覆盖')
  .option('--save <file>', '同 --output')
  .addHelpText('after', help(['acm scan --save before.json', 'acm scan --home ./sample --save offline.json']))
  .action((_opts, command: Command) => {
    const o = options(command)
    if (o.save !== undefined && o.output !== undefined) throw new InputError('OPTIONS')
    const snapshot = current(o)
    const target = o.output ?? o.save
    if (target !== undefined) save(target, JSON.stringify(snapshot))
    emit(o, snapshot, () => summaryText(snapshot))
    code(snapshot.status)
  })

filters(snapshotCommand('list', '列出入口、状态、位置和指纹'))
  .addOption(new Option('--kind <kind>', '按能力类型筛选').choices([...kinds]))
  .addOption(new Option('--via <via>', '按入口类型筛选').choices([...channels]))
  .addOption(new Option('--state <state>', '按证据状态筛选').choices([...states]))
  .option('--bot <name>', '按 Bot 名称精确筛选')
  .addHelpText('after', help([
    'acm list --client antigravity --kind skill', 'acm list --snapshot before.json --kind mcp --json',
    'acm list --client orca --bot "Demo Bot"',
  ]))
  .action((_opts, command: Command) => {
    const o = options(command)
    const result = list(current(o), o)
    emit(o, result, () => listText(result))
    code(result.status)
  })

cli.command('diff <before> [after]').description('比较两份快照，省略 after 时与当前扫描比较')
  .addOption(clientOption())
  .addHelpText('after', help([
    'acm diff before.json after.json --client claude --json', 'acm diff before.json --home ./sample --client codex',
  ]))
  .action((before: string, after: string | undefined, _opts, command: Command) => {
    const o = options(command)
    if (after !== undefined && (o.home !== undefined || o.orca === false)) throw new InputError('OPTIONS')
    const result = diff(loadSnapshot(before), after === undefined ? current(o) : loadSnapshot(after), o)
    emit(o, result, () => diffText(result, o.client))
    code(result.status, result.changed)
  })

filters(snapshotCommand('doctor', '检查断链、缺失、内容冲突和读取错误，不自动修复'))
  .addHelpText('after', help(['acm doctor --client codex', 'acm doctor --snapshot before.json --json']))
  .action((_opts, command: Command) => {
    const o = options(command)
    const result = doctor(current(o), o)
    emit(o, result, () => doctorText(result, !!o.client))
    code(result.status, result.count > 0)
  })

snapshotCommand('report', '生成自包含离线 HTML，默认输出到 stdout')
  .option('-o, --output <file>', '仅新建指定文件，拒绝覆盖')
  .addHelpText('after', help([
    'acm report -o inventory.html', 'acm report --snapshot before.json -o before.html',
    'acm report --home ./sample --format text',
  ]))
  .action((_opts, command: Command) => {
    const o = options(command)
    const snapshot: Snapshot = current(o)
    const format = o.json ? 'json' : o.format ?? 'html'
    const content = format === 'json' ? JSON.stringify(snapshot)
      : format === 'text' ? summaryText(snapshot) + '\n\n' + doctorText(doctor(snapshot), true)
        + '\n\n' + listText(list(snapshot)) : report(snapshot)
    if (o.output !== undefined) save(o.output, content)
    else process.stdout.write(content + '\n')
    code(snapshot.status)
  })

process.stdout.on('error', error => {
  if ((error as NodeJS.ErrnoException).code !== 'EPIPE') process.exitCode = 2
})

try {
  if (process.argv.length === 2) cli.outputHelp()
  else cli.parse()
} catch (error) {
  if (error instanceof CommanderError && error.exitCode === 0) {
    process.exitCode = 0
  } else {
    const reason = error instanceof CommanderError ? 'OPTIONS' : error instanceof InputError ? error.code : 'INTERNAL'
    const argv = process.argv.slice(2)
    const json = argv.some((arg, i) => arg === '--json' || arg === '-j' || arg === '--format=json'
      || (arg === '--format' && argv[i + 1] === 'json'))
    if (json) process.stdout.write(JSON.stringify({
      schemaVersion: 1, type: 'error', code: reason, message: messages[reason],
    }) + '\n')
    else process.stderr.write('acm · ' + messages[reason] + '\n')
    process.exitCode = 2
  }
}
