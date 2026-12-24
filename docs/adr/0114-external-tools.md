# ADR 0114：面板和插件的工具经一个转接程序给面板外的 Agent 用，按一张权限表决定直接做还是先问

状态：已接受（用户 2026-12-24 定） · 2026-12-24

- 影响范围：`server/external/`、`shared/external/`、`server/plugins/mcp-endpoint/`、`server/plugins/call/`、`server/plugins/sdk.ts`（插件接口 25）、`shared/mounts/panel-groups.ts`、`shared/clis/` 的 `mount.outside`、`server/autostart/`、`web/src/components/settings/mounts/`；插件仓库的 `ue/`、`tables/`、`video/`、`gpt-image/`
- 关系：接着 [ADR 0113](./0113-native-mount.md)（怎么挂、怎么卸），这里定的是挂上去的工具怎么跑。[ADR 0098](./0098-plugin-external-mcp.md) 的协议分发和 HTTP 端点两边共用；工具规矩守 [ADR 0067](./0067-mcp-tool-rules.md)。模块说明见 [docs/modules/external](../modules/external/README.md)
- 设计稿：项目文件 `designs/` 下「面板能力给桌面版 Codex 和 Claude Code 用」（2026-12-24）

## 背景

0113 把约定和技能挂到了桌面版 Codex、终端里的 Claude Code。连得上 UE 编辑器、读得了表格、查得到项目教训的那些工具仍然只有面板的对话有：它们的入口是「这一轮」的一次性地址，外面没有这一轮。挂载页上列着、灰着，离不开它们的技能也勾不了。

要解决四件事：外面怎么连上来；没有对话时，项目、谁改的、改动撤回按什么算；会执行命令的工具谁来点头；做得久的怎么等。

## 事实核对

2026-12-24，云端 Linux，真 CLI 加只记录请求的假模型接口，Claude Code 2.1.358、codex-cli 0.180.0。能反复跑的写成了 `scripts/real-cli/outside-facts.mjs`（`npm run test:real-cli`，两家都过）。

| 事                       | Claude Code                                       | Codex                                                                                                       |
| ------------------------ | ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| 一个 MCP 进程对几个会话  | 一个                                              | 开界面时走后台进程，同一个目录的几个会话共用一个，关了界面它还留着                                          |
| 会话号从哪取             | 环境变量 `CLAUDE_CODE_SESSION_ID`                 | 每次调用的 `_meta["x-codex-turn-metadata"].session_id`                                                      |
| 能不能在它的窗口里问用户 | MCP 的 elicitation，给允许 / 拒绝                 | 同左                                                                                                        |
| 弹不出来时               | `claude -p` 照样声明支持，几毫秒内自己回 `cancel` | `codex exec` 同左；设成从不询问时回 `decline`；从不询问又开着完全访问（`--yolo`）时 1 毫秒回 **`accept`**   |
| 等工具最多多久           | 很长（上游默认约 28 小时）                        | 按条目里的 `tool_timeout_sec`，挂载写的是 120 秒；到点发的取消和用户按 Esc **一模一样**；弹窗开着时暂停计时 |
| 工具清单中途变了         | 收到 `list_changed` 当场重新拉                    | 不拉，一个会话从头到尾不变                                                                                  |
| 到点撤掉窗口             | 收到取消就收起                                    | 这一轮结束才收，但之后点了不会答回来                                                                        |

没测的：两家的桌面版、原生 Windows 和 macOS。

## 决策

**两家的配置里只加一条 MCP `panel-tools`，启动的是面板数据目录里的转接程序，它把调用转给面板自己端口上的 `/api/external/mcp`；能看到什么、要不要先问，由挂载页上的勾选和一张权限表决定。**

```
Claude Code / Codex ──stdio──> <数据目录>/mount/bridge.mjs --agent <cli>
                                   │ 读 entry.json（端口）、keys/<cli>.json（凭据）
                                   ▼ HTTP，只到 127.0.0.1
                     面板 /api/external/mcp（server/external/）
```

1. **一个 Agent 一条，不随面板启停变**。端口和凭据写在 `mount/` 的文件里，不写进两家的配置：面板换端口、重启、升级都不用改配置。面板没开时转接程序照上次的清单列工具，调用时说清楚先打开面板；打开后同一个会话接着用。
2. **三条都满足才出得去**：工具自己写了 `external`、挂载页勾了它那一组、权限表没设成「不许」。缺一条就不列，直接按名字调也拒绝，并说清楚在面板哪里改。
3. **「外面能做什么」一张表，几个 Agent 共用**：每一行（插件清单的 `mount.perms`）三选一：直接做 / 先问我 / 不许。插件给默认值，用户改过的存 `config/external-perms.json`。一次调用归哪一行由工具按参数算，几行取最严的。
4. **先问我在它自己的窗口里弹**，最多等 100 秒，**只有明确点了同意才执行**，到点由面板撤掉、之后再点不算。弹不出来不看客户端声明的能力（两家都声明支持），看回得多快：1 秒以内回来的一律当成弹不出来，告诉 Agent 请用户去面板改成直接做。回的是同意也一样：Codex 完全放开时窗口不出来、自己就回同意，当真的话「先问」和「总要单独问」的那几种会一声不响地做掉。弹窗里不放「以后都直接做」：Codex 默认停在允许上，容易误点。
5. **长操作由入口统一管**：45 秒没做完先回编号，Agent 用 `panel_job` 接着等。不逐个改工具里的等待。一次调用除掉弹窗的时间必须在 100 秒以内回：Codex 到点发的取消和用户按 Esc 分不清，而收到取消就要停作业。
6. **一次调用最多执行一次**：请求写出去以后断了，一律回「做没做完不知道，先看现状」，不重发；同一个会话里同样的调用还在做时，接上那一个，不做第二遍。
7. **没有对话时用会话 id 顶上**：`ext-<cli>-<会话号>` 当 `taskId`，插件按它记谁改的、只能撤回自己的，这部分代码不用改。项目按会话的当前目录认（`shared/external/near.ts`），拿不准时列出来让 Agent 传 `project`，不悄悄选一个。
8. **里外一套代码**：执行外壳（`server/plugins/call/run-tool.ts`）、自建工具怎么跑、教训怎么查怎么记、插件的权限判断，面板对话和外面共用；外面只换「哪个项目、谁在调、怎么问用户」。
9. **这张表防的是误操作，不是安全边界**，页面和文档照实写：外面的 Agent 和用户是同一个系统用户，有命令行就读得到凭据、改得了权限表。真要限制它，用 Claude Code / Codex 自己的权限和沙箱。
10. **开机自动启动面板**：外面的工具要面板开着才有用。Windows 写当前用户的启动项，不要管理员权限；别的平台开关是灰的，写明怎么装。

