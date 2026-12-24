# external：面板的工具给面板外的 Agent 用

- 状态：documented
- 职责：面板外的 Claude Code、Codex 经转接程序调到面板和插件的工具：认人、认项目、列清单、按「外面能做什么」直接做 / 先问 / 不许、做得久的先回编号、截短结果，和开机自动启动面板
- 源码：`server/external/`、`shared/external/`、`server/plugins/mcp-endpoint/`、`server/plugins/call/`、`server/autostart/`、`shared/autostart/`、`server/exec/registry.ts`、`shared/mounts/panel-groups.ts`、`server/mounts/items/panel-tools.ts`、`web/src/components/settings/mounts/PermTable.tsx`
- 入口：`server/external/index.ts`
- 关键词：面板外的 Agent、外面能做什么、直接做、先问我、不许、转接程序、bridge.mjs、panel-tools、panel_job、x_ 编号、/api/external/mcp、entry.json、mount/keys、external-perms.json、elicitation、确认窗口、弹不出确认窗口、开机自动启动、mount.outside、ext- 会话、pickRoot、mount.perms、ExternalDecl
- 更新：2026-12-24

为什么这么定见 [ADR 0114](../../adr/0114-external-tools.md)；怎么挂、怎么卸见 [mounts](../mounts/README.md)。插件工具上的字段（`external`、`readOnly`、`origin`、`outDir`、`waitMs`、`PluginConfirm` 的 `perm` / `must` / `command`）注释在 `server/plugins/sdk.ts`。

## 整条路

```
Claude Code / Codex ──stdio──> <数据目录>/mount/bridge.mjs --agent <cli>
                                   │ 读 entry.json（端口）、keys/<cli>.json（凭据）
                                   ▼ HTTP，只到 127.0.0.1
                     面板 /api/external/mcp
                       认人 → 认项目 → 列清单
                       调用：查权限表 → 要问就弹 → 进任务箱 → 等 45 秒 → 截短
```

一次调用的顺序在 `call.ts`，**不能换**：没开放的不能走到弹窗，没问过的不能走到执行。

1. 找工具。清单里没有的，`not-open.ts` 说清是哪一种（没勾、不许、插件没开、要先接入项目），到哪改。
2. 要项目的认项目（`projects.ts`、`shared/external/near.ts`）：按会话的当前目录，自己往上找最近的；上面没有时看下面，正好一个就用它，好几个就列出来让 Agent 传 `project`。两边都没有的，要项目的工具不列。
3. 同一个会话里同样的调用（会改东西的）还在做：接上那一个，不再问、不再做一遍。
4. `gate.ts` 按参数算出权限行，取最严的一档。要问的先弹；工具执行中自己要确认的（`ctx.confirm`）再对一次表，这次调用里问过的那一行不重复问。
5. 进任务箱（`jobs.ts`，`mcp-endpoint/job-box.ts`）。45 秒没做完回编号，Agent 用 `panel_job` 接着等、取消、列出来。弹窗开着时不计时。
6. 截短到 4000 字，全文写进 `mount/files/<会话>/`，日志只记工具名、谁、项目、用时、成没成。

## 目录

| 位置                                        | 做什么                                                                                                  |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `endpoint.ts`                               | `/api/external/*`：核对 Host、Origin、代理头和凭据，把 MCP 协议接到清单和调用上                         |
| `catalog.ts`、`sources/`                    | 清单：勾了的 ∩ 写了 `external` 的 ∩ 没设成不许的。三个来源：插件工具、插件动作、面板自己的工具          |
| `call.ts`、`gate.ts`、`ask.ts`、`budget.ts` | 一次调用、权限表、弹窗（同一个会话一次只弹一个）、还剩多少时间                                          |
| `jobs.ts`、`job-wait.ts`、`job-tool.ts`     | 任务箱和 `panel_job`                                                                                    |
| `sessions.ts`、`keys.ts`、`perms.ts`        | 会话（会话号按 CLI 定义的 `mount.outside` 从每次调用里取）、凭据、`config/external-perms.json`          |
| `entry-file.ts`                             | 写 `entry.json`（端口、`rev`）和 `projects.json`；勾选、插件、项目变了 `rev` 加一，转接程序重新拉清单   |
| `entry-server.ts`                           | 写进两家配置里的那一条 MCP                                                                              |
| `bridge/`                                   | 转接程序的源码；出包时打成单文件嵌进 `server.mjs`，从源码运行时当场打。只用 Node 自带模块               |
| `shared/external/limits.ts`                 | 所有时限和长度放一处，互相有大小关系                                                                    |
| `server/plugins/mcp-endpoint/`              | 和业务无关的 MCP 部分：HTTP 端点、弹窗、任务箱、stdio 转 HTTP。GPT 生图插件也用这一份，改动要向后兼容   |
| `server/plugins/call/run-tool.ts`           | 执行一个插件工具的外壳，面板对话和外面共用                                                              |
| `server/autostart/`                         | 开机自动启动：按平台注册，现在只有 Windows（当前用户的启动项，经 `server/exec/registry.ts` 读写注册表） |

页面在挂载页里：`PermTable.tsx` 是「外面能做什么」，只列挂着的 Agent 勾了相关工具组的行；自动启动的开关在「挂到哪」底下。用 `useQueuedResource`（`web/src/lib/api/use-queued-resource.ts`，和 `useMounts` 共用）：连着改几格排队发，以最后一次为准。

## 权限表

