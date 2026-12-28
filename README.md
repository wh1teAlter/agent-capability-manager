# Agent Capability Manager

**在本机检查 AI 客户端的技能和 MCP 配置。** 只用 Codex、Claude Code 或 Antigravity 中的任意一个，就能使用 ACM。无需安装 Magpie、Agent Squad 或 Orca。

- 我新加的技能，在各客户端的用户目录里能读到正文吗？
- 同名技能是否指向不同版本？哪些链接和入口已经失效？
- 调整配置后，Claude Code、Codex 或 Antigravity 各自发生了什么变化？

ACM 是只读命令行工具。它直接检查客户端的用户级文件，能发现断链、缺少正文和同名内容冲突。扫描期间不会调用模型、启动 MCP、执行技能、修改配置或上传数据。文件可读不代表模型选用了它。

## 快速开始

需要 **Node.js 24 或更新版本**。推荐用 npm 或 pnpm 全局安装，任选一种即可。

使用 npm

```sh
npm install -g agent-capability-manager
```

使用 pnpm

```sh
pnpm add -g agent-capability-manager
```

安装后用 `acm` 检查版本、查看清单并诊断问题。

```sh
acm --version
acm scan
acm doctor
```

`doctor` 有诊断时返回 1，请阅读具体条目。想核对哪些默认位置没有找到文件，可用 `acm doctor --client codex` 或查看完整报告。

## 跟踪一次能力变化

以 Codex 为例。在私有工作目录里保存一份快照，再用平时的方式新增或修改一项个人技能，例如编辑 `~/.codex/skills/outline/SKILL.md`。快照和报告请使用还不存在的文件名。

```sh
acm scan --save before.json
```

完成调整后，检查变化、技能正文入口和 MCP 声明。按下表替换命令中 `--client` 的参数。

| 客户端 | `--client` 参数 | 个人技能目录示例 |
|---|---|---|
| Codex | `codex` | `~/.codex/skills/` |
| Claude Code | `claude` | `~/.claude/skills/` |
| Antigravity | `antigravity` | `~/.gemini/config/skills/` |

```sh
acm diff before.json --client codex
acm list --client codex --kind skill
acm list --client codex --kind mcp
acm doctor --client codex
acm report -o inventory.html
```

`diff` 发现变化时返回 1。要横向核对同名技能的路径和指纹，用 `acm list --kind skill --name outline`。比较两次历史记录可用 `acm diff before.json after.json --client codex --json`。

## 可选来源

- 使用 **Magpie** 时，ACM 还能核对库登记、分发目标、路由索引和快捷入口。`acm diff before.json --client magpie` 看登记变化，`--client codex` 看客户端变化。没有库清单时，仍可检查本地文件，无法推断哪些技能原本应该分发。
- 使用 **Orca** 时，可以核对 Bot 名册和岗位技能入口。可用 `--no-orca` 跳过。
- **Agent Squad** 生成的个人技能安装到受支持的目录后，按普通技能检查。ACM 不读取团队源清单，也不参与团队运行。

## 五个命令

| 命令 | 用法 |
|---|---|
| `acm scan` | 看汇总。用 `--save file` 保存 JSON 快照 |
| `acm list` | 查入口、路径和指纹。支持 `--client`、`--kind`、`--via`、`--state`、`--name`、`--bot` |
| `acm diff before.json [after.json]` | 对比两份快照。省略第二份时默认与当前用户家目录的扫描结果比较。若样本在当前目录，使用 `acm diff before.json --home .` |
| `acm doctor` | 诊断断链、缺失、重复、内容冲突和读取失败，给出检查建议 |
| `acm report` | 生成离线 HTML。用 `-o file` 新建文件，也可输出文本或 JSON |

- `--client` 支持 `claude`、`codex`、`antigravity`、`magpie` 和 `orca`。`--no-orca` 跳过本机 Bot 名册。
- `--home dir` 把扫描限定在指定家目录。`list`、`doctor`、`report` 支持 `--snapshot file` 只读旧快照。只读快照或比较两份历史快照时，不能使用 `--home` 或 `--no-orca`。与现状比较时，它们只影响新扫描，旧快照里的 Bot 名称仍可能出现在差异中。
- `--json` 用于自动化。退出码 0 表示成功，1 表示有变化或诊断，2 表示用法、输入输出或采集失败，3 表示部分来源失败。筛选只缩小差异范围，采集失败仍优先报告。

## 怎样理解结果

**登记、配置和可以读取是三种证据。** 可读技能统计按客户端和入口名去重。同一文件的两个不同名称会保留为两项，可用 `resolved` 核实来源。索引指向的正文与快捷入口分别计算。MCP 配置存在不能证明服务在线、账号已授权或岗位实际调用过它。`runtimeVerified` 始终是 `false`。

- 范围是用户级已知入口和清单明确引用的来源。Orca 只核实名册及岗位技能文件是否存在、非空。当前不盘点各应用的自定义 Agent 定义，也不完整复现项目、插件或运行时优先级。
- 正文指纹只覆盖 `SKILL.md` 自身。附件、引用关系或同类 MCP 地址发生变化时，快照可能相同。
- 保存操作只创建新文件。快照和报告可能包含个人名称、相对路径和指纹，分享前请自行核对。默认不要提交这些文件。

更多内容见[采集范围、快照与 ESM 接口](https://github.com/wh1teAlter/agent-capability-manager/blob/main/docs/reference.md)。也可运行 `acm <命令> --help`。

## 升级和卸载

使用安装时的包管理器。升级后运行 `acm --version` 核对版本。卸载会保留自行保存的快照和报告。

| 包管理器 | 升级 | 卸载 |
|---|---|---|
| npm | `npm install -g agent-capability-manager@latest` | `npm uninstall -g agent-capability-manager` |
| pnpm | `pnpm add -g agent-capability-manager@latest` | `pnpm remove -g agent-capability-manager` |

## 离线安装

从 [GitHub Releases](https://github.com/wh1teAlter/agent-capability-manager/releases) 下载同一版本的 `.tgz` 和 `SHA256SUMS`。安装包已包含运行依赖。以下以 2.0.0 为例，在下载目录校验并安装到独立目录。

```sh
prefix="$HOME/.local/acm/2.0.0"
shasum -a 256 -c SHA256SUMS &&
  npm install --prefix "$prefix" --offline --ignore-scripts --no-audit --no-fund ./agent-capability-manager-2.0.0.tgz &&
  export PATH="$prefix/node_modules/.bin:$PATH"
acm --version
```

这里的 `PATH` 只在当前终端生效。也可直接运行 `"$prefix/node_modules/.bin/acm"`。切换到全局安装时，请移除旧的 `PATH` 设置。卸载这个离线版本可运行以下命令。

```sh
npm uninstall --prefix "$HOME/.local/acm/2.0.0" --offline --ignore-scripts --no-audit --no-fund agent-capability-manager
```

## 从源码运行

开发和 CI 使用 Node.js 24 和 pnpm 12.11.2。建议使用最新的 24.x 补丁版本。首次安装按锁文件获取开发依赖。

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm check
node dist/cli.js scan
pnpm test:pack
npm pack
```

`pnpm check` 执行类型检查、构建和合成测试。`pnpm test:pack` 在隔离目录离线验证 npm 和 pnpm 全局安装、五个命令、ESM 和 TypeScript 声明。`npm pack` 自动构建并生成安装包。第三方软件声明见 [THIRD_PARTY_NOTICES.md](https://github.com/wh1teAlter/agent-capability-manager/blob/main/THIRD_PARTY_NOTICES.md)。
