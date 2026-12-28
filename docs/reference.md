# ACM 采集范围与接口

ACM 直接检查客户端用户目录。单独安装一个客户端就可以使用全部五个命令。Magpie 库和 Orca 名册都是可选来源。缺少库清单时，`sources` 中对应状态为 `absent`，登记数为 0，无法比较预期分发目标。存在但读不出的清单会报告采集失败。客户端文件若仍链接到已删除的库，ACM 会像对待其他失效链接一样报告问题。

一个入口是一条证据。`summary.registry` 统计 Magpie 登记和目标，`summary.clients` 按客户端和技能名称去重。v1 字段 `routed` 表示“经索引可读”，`direct` 表示“其他可读”，包括直连、共享、系统目录和清单直引。两者可能重叠，`readable` 是去重后的可读技能数。例如，[Magpie v0.1.7431](https://github.com/yetone/magpie/blob/v0.1.7431/docs/subsystems/library.md#L40) 向 Antigravity 分发技能副本，而 [Antigravity 个人清单](https://antigravity.google/docs/customization-discovery/?tab=cli) 可以引用 Claude Code 目录中的索引。由该索引读到的正文计入 `routed`，不能据此推断原生路由支持、模型调用或 MCP 权限。`runtimeVerified` 始终为 `false`。

**Bot 权限需要单独核实。** `summary.orca.bots` 统计本机登记的 Bot，`roleSkills` 统计各 Bot 下确认存在的岗位技能入口。同一技能分给两个 Bot 会计两次。缺少对应目录证据时返回 `null`。默认 Agent 和客户端原生 MCP 配置都无法证明 Bot 的权限。当前扫描的 `host`、`inherited`、`own`、`hostEnabled` 均为 `null`，代表未核实。即使 `list --client orca --kind mcp` 返回 0 条记录，也不能据此判断 Bot 没有工具。

| 来源 | 检查范围 |
| --- | --- |
| Magpie | 读取 `~/.config/magpie/library.json` 并核对 `library/skills/<name>/SKILL.md`。`agy` 与 `antigravity` 按名称取并集。顶层的 `skills`、`mcp` 可省略或为 `null`、空数组。已读库中省略 `mcpHub` 等同关闭，单项 `hub: "direct"` 优先于全局开关。`hidden: true` 仍计入登记，状态为 `disabled`。`routing` 只说明配置策略 |
| Claude Code | `~/.claude/skills`、`~/.claude/commands/**/*.md` 和 `~/.claude.json` 顶层 `mcpServers`。嵌套命令显示为 `work:brief` |
| Codex | `~/.codex/skills`、其下的 `.system`、`~/.agents/skills`，以及 `~/.codex/config.toml` 的 `mcp_servers` 和 `[[skills.config]]`。每条规则需要布尔值 `enabled` 和 `name`、`path` 二选一。按声明名（缺失时用入口名）或已确认的 `SKILL.md` 路径匹配，最后一条匹配规则生效。入口路径和已解析的软链目标都可匹配 |
| Antigravity | `~/.gemini/config/skills`、`~/.agents/skills`、旧版 `~/.gemini/antigravity/skills` 和 CLI 目录 `~/.gemini/{antigravity-cli/skills,skills}`。检查 `config` 与 `antigravity` 下的 `mcp_config.json` |
| Antigravity 清单 | `~/.gemini/config/skills.json` 的 `entries`、`inherits`、`include_only` 和 `exclude`。支持单项、目录、显式嵌套路径及对 Claude 路由的交叉引用。个人清单中的 `entries` 从清单目录解析。继承的 `.agents/skills.json` 从 `.agents` 的上一级解析。继承筛选在各根合并后判断是否命中。全局排除不影响上列两个 CLI 目录 |
| Orca | 在 `~/.orca/bots/<目录>/bot.json` 只取 `name` 和 `agent`。跳过群组、隐藏目录和缺少配置的目录。名册路径和配置不能是软链。对 `skills/<名称>/SKILL.md` 只核对非空常规文件，不读岗位指令或生成正文指纹。单个技能可链接到家目录内受支持的客户端或 Magpie 技能目录 |

`entries[].via` 标识来源。`library` 和 `backend` 表示登记，`native` 是客户端 MCP 配置，`bot` 是本地 Bot 名册，`role` 是岗位技能入口。`direct`、`shared`、`system`、`manifest` 是不同的技能入口。`router` 是索引，`route` 是其目标，`shortcut` 是快捷包装文件，`command` 是独立命令。

[Magpie 本机停用](https://github.com/yetone/magpie/blob/v0.1.7431/internal/library/skills.go#L124-L139)保留登记目标。技能的 `offHere: true` 在库条目中显示为 `disabled`，该技能不再要求本机分发。仍可单独查看客户端上已存在的文件。重新开启后，ACM 依据对应技能来源判断是否缺少分发。其他服务的 MCP 配置错误不会抹去技能诊断。

撤回 Magpie 库清单后，若客户端入口仍指向 `~/.config/magpie/skill-router/<客户端>/`，ACM 可继续识别自定义名称的索引。若把索引和快捷包装单独复制到客户端目录，移除清单后它们可能被当作普通技能。此时入口可读不能证明隐藏的技能正文仍在。

路由需要启用的索引完整列出目标且正文可读。支持紧接中文的普通 Markdown 行内链接、反引号路径及独立路径，包含家目录内的绝对路径、`~/` 和相对引用。相对路径以索引或包装文件所在的入口目录为基准。ACM 核对逻辑入口、只解析客户端技能根后的 Magpie 写法和实际隐藏目录，跳过 URL、查询串、片段及无关目录。未列出的正文标为 `unlisted`。没有隐藏链接、直接写库路径的回退形式不在支持范围。

快捷包装按完整路径匹配已核实的正文。Codex 的路由器和包装可以分别禁用，开关只作用于 Codex 原生入口。Antigravity 即使只选包装，也能复用同一物理包装在 Codex 中已核实的目标。名称、指纹相同或另一客户端的路由可读，都不足以证明引用正确。扫描器不会沿包装文字中的任意路径查找文件。若缺少核实依据，入口标为 `unknown`。清单中的包装保留 `shortcut` 和 `manifest`，只计快捷入口，不增加可读正文、路由或冲突数。

隐式枚举跳过非入口普通文件，包括安全范围内指向这类文件的软链。清单明确点名的入口、断链、越界、循环和损坏目录仍会检查。

Claude 命令软链的每一跳都要留在家目录内的 `commands` 目录树，支持嵌套目录和 dotfiles 中的同名命令树。指向无关 Markdown、其他客户端私有目录、记忆、聊天或密钥位置的链接会报告 `OUTSIDE`。需要自定义命令存储时，请先核对链接实际指向的目录。

`registered`、`configured`、`readable` 表示登记、配置或可读证据。`disabled` 表示已知禁用，`missing`、`invalid`、`inaccessible` 表示缺失、无效或无法访问。正文指纹为单个文件原始字节的 SHA-256，不覆盖引用的清单、附件或脚本。仅含有效文件头且没有指令的技能会报告 `BAD_BODY`。相同名称或声明名对应多个正文指纹才报告冲突。索引、命令和快捷包装的指纹用于比较自身变化，不参与正文冲突判定。

## 如何定位 Antigravity 清单问题

同一入口被多份清单引用时，快照只保留先遇到的清单。比较结果不追踪每一条引用关系，顺序变化也可能改变归因。

清单补充默认目录。比如在个人清单的 `entries` 中写入 `{"path":"skills","include_only":["database/migrate-schema"]}`，ACM 只额外检查点名的嵌套技能。读到子技能后，默认扫描会跳过没有自己正文的分组目录 `database`。如果父目录也有 `SKILL.md`、被单独点名或存在断链，仍会检查。不会自动递归扫描兄弟目录。

清单引用失败时，`doctor`、`diff` 和 HTML 使用同一条定位信息。比如 `~/.gemini/config/skills.json @ entries.2.include_only.1` 表示第二条声明的第一个筛选项。序号从 1 开始，前置数字按顺序表示经过的 `inherits` 行。定位指向声明，不会回显被拒绝的目标路径。可用 `acm doctor --client antigravity --name migrate-schema` 查已核实的名称，无名称的集合错误需去掉 `--name` 查看。

点名的普通 `SKILL.md` 不可读时，其他技能的 `UNDELIVERED` 仍保留。清单根或继承来源读取失败时，ACM 按有效筛选范围暂停未分发判断。无法确定整组名称或路由器背后的目标时，相关分发状态仍未核实。继承筛选在所有来源合并后判断，已读集合中未找到点名项会给出警告。部分来源失败仍优先退出 3，告警减少不能单独证明分发已恢复。

## 原生 MCP

| 客户端 | 传输与启停证据 |
| --- | --- |
| [Claude Code](https://code.claude.com/docs/en/mcp) | 省略 `type` 或填 `stdio` 时需要 `command`。`http`、`streamable-http`、`sse` 和 `ws` 需要 `url`。只读用户级声明，不采集项目级开关 |
| [Codex](https://developers.openai.com/codex/mcp/) | `command` 对应 stdio，`url` 对应 HTTP，`enabled = false` 表示停用 |
| [Antigravity](https://antigravity.google/docs/mcp/) | `command` 对应 stdio，`serverUrl` 或 `url` 对应 HTTP，`disabled: true` 表示停用 |

每条服务应有且只有一个非空字符串类型的传输入口。Streamable HTTP 在当前扫描中统一记为 `http`。缺少必填字段、冲突或已支持开关类型错误时，保留位置并标记 `invalid` 和 `BAD_CONFIG`，不计入原生 MCP 配置数。只核对静态字段，不展开变量、解析认证或尝试连接。`diff` 能识别传输类型和启停变化。只改同类命令或地址不会产生差异，ACM 不保存它们的值或指纹。

## 机器接口与退出码

`--home` 和 `--no-orca` 是本次扫描选项。`--snapshot` 和 `diff before.json after.json` 不触发扫描，搭配这些选项会返回用法错误。`diff before.json --no-orca` 仍会比较旧快照中已有的 Bot 记录。分享报告前检查原始数据，不能用跳过扫描的选项代替脱敏。

v1 沿用入口名称统计，同一正文可能有多个名称。若客户端别名的声明名与登记名相符且指向登记的同一文件，ACM 会识别为已分发。仅有相同指纹不足以证明是同一份文件。若库结构损坏，文本和 HTML 会提示登记信息不完整。缺失或未闭合的头部结束标记不能证明存在技能正文，纯文本指令仍可读取。

JSON 模式下 stdout 只有一个 JSON 值，指定 `report -o` 时结果只写文件。输出含 `schemaVersion: 1`、`type` 与状态，致命输入错误使用 `type: "error"` 和固定的 `code`、`message`。快照和列表的 `sources` 逐项区分 `read`、`absent`、`disabled`、`unverified`、`failed`。数值统计为 0 时，请先核对来源状态。`issues` 按 `warning` 与 `error` 分级。`complete` 表示在本版静态检查范围内完成采集，仍可能有警告或未核实的权限。`empty` 表示无记录。`partial` 表示部分来源失败，`failed` 表示未能取得可用来源。

仍可读取旧版 v1 快照中的 `host`、`inherited`、`own` 和 `hostMcpServers`。不同版本的 Bot 定位、原生传输及开关归一化会影响差异结果，工具记录减少不能证明撤权。建议重新生成比较基准。

| 退出码 | 含义 |
| --- | --- |
| 0 | 成功，或比较无变化。空清单也可成功 |
| 1 | `diff` 有变化，或 `doctor` 有匹配的诊断 |
| 2 | 用法、家目录、快照、输出文件错误，或采集失败 |
| 3 | 部分来源失败。优先于差异或警告，请先检查来源 |

`diff` 按客户端、种类、名称、Bot 和入口位置匹配。`added`、`removed` 和 `modified` 分别列出新增、移除及变化，`modified[].fields` 指出哪些字段变了，包括正文、分发目标和可读状态。来源与诊断的变化在 `sources`、`issues` 中单列。入口迁移可能表现为移除和新增。比较部分失败的扫描时，缺少记录不能证明已卸载。建议比较双方使用相同的 `--home` 或 `--no-orca` 策略。

## ESM API

```js
import { scan, list, doctor, diff, report, loadSnapshot } from 'agent-capability-manager'

const now = scan({ home: './sample' })
const previous = loadSnapshot('sample.json')
console.log(list(now, { client: 'claude', kind: 'skill' }).entries)
console.log(doctor(now).issues)
console.log(diff(previous, now).changed)
console.log(diff(previous, now, { client: 'claude' }).changed)
const html = report(now)
```

API 同步执行。`scan()` 使用当前家目录，`scan({ orca: false })` 跳过本地 Bot 目录。`parseSnapshot(text)` 和 `validateSnapshot(value)` 校验快照。文件只在 CLI 明确指定保存时创建。导入模块不会触发扫描。

## 故障排查与边界

- `BROKEN_LINK`、`MISSING_BODY`、`MISSING_ROUTE` 或 `UNLISTED` 时，按 `location` 核对链接、入口、路由索引和 `SKILL.md`。`UNDELIVERED` 表示在检查范围内未看到分发目标，仍可能有自定义位置。
- `CONFLICT` 时，用 `acm list --name outline --json` 比对 `location`、`resolved`、`declaredName` 和完整 `sha256`。换行和前置元数据变更也会影响指纹。
- `OUTSIDE`、`LOOP`、`LIMIT` 或 `BAD_CONFIG` 时，检查目录边界、循环、大小和 JSON/TOML 语法。单个配置上限 4 MiB，正文 1 MiB，前置元数据检查 32 KiB，文件内容总预算 64 MiB，输入快照 24 MiB。还限制目录项、链接跳数、清单深度和证据总量。
- Bot 未列出时，请检查 `~/.orca/bots` 和对应目录的 `bot.json`。两项白名单字段都需要有效名称。重复名称只保留首个有效目录并给出诊断。单份 Bot 配置上限 128 KiB，最多登记 128 个 Bot。未核实暂停、存活、授权与实际加载情况。
- 仅覆盖上述用户级入口。未遍历项目、插件缓存、聊天记录、秘密文件、任意安装路径或远端主机，不复现各客户端的完整优先级、版本选择和权限策略。目录默认只检查一层。服务名、启用标记和协议只代表静态声明，未验证网络、认证、依赖和实际工具调用。
- 配置只提取白名单元数据。命令、参数、环境、认证头、Cookie、URL、正文和原始异常不会写入快照或报告。含控制符、路径分隔符或常见凭据特征的名称可能被拒绝。正常名称仍可能透露私有信息。请仅使用可信的本地文件系统，扫描期间避免同时修改链接或配置。

## 格式参考

格式参考见 [Magpie 技能路由](https://github.com/yetone/magpie/blob/v0.1.7431/internal/library/skill_router.go)、[Magpie MCP 策略](https://github.com/yetone/magpie/blob/v0.1.7431/internal/library/mcp_hub.go#L76-L84)、[后端隐藏状态](https://github.com/yetone/magpie/blob/v0.1.7431/internal/library/mcp.go#L92-L107)、[Claude Code 技能](https://code.claude.com/docs/en/skills)、[Claude Code MCP](https://code.claude.com/docs/en/mcp)、[Codex 技能选择器](https://github.com/openai/codex/blob/main/codex-rs/config/src/skills_config.rs)、[Codex MCP](https://developers.openai.com/codex/mcp/)、[Antigravity 发现清单](https://antigravity.google/docs/customization-discovery/?tab=cli) 和 [Agent Skills 规范](https://agentskills.io/specification)。
