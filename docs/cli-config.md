# 接入新的 CLI：配置文件格式

面板按一份 JSON 配置调用 CLI：命令和参数怎么拼、输出怎么解析、支持哪些能力、Skill 和项目说明文件在哪。
接入一个新的 CLI 只要写一份配置，不用改代码。

- **自己用**：把配置放进数据目录的 `config/clis/`（默认 `~/.agent-panel/config/clis/`，文件名随意，以 `.json` 结尾），
  到「设置 · CLI」底部点「重新读取」。写错的地方会显示在那里。
- **内置到面板**：放在仓库的 `shared/clis/` 下，在 `shared/clis.ts` 的 `BUILTIN_SPECS` 里引入，
  界面文案的英文写进配置的 `i18n.en`（或 `shared/locales/en/`），再给 `scripts/fake-cli` 和 `server/exec/fixtures/` 补上样本和测试。

前提：CLI 要有**结构化输出**。一次性执行的 CLI 用非交互模式（任务描述从 stdin 读，跑完就退出）；有常驻双向协议的 CLI 把 `protocol` 写成 `rpc`，
按下面的 `rpc` 配置握手、开始一轮、插话和判断结束。四个内置 CLI 都是这样一份配置：
[`claude.json`](../shared/clis/claude.json)、[`codex.json`](../shared/clis/codex.json)、
[`commandcode.json`](../shared/clis/commandcode.json)、[`pi.json`](../shared/clis/pi.json)。
Claude Code、Codex 的协议差别较大，配置里写 `rpc.kind` 为 `claude` / `codex`，由内置适配器处理审批和控制消息（同样经过统一的 RPC 会话引擎）；
其余标准的 JSON-RPC 或按 `type` 区分的记录流只写配置就能接。

Claude Code 的审批和提问都靠控制消息：启动参数 `--permission-prompt-tool stdio` 让 CLI 把 `control_request(can_use_tool)` 交给面板，
转成卡片后 `AskUserQuestion` 的回答写回 `updatedInput.answers`。**跳过确认（`--dangerously-skip-permissions`）时也要带这个参数**：
不带它 Claude Code 不把 `AskUserQuestion` 放进工具列表，模型的提问只能变成纯文本，卡片弹不出来（参数见 [`shared/clis/claude.json`](../shared/clis/claude.json) 的 `args`，转换见 `server/exec/rpc/claude.ts`）。

## 接入检查清单

接新 CLI（或给已有 CLI 加一种能力）时逐项过一遍，漏掉的项以前都返工过（见 [lessons/cli.md](./lessons/cli.md)）：

1. **思考强度**：CLI 支持哪几档写进 `efforts`；强度由模型决定的写 `effortsFromModel`；会话中途不能换的写 `effortBoundSession`；
   能真正关掉思考的那一档标 `"off": true`（Pi 的 `off`、Codex 的 `none`、Claude Code 的 `off`），没有参数、要靠环境变量的写在这一档的 `env`；只是「不带思考参数」、接口照样会思考的不算，不要列；
   `tiers` 三档各配好默认的模型和强度。不要在代码里按 CLI 名字补档位。
2. **模型**：模型从哪读（`modelsFrom` 或内置列表），上下文和最大输出能不能从 CLI 拿到，拿不到的补进[模型目录](./model-catalog.md)。
3. **写回 CLI 自己的配置**（`auth.api.edits`）：CLI 靠模型条目判断能力时，配上 `modelEfforts` / `modelReasoning` / `modelLimits` / `modelInput`，
   写完用 CLI 自己的列表或界面核对能选几档。
4. **参数和协议**：`args` 覆盖 model、effort、permission、resume、fork；常驻协议的握手、插话、中断、结束判断都有。角色说明能传文件的写 `systemPromptFileFlag`（Windows 上参数里不能带换行，见 `server/exec/process.ts`）；没有系统提示词参数、只能靠插件追加的写 `systemPromptMod`（Command Code 的 `--mod`，见下面「回复语言」）。
   续接旧会话时传新的系统提示词生不生效要实测（`scripts/real-cli/system-prompt-resume.mjs` 加一项，别的要靠上游行为的事实加进 `scripts/real-cli/facts.mjs`，CI 每天用最新版核对）：有参数能打开就写进 `args`（Claude Code 的 `--system-prompt-snapshot off`），改不了的写 `systemPromptPinned`，不然改了角色旧对话还按旧的做。
5. **能力** `features`：压缩、自动压缩、分叉、插话（`steer` 或 `notes`）、「/命令」，按 CLI 实际支持的写，不支持的面板会走兜底做法。
   **钩子** `hooks`（ADR 0049）：CLI 有「模型准备结束时问一下、能让它接着做」的钩子就声明 `beforeEnd`：`via: command` 是一条命令（Claude Code 的 Stop，写 `files` / `block`），`via: extension` 写在面板每轮装进去的扩展里（Pi 的 `agent_before_settle`、Command Code mod 的 `onStop`）。工具前、工具后、压缩后写在 `events` 里（各自的 `files`、`deny`、`context` 模板），命令类钩子共用 `args`；钩子配置直接写在参数里的（Codex 的 `-c hooks.Stop=…`）写在各事件自己的 `args`，命令里用 `$AGENT_PANEL_HOOK_SCRIPT` 引用转发脚本，命令每轮不变；钩子要先信任才跑的写 `trustArgs`（Codex：面板用 `hooks/list` 问出自己那几条的键和哈希、记在面板的缓存里，每轮用 `-c hooks.state={…}` 带过去，不写 `~/.codex/config.toml`，0.178 实测）；用 shell 跑改文件命令的写进 `editCommands`（Codex 的 `apply_patch`）；工具后的执行结果和是否失败写 `toolFields.output` / `failed`（报不出失败的不写 `failed`）；读文件工具「只读一段」的参数写 `toolFields.range`（Claude Code 的 `offset` / `limit` / `pages`，Pi 的 `offset` / `limit`），读大文件守卫据此放行分段读，没写的 CLI 守卫不管它的读文件工具；实测过的最低版本写在各事件的 `minVersion`，本机更老时不装（写逐版实测出的真实下限，不写碰巧测过的那一版）；钩子写在扩展里的（Pi 的桥接扩展、Command Code 的 mod）在 `events` 里只写 `"deny": "{reason}"`、`"context": "{text}"` 表示能拒绝、能补说明，扩展按环境变量 `AGENT_PANEL_HOOK_EVENTS` 决定问哪些事件；`toolNames` 把工具名对照到 shell / edit / read（钩子配置里写 `{toolMatcher}` 的，面板按这一轮实际关心的工具类别填成 `Edit|Write|Bash` 这样的工具名，读文件、搜索没人管时不再为它们跑钩子；为空表示全部工具；同一类在某个平台上有另一个名字的都要列上，例如 Claude Code 在 Windows 上另有 `PowerShell` 工具，`shell` 写成 `["Bash", "PowerShell"]`。2026-11-05 核对过：Pi 0.73 的命令工具在各平台都叫 `bash`（Windows 上跑 Git Bash），Codex 0.166 的 Windows 版里命令工具的钩子名同样是 `Bash`（看的是二进制里的常量，没在 Windows 上实跑），不用另加），CLI 支持直接 POST 的钩子时写 `http`（`minVersion` 和替换转发脚本那一项的 `entry`，`{url}` 是面板这一轮这个事件的地址；读不到本机版本时照旧用转发脚本；不支持 HTTP 钩子的命令类钩子，本机有 curl 时面板自动把调转发脚本的 `node "{hookScript}"` / `node "$AGENT_PANEL_HOOK_SCRIPT"` 换成 curl 直接 POST 到面板，定义里不用另写一套），`toolFields` 写工具名、参数、文件路径在原生输入的哪个字段；回复文字的字段一律列进 `dropInput`；原生输入最外层带着某个值就不该管的（Codex 的 `tool_target_is_remote`，文件在别的机器上）写 `skipWhen`，面板外的自动保护据此放行。没有的 CLI 只靠一轮结束后的提醒兜底，设置页「钩子」上照实写不支持。
6. **测试**：`scripts/fake-cli` 能模拟它（含 RPC 多轮），`server/exec/fixtures/` 录一段真实输出并加解析测试。
7. **工具结果上限**（少占上下文）：CLI 有「一次命令输出、读文件、MCP 结果最多多少」的配置项就写进定义，让设置页看得到、能调。2026-11-11 核对：Claude Code 是环境变量 `BASH_MAX_OUTPUT_LENGTH`、`CLAUDE_CODE_FILE_READ_MAX_OUTPUT_TOKENS`、`MAX_MCP_OUTPUT_TOKENS`（`env`）；Codex 是 `tool_output_token_limit`（`options` 里的「工具结果上限」，默认不传）；Pi 的命令和读文件写死 2000 行 / 50 KB（`truncate.ts`），没有配置项；Command Code 没查到。
8. **文案**：界面上的名字、说明的英文写进 `i18n.en`。新加的字段登记进本文档的表格，并回头看已有的 CLI 要不要填。
9. **不往 CLI 的目录放东西**（ADR 0104）：面板的技能、说明、钩子、工具、密钥都在启动时带过去（参数、环境变量、每轮的临时目录），先找这样的入口。CLI 实在只认配置文件的，写法照旧放进定义的字段（`auth.api.edits`、`mcp.files`……），外写清单从这些字段算出来（`shared/cli/outside.ts`），设置页会列给用户；加了新的一种要在 `outsideWrites` 里登记并改 `shared/cli/outside.test.ts` 的那张表。写文件只走 `server/cli/config-write.ts`，并且要在 `outsideScope` 里。`npm run test:e2e -- 18-outside` 在假主目录里核对。

## 字段

