# 自动保护、一起用的工具、项目指路

挂载页除了约定、技能和工具以外的三样东西，加上给外面用的编译工具。为什么这么定见 [ADR 0115](../../adr/0115-outside-guards.md)；怎么写进配置、怎么撤见 [README](./README.md)。

## 自动保护

| 条目           | 做什么                                                         | 面板没开时                         | 判断在哪                                                            |
| -------------- | -------------------------------------------------------------- | ---------------------------------- | ------------------------------------------------------------------- |
| `hook:p4-open` | 改 P4 里的文件前签出，新建的登记添加，删除、改名写完补登记     | 只读文件自己 `p4 edit`，别的只提醒 | `server/hooks/p4-open.ts`；没开时 `server/external/hook/offline.ts` |
| `hook:verify`  | 结束前对改过的文件跑项目的检查工具，它改的文件有报错推回去一次 | 不做                               | `server/tool-gateway/verify/`                                       |
| `hook:lessons` | 要改的文件以前踩过坑时带上那几条教训（只提醒，不拦）           | 不做                               | `server/hooks/knowledge-push.ts`                                    |

叫什么、默认勾不勾只在 `shared/mounts/guards.ts`。三个都默认勾上。

### 走一遍

1. 勾了任意一个，`pointers/` 往配置里写齐三个钩子：Claude Code 在挂载插件的 `hooks/hooks.json`（`dir/guard-hooks.ts`），Codex 在 `config.toml` 末尾追加三段（`pointers/hook-tables.ts`）。勾了哪几个写在 `mount/keys/<cli>.json` 的 `guards` 里，改勾选只动这个文件。
2. CLI 起 `node <数据目录>/mount/hook.mjs --agent <cli> --event <事件>`（源码 `server/external/hook/main.ts`，出包时打成单文件嵌进 `server.mjs`，开发时现打，见 `source.ts`）。环境里有 `AGENT_PANEL_RUN` 就退出：面板自己起的 CLI 有自己的钩子。
3. 面板开着：交给 `/api/external/hook`（`server/external/hook/index.ts`）。按会话开的目录认项目，把路径换成绝对的，几个保护同时问，合成一个回答。在几个项目的上级目录里开的，按要改的文件认，后面的命令跟着上一次认出的项目。都认不出就不管。
4. 面板没开：只有 `tool.before` 会做事，见上表。面板开着但没按时回的不算没开，直接放行。

### 改这里时注意

- **一律放行是底线**：`main.ts` 里任何异常都退出 0、什么都不打印；`index.ts` 每个保护单独限时、单独接错误。新加一个保护也要这样。
- 限时在 `shared/external/hook.ts` 一处定，一层套一层，改一个就把几个一起看。签出整个 30 秒，其中一条 p4 最多 12 秒：不先到点就说不出「P4 连不上」，也不会熔断，每改一次都白等满。
- `main.ts` 只引纯函数：引到 zod 或词典，每改一次文件都要多花几百毫秒。命令里 `cd` 到哪，两边都用 `server/hooks/shell-dirs.ts`，它也只能引纯函数。
- 命令是模型随手写的，可能很长（整份文件、base64）：认文件名的正则必须是线性的，不然整个面板跟着卡住。`shell-write-targets.test.ts` 里有一条拿大输入量时间。
- 日志里不写输入原文：命令里可能带着密码、令牌。
- 起 p4 要能真的杀掉：它不理会结束信号时用 SIGKILL，再不行也按时放行。
- 路径的起点（会话的当前目录）和项目的边界（项目根）是两样东西，外面常在子目录里开。
- 会话状态放 `taskMap`，和这个会话的其他东西一起过期；`Stop` 之后整份丢掉重建，只留两样：没来得及说的话（下一次带上）、检查里已经说过的（不再说第二遍）。
- 一条消息里同时改几个文件时，几个钩子是同时来问的：取会话状态和记会话状态之间不能等别的。
- Codex 的信任按钩子的内容和它在这个事件里排第几个算（`shared/clis/codex.json` 的 `trust`）。改 `guard-hooks.ts` 里的命令、超时、`matcher`，所有用户都要重新点一次信任，别随手改。
- 清理脚本（`server/mounts/unmount-cli.ts`）自己会撤这三段和信任记录，改了 `edit/toml-items.ts` 跑 `npm run gen:unmount`。

### 签出管到哪

- 改文件的工具点名的；命令里写着的表格、资源文件；`sed -i`、`Set-Content` 这类就地改的，`cp`、`mv` 盖掉的已有文件（一条命令超过 50 个只提醒）。被复制的那一头不签。
- Agent 自己写了 `p4 edit` 的那个文件不抢着签：它可能指定了 changelist，先签进 default 就挪不过去了。只看它落后没有。
- 没开面板时只拦改文件的工具；命令一律放行，签不出只补一句：命令里可能正写着 `p4 login`。

### 结束前的检查什么时候拦

有它还不知道的事才拦，一批只拦一次。它改的文件有报错每批都算；查整个项目的工具会把别人的报错一起报出来，不在它改过的文件里的另外列，写清「是你的改动引起的才去改」；这些和检查工具自己跑不起来、超时，在一个会话里各说一次，说过的不再为它拦。