- 行由插件清单的 `mount.perms` 声明，面板自己的三行在 `shared/mounts/panel-groups.ts`。只存用户改过的，没改过的跟默认走。几个 Agent 共用一张。
- 文件读坏了时：默认就是「不许」的行仍然不许，其余都先问，不会因为读不出来就放开。
- 工具写错了（`perm` 抛错、返回空、返回清单里没有的行）按先问处理。
- 列了可选值的参数（`enum`）写成别的样子直接退回，不去猜（`args.ts`）：权限按参数的字面算，`action` 写成 `['list']` 会算成只读，工具里却走到别的分支。
- `PUT /mounts/perms`、`PUT /mounts/autostart` 只收面板页面发来的（`server/http-guards.ts` 的 `fromPanelPage`）：不然外面的 Agent 一句 `curl` 就能把「先问」改成「直接做」。
- **它防的是误操作，不是安全边界**：外面的 Agent 和用户是同一个系统用户，有命令行就能读凭据、改这个文件、伪造请求头，或者不经过面板直接连编辑器的端口。真要限制它，用 Claude Code / Codex 自己的权限和沙箱。

## 加一个对外的工具

- **插件工具**：工具上写 `external`（`catalog()` 里也要带），清单的 `mount.tools` 归进一组、`mount.perms` 有它那一行。用到 `ctx.confirm` 的写 `perm`；那张确认必须单独问的不写。拿 `taskId` 去读对话之前先用 `isExternalId` 判断。说明里不要提面板对话、授权卡，有的话另写 `external.description`。
- **面板自己的**：声明写 `sources/panel-decls.ts`，怎么执行写 `sources/panel.ts`，归进 `shared/mounts/panel-groups.ts` 的一组。
- 会改东西的**不要**标 `readOnly`：标了的 Claude Code 会同时跑几个。
- 会话号、项目目录从哪取是 CLI 的事，写进 `shared/clis/*.json` 的 `mount.outside`。

## 改这里时注意

- 开着的会话里跑的可能是几天前的转接程序（Codex 的后台进程关了界面还留着）：`shared/external/files.ts`、`protocol.ts` 里的字段和请求头只加不改；非改不可时 `FILE_VERSION` 加一，旧程序会请用户开新会话。
- **一次调用最多执行一次**：请求写出去以后断了一律回「做没做完不知道」，不重发（`mcp-endpoint/stdio.ts`）。
- 收到取消就停作业，断线不停。Codex 等不及了发的取消和用户按 Esc 一模一样，所以除掉弹窗的时间必须在 `TOTAL_MS` 以内回。
- 弹不弹得出来看回得多快（`ASK_FAST_MS`），不看客户端声明的能力，**回的是同意也一样**：Codex 从不询问又开着完全访问时自己 1 毫秒回同意。到点必须发取消把窗口撤掉。
- 开头问过以后，工具里没写 `perm` 的确认只有写了 `command`、而且开头的窗口里一字不差有这条命令时才不再问。不拿标题、正文去比：正文里的资源路径开头多半也写着，比上了「里面有你手动改的，删了找不回来」就悄悄过去了。
- Codex 的清单一个会话里不变：给用户的话都说「新开的会话才按新的来」。
- `/api/external/*` 登记在 `installHttpGuards(root)` 之前，来源、凭据、体积都要自己查。

## 测试

- 单测：`near.test.ts`、`gate.test.ts`、`call.test.ts`、`catalog.test.ts`、`endpoint.test.ts`、`bridge/main.test.ts`、`mcp-endpoint/*.test.ts`、`autostart/index.test.ts`。
- `scripts/e2e/24-external.mjs`：真服务端 + 真转接程序 + 假插件，`scripts/e2e/outside-cli.mjs` 照挂载写进配置的命令当一回外面的 Agent（插件仓库的 `ue/scripts/smoke-external.mjs` 也用它）。要缩短等待时用 `AGENT_PANEL_OUTSIDE_CAP_MS`（多久回编号）、`AGENT_PANEL_OUTSIDE_ASK_MS`（弹窗等多久），只给测试用。真 P4 上分 changelist 在 `21-p4.mjs`。
- `scripts/ui/05g-outside-perms.mjs`：页面。
- `scripts/real-cli/outside-facts.mjs`：上面依据的 CLI 行为，用真的 Claude Code、Codex 核对；要看窗口的几条在 tmux 里开真界面（`tui.mjs`）。

## 已知限制

- 在面板里的 Agent 又从命令行开了 Codex 界面时，Codex 的后台进程带着 `AGENT_PANEL_RUN`，之后从外面开的会话拿不到工具，要退出那个后台进程或重启电脑才恢复。转接程序往 stderr 写一行原因。
- Claude Code 里 `/clear` 之后 MCP 进程不换，会话号可能还是旧的：`ue_undo` 会列出清空之前的改动，无害。
- 面板重启后任务箱里的结果没了，`panel_job` 回「面板重启过，先看现状」。
- 用户把 Codex 那条的 `tool_timeout_sec` 改到 100 秒以下时，长操作会在它超时时被取消。挂载状态会显示「被改过」。
- 面板没开时照上次的清单列工具：这个项目从没在面板开着时用过的，Codex 要开着面板新开一次会话。
- 「先问我」没有「这个会话里别再问」。嫌烦就把那一行改成直接做。
- 自动保护（P4 自动签出、改完检查）、GameTest、性能、AssetForge、不开 VS 的编译还没对外开放（3 期）。