| 字段                                         | 说明                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                                         | 唯一标识，小写字母、数字和 `-`，写进设置和 Agent 配置里，定了就别改                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `name`                                       | 界面上显示的名字                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `command`                                    | 可执行文件名（设置里可以改成完整路径）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `versionArgs`                                | 检测是否安装、显示版本用的参数，默认 `["--version"]`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `npmPackage` / `brew` / `native` / `docsUrl` | 设置里的安装、卸载、更新和文档链接；`native` 写官方原生安装方式（可执行文件位置、数据目录、安装命令、更新参数），有它时没装的 CLI 默认装原生版，识别时原生版优先（用户自己填的命令仍优先）；`native.release`（下载地址 + setup 参数）让面板自己下载原生版（进度、取消、经代理、连不上改用 npm，`server/cli/native-release.ts`），安装命令只留给用户复制                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `npmRenameFrom`                              | 改名前用过的 npm 包名：安装新包前先卸掉旧的，否则两个包提供同一个命令时 npm 会报 `EEXIST`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `color`                                      | 界面上的标识色                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `images`                                     | CLI 内置了生成图片的工具（UI 设计里用，例如 Codex）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `todos`                                      | CLI 自带的待办 / 计划模型用得上、面板也解析得出（→ `task.todos`）：Chat 模式的提示词据此才说「面板会显示你的待办」，没写的 CLI 让模型在回复里列计划。现在都不写：Claude Code 2.1.233、2.1.268 起对新模型不再给 `TodoWrite`，Codex 默认不再给 `update_plan`（要写 `tools.update_plan.enabled=true` 才有），2.1.357、0.179.0 实测；老版本、老模型发来的照样解析显示                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `modelsRead`                                 | 模型列表是运行 CLI 读出来的（例如 Codex 的 app-server）：界面上这组叫「{cli} 读取」，否则叫「{cli} 内置」                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `extraArgsKeep`                              | 设置里的「额外参数」只保留这些参数（每个带一个值，长参数也认 `--x=值`），其余丢掉；例如 Codex 的 app-server 只认 `-c`、`--enable`、`--disable`。不写时全部保留                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `models`                                     | 模型建议 `[{ "id", "label", "isDefault" }]`，用户也可以手填；上下文窗口、最大输出和思考强度按[模型目录](./model-catalog.md)识别                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `efforts`                                    | 思考强度 `[{ "id", "label", "off", "env" }]`，不支持就不写；`off: true` 标出「关掉思考」那一档，`env` 是选了这一档时加的环境变量（值是 JSON 对象时和已有的同名变量合并），见下文「关掉思考」                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `effortsFromModel`                           | 思考强度跟着模型走：模型目录/配置里这个模型支持哪些就能选哪些；为 `true` 时不用 `efforts` 过滤                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `effortBoundSession`                         | 会话不支持中途换思考强度：换了强度也开新会话，把之前的对话带过去                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `tiers`                                      | 高、中、低三档默认的 `{ "model", "effort" }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `permissions`                                | 权限选项 `[{ "id", "label", "hint", "autoAllow"?, "askWrites"?, "noAsk"? }]`，`id` 会作为 `{permission}` 填进参数；`autoAllow` 表示选了这一档时 CLI 仍然发来的确认请求由面板直接允许（跳过确认后 Claude Code 自带的安全检查仍会要确认）；`noAsk` 表示这一档能执行命令、但执行前没有确认环节（Pi 的「全部工具」），选供应商、换备用时界面上会写出来（`shared/providers/consent.ts`）；`askWrites` 表示选了这一档时命令只有认得出是只读的才自动放行，别的都弹卡（只有 Codex 的「只读」标了；不标就是「默认放行、删除推送这类才问」，见 [授权模块](./modules/grants/README.md)）                                                                                                                                                                                                                                                                              |
| `defaultPermission`                          | 默认权限，不写时用第一个                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `readOnlyPermission`                         | 只分析、不改文件时用的权限（例如优化项目说明）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `args`                                       | 参数规则，见下面                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `output`                                     | 输出解析，见下面                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `systemPromptFlag`                           | 追加系统提示词的参数（如 `--append-system-prompt`）；写 `true` 表示 CLI 的协议里就能传、不加参数（Codex 的 `developerInstructions`）；不写时角色说明拼进任务描述                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `systemPromptFileFlag`                       | 系统提示词能传文件时用的参数（值写成文件路径，例如 Pi 的 `--append-system-prompt`）：填了就把角色说明写进临时目录传路径，参数里不带换行                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `systemPromptMod`                            | 系统提示词只能靠 mod / 插件追加（Command Code 的 `--mod`）：面板生成一个只追加「回复语言」规则的 mod，参数里传路径（`{systemPromptModPath}`）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `systemPromptPinned`                         | 写 `true` 表示会话的系统提示词定死在第一轮：续接时传新的不生效，压缩后才换（Codex 的 `developerInstructions`）。面板按段记指纹，续接时把变了的段落补进这一轮的消息（`shared/prompt/system-sections.ts`、`server/exec/system-rules.ts`，ADR 0015 决策 3）。不写表示每次启动都按新传的来                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `features`                                   | 能力，见下面                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `docs`                                       | 项目里每次启动会读的说明文件（相对项目目录），第一个是还没有文件时新建的                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `docsNote`                                   | 项目设置里说明文件那一页的说明                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `globalDoc`                                  | 用户目录里的全局说明文件（所有项目都读），「挂载到 Agent」往这里写一个标记块；为空表示不支持                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `globalDocImport`                            | 全局说明文件里把另一个文件并进来的写法，`{path}` 换成路径，路径里的空格写成 `\ `（Claude Code 是 `@{path}`）。「挂载到 Agent」有它就用导入，没有就写一段话叫 Agent 去读（ADR 0108）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `globalDocOverride`                          | 有内容时顶替 `globalDoc` 的文件（Codex 的 `AGENTS.override.md`）：CLI 这时只读它，「挂载到 Agent」显示「没生效」。不写表示没有这种文件                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `mount`                                      | 「挂载到 Agent」怎么把技能和工具指到这个 CLI，见下面；不写的只在全局说明里写一段文字指路                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `builtinCaps`                                | CLI 自带的能力（Codex 的 `image` 出图）：挂载时同类的能力不默认勾                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `context`                                    | 会话栏「上下文」细分里 CLI 自己那部分的估计值：`systemPrompt`、`systemTools`（token）、`compactReserve` / `compactReservePct`（自动压缩余量）、`docsMode`（`all` / `first`）、`docsImports`（展开 `@路径`）；见 `shared/context-breakdown.ts`。CLI 自己能报细分时（Claude Code 的 `get_context_usage`）按报的来，这些估计值只在报不出来时用                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `skills`                                     | Skill 目录 `{ "user": ["~/.x/skills"], "repo": [".x/skills"] }`，每个子目录一个 `SKILL.md`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `commands`                                   | 自定义命令目录 `{ "user", "repo", "format": "md" \| "toml", "prefix" }`，输入框打「/」时列出来                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `envExample`                                 | 设置里环境变量的示例                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `env`                                        | 每次运行都加的环境变量 `{ "KEY": "VALUE" }`，设置页的「默认环境变量」会逐项列出、可以改值和恢复默认；用户在设置里写的同名变量优先（例如让无界面运行信任工作目录）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `envNotes`                                   | `env` 里每个变量在设置页「默认环境变量」显示的中文名和说明 `{ "KEY": { "label", "hint" } }`：标题只显示 `label`，变量名和 `hint` 放问号里；`env` 里的键都要有一条，文案写进 `i18n.en`（`shared/cli-spec.test.ts` 核对）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `stderrNoise`                                | stderr 里和失败无关的常驻提示行 `[{ "pattern", "why" }]`（`pattern` 按行匹配的正则）：进程中途退出时，失败原因里的「stderr 最后几行」去掉这些行，先写退出码 / 信号（Claude Code 接第三方模型时的 `[claude-code:unrecognized_model]`）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `compactThrash`                              | CLI 自动压缩「抖动」时的报错 `{ "pattern", "why" }`（`pattern` 不分大小写的正则）：认出来时面板不直接判失败，先在对话里写一行警告、在原会话里续一轮让模型分段读取，再失败才报失败（Claude Code 的 `Autocompact is thrashing`）。不写表示没有这种报错                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `mcp`                                        | 怎么把面板的工具（MCP）交给 CLI，见下面；不写时用不了 UI 设计的 AI                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `mcpProbe`                                   | 启动新会话时同时探测项目里配的远程 MCP `{ "files", "key", "waitEnv", "timeoutMs" }`：`files` 是 CLI 自己读的项目 MCP 配置（Claude Code 的 `.mcp.json`），`timeoutMs` 内没有任何 HTTP 回应的服务在对话里写一行 `mcp_slow` 警告；`waitEnv` 是 CLI 第一轮最多等 MCP 多久的环境变量，默认值写在 `env` 里（Claude Code 的 `CLAUDE_CODE_MCP_STARTUP_WAIT_MS=3000`，用 `--mcp-config` 又关了工具搜索时它默认会等满 30 秒），警告按实际值说等几秒。见 `server/exec/mcp-probe.ts`；不写不探测                                                                                                                                                                                                                                                                                                                                                                       |
| `hooks`                                      | 钩子：`args`、`files`（跟着 `args` 一起写的固定设置，和各事件的 `files` 合成一份：Claude Code 用它的 `skillOverrides` 关掉自带技能 `loop`、`workflow-authoring`、`update-config`，它们靠的定时、多 Agent 编排面板已经关掉，改的又是用户自己的 CLI 配置；只影响面板启动的 CLI）、`trust`、`beforeEnd`（`via`、`files`、`args`、`block`）、`events`（`tool.before` / `tool.after` / `context.restored` 的 `files`、`args`、`deny`、`context`）、`dropInput`、`toolNames`（配合配置里的 `{toolMatcher}`）、`editCommands`、`toolFields`（含 `output`、`failed`、`range`）、`http`（`minVersion`、`entry`）、各事件的 `minVersion`，见 `shared/hooks/index.ts`、ADR 0049；不写时只靠一轮结束后的提醒                                                                                                                                                           |
| `takeover`                                   | 能不能只挂面板的 MCP 服务（`shared/tool-gateway/takeover-spec.ts`，外部服务经面板代理时用，ADR 0085）：`mcpOnlyPanel` 能只用面板给的 MCP 服务、`mcpOnlyArgs` 是做到这一点的启动参数、`why` 依据。没实测的按不能，外部服务照旧直接挂。Claude Code 为 `true`（`--strict-mcp-config`）。以前的 `rewrite` / `serve` / `hideBuiltin` / `tools` / `denyMark` 是查找接管用的，2026-12-23 随它删了（ADR 0084 文末），写了也不认                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `options`                                    | 设置里给用户的开关 `[{ "id", "label", "desc", "hint", "default", "env", "choices" }]`（`desc` 是标题下一行的短说明，写了它 `hint` 只放问号里，变量名、参数名写在 `hint` 里不直接露出来）：打开时加上 `env`，参数规则里用条件 `opt.<id>` 判断（Pi 的「离线运行」「codemode」，Claude Code 的「不用 Claude Code 自带的记忆」）；写了 `choices: [{ "id", "label" }]` 的是下拉选项，`default` 写其中一个 id，参数里用 `{opt.<id>}` 填选中的值（Codex 的「思考摘要」）                                                                                                                                                                                                                                                                                                                                                                                          |
| `configSettings`                             | CLI 自己配置文件里的设置项 `[{ "id", "label", "hint", "file", "at", "type", "default", "min", "max", "unit", "scale", "choices" }]`：没有命令行参数的设置（Pi `settings.json` 的重试、超时、压缩），设置页直接读写，只写改过的键，选回「跟随」删掉；`at` 是点分路径，`scale` 是界面上的数乘多少写进文件（秒 → 毫秒写 1000）。见 `shared/cli/config-settings.ts`、ADR 0050                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `trust`                                      | 项目信任 `{ "markers", "upMarkers", "why" }`：CLI 只在信任过项目后才读的项目文件（`upMarkers` 还会往上找到仓库根目录）。写了它，项目设置里这个 CLI 的分页多一行「跟随 / 信任 / 不信任」（`Project.cliTrust`），参数规则里用条件 `trust=approve` / `trust=deny`（Pi 是 `--approve` / `--no-approve`）；选「跟随」而项目里有标记文件时提示它们不会加载。见 `shared/cli/trust.ts`、ADR 0050                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `packages`                                   | CLI 自己的插件（扩展包），设置里能装、删、更新，推荐的一键安装，见下面「插件」                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `runSkills`                                  | 每轮带上这一轮的技能（角色自带的、每个对话都带的、项目「能力」里打开的按项目技能，ADR 0083；其余由面板按情境推正文）：`subdir` 是技能放在 `{root}` 下哪个子目录，`args` 是加的参数，`rpc` 是走协议的 CLI 开会话前发的请求，`{root}` / `{dir}` 换成数据目录 `run-skills/<项目>/<CLI>-<这组技能的指纹>/`（`server/skills/run-skills.ts`）。Claude Code `--add-dir {root}`（读其中的 `.claude/skills`），Codex 走 app-server 的 extraRoots 请求，Pi、Command Code `--skill {dir}`。自带技能装在面板数据目录、不进 `~/.agents/skills`，所以各 CLI 只看得到这一轮带的。用户在话里点名的技能另放一个目录，参数每个目录各来一遍、数组里各占一项，在哪由这一轮的消息说明；CLI 会把收到的技能列进自己的系统提示词时写 `inSystemPrompt: true`（Pi），点名的就不交给它，只在消息里写路径，免得每点一次名系统提示词都变。不写的 CLI 改成在提示里列出这一轮带的技能路径 |
| `i18n`                                       | 界面文案的翻译 `{ "en": { "中文": "English" } }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

目录里的 `~` 是用户目录，`${ENV:-默认值}` 先取环境变量。

## 设置页里能改什么

内置和用户自己的 CLI 都在「设置 → Agent → <CLI>」里配置。定义里有一部分字段会直接生成界面，不用改 JSON：