### 没选的做法

- **配置里直接写面板的 HTTP 地址**：面板没开时这条连不上，那个会话里就一直没有工具；端口变了要改配置；开了访问令牌还得把令牌写进去。
- **每个插件自己开一条**：Codex 每条 MCP 的说明只看得到开头约 250 字，几条加起来占地方；转接、凭据、问用户每个插件写一遍。GPT 生图例外（面板没开也要能用，0098），仍是单独一条。
- **在面板网页里弹确认**：用户就是不想开着面板的页面才在外面用。两家的窗口实测都弹得出来。
- **靠客户端声明的能力判断弹不弹得出来**：`claude -p`、`codex exec` 也声明支持。
- **把 Codex 那条的超时写得很长、在一次调用里等到底**：等的时候 Agent 说不了话也查不了状态，断一次线结果就丢了。
- **逐个改 `ue_*` 的等待时间**：以后每个新插件都要再改一遍。
- **到点只是不等、窗口留着**：用户过一会儿看到窗口点了同意，这时 Agent 早已按没同意往下做了。

## 契约

**插件接口 25**（都是可选的，旧面板忽略，插件不用为它升 `api`）：工具和面板动作上的 `external`（`needs`、`perm`、`ask`、`description`、`guide`、`exclusive`）、`McpTool.readOnly`、`McpCallContext` 的 `origin` / `outDir` / `waitMs`、`PluginRun` 的 `origin` / `project` / `pickRoot`、`PluginRunSkip.list`、`PluginConfirm` 的 `perm` / `must` / `command`。清单的 `mount.perms` 写权限行。完整注释在 `server/plugins/sdk.ts`。

**2 期开放的**：

| 来源 | 工具                                                                                |
| ---- | ----------------------------------------------------------------------------------- |
| 面板 | `knowledge_lookup`、`knowledge_record`、`custom_tool`、`p4_split_changelists`       |
| UE   | 看日志、查对象、读写属性、改蓝图和资源、开关 PIE 等 16 个；`ue_python` 默认不许     |
| 表格 | 列表、取样、查、看结构、改、检查（面板动作换成工具名，`table.list` → `table_list`） |
| 视频 | 截帧                                                                                |
| 入口 | `panel_job`                                                                         |

**落在 `<数据目录>/mount/` 的文件**（不进备份，`shared/external/files.ts`）：`bridge.mjs`、`entry.json`、`keys/<cli>.json`（0600）、`projects.json`、`tools/<cli>/`（上次的清单）、`files/<会话>/`（截短的全文、截图，7 天没动就清）。开着的会话里跑的可能是几天前的转接程序，所以同一个版本里字段只加不改。

**HTTP**：`/api/external/hello`（先核对对面真是面板，再给凭据）、`/api/external/mcp`（MCP Streamable HTTP）。`GET` / `PUT /mounts/perms`、`/mounts/autostart` 给页面用，`PUT` 只收面板页面发来的。

## 和现有机制的关系

- 0098 的 `mcpDispatch`、`createMcpHttpEndpoint` 加了弹窗、断线和找不到工具时的钩子；GPT 生图的转接程序和任务箱换成同一份（`mcp-endpoint/stdio.ts`、`job-box.ts`）。
- 面板自己启动 CLI 时，条目上的 `AGENT_PANEL_PLUGIN_ENTRY` 让它被一起关掉（0113 第 5 条）；转接程序看到 `AGENT_PANEL_RUN` 也不给工具。
- `/api/external/*` 登记在面板的访问令牌检查之前，自己核对 Host、Origin、代理头和凭据；令牌检查的豁免名单不动。
- 更新和重启面板前把外面还在跑的调用也算进「有没有在忙」。

## 分期

- **2 期（已实现）**：上面这些。
- **3 期（已实现，[ADR 0115](./0115-outside-guards.md)）**：自动保护（改文件前 P4 签出、改完检查、教训提醒，经两家的钩子）、GameTest / 性能 / AssetForge、不开 VS 的编译、UEToVS 和 EmmyLua 接上没有的提示。

## 风险与代价

- 依据的是两家现在的行为，升级可能变：CI 每天跑 `npm run test:real-cli`。Codex 哪天开始跟着清单变了，那一条会提醒去掉「要新开会话」的说法。
- Codex 的清单一个会话里不变：用户取消勾选后它照样会来调，由面板拦下并说明。
- 面板没开时能列出工具靠上次的清单：这个项目从没在面板开着时用过的，要开着面板新开一次会话。
- 权限表没有「这个会话里别再问」。嫌烦就把那一行改成直接做。
- 没在桌面版、Windows、macOS、真的 UE 上实测过。
