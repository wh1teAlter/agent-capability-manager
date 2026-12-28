# Agent Capability Manager

ACM 是一个只读的本地命令行工具。它能回答三个常见问题。

- 我在 Magpie 里添加的技能，哪些客户端能读到？
- 同名技能是否指向不同版本？哪些链接和入口已经失效？
- 调整配置后，Claude Code、Codex 或 Antigravity 各自发生了什么变化？

ACM 读取本机文件，检查 Skill、MCP 声明和 Orca 的 Bot 与岗位技能入口。它可以独立使用，电脑上只装一个客户端也能运行。扫描期间不会调用模型、启动 MCP、执行技能、修改客户端或上传数据。

## 快速开始

需要 Node.js 22 或更新版本。优先从 [GitHub Releases](https://github.com/wh1teAlter/agent-capability-manager/releases) 选择对应版本的 tgz 和 `SHA256SUMS`。如果还没有发布附件，使用下方的源码方式。安装包已包含运行依赖，支持离线安装。

在下载目录运行以下命令。示例使用独立的安装目录，无需管理员权限。

```sh
prefix="$HOME/.local/acm/1.1.0"
shasum -a 256 -c SHA256SUMS &&
  npm install --prefix "$prefix" --offline --ignore-scripts --no-audit --no-fund ./agent-capability-manager-1.1.0.tgz &&
  export PATH="$prefix/node_modules/.bin:$PATH"
acm --version
acm scan
acm doctor
```

`PATH` 只在当前终端生效。也可直接运行 `"$prefix/node_modules/.bin/acm"`。`doctor` 有诊断时返回 1，请阅读具体条目。

## 跟踪一次能力变化

在自己的私有工作目录里保存一份快照，再用日常管理工具调整一项技能。示例使用还不存在的文件名。

```sh
acm scan --save before.json
```

完成调整后，检查 Claude Code 收到了什么，再核对 Magpie 的登记。

```sh
acm diff before.json --client claude
acm diff before.json --client magpie
acm list --client claude --kind skill
acm doctor --client claude
acm report -o inventory.html
```

一项分发可能同时包含库登记、路由正文和快捷入口。`--client claude` 只比较归属 Claude 的条目、来源和诊断。Magpie 的登记仍归 `magpie`。如需比较两次历史记录，运行 `acm diff before.json after.json --client codex --json`。

## 五个命令

| 命令 | 用法 |
|---|---|
| `acm scan` | 看汇总。用 `--save file` 保存 JSON 快照 |
| `acm list` | 查入口、路径和指纹。支持 `--client`、`--kind`、`--via`、`--state`、`--name`、`--bot` |
| `acm diff before.json [after.json]` | 对比两份快照。省略第二份时与当前目录扫描比较。可按 `--client` 筛选 |
| `acm doctor` | 诊断断链、缺失、重复、内容冲突和读取失败，给出检查建议 |
| `acm report` | 生成离线 HTML。用 `-o file` 新建文件，也可输出文本或 JSON |

- `--client` 支持 `claude`、`codex`、`antigravity`、`magpie` 和 `orca`。`--no-orca` 跳过本机 Bot 名册。
- `--home dir` 把扫描限定在指定家目录。`list`、`doctor`、`report` 支持 `--snapshot file` 只读旧快照，不能与 `--home` 同用。
- `--json` 用于自动化。退出码 0 表示成功，1 表示有变化或诊断，2 表示用法、输入输出或采集失败，3 表示部分来源失败。筛选只缩小差异范围，采集失败仍优先报告。

## 怎样理解结果

**登记、配置和可以读取是三种证据。** 可读技能统计按客户端和名称去重。索引指向的正文与快捷入口分别计算。MCP 配置存在不能证明服务在线、账号已授权或岗位实际调用过它。`runtimeVerified` 始终是 `false`。

- 范围是用户级已知入口和清单明确引用的来源。Orca 只核实名册及岗位技能文件是否存在、非空。当前不盘点各应用的自定义 Agent 定义，也不完整复现项目、插件或运行时优先级。
- 正文指纹只覆盖 `SKILL.md` 自身。附件、引用关系或同类 MCP 地址发生变化时，快照可能相同。
- 保存操作只创建新文件。快照和报告可能包含个人名称、相对路径和指纹，分享前请自行核对。默认不要提交这些文件。

更多内容见[采集范围、快照与 ESM 接口](docs/reference.md)。也可运行 `acm <命令> --help`。

## 升级和卸载

把新版装进新的版本目录，运行 `--version` 和 `scan` 后再切换 PATH。需要回退时重新使用旧目录。只在专用前缀卸载对应版本，保留自行保存的快照和报告。

```sh
npm uninstall --prefix "$HOME/.local/acm/1.1.0" --offline --ignore-scripts --no-audit --no-fund agent-capability-manager
```

## 从源码运行

开发建议使用 Node.js 24 和 pnpm 12.11.2。首次安装按锁文件获取开发依赖。

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm check
node dist/cli.js scan
pnpm test:pack
npm pack --ignore-scripts
```

`pnpm check` 执行类型检查、构建和合成测试。`pnpm test:pack` 在空目录离线安装，核对五个命令、ESM 和 TypeScript 声明。仓库公开，分发采用 GitHub Release，`private: true` 用于防止误发 npm。第三方软件声明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