| 设置页里的项 | 来自定义                               | 存在哪                                           |
| ------------ | -------------------------------------- | ------------------------------------------------ |
| 权限         | `permissions` / `defaultPermission`    | `CliSettings.permission`                         |
| 最大回合     | 面板统一项                             | `CliSettings.maxTurns`                           |
| 开关         | `options`（打开时注入它带的 `env`）    | `CliSettings.options`                            |
| 自动压缩     | `autoCompact` / `compact` 决定说明文字 | `CliSettings.autoCompact`、`autoCompactSet`      |
| 默认环境变量 | `env` 的每个键和默认值                 | `CliSettings.env` 里同名的键；值改回默认值时不留 |
| 额外参数     | `extraArgsKeep` 决定哪些参数保留       | `CliSettings.extraArgs`                          |
| 环境变量     | `envExample` 只作输入框示例            | `CliSettings.env` 里用户自己加的键               |
| 可执行文件   | `command`                              | `CliSettings.command`                            |

「默认环境变量」和「环境变量」共用一个保存字段：定义里已有的键只在「默认环境变量」里编辑，写进 `CliSettings.env` 的同名键覆盖定义值；点「恢复默认」删掉这条覆盖，回到定义里的值。启动 CLI 时 `cliSettings()` 按「定义 env → 开关 env → 用户 env → API 注入」合并，后面的同名键生效，所以界面显示的值就是实际传给 CLI 的值。`options` 开关带的 env 不放进自由编辑，由开关控制。

只能改 JSON 的字段：`args` / `rpcArgs` 参数模板、`features`、`output` 输出解析、`rpc` 协议、`mcp`、`packages`、`models` 建议、`efforts`、`tiers` 默认值、`stderrNoise`、`compactThrash`、`i18n` 等。用户自己的配置放在 `config/clis/`，改完到「设置 → Agent」底部点「重新读取」；内置的改完要重新构建或升级面板。

## 参数规则 `args`

按顺序检查每一条，条件都满足时加上 `args`；设置里的「额外参数」放在最后。任务描述走 stdin，不在参数里。

```json
"args": [
  { "args": ["--output-format", "stream-json"] },
  { "if": "model", "args": ["-m", "{model}"] },
  { "if": "permission=yolo", "args": ["--yolo"] },
  { "if": ["permission", "permission!=yolo"], "args": ["--approval-mode", "{permission}"] },
  { "if": "resume", "args": ["--resume", "{resume}"] },
  { "if": ["resume", "fork"], "args": ["--fork-session"] },
  { "if": "addDirs", "args": ["--include-directories", "{addDirs|,}"] },
  { "each": "addDirs", "args": ["--add-dir", "{item}"] },
  { "args": ["--max-turns", "{maxTurns:200}"] }
]
```

- 条件：`model` 有值、`!resume` 没值、`permission=yolo` 等于、`permission!=yolo` 不等于、`opt.codemode` 设置里这个开关开着（下拉选项选了任意一项都算）；写成数组时全部满足才加。下拉选项选中的值用 `{opt.<id>}` 取。
  同一个参数只认最后一次的 CLI（例如 Pi 的 `--tools`），开关要和权限组合成几条规则，并进同一个值里。
- 能用的值：`model`、`effort`、`permission`、`resume`（续接的会话 id）、`fork`（要分叉会话）、`forkBefore`（`features.fork` 为 `before` 时要丢掉的第一轮的 id）、`forkEnd`（`features.fork` 为 `end` 时截到的那条回复，Claude Code 的 `--resume-session-at`）、`systemPrompt`、`systemPromptFile`（`systemPrompt` 已经写成文件、值是路径）、`systemPromptModPath`（面板生成的语言 mod 路径）、`maxTurns`、`addDirs`（工作目录外还要读的目录，例如附件）、`noEdit`（这一轮不许改文件）、`trust`（项目设置里的信任选择：`approve` / `deny`，跟随时没值，见上面的 `trust` 字段）、`textOnly`（只要一段文字的一次性小活，例如起对话标题：能关掉全部工具、换极简系统提示的 CLI 写一条规则，Claude Code 是 `--tools "" --system-prompt …`；没写规则的照常跑）、`autoCompactTokens`（`features.autoCompact` 为 `config` 时的 token 数）、`contextWindow` / `maxOutput`（设置里手动改的上限，见 `features.limitArgs`）。
- 规则里自己写了 `{systemPrompt}` 时（例如按 `systemPromptFile` 选参数），面板不再在末尾自动补系统提示词那一条。
- 每条规则可以带一个 `why` 写为什么这样传（JSON 里没法写注释），面板不读。
- `minVersion`：本机 CLI 至少这个版本才加这条（老版本不认的参数会让 CLI 启动即报 unknown option）；读不出本机版本时照加。例：Claude Code 的 `--thinking-display` 写 `2.1.94`。
- 占位：`{model}`；`{addDirs|,}` 把数组用逗号连起来；`{maxTurns:200}` 没值时用 200；`each` 对数组每一项加一次，`{item}` 是那一项。

## 回复语言

面板设置里的界面语言决定 Agent 的回复正文和思考过程（reasoning / thinking）用哪种语言，规则在 `shared/prompt-lang.ts`，每轮执行时现算。对话页保活中的进程把系统提示词和 mod 的环境变量固定在了进程里，所以设置换了以后下一句不会再交给它：`server/exec/runner.ts` 的 `stillCurrent` 会比对语言，不一致就结束等待、按新语言重开进程。正在跑的那一轮（含等子任务期间送进去的消息）仍用开始时的语言，下一轮才换。注入方式按 CLI 的能力从强到弱：

1. 有 `systemPromptFlag` 的（Claude Code、Codex、Pi）：规则和角色说明一起进系统提示词。Codex 续接旧会话时系统提示词改不了，换了语言由面板补进这一轮的消息（`systemPromptPinned`）。
2. 有 `systemPromptMod` 的（Command Code）：面板在数据目录生成 `mods/agent-panel-prompt-lang.mjs`，用 `--mod` 加载，`appendSystemPrompt` 把规则追加到系统提示词末尾；语言由环境变量 `AGENT_PANEL_REPLY_LANG` 传，不重写文件。本机验证 Command Code 1.88 可用；更旧的版本不认识这个参数时先升级。
3. 其余 CLI（没有系统提示词参数，也没有 mod 通道）：规则写在任务描述里，并在末尾再提醒一次。

**能力边界**：

- 模型的原生 reasoning 由它自己的系统提示词和训练决定，提示词只能影响、不能强制。实测 Command Code + DeepSeek 会把任务描述里的中文规则忽略掉（思考输出英文），追加到系统提示词后才稳定；只有任务描述通道的 CLI 仍可能不遵守。
- 设置是 `auto` 时，界面语言按浏览器的 `navigator.language` 从现有语言里选一个（英文浏览器用 English，中文和其他没有的语言都用简体中文，设置里显示成「跟随浏览器 · 简体中文」）；页面加载后把识别结果回报给服务端（`Settings.browserLang`），服务端（`server/lang.ts`）按它定界面文案和**回复语言**，没有回报（旧数据、还没打开过页面）才退回 `process.env.LANG` / 系统 locale。回复语言就是识别出的中文 / 英文，发固定规则。以前「自动」发的是「用用户这条消息的语言」（`auto-zh` / `auto-en`），界面已经认出是中文，模型的思考过程仍常是英文；更早按系统 locale 写死，系统语言是 `C.UTF-8` 时中文提问收到英文回复。
- `auto` 时总结卡的类型和字段名仍按服务端解析出的界面语言列表（`shared/summary/card.ts`），回复语言和它不同时可能混写；界面两种字段名都认得。
- 不要为了让思考语言变过来去改用户的全局配置。

## 常驻 RPC `protocol` / `rpc`

一次性执行的 CLI 不写 `protocol`（默认 `stdin`）。有常驻双向协议的写 `"protocol": "rpc"`，参数用 `rpcArgs`（不带 `-p`、`--output-format` 这类一次性参数），
协议本身写在 `rpc` 里。所有 RPC 走同一个会话引擎：stdin/stdout 上的 JSON 行、请求 id 配对、超时、插话、中断和收尾都一样。

```json
"protocol": "rpc",
"rpcArgs": [{ "args": ["--mode", "rpc"] }],
"rpc": {
  "start": [
    { "record": { "type": "get_state" }, "save": "state" },
    { "record": { "type": "prompt", "message": "{input}" }, "save": "prompt" }
  ],
  "steer": { "record": { "type": "steer", "message": "{text}" } },
  "interrupt": { "record": { "type": "abort" } },
  "sessionId": "state.data.sessionId",
  "remember": [{ "when": { "type": "message_end", "message.role": "assistant" }, "as": "assistant" }],
  "done": [
    {
      "when": { "type": "agent_settled" },
      "ok": ["assistant.message.stopReason != error", "$.aborted != true"],
      "error": "assistant.message.errorMessage"
    }
  ]
}
```

| 字段                                           | 说明                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `kind`                                         | `spec`（默认，按下面的配置执行）、`codex`、`claude`。后两个用内置适配器处理审批和控制消息                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `jsonrpc`                                      | 发请求时带 `jsonrpc: "2.0"`（标准 JSON-RPC，例如 Command Code）                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `handshake`                                    | 进程起来后按顺序发的消息，例如 `initialize` 和 `initialized`                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `start` / `resume` / `fork`                    | 开始一轮；续接、分叉时换成对应的动作                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `steer` / `interrupt` / `exit`                 | 插话、中断、这一轮结束前发的消息                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `compact`                                      | 压缩上下文（`features.compact` 为 `native`）：续接会话后按顺序发，最后一个回复成功就算压缩完了，不发 `start`                                                                                                                                                                                                                                                                                                                                                                                              |
| `after`                                        | 这一轮结束、交结果之前再发的请求，例如 Pi 的 `get_session_stats` 查准确的上下文占用；一般配 `optional`、`parse`                                                                                                                                                                                                                                                                                                                                                                                           |
| `asks`                                         | CLI 发来的、要用户回答的请求（Pi 扩展的确认框、选择框），见下面「要用户回答的请求」                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `sessionId` / `turnId`                         | 从哪个 `save` 的回复的哪个字段取会话、轮次 id，例如 `init.result.session.id`；路径里的 `{路径}` 先换成存下的值，例如 Pi 的 `post.data.messages.{pre.data.messages.length}.entryId`（这一轮开始前有几条用户消息，结束后列表里那个位置就是这一轮自己的）                                                                                                                                                                                                                                                    |
| `unwrap`                                       | 事件外面包了一层时解开的路径，例如 `$.event`；Parser 自己能处理包装时不要写                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `remember`                                     | 记住某类记录，供 `done` 的条件使用                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `done`                                         | 收到什么样的记录算这一轮结束；`ok` / `error` 是条件或路径，`$.` 开头取当前记录，其余取 `remember` 的记录                                                                                                                                                                                                                                                                                                                                                                                                  |
| `closeDelayMs`                                 | 结束后等多久再关 stdin；期间有新输出会取消（Claude Code 插话后用）                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `defaultMaxTurns`                              | 没设置回合上限时传给 `{maxTurns}` 的默认值，0 表示不传                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `turnLimit`                                    | CLI 没有回合上限参数时由面板数：`{ "when": { "type": "turn_start" } }`，一次模型请求一条，超过设置里的回合上限就按 `interrupt` 停下，这一轮算失败并显示原因                                                                                                                                                                                                                                                                                                                                               |
| `deferSteer`                                   | 插话要等 CLI 的下一个模型请求才取走：消息立刻进对话，等它开始下一次请求再把输出另起一条                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `commandsQuery`                                | 从 CLI 问出「/」命令 `{ "args", "request", "list", "name", "description", "kind", "path", "kinds", "namePrefix" }`：插件注册的命令、插件包里带的模板和 Skill，面板扫目录看不到（Pi 的 `get_commands`）。`args` 是参数规则（可以用 `trust=approve`）；`kinds` 把 CLI 的种类映射成 `command` / `skill`（面板按 `path` 的文件展开）或 `native`（只有 CLI 能执行，这一轮原样只发这一句）。见 `shared/cli/commands-query.ts`、`server/cli/commands.ts`                                                         |
| `handled`                                      | 发出去的那句被 CLI 当命令自己处理掉、可能不开新一轮时怎么认 `{ "save", "at", "value", "started", "graceMs" }`：`save` 存下的回复里 `at` 等于 `value`，且 `graceMs` 内没收到 `started` 那样的记录，就当这一轮结束（Pi 插件命令回 `disposition: "handled"`）                                                                                                                                                                                                                                                |
| `redirect`                                     | 插话被正在执行的命令挡着（Pi 要等这批工具跑完才取）时怎么让它马上处理：`take` 收回排着的插话（`texts` 是回复里原文列表的路径，空的说明已被取走，不打断），`stop` 停下这一轮（期间的结束记录不算结束），`then` 把插话作为新的一句交给它（`{text}`）。面板在会写东西的命令跑了 8 秒还没完时触发；只读命令（`ls`、`rg`、`git log`）等它自己跑完，卡住了才在 40 秒时停（`server/exec/redirect.ts`）。这一轮交出过插话时，结束前也用 `take` 收一次：和结束擦肩而过、CLI 不会再处理的插话按 `then` 交给它接着做 |
| `nativeAsk`                                    | 协议自己处理提问和审批，不挂面板的 MCP 提问工具                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `limitsQuery` / `skillsQuery` / `pluginSkills` | 能主动查额度、列 Skill、Skill 里包含已装插件                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `skillsDir`                                    | 列表走协议时，从哪个目录读用户 Skill；面板自带的 Skill 不按 CLI 安装，统一放在面板数据目录的 `bundled-skills/`（ADR 0083），每轮只带角色用到的                                                                                                                                                                                                                                                                                                                                                            |
| `queryArgs`                                    | 只查额度 / Skill、不跑任务时的启动参数，例如 Codex 的 `["app-server"]`                                                                                                                                                                                                                                                                                                                                                                                                                                    |