### 出了问题看哪里

- 钩子没动静：Codex 先看挂载页有没有「还没信任」；再看 `<数据目录>/mount/hook.log`，钩子程序自己没做成时记在这里（时间、哪个 Agent、哪个事件、原因），正常时什么都不写。
- 面板那边放行的（超时、出错）在面板日志的 `external` 一类，写着是哪个保护。

## 编译项目 `project_build`

`server/external/sources/build.ts`，组 `tool:panel.build`，只在外面列出。跑「项目设置 → 测试步骤」里的编译步骤，写了 `files` 就按适用范围挑。和 `request_build` 共用 `server/tasks/merge/queue-build.ts`，按编译目录排一个队；结果的写法也是同一份。等得久了由对外入口回编号，取消那个编号就停掉编译（还在排队的直接不编）。会话在同一个仓库的另一个 worktree 里时不编，告诉它命令自己跑。

## 一起用的工具

UEToVS、EmmyLua、Epic 的 Unreal MCP 这类自己带 MCP 服务的程序。插件的 `companions`（插件接口 25，类型在 `shared/mounts/companions.ts`）说有哪些、装没装、要写的那一条；面板（`server/mounts/companions.ts`）查各 Agent 接没接、替用户写。

- **不进挂载账本**，卸下挂载不跟着删；没挂载也能接。
- 写和撤走 `server/mcp-library/exact-entry.ts`：和 `entry` 一字不差的才认是它；多了几项（用户给它的工具设过放行）撤之前先问；同名但不是它的，是用户自己配的，不动。
- 插件只拿得到条目的命令、参数和地址：环境变量、请求头里可能有密钥，不给。
- 显示在这个插件最靠前的那个分类末尾；插件一个分类都没有的，放最后一个分类。
- 工具卸掉以后插件仍要给 `entry`，不然留在配置里的那一条在页面上撤不掉。

## 项目指路

项目「能力」页的一块，点了才往项目的 `AGENTS.md` 里写一小段：这个项目里什么事用什么工具。写法在 `shared/mounts/guide-block.ts`，读写在 `server/mounts/project-guide.ts`，项目里有什么由 `guide-facts.ts` 看（`.uproject`、`.lua`、归不归 P4）。

- 只看项目自己的文件，不看这台电脑装了什么、面板里怎么设的：同一份代码在谁的电脑上算出来都一样。
- **没有账本**，要还原的都从文件本身认：这一段后面有换行说明原文有结尾换行；整个文件只有这一段加一个换行，说明是面板新建的，撤的时候连文件一起删。
- 标记 `agent-panel:tools:start / end` 少了一头或多出一份就不动，请用户手动删；文件里有没解决的合并冲突也不写。
- P4 里的先签出，写了没能登记的在页面上说一声。
- 改了内容，以前写过的项目会显示「和现在的不一样」，要用户点「换成现在的」。措辞别随手改。

## 已知限制

- Codex 没点信任时钩子一个都不跑，它自己不报错，只有挂载页上写着。
- 卸下后，用户自己写在我们后面的 Codex 钩子序号会变，Codex 会让他重新信任一次。
- 用户另有 `~/.codex/hooks.json` 时，Codex 启动会多打一行警告，不影响用。
- `config.toml` 里的钩子写成一行（`hooks = { … }`）时没法在后面追加：挂载页上三个保护标成用不了并写明原因，别的照常挂。
- 面板没开时：可写的文件（allwrite 工作区）不会自动签出；新建、删除、改名只提醒；用的是那个 CLI 自己的 P4 设置，面板里配的连接这时读不到。
- 重定向（`> a.txt`）和脚本自己写的文件认不出来，不会替它签出。
- 面板没开、P4 又连不上时，每改一个只读文件都要等满 10 秒：钩子每次是新的进程，记不住上一次。
- 按 Esc 打断没有结束事件，签出过的记录最多留 5 分钟。这 5 分钟里提交过、又是 allwrite 工作区时，再改同一个文件不会重新签出。
- 教训提醒里会提到 `knowledge_lookup`、`knowledge_record`，用户没勾「查和记项目教训」时外面没有这两个工具。
- 面板对话里也有一处没解决的：Agent 上一条命令 `cd` 到别处以后，签出按的还是开这一轮的目录，下一条命令里的相对路径会算错（同一条命令里的 `cd` 认得）。外面按每次的当前目录算，没有这个问题。
- 没在桌面版、Windows、macOS 上实测过。

## 测试

- 单测：`server/external/hook/hook.test.ts`（限时、合并、子目录、只拦一次）、`hook-p4.test.ts`（要 p4d）、`server/external/sources/build.test.ts`、`server/mounts/project-guide*.test.ts`、`server/mcp-library/exact-entry.test.ts`。
- 端到端：`scripts/e2e/25-outside-guards.mjs`（真 p4d，从写进配置的那条命令跑起）、`18-outside.mjs`（写了什么、卸下逐字还原）、`24-external.mjs`（`project_build` 列得出来）。
- 真 CLI：`REAL_CLI_ONLY=自动保护 npm run test:real-cli`（触发、话到不到得了模型、信任、面板里不重复）。
- 界面：`node scripts/ui-check.mjs 05e 05h`。