一条消息的写法：

- JSON-RPC：`{ "method": "turn/start", "params": { "input": "{input}" } }`
- 记录流：`{ "record": { "type": "prompt", "message": "{input}" } }`
- `notify: true` 只发不等回复；`save` 把回复存起来给后面的字段和条件用；`if` 可以按 `resume`、`fork`、`model` 等条件跳过
- `optional: true` 失败了（回复报错、超时）也不影响这一轮；`parse: true` 把回复也交给输出映射（`output.events` 里按 `type`、`command` 认）
- 回复里的错误两种写法都认：JSON-RPC 的 `error.message`，记录流的 `success: false` 加一句 `error`（Pi）

占位符：`{input}`、`{text}`（插话内容）、`{model}`、`{effort}`、`{resume}`、`{maxTurns}`、`{cwd}`。整条就是占位、运行时又没有值时，这个字段不传。
命令行参数规则（`args` / `rpcArgs`）另外还能用 `{title}`：对话的标题，例如 Pi 的 `--name`，在 CLI 自己的会话列表里认得出是哪个对话。
条件里还能用 `noEdit`：这一轮不许改文件（还没开独立分支的对话；父对话不改文件只靠角色说明，不关工具），能按名字关工具的 CLI 用它把改文件的工具关掉，例如 Pi 的 `--exclude-tools edit,write`（Pi 的多个 `--exclude-tools` 只有最后一个生效，要和权限的那条合在一起写）。

### 要用户回答的请求 `asks`

带 `id` 和 `method` 的记录是 CLI 发来的请求。按 `when` 认出来的交给页面的提问卡片，用户的选择按模板回给 CLI；
没对上的请求当普通记录交给输出映射（例如 Pi 扩展的 `notify` 显示成一行提示，`setStatus` 这类不显示）。

```json
"asks": [
  {
    "when": { "type": "extension_ui_request", "method": "confirm" },
    "kind": "tool",
    "title": "$.title",
    "detail": "$.message",
    "allow": { "type": "extension_ui_response", "id": "{id}", "confirmed": true },
    "deny": { "type": "extension_ui_response", "id": "{id}", "confirmed": false }
  },
  {
    "when": { "type": "extension_ui_request", "method": "select" },
    "title": "$.title",
    "options": "$.options",
    "allow": { "type": "extension_ui_response", "id": "{id}", "value": "{answer}" },
    "deny": { "type": "extension_ui_response", "id": "{id}", "cancelled": true }
  }
]
```

`kind` 是卡片的样子（`command`、`file`、`tool` 是允许 / 拒绝，`question` 是选项或填写，默认 `question`）；
`title`、`detail`、`options` 写 `$.路径` 取请求里的字段；模板里 `{id}` 是请求的 id，`{answer}` 是用户选的或填的内容。
对话的「提问」开关关着时，问题类的请求直接按 `deny` 回，让 CLI 自己决定。

## 输出解析 `output`

内置解析器写名字（`"commandcode"`）；其他的写事件映射：按顺序找第一条 `when` 全部相等的规则，按 `emit` 产生面板的事件。

```json
"output": {
  "format": "ndjson",
  "events": [
    { "when": { "type": "init" }, "emit": [{ "type": "session", "id": "$.session_id" }, { "type": "usage", "model": "$.model" }] },
    { "when": { "type": "message", "role": "user" }, "emit": [] },
    { "when": { "type": "message", "delta": true }, "emit": [{ "type": "text_delta", "text": "$.content" }] },
    { "when": { "type": "tool_use" }, "emit": [{ "type": "tool", "name": "$.tool_name", "id": "$.tool_id", "input": "$.parameters" }] },
    { "when": { "type": "tool_result" }, "emit": [{ "type": "tool_result", "id": "$.tool_id", "output": "$.output", "failed": "$.status != success" }] },
    { "when": { "type": "result" }, "emit": [{ "type": "result", "ok": "$.status == success", "error": "$.error.message" }] }
  ]
}
```

`when` 的键也可以是 `a.b` 这样的路径（例如 Pi 的 `"assistantMessageEvent.type": "text_delta"`）。
`emit` 里的值：`$.a.b` 取事件里的字段（数组用 `-1` 取最后一项，如 `$.messages.-1.stopReason`），`$.a == x`、`$.a != x` 比较，其余是字面值。
同一轮里出现多个 `result` 时以最后一个为准。常驻 RPC 的结束条件写在 `rpc.done`，不靠 `result`：例如 Pi 以 `agent_settled` 结束，
`agent_end` 只是一个底层 agent 跑完了（后面可能还有自动重试、压缩、插话），配置里不映射它。面板认识的事件：

| 事件                  | 字段                                                                                                                                                                                                                                                                                                             |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `session`             | `id`：会话 id，继续对话时作为 `{resume}`                                                                                                                                                                                                                                                                         |
| `text_delta` / `text` | `text`：回复的一段（流式）/ 一整段                                                                                                                                                                                                                                                                               |
| `gen`                 | `text`：模型在生成、但不显示的输出（流式的工具参数），只算进实时速度                                                                                                                                                                                                                                             |
| `thinking`            | `text`、`delta`；`final: true` 表示这段思考结束时的整段：推过增量就不再发，没推过（有的 Responses 中转只在结束时给）才用它                                                                                                                                                                                       |
| `tool`                | `name`、`id`、`input`：按工具名认出读文件、改文件、跑命令、搜索、网页等，`input` 里的 `command`、`file_path`、`content`、`old_string`/`new_string` 会显示出来                                                                                                                                                    |
| `tool_result`         | `id`、`output`、`error`、`failed`、`exitCode`：命令的退出码（CLI 报得出时给，例如 Pi 的 `$.result.structuredContent.exit_code`），排查失败时要看它，不要凭空补 0                                                                                                                                                 |
| `usage`               | `context`、`window`、`model`、`addInput`、`addOutput`、`addCacheRead`、`addCacheWrite`、`addCost`；报了 `addCacheRead` / `addCacheWrite` 就必须写明 `inputExcludesCache`（`true`：`addInput` 只算未命中的，面板加上缓存再记；`false`：已含缓存），不写时面板只能按大小猜（`shared/cli-spec.test.ts` 拦内置定义） |
| `error`               | `message`：只记下来，这一轮失败时一起显示                                                                                                                                                                                                                                                                        |
| `notice`              | 不影响结果、但用户应该看到的情况，显示成回复里的一行：`text`、`failed`；或者给 `kind` 由面板按界面语言拼文字：`retry`（`attempt`、`maxAttempts`、`delayMs`、`error`）、`retry_failed`（`attempt`、`error`）、`compact_failed`（`error`，为空时不显示）、`tools_failed`（`error`，面板工具没接上）                |
| `retry_ok`            | 自动重试成功（`attempt`）：只用来把前面那张「正在重试」收成「已恢复」，不额外占一行提示                                                                                                                                                                                                                          |
| `compacted`           | 压缩了上下文：`before`、`context` 是压缩前后的 token 数，两个都没有时不算压缩过（例如压缩失败）                                                                                                                                                                                                                  |
| `request_start`       | 开始一次模型请求：CLI 没有插话协议时，登记给 `read_user_notes` 的补充在它真正被读到时把输出另起一条（Command Code 用 `model_request_start`，Pi 用 `turn_start`）                                                                                                                                                 |
| `files_changed`       | 改了文件，面板去 git 里重新读改动                                                                                                                                                                                                                                                                                |
| `result`              | `ok`、`error`：这一轮结束                                                                                                                                                                                                                                                                                        |

## 面板的工具 `mcp`

UI 设计的 AI 通过面板提供的工具（MCP，Streamable HTTP）改设计，没有提问通道的 CLI 也通过它向用户提问（`ask_user`）、
取用户在执行中补充的要求（`read_user_notes`，见 `features.notes`）。
对话的保活由面板自己做，不靠模型调用工具：一轮回复结束、对话页还开着时面板先不关进程，用户再发消息时
在同一个进程里开下一轮（Claude Code 再写一条不带 `priority` 的 user 消息，Codex 在同一个 thread 再发 `turn/start`，
面板不用结束再 `--resume`）。能不能保活只看 `features.keepAlive`
和是不是对话（压缩、审查这类操作除外）；`rpc.nativeAsk` 只决定提问、审批走 CLI 自己的协议还是面板的 MCP 工具，不影响保活。
切走对话页后有宽限（设置里的「离开对话后保留多久」，默认 60 分钟；环境变量 `AGENT_PANEL_PRESENCE_GRACE_MS` 优先，测试用），
过了宽限进程正常退出。没看过的回复也共用这一段宽限（2026-11-02 去掉了单独的「未读回复保留」`unreadGraceMinutes`）：
橙点只有用户点开才会消，不收的话进程永远挂着。
**这段宽限只管「回复完停在等下一句」的空闲会话**：这一轮还在跑的对话（CLI 正在回话、在等它派出的子任务、在等后台命令结果、名下还有活着的子对话）不按时间回收，不管页面开着还是已经切到后台。判定在 `shared/task.ts` 的 `keepAliveBusy`（纯函数），配 `server/tasks/keepalive.ts` 的 `keepAliveBusy(id)` 补上后台命令数、名下子对话数。`server/presence.ts` 到了宽限先问这一句：还在跑就只记一个待回收标记（不重排定时器：宽限期可以设成 0，会自旋），等这一轮结束由 `resetIdleCountdown` 从那一刻算满一整段。
保活会话没有全局数量上限（2026-11-02 取消了「同时保活的会话上限」`keepAliveLimit`）：空闲进程只按上面的宽限回收，量大时进程会更多，内存紧张时改「离开后保留」即可。
已知限制（都不影响主行为，改这块时留意）：

- 待回收标记只在「这一轮结束」（`onKeepAlive`）时补排。若父对话是因为名下有子对话在跑被叫停、而子对话结束时没有东西唤醒它（父计划里没等这一步），这个空闲会话的宽限会失效，要等用户再点开才收。兜底可在子对话 live 记录消失时给父对话补一次 `rescheduleIfUnwatched`。
- 「名下有子对话」按 `live` 里所有子对话算，不区分子对话本身就是停在等下一句的空闲（保护来自 `stopTask → closeChildren`，否则会连带停掉子对话）。
  设置里的「自动回收闲置 Agent」（`reclaimIdleCli`）关掉后不再按上面的宽限计时回收，空闲进程会一直留着。
  回收后用户再打开会冷启动一次，会话靠 `--resume` 续接，代价是几秒钟。
  面板被强杀（`taskkill /F`、崩溃）时来不及停的 CLI 记在数据目录的 `run/cli-pids/<面板 pid>.json`（每个面板实例一份，退出时只删自己那份），下次启动只清理命令行里认得出是面板起的
  （面板自己的 `cache/cli-run/` 临时目录、MCP 桥接参数），用户自己跑的 `pi`、`codex` 命令行没有这些痕迹，不会被碰。
  任务已经收口（完成 / 已停下）却还留着的 CLI 由启动后的兜底回收清掉（`server/exec/orphans.ts` 的 `reapSettledTaskClis`，之后每小时一次）。
  `wait_user_message` 工具仍然提供，模型主动调用时这一轮不结束、等用户下一句；
  但正常轮次不需要它，模型没调用也能保活。`tools/list` 里多了这个工具，不算插话协议。
  打开一个已有会话的对话页不会启动 CLI：只有真正发消息时才按当前选择启动这一轮。
  代价是第一条消息要等 CLI 启动和会话加载，换来的是「只是看一眼」不会在后台起一堆进程。
  `args` 是加在命令行上的参数，`files` 是写进这一轮工作目录的配置文件（路径 → JSON 内容，用完还原）；内容是字符串时原样写成文本文件。
  里面的 `{name}` 换成工具名（如 `design`），`{url}` 换成工具地址，`{dir}` 换成面板这一轮自己的临时目录（数据目录的 `cache/cli-run/` 下，绝对路径，用完删掉）。
  路径以 `{dir}/` 开头的文件写进这个临时目录，不进用户的项目。文件写不成时（目录只读、被占用）参数也不加，这一轮没有面板的工具，
  对话里会显示一行提示，但照常执行。
  `vars` 是模板里可以填的变量（数值或字符串，例如 Pi 桥接的 `stepTimeout` / `attempts`）：生产值写在定义里，
  脚本不自己写死；测试调 `mcpConfig` 时传覆盖值换成小值，不用真等到生产的秒数。`{name}` / `{url}` / `{dir}` 先填，不会被 `vars` 覆盖。

`extras` 是按设置开关注入的额外扩展：每一项写 `option`（设置里那个开关的 id，条件是 `opt.<id>`）、`args` 和 `files`，
只有开关打开时才写文件、加参数；关着时文件根本不写，CLI 里也就不会注册这些工具。
不传 `options` 的调用（例如 UI 设计那一轮）按关着处理。内置 CLI 现在没有用到它（Pi 以前的面板自建联网搜索是这样接的，已经删掉）。

提问要一直等到用户回答，可能很久（用户不在电脑前）。这条请求面板用 SSE 流式响应，等待期间定期发心跳，
HTTP 客户端不会因为长时间没有数据而断开；CLI 自己的 MCP 请求超时还要在配置里放宽，否则等不到用户回答。
下面以用户自己加的一个文件型 CLI 为例（路径和超时键的写法按那个 CLI 自己的配置格式给）：

```json
"env": { "MCP_TOOL_TIMEOUT": "86400000" },
"mcp": {
  "files": {
    ".custom/settings.json": { "mcpServers": { "{name}": { "url": "{url}", "timeout": 86400000 } } }
  }
}
```

Command Code 读环境变量 `MCP_TOOL_TIMEOUT`（毫秒），配置文件里的写法按 CLI 自己的格式给（上例是 `mcpServers.<名字>.timeout`）；
Pi 的桥接脚本用 Node 自己的 http 客户端，没有这一步。

也可以写一个扩展做桥接：`shared/clis/pi.json` 把面板的工具交给 Pi 用的是一个扩展脚本 `{dir}/agent-panel-{name}.ts`，
启动时从 `{url}` 读工具列表，注册成 Pi 自己的工具（直接声明给模型），调用时转发过去，用 `-e` 按绝对路径加载。
扩展加载有一份总预算 `LOAD_BUDGET_MS = 10000`，握手 `initialize` 和列工具 `tools/list` 共用它：每一步单次最多
`STEP_TIMEOUT_MS = 4000`、最多试 `STEP_ATTEMPTS = 2` 次（超时再试一次），但两步加起来不超这份预算
（这三个值在 `shared/clis/pi.json` 的 `mcp.vars` 里：`loadBudget` / `stepTimeout` / `attempts`，模板里是
`{loadBudget}` / `{stepTimeout}` / `{attempts}` 占位符，测试注入小值）。整体不能调大：
Pi 启动时会等扩展加载完才读 stdin，拖长会让面板那边看到「`get_state` 没有响应」。面板忙时（压缩上下文、写大对话）
`tools/list` 会晚几秒才回，一次没等到就整轮丢掉全部面板工具，模型报 `Tool set_plan not found`，只能退化成用普通命令跑验证。
最坏 10 秒，要留在 `get_state` 的默认超时（`server/exec/rpc/session.ts` 的 `REQUEST_TIMEOUT_MS = 15000`）之内，
并留 5 秒给 Pi 冷启动、读 stdin 和回包；两边顶到同一条线上，「工具没挂上」就变成「`get_state` 没有响应」，一样用不了面板工具。
高负载时这 15 秒仍会被挤爆（进程还活着、`stderr` 空）：这种环境性超时由 runner 自动重试一次，
重试轮的请求超时放宽成 `REQUEST_TIMEOUT_MS + mcp.vars.loadBudget`（现为 25 秒），仍然失败才报错（见 `modules/server-exec/bugs/pi-rpc-env-stall-retry.md`）。
这层关系由 `server/exec/pi-rpc.test.ts` 里按定义算最坏加载时长的那条用例守着（断言 `mcp.vars.loadBudget` 和 `mcp.vars.stepTimeout × mcp.vars.attempts <= mcp.vars.loadBudget`）。
任一处失败时这一轮没有面板工具、照常执行：界面一行 `tools_failed` 提示 + 日志一条 warn（任务、步骤、CLI）。
列到了但清单是空的（一个工具都没有）也算失败，走同一条提示，不静默注册 0 个工具——工具全丢时不能只让模型自己写一句「工具不可见」，用户从界面上要看得到原因。
注册前还核对身份无关的 `get_status`、`send_message`、`read_messages`（主对话、子对话、子任务、工作流节点都有），
缺任何一个都上报「面板的工具清单不完整，缺 …」；这项核对只对服务名是 `panel` 或以 `agent-panel` 开头的扩展做，
UI 设计的服务名是 `design`，它的工具本来就不含这三个。

Pi 1.3 自己也支持 MCP（`~/.pi/agent/mcp.json`，项目里的 `.pi/mcp.json` 要先信任项目），用户在那里配的 MCP 服务器通过 `mcpStore`
列在「MCP 工具」页，只读；在面板里装的不写进它，每轮用扩展带过去（见下面的 `mcpStore.inject`）。面板的工具也走扩展：Pi 的 MCP 工具默认是 `codemode` 暴露（不直接声明给模型），
而项目里的配置受「项目信任」管控，print / json / rpc 模式不会弹信任提示；`-e` 显式加载的扩展不受这两点影响。

### 手动安装命令 `mcpStore.manual`、类型字段 `mcpStore.typeKey`

设置 →「MCP」插件页的「手动安装」（ADR 0098）按 `mcpStore.manual` 拼一行安装命令：`stdio` 是模板，`{bin}` 换成 CLI 命令、`{name}` 条目名、`{cmd}` 启动命令和参数、`{env}` 每个环境变量按 `env` 模板（`{kv}` = `键=值`）拼好的一串；参数带空格时只用双引号包（cmd、PowerShell、bash 都认）。没有加 MCP 命令的 CLI（Pi）不写，只给配置片段。`typeKey` 是 `stdioType` / `remoteType` 写进条目的字段名，默认 `type`，Command Code 是 `transport`。

### 面板里装的 MCP 工具怎么交给 CLI `mcpStore.inject`

在「MCP 工具」页装的条目都存在面板自己的库里（数据目录 `config/mcp-library.json`），启动 CLI 时带过去，不写进 CLI 自己的配置（ADR 0104 三期）。
条目可以选「全局」或「按项目生效」（设计稿 Agent侧栏与项目管理重设计 6.2）：全局的每轮都带，没有项目的 Chat 也带；
按项目的只在项目「能力」里打开了它（`project.capabilities.mcp`）的项目里带。
怎么带写在 `mcpStore.inject`，条目的字段名、`type` 和 CLI 自己配置里的一样（`shared/mcp-library/inject.ts` 的 `mcpServerObject`）：

- `format: "json"`：所有条目合成一段 `{ [key]: { 名字: 条目 } }` 填进 `args` 的 `{json}`，只加一次。Claude Code 用 `--mcp-config {json}`（可以给多次，和面板自己的那份并存）。
- `format: "toml"`：每个条目的每个字段一组 `args`，`{key}` 是 `key.名字.字段`，`{value}` 是 TOML 写法的值。Codex 用 `-c {key}={value}`。
- `format: "file"`：CLI 只能从文件读时，把 `content` 写成这一轮临时目录里的 `file`（`{servers}` 换成 `{ 名字: 条目 }` 的 JSON），`args` 的 `{file}` 是它的路径，跑完删。Pi 用它放一个调 `pi.registerMcpServer()` 的扩展，`-e {file}` 带上（ADR 0104 四期）。

插件「安装到 Agent」给面板外写进 CLI 配置的条目（环境变量里带 `AGENT_PANEL_PLUGIN_ENTRY`），面板启动时用不上：这一轮的插件工具面板已经挂了。
Claude Code 会把环境变量传给 MCP 服务，入口看到 `AGENT_PANEL_RUN` 自己不给工具；Codex 会清掉，所以写了 `mcpStore.offArgs`，启动时逐条关掉（`server/mcp-library/plugin-entries.ts`）。
`{name}` 是条目名。只用在它自己配置里确实有的条目上：Codex 对不存在的条目只写 `enabled=false` 会报配置错误起不来，连 `command` 一起给又会弄坏远程地址的条目。
面板库里有、这一轮没带的同名条目也这样关掉（不然在面板里关掉开关等于没关）；用户自己另配的不动。

没写 `inject` 的 CLI（现在只有 Command Code）没有启动时带的办法，全局的、按项目的条目都退回写进它自己的配置（`mcpStore.file`），
所以按项目的对它也是所有项目都加载，「MCP 工具」页在条目下注明。
CLI 自己配置里已有的条目（用户用 `claude mcp add` 之类加的）只读，点「收进面板」复制一份进库，它自己配置里那份原样留着，面板外照常用（ADR 0113）；
在面板里改、删库里的条目也不动那一份，页面上标出来是一样（`alsoIn`）还是不一样（`ownIn`）。
和面板、插件这一轮的服务同名的条目不带；Codex 自己配置里同名、但一个是本地进程一个是远程地址的也不带（`injectable`：它把两份的字段合在一起，报错起不来）。

环境变量、请求头、启动参数和地址里的令牌只给页面末四位（`Bearer ••••1234`，`server/secrets/mcp.ts`），库里、各 CLI 自己配置里、项目里识别到的（含那条的原文）都一样。
哪些算令牌按名字和内容认，和设置里 CLI 的环境变量同一套（`server/secrets/fields.ts`），多认 `Authorization`、`*_AUTH`、`*_PAT`、`*_PWD`、复数和带编号的；`*_PATH`、`*_FILE` 说的是放在哪，不算。
启动参数和地址只遮写着令牌的那一段（`server/secrets/spots.ts`：`--api-key xxx`、`--header "Authorization: …"`、`-e NAME=xxx`、JSON、连接串、`?api_key=xxx`、`//账号:密码@`，没有名字的只认长得像随机串的）；
`${VAR}` 是引用，照原样显示，带默认值的（`${VAR:-…}`）按密钥算。保存、测试连接时没动过的由服务端换回存着的原文，对不上或改残了的报错，不存也不拿去连；
启动 CLI、自动导入、数据导出直接读文件里的原文，不经过这一层。别处会显示这些文字的也要遮：连不上的原因（`hideMcpSecrets`）、进程面板和日志里的命令行（`maskCommandLine`）。

### 项目自带的 MCP 自动导入 `mcpStore.projectTable`

项目目录里自带的 MCP 配置（`.mcp.json`、`.cursor/mcp.json` 等，见 `server/projects/mcp.ts` 的 `SOURCES`）读到就自动导入成按项目的条目，
并在这个项目里打开（`server/projects/mcp-auto.ts`，用户 2026-11-17 定）。每个项目每个名字只自动处理一次，记在数据目录
`config/project-mcp-auto.json`，用户之后关掉的不会再被打开；全局已有同名的不动，面板库里同名但配置不同的留给用户手动导入。

CLI 在自己的全局配置里按项目目录另存的 MCP 写在 `mcpStore.projectTable`（只支持 json，`root[projectTable][项目目录][key]`），
例如 Claude Code 的 local scope 是 `~/.claude.json` 的 `projects`。这些只识别出来、在项目 MCP 页列为可导入，不自动导入。

### 挂载到 Agent `mount`

面板外直接打开这个 CLI 时，也能用面板的约定、技能和工具（ADR 0113，模块说明 [modules/mounts](modules/mounts/README.md)）。格式在 `shared/mounts/pointer-schema.ts`：

- `pointers`：一种写法一项，至少一项。
  - `plugin-market`（Claude Code）：在 `settings` 指的 JSON 里登记一个本地插件市场（`marketsKey`）和一个插件（`pluginsKey`），每个 MCP 服务在 `allowPath` 的列表里加一条 `allowRule`。`known` 列出 CLI 读到登记后自己记下的文件和键，卸下时一起清。`hooks` 是自动保护的面板事件对应哪几个原生事件，写进插件自己的 `hooks/hooks.json`。
  - `skills-link`（Codex）：在技能目录 `dir` 里放一个叫 `agent-panel` 的链接，指到面板生成的那份。
  - `mcp-entries`（Codex）：每个 MCP 服务往 `mcpStore.file` 写一条；`fields` 是每条都加的字段，`stdioFields` 只给本地进程加（Codex 的远程条目带 `env_vars` 会起不来）。
  - `hook-tables`（Codex）：自动保护的钩子，每个事件往 `file` 末尾追加一段数组表 `[[<table>.<原生事件名>]]`，`events` 是面板事件对应的原生事件和写不写 matcher；钩子要用户信任才跑的写 `trust`（信任以后 CLI 自己记在哪张表、键怎么拼），卸下时一起删。
- `skillIndex`：这个 CLI 的技能清单只给模型看名字时写 `true`，在写进全局说明的那一段里附一份短索引。`skillCall` 是点名一个技能的写法（`/{name}`、`${name}`）。
- 面板自己启动它时要能关掉挂载的那份，不然每样东西出现两次。`offSkills` 逐个关技能（`args` 里的 `{items}` 是每个技能按 `item` 拼好的一串）；`offSettings` 用一份启动设置整个关掉（`content` 是内容，`args` 里的 `{file}` 是文件；这一轮的钩子已经用同一个参数传了 `with` 那个文件时并进去，同一个参数给两遍只认后一个）。MCP 条目用 `mcpStore.offArgs` 关。
- `outside`：在面板外调面板的工具时，会话号和项目目录从哪取（ADR 0114）。`sessionEnv` 是放会话号的环境变量，`sessionMeta` 是每次调用的 `_meta` 里的键路径（几个会话共用一个 MCP 进程的只能用它），`cwdEnv` 是放项目目录的环境变量，不写就用进程的当前目录。

加之前先用真 CLI 试过：只写配置够不够、改了内容要不要重新安装、卸下后它自己记了什么、启动参数关不关得掉。试出来的写进 `scripts/real-cli/mount-facts.mjs`；工具在外面怎么列、怎么问用户、等多久写进 `outside-facts.mjs`。

### 联网搜索

面板不自己做联网搜索，各 CLI 用自己的：Claude Code 的 `WebSearch` / `WebFetch`、Codex 的 `web_search`、Command Code 的 Web 工具都照常开着
（Claude Code 的 `--disallowedTools` 里不能出现这两个）。Pi 本身没有联网搜索，靠插件：设置里 Pi 的「插件管理」默认列出
`npm:pi-web-access`（`web_search` / `fetch_content`，不填密钥也能搜），用户点一下就装，见下面「插件」。
输出解析按工具名认出搜索和打开网页（`server/exec/parsers.ts` 的 `genericTool`），插件一次搜几个词、开几个网址（`queries` / `urls`）时都写进标签。

## 能力 `features`

| 字段 | 说明 |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `compact` | 压缩上下文：`native` 走协议（常驻 RPC 的 `rpc.compact`，Pi 的 `compact` 命令，原地压缩、会话不变）；`slash` 发 `/compact`；`summary`（默认）让它写摘要，下一轮开新会话带上。这一轮没有接着旧会话时（撤回后不知道该截在哪、换过 CLI、会话找不到了），前两种也改成写摘要：之前的对话是按文字带进来的，压一个空会话会把它丢掉 |
| `modelSwitch` | 会话中途能不能换模型。`true` 随便换（Pi 自己转换历史）；`sameApi` 只在同一个接口里换时续接原来的会话，之前的命令、输出、读过的文件都在（Claude Code、Codex，`scripts/real-cli/facts.mjs` 每天核对；每条回复的 `run.api` 记着走的哪个接口，账号登录是空串），跨了接口或旧记录没记接口就开新会话带上对话文字，并在对话里写一行；默认 `false`，换模型就开新会话带文字。续接后接口说请求无效（不认会话里别的模型留下的思考签名、工具记录）时，面板丢掉会话、带文字重来一次，原始报错写进对话（`retry-policy.ts` 的 `historyRejected`）；新模型已经接着这份历史想过、调过工具的，说明接口认，再报请求无效就照实显示失败、会话留着（`session-pick.ts` 的 `mixed`）。Codex 在 gpt-5.5 和 gpt-5.6 以后的模型之间换时，会自己先用旧模型压缩一次再接着做 |
| `resumeAnyDir` | 会话能在别的目录里续接：中途开了独立分支（`begin_edit`）、换了工作目录仍然续接原来的会话，之前读过的代码和调研都留在会话里、前缀缓存也大多命中；默认按「会话按目录存」处理，换了目录就开新会话带上对话记录。Claude Code 开（2.1.316 实测按会话 id 全局找）；Codex 开（0.177 实测 `thread/resume` 带新 `cwd` 照样接上）；Pi 换了目录会停下来问要不要分叉，不能开 |
| `fork` | 分叉、撤回对话：`before` 能从任意一轮分叉（每轮记下自己的 id，见 `rpc.turnId`；续接原会话后按 `rpc.fork` 里带 `if: forkBefore` 的动作分叉到那一轮之前，Pi 是 `fork` 命令的 `entryId`）；`turn` 能截到某一轮（Codex，内置适配器用轮次 id）；`end` 能截到某条回复（Claude Code，参数里用 `{forkEnd}`）；`latest` 只能从最后分叉（配合 `fork` 条件的参数）；`none`（默认）带上对话记录开新会话 |
| `autoCompact` | 自动压缩：`config` 把 token 数写进参数（规则里用 `{autoCompactTokens}`，Codex）；`env` 用环境变量 `autoCompactEnv` 告诉 CLI 百分比；`panel`（默认）面板在一轮结束后压缩 |
| `autoCompactOwn` | 这个 CLI 自家模型的名字（正则，API 里配了映射时按映射到的模型匹配）。设置里没亲手选过百分比时，自家的模型不传百分比、由 CLI 自己决定，其他模型按默认的 70%。只有 Claude Code 写：它对自家 1M 模型约 37 万就压，传 70% 反而推迟到约 69 万；不认识的模型要到约 97 万才压（2.1.357 实测，`scripts/real-cli/facts.mjs` 每天核对）。Codex 没写（自家模型照旧按 70% 换算），Pi、Command Code 由面板压缩、用不上 |
| `review` | 审查改动（只用在直接用 CLI 的对话；有角色的对话派一次「评审」，见 `shared/review/ask.ts`）：`native` 走 CLI 自己的审查模式（Codex，内置适配器）；`prompt`（默认）按审查要求跑一轮 |
| `limits` | 账号额度：`query` 能经 RPC 主动查（配合 `rpc.limitsQuery`，Codex）；`control` 能经 stream-json 控制协议的 `get_usage` 主动查、执行中也推送（Claude Code，`server/cli/claude-usage.ts`）；`push` 执行时 CLI 才报告；`none`（默认）没有。账号登录时显示在对话 Token 用量卡片底部 |
| `cost` | CLI 自己报每轮费用（Claude Code、Pi 为 `true`）。`false`（默认，Codex、Command Code）。按哪份单价算只有一条规则（`shared/spend/price.ts`，ADR 0117）：用户在模型目录里填的最先；再是 CLI 报的，只信 Anthropic 自家模型和「账号登录、目录里又没有」的模型；再是面板带的官方价。都没有就算不了费用（`priceSource` 返回空）：设费用上限的地方和对话里都写明费用上限不生效 |
| `limitArgs` | 设置里手动改的上限哪几项写成了参数（`context`、`maxOutput`，规则里用 `{contextWindow}`、`{maxOutput}`），例如 Codex 的 `model_context_window` |
| `slash` | 会话里认识「/命令」「/Skill」，原样发过去；默认面板把命令文件、Skill 展开成普通要求 |
| `nativeCommands` | 会话里自己就有的内置命令（例如 `init`）：面板的同名内置命令原样发过去，不再展开；其他内置命令和「所有 Agent」的命令都由面板展开 |
| `steer` | 执行中能插话。常驻 RPC 在 `rpc.steer` 里写要发的消息；一次性输出的 CLI 用不了，改用下面的 `notes` |
| `notes` | 没有插话协议，但能用面板的 MCP 工具 `read_user_notes` 取执行中的补充（需要 `mcp`）：用户在它执行中发的要求直接记进对话、登记给它，模型取走时交给它；这一轮结束还没取走的，面板立刻开新一轮接着处理；对话页开着时还会挂 `wait_user_message`，回复完停在同一个进程里等下一句 |
| `limitEnv` | 设置里三档模型手动改的上下文窗口、最大输出用哪个环境变量传给 CLI，如 `{"context": "X_MAX_CONTEXT", "maxOutput": "X_MAX_OUTPUT"}`；不写表示 CLI 不接受，界面上会说明 |
| `longContext` | 长上下文要靠模型名后缀开（只在 API 方式下）：这一轮的上下文窗口（手动设的或按映射 / 模型目录自动算的）不小于 `min` 时，交给 CLI 的模型名加上 `suffix`，CLI 报回来的模型名去掉后缀再用。`models` 是 CLI 认得出的自家模型名（正则），只给它们加后缀。Claude Code 写 `{"suffix": "[1m]", "min": 1000000, "models": "claude                                                                     | …"}`：它认得出的自家模型只按模型名定窗口，不看 `CLAUDE_CODE_MAX_CONTEXT_TOKENS`（2.1.317 实测）；网关里别家的模型按这个环境变量走，加了后缀反而每次报 `unrecognized_model`（2.1.318 实测） |
| `parallelTools` | 一条回复里能不能发几个工具调用（`yes` / `no` / `unknown`，默认 `unknown`）：不是 `no` 时共用身份提示里加一句「互不依赖的调用放在同一条回复里一起发」，设置「Agent 工具 → 工具路由」照实显示（ADR 0083）。Claude Code、Codex `yes`（Codex 0.177 按模型的 `supports_parallel_tool_calls` 在请求里带 `parallel_tool_calls`）；Command Code、Pi 还没实测，写 `unknown` |
| `finalAfterTools` | 模型把给用户的最终答复放在这一轮所有工具调用之后（默认 `false`）。开了的话 `end_turn` 之后那段文字照常显示，不当「收尾那句」藏起来（`shared/end-turn.ts` 的 `visibleMessages`）。Codex `true`（GPT 模型过程中说的是 commentary，最终答复在最后、`end_turn` 也在它前面，不开的话整段答复被藏掉，对话看着像说到一半就停了） |
| `limitFile` | 或者写进 CLI 的配置文件（账号方式下用；API 方式由 `auth.api.modelLimits` 写），只在这一轮里加上、结束后还原：`file`、`at`（`{provider}`、`{model}` 是模型 ID「provider/model」的两段，Pi 是 `providers.{provider}.modelOverrides.{model}`）、`context`、`maxOutput` 是键名 |

设置里「自动压缩」没亲手选过时是「自动」：定义写了 `autoCompactOwn` 的，自家模型由 CLI 自己决定，其余按 70%（`AUTO_COMPACT_DEFAULT`）；0 表示按 CLI 自己的规则。
选过没有记在 `CliSettings.autoCompactSet`（旧设置里没有这一项：不是 70 的就是选过的），算法只有 `shared/models/auto-compact.ts` 一处，执行、会话栏、设置页都用它。
在「环境变量」里自己写了 `autoCompactEnv` 那个变量、又没在下拉里选过的，按写的值。
老设置里存着的 0 在读取时迁成 70（按 `Settings.defaultsVersion` 只做一次，见 `server/settings.ts`）。

审批：非交互模式下 CLI 不能请用户确认，用权限选项控制它能做什么（例如用 `--approval-mode` 这类启动参数）。
Pi 本身没有审批，权限用 `--tools +grep,+find,+ls`（在默认工具上补搜索）加 `--exclude-tools` 去掉命令或写文件的工具；
不用 `--tools` 白名单，白名单会把面板桥接的工具（提问、编排）一起挡掉。用户装了带确认框的 Pi 扩展（例如 permission-gate）时，
确认框通过 `rpc.asks` 交给页面。

## 插件 `packages`

CLI 有自己的包管理（例如 `pi install`）时，设置的 CLI 页会多一组「插件管理」（Pi 叫扩展包）：

| 字段                   | 说明                                                                                                                                                                                                                                                                                                                   |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `file` / `key`         | 已装的包记在哪个 JSON 配置文件的哪个数组里，每项是来源字符串，或带 `source` 字段的对象；直接读，不跑命令                                                                                                                                                                                                               |
| `install` / `remove`   | 装、删的参数，`{source}` 是包的来源                                                                                                                                                                                                                                                                                    |
| `update` / `updateAll` | 更新一个、全部更新的参数，不写就不显示按钮                                                                                                                                                                                                                                                                             |
| `placeholder`          | 来源输入框的示例                                                                                                                                                                                                                                                                                                       |
| `env`                  | 装、删、更新时额外的环境变量，排在最后盖过设置开关带的（Pi 写 `PI_OFFLINE: ""`，见下）                                                                                                                                                                                                                                 |
| `recommended`          | 推荐的包，列在最前面一键安装：`source`、`name`、`desc`，可选 `note`（装完还要做什么）、`url`（介绍页）                                                                                                                                                                                                                 |
| `gallery`              | 插件市场 `{ "npmKeyword", "sourcePrefix", "pageUrl", "types" }`：从 npm 按关键词浏览（`server/cli/gallery.ts`），不写就没有「浏览插件市场」；`types` 是 npm 关键词 → 类型标签                                                                                                                                          |
| `overlaps`             | 和面板功能重复的包 `[{ "match", "note" }]`：市场卡片上写一句 `note`，不隐藏                                                                                                                                                                                                                                            |
| `npmRoot`              | npm 来源的包装在哪个 `node_modules`：已装列表读版本、和 npm 上的最新版比                                                                                                                                                                                                                                               |
| `gitRoot`              | git 来源的包装在哪（下面按 `主机/路径` 分目录）：和 `npmRoot` 一起用来读已装的版本和更新说明（`server/package/dirs.ts`）                                                                                                                                                                                               |
| `changelog`            | 包里的更新说明 `{ "manifestKey", "field", "fallback" }`：读包 `package.json` 里 `manifestKey.field` 指的文件（写成空串是不提供），没写读 `fallback`（`CHANGELOG.md`）；版本标题认 `## [1.2.0]` 和 `## 1.2.0 - 日期`。已装列表每行多一个「更新说明」，更新后版本变了自动展开新增的条目（`shared/package-changelog.ts`） |
| `resources`            | 一个包里按类型开关资源 `{ "manifestKey", "types" }`：`types` 是类型 → 文案；包的 manifest 里写了非空列表或有同名目录才列。关掉写成对象写法里的空数组（`{ "source", "skills": [] }`），打开删掉（`shared/package-config.ts`、`server/package/config.ts`）                                                               |
| `builtins`             | CLI 自带扩展的开关 `{ "key", "off", "items" }`：关掉时在 `key` 数组里写 `off`（Pi：`extensions` 里的 `-builtin:{id}`），打开删掉；`items` 是 `[{ "id", "label", "hint" }]`                                                                                                                                             |
| `local`                | 装到项目里 `{ "file", "install", "remove" }`：项目设置里这个 CLI 的分页多一组「这个项目的插件」，读项目里的 `file`，装删在项目目录里跑（Pi：`install -l --approve {source}`）；接口带 `?projectId=`                                                                                                                    |
| `oneOff`               | 只在这一次运行加载一个包、不写进配置的参数（Pi：`["-e", "{source}"]`）：写了它，角色编辑页「运行」里多一项「额外加载的插件」（`Agent.plugins`），这个角色执行时按它加参数（`shared/role-plugins.ts`）                                                                                                                  |

配置里相对路径的来源是相对配置文件写的，面板交给命令前换成绝对路径（Pi 从别的目录跑 `pi remove ../x` 会找不到）。命令的输出原样显示，失败时用户能看到原因。

Pi 的「离线运行」开关默认开着、带 `PI_OFFLINE=1`：Pi 在离线模式下 `pi update` 直接跳过、照样退出码 0，用户看到「成功」其实没更新。
所以 `packages.env` 把它清成空串（Pi 只认 `1` / `true` / `yes` 是离线），执行对话时照旧离线（`server/cli/packages.ts` 的 `packageCommandEnv`）。

推荐的包装没装按来源去掉版本号比（`shared/cli-spec.ts` 的 `packageIdentity`，和 Pi 自己认包的方式一致：`npm:<包名>`、`git:<主机>/<路径>`），
装的是 `npm:x@1.2.0` 也算装了推荐里的 `npm:x`。推荐的 `name` / `desc` / `note` 是界面文案，英文写进同一个定义的 `i18n.en`（`shared/cli-spec.test.ts` 会查）。
挑推荐的标准：在面板的 RPC 模式下能用（不靠终端界面）、和面板自己的机制不重复（子 Agent、提问、计划、MCP 都由面板管，不推荐这类插件）、装完不用改配置就能用或在 `note` 里写清楚要做什么。
Pi 现在推荐四个：`pi-web-access`（联网搜索，第一个）、`pi-web-search`（用模型服务商自带的搜索，和前者二选一）、`cc-safety-net`（拦截危险命令和读机密文件）、`@narumitw/pi-lsp`（语言服务器诊断）。

插件市场（ADR 0050）不全量翻 npm：没有搜索词时取 npm 默认排序（按热度）的前 1000 个（4 次请求），缓存一小时（数据目录 `cache/cli-gallery/`），在本地按月下载 / 周下载 / 最近发布 / 被依赖数 / 名称排；
有搜索词时直接问 npm（`keywords:<关键词> <搜索词>`），再按「每个词都出现在名称、描述、关键词或作者里」过滤一遍，缓存 10 分钟。联网失败用旧数据并照实写出原因，没有旧数据就报错。
装之前确认一次（插件在 CLI 进程里运行），npm 标了不安全、没有源码仓库链接的卡片标出来。

## 账号登录 `auth`

面板跑 `auth.login` 打开浏览器登录，成功后把 `auth.home` 下的 `auth.files`、`auth.fields` 和 `auth.keychain` 存成一个账号。
判断登录成功默认看**凭据有没有变**（登录前后各读一次，变了就算成功；登录后不自己退出的 CLI 也能判对），
进程结束时再比一次，没变就报「没有完成登录」；标了 `loginAlreadyLoggedIn` 的 CLI 已登录时不改凭据文件，另按下面那行判。
面板写 CLI 自己的配置文件（账号字段、API 注入、模型表、全局 MCP 工具）一律走 `server/cli/config-write.ts`，新建和覆盖都收到 `600`（里面常有 API key；Windows 跳过）。

| 字段                   | 说明                                                                                                                                                                                                                                                                         |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `login`                | 登录的命令行参数（会打开浏览器）；不写表示这个 CLI 不能在面板里登录                                                                                                                                                                                                          |
| `loginAlreadyLoggedIn` | 已经登录着时再跑登录命令会直接说「已登录」、以退出码 0 退出、**不改凭据文件**的 CLI（Command Code 的 `cmdc login` 输出 `Already logged in`）写 `true`：这时退出码 0 且读得到凭据就算成功，不看凭据变没变                                                                     |
| `loginStdin`           | 登录时从 stdin 写进去的内容（要确认的 `y` 之类）                                                                                                                                                                                                                             |
| `loginTty`             | 登录命令要终端才能跑（用 Ink 这类终端界面库写的）：面板用 `NODE_OPTIONS` 的 `--import` 让它以为 stdin 是终端、输出宽 1000 列（`server/exec/process.ts` 的 `withFakeTty`），不然一启动就报 raw mode 不支持、浏览器也不打开；只对 Node 写的 CLI 有用（Command Code 写 `true`） |
| `loginEdits`           | 登录前先改的配置（例如先选登录方式），登录完不还原                                                                                                                                                                                                                           |
| `home` / `files`       | 凭据目录（`~` 是用户目录，`${ENV:-默认值}` 先取环境变量）和里面的凭据文件                                                                                                                                                                                                    |
| `fields`               | 其他 JSON 文件里属于账号的键（例如 Claude Code 在 `.claude.json` 里记着账号）                                                                                                                                                                                                |
| `keychain`             | macOS 钥匙串里的条目名                                                                                                                                                                                                                                                       |
| `identity`             | 从凭据里认出是哪个账号（邮箱）的方式；`none` 表示认不出，用保存时起的名字                                                                                                                                                                                                    |
| `accountNote`          | 账号区顶部的提醒（例如这个 CLI 对账号类型的限制），界面文案的英文写 `i18n.en`                                                                                                                                                                                                |

CLI 的输出在存进 `job.output` 之前会清掉 ANSI 转义（`shared/ansi.ts` 的 `stripAnsi`）：CLI 发现标准输出接的是终端就上色，
网页里 ESC 被吞掉会只剩 `[32m` 这种残码，而同一份文本还要进报错文案、交给「AI 处理」排查。

## 凭据检查 `auth.check`

`{ "args": ["auth", "check", "--json", "--provider", "{provider}"] }`：设置的账号区按三档模型和默认模型里用到的提供方（模型 ID「provider/model」的前一段）
各跑一次，读输出 JSON 里的 `status`（等于 `ready` 的值算可以用）、`reason`、`authType`，字段名可以用同名的键改。

## 把 API 交给 CLI `auth.api`

设置里给 CLI 选了一个 API 后，密钥在每次启动 CLI 时用环境变量带过去（`env`），配置文件里不留密钥；CLI 只认配置文件的部分（Pi 的 models.json、Command Code 的 providers.json 里的地址和模型）按 `edits` 写，密钥写成 `$AGENT_PANEL_API_KEY` 这样的引用。保存设置时和执行前都会按 `auth.api` 的规则写一次（保证配置没被别的工具改掉）。
模型下拉只列这个 API 里配的模型，并按当前协议过滤后缀：`-anthropic`、`-responses`、`-chat`/`-completions` 只显示对应协议的，不带后缀的通用模型所有协议都显示；换协议时同一个模型会自动换到对应后缀。

| 字段                       | 说明                                                                                                                                                                                                                                                                                                                                                                                                                             |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `protocols`                | 能接受哪些协议的 API                                                                                                                                                                                                                                                                                                                                                                                                             |
| `autoFor`                  | 哪几种协议的供应商自动交给这个 CLI 跑（协议名的数组，默认空）。用户只选了「谁家的哪个模型」、没点名用哪个 CLI 时，按 Anthropic → Responses → Chat 的顺序找第一个登记了的（`shared/providers/route.ts` 的 `autoCli`，ADR 0116）：现在 `anthropic` 是 Claude Code、`openai-responses` 是 Codex、`openai-chat` 是 Pi。一种协议只登记给一个 CLI，登记了两个时内置里排前面的算；Command Code 三种都能跑但没登记，要在供应商卡片上点名 |
| `defaultProvider`          | API 没有指定 provider 时，写进 CLI 配置的 provider 名，默认 `agentpanel`                                                                                                                                                                                                                                                                                                                                                         |
| `modelSource`              | `api`（默认）用全局 API 的模型；`cli` 也从 CLI 读取这些模型的上下文和强度，但列表仍只保留 API 里配的模型                                                                                                                                                                                                                                                                                                                         |
| `modelPrefix`              | 模型 ID 的 provider 前缀模板，例如 `{provider}/`；写进 provider 配置时会把重复的前缀去掉，执行旧的无前缀模型 ID 时会补上                                                                                                                                                                                                                                                                                                         |
| `env` / `args`             | 每次启动 CLI 时加的环境变量和参数。**密钥只走 `env`**（`{apiKey}`）：不写进配置文件，也不放进参数（参数会出现在进程列表里）；地址、provider 这类不算密钥的能用参数给就用参数（Codex 的 `-c model_providers.…`，值用 `{x\|json}` 转成 TOML 字符串）。`{panelKeyEnv}` 是面板放密钥的变量名 `AGENT_PANEL_API_KEY`                                                                                                                   |
| `edits`                    | 切到 API 时改的配置文件，保存设置时写；`format` 可以是 `json`（默认）、`toml`、`env`；`merge: true` 时对象递归合并，保留已有配置                                                                                                                                                                                                                                                                                                 |
| `files`                    | 和 `edits` 一起放进面板目录的文本文件（路径以 `{panelDir}` 开头 → 内容，都填模板）。`edits` 的路径以 `{panelDir}` 开头时写在面板数据目录的 `cli-config/` 下，不算外写；Pi 的模型表和登记它的扩展都放这里，`args` 里用 `-e` 带上                                                                                                                                                                                                  |
| `legacy`                   | 旧版本把提供方写在 CLI 自己配置里的，升级后清一次：`file` 的 `at` 表里 `apiKey` 字段是面板密钥变量引用的条目删掉，`effortFile` 的 `effortAt` 表里这些提供方的键跟着删                                                                                                                                                                                                                                                            |
| `configCleanup`            | 执行前清掉的配置（密钥不写进配置文件，ADR 0104）：面板以前直接写进去的地址和密钥                                                                                                                                                                                                                                                                                                                                                 |
| `accountEdits`             | 切回账号时还原的配置文件                                                                                                                                                                                                                                                                                                                                                                                                         |
| `wire`                     | 协议在 CLI 配置里的写法，用 `{wire}` 引用                                                                                                                                                                                                                                                                                                                                                                                        |
| `baseUrl`                  | 协议 → 这个 CLI 要的接口地址写法，`{root}` 是去掉末尾 `/v1`、`/v1beta` 的地址：Anthropic SDK 自己拼 `/v1/messages`（Claude Code、Pi 写 `{root}`）；没写的协议原样用                                                                                                                                                                                                                                                              |
| `thinkArgs`                | API 方式下这一轮带了思考强度（不是 `off: true` 那一档）时加的参数；Codex 对第三方接口的模型默认不要思考摘要，靠 `model_reasoning_summary=auto` 打开（0.167 起旧的 `model_supports_reasoning_summaries` 不认了，每轮报 `session-flags ... is ignored`）                                                                                                                                                                           |
| `dropEnv`                  | 这一轮换到别家供应商时还要清空的环境变量（用户写在 CLI 环境变量或系统环境里的；`env` 里那几个本来就会换掉，不用列）：可能带着原来那家的凭据，或者会让 CLI 不理接口地址。Claude Code 是 `ANTHROPIC_CUSTOM_HEADERS` 和 Bedrock / Vertex / Foundry 三个开关。CLI 自己就绑着这一家时不清                                                                                                                                             |
| `noImages`                 | API 方式下 CLI 不把内置生图工具交给模型时设为 `true`（Codex 0.167 用假接口抓过：API Key、第三方接口都不带 `image_gen`，只有 ChatGPT 账号登录才有）；面板生图前直接报原因，不白跑一轮                                                                                                                                                                                                                                             |
| `pruneProviders`           | API 方式下清掉同一地址和密钥的旧 provider，只留正在用的；不同接口的 provider 不动，不写不处理                                                                                                                                                                                                                                                                                                                                    |
| `requireBaseUrl`           | 配置文件里每个 provider 都必须带接口地址时（Pi 的 `models.json`）设为 `true`：地址为空（用户没填、厂家也没有默认地址）时不写 `edits`，并把面板之前写进去的 provider 清掉，免得 Pi 继续用旧地址                                                                                                                                                                                                                                   |
| `dropEmptyBaseUrl`         | 写配置前删掉值为空的 `baseUrl` 键（provider 层和 `models` 条目层）：Pi 的 `models.json` 只在 `baseUrl` 出现时要求至少 1 个字符，一条空地址就让整份文件失效；只删空键，provider、models 和用户配置都保留                                                                                                                                                                                                                          |
| `pruneModels`              | API 方式下 provider 的 models 只保留 API 里配的模型，旧模型删掉；不写不处理                                                                                                                                                                                                                                                                                                                                                      |
| `modelEfforts`             | CLI 只认模型条目自己声明的强度时（Command Code 的 `reasoningEfforts`），按模型目录写回这个键；目录里没有的模型不动                                                                                                                                                                                                                                                                                                               |
| `modelReasoning`           | CLI 只认模型条目自己声明的「能不能调思考强度」时（Pi 的 `reasoning` 是布尔），目录里有强度的模型写 `true`，下拉才不止一档                                                                                                                                                                                                                                                                                                        |
| `modelReasoning.levelsKey` | 每档强度的取值表写进哪个键（Pi 的 `thinkingLevelMap`）：CLI 的每一档（关闭除外）模型支持写同名值、不支持写 `null`；Pi 不写这张表时不认 xhigh / max                                                                                                                                                                                                                                                                               |
| `modelReasoning.known`     | 模型目录里没有的模型再查 CLI 自带的模型数据（`pi-ai`：Pi 依赖的 pi-ai 的 `dist/providers/data/*.json`），按模型名取 `reasoning` 和取值表；不写时目录外的模型不动，Pi 当成不能思考，Responses / Anthropic 协议下就不请求思考                                                                                                                                                                                                      |
| `modelLimits`              | CLI 只认模型条目自己声明的上下文窗口时，按模型目录写回这个键；`maxOutputKey` 是最大输出写进哪个键，不写表示不接受                                                                                                                                                                                                                                                                                                                |
| `modelInput`               | CLI 靠模型条目自己声明的「能接收哪些输入」决定要不要把图片发给模型时（Pi 的 `input`），按模型目录的 `images` 写回这个键；`withImage` / `withoutImage` 是支持和不支持图片时写的值，目录里没登记 `images` 的模型不动                                                                                                                                                                                                               |

已经能写配置文件的 CLI（Codex、Command Code、Pi、Claude Code）把 API 地址和密钥都写进各自的配置，执行时的 `env` / `args` 只留模型、思考强度和沙箱等运行参数。

一个 API 可以同时支持几种协议（`ApiConfig.endpoints`：协议 → 这种协议的接口地址，密钥共用；为空的老配置只有 `protocol` / `baseUrl` 那一种）。
CLI 选 API 时再选协议（`CliSettings.apiProtocol`），`shared/accounts.ts` 的 `cliApi` 按 `auth.api.protocols` 取两边都支持的那种、换成那种协议的地址，
`cliSettings` 返回的 `api` 已经是换好的，模板里的 `{protocol}` / `{wire}` / `{baseUrl}` 都按它填。没选过协议时先用 API 的主协议，再取第一种两边都支持的。
改了 API 不会自动写进 CLI 的配置文件：设置 →「模型」里供应商卡片的「一键更新」写进所有在用它的 CLI，CLI 页的「更新」只写这一个（`server/accounts.ts` 的 `applyCliApi`，页面上的选择和已保存的对不上时拒绝）。
`{provider}` 来自 API 的 `provider`：识别到的 API 用 CLI 配置里的键（例如 `providers.tokenapi` 的 `tokenapi`），新建的从 API 名称生成。
`{models}` / `{modelList}` 写进 provider 配置时会去掉模型 ID 上已有的 `{provider}/`，避免变成 `tokenapi/tokenapi/...`。

## 识别 CLI 自己配的 API `auth.apiSources`

设置 →「模型」加供应商时（「从本机识别到 N 个」）和各个 CLI 页会读各个 CLI 自己的环境变量和配置文件，把里面配好的接口地址、密钥和模型列出来，用户确认后存进全局的 API 列表，
别的 CLI 也能选用。读哪里写在 `auth.apiSources` 里，每一项是一个来源：

| 字段                   | 说明                                                                                          |
| ---------------------- | --------------------------------------------------------------------------------------------- |
| `file`                 | 配置文件；不写表示看环境变量（系统的加上设置里这个 CLI 的）                                   |
| `format`               | `json`（默认）、`toml` 或 `env`（`.env` 文件）                                                |
| `at` / `each`          | 配置所在的键（`a.b`）；`each` 为 `true` 时下面每个子键各是一个 API（例如 `providers.<名字>`） |
| `protocol` / `wire`    | 默认的协议，和「协议写法 → 协议」的对照；不写 `wire` 时用 `auth.api.wire` 反查                |
| `wireKey`              | 协议写法的键                                                                                  |
| `baseUrl`              | 接口地址的键，都没值时用 `defaultBaseUrl`                                                     |
| `apiKey` / `bearerKey` | 密钥的键；`bearerKey` 的用 `Authorization: Bearer` 发                                         |
| `keyEnv`               | 值是环境变量名的键（例如 Codex 的 `env_key`）                                                 |
| `models` / `name`      | 模型（字符串、数组、`[{ "id" }]` 或以模型名为键的对象都认）和名字的键                         |

键都按顺序取第一个有值的；值写成 `$NAME`、`${NAME}`，或正好是一个设置了的环境变量名时取那个环境变量。面板自己写进去的 `agentpanel` 不算。

## 关掉思考

强度下拉里的「关」只给能真正让接口不思考的 CLI，定义里标 `"off": true`：

- **Codex**：`none`，传 `-c model_reasoning_effort="none"`，turn/start 也带 `effort: "none"`。0.166 用 `codex exec` 用本机假接口抓过，发给 Responses 接口的是 `reasoning: {"effort": "none", ...}`；
  这一档不加 `thinkArgs`（不打开思考摘要）。
- **Pi**：`off`，传 `--thinking off`。
- **Claude Code**：`off`，没有命令行参数，这一档不传 `--effort`，靠 `env`：`MAX_THINKING_TOKENS=0`（不带思考、也不加 clear_thinking 的上下文编辑）
  加 `CLAUDE_CODE_EXTRA_BODY={"thinking":{"type":"disabled"}}`（2.1.316 把这个变量的 JSON 展开在请求体最后，盖过它自己算的 `thinking`）。
  只设 `MAX_THINKING_TOKENS=0` 不够：请求里不带 `thinking` 字段，有的网关不带时默认会思考。用本机假接口抓过请求体，确认带的是 `thinking: {"type": "disabled"}`。
  用户自己在环境变量里写了 `CLAUDE_CODE_EXTRA_BODY` 时合并进去，不覆盖。

模型目录只记思考的各档、不记「关」：目录认识的模型只要能思考（`efforts` 不空），CLI 有 `off` 档时就补上这一档（`catalogEfforts`，`shared/clis.ts`），
否则选了「关」执行前会被换成最近的思考档。CLI 自己报了模型能选哪几档时（Codex 账号方式的 `supportedReasoningEfforts`）按 CLI 报的来。
