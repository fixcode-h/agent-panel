---
paths: server/**, shared/**, web/src/**, scripts/structure-check.mjs, scripts/structure-caps.json
---

# 代码结构：新代码不许再往乱处堆

2026-11-12 梳理结构时发现的问题（千行闭包、113 个字段的 Task、七份 git 包装、界面自己拼状态……）都是一次加一点攒出来的。下面这些在 6a2801a 记了基线，只许变好。

## 能量化的都由结构检查拦，按报错提示放到对的地方

- 规则：`npm run lint` 跑 `scripts/structure-check.mjs`（rules-check 第 21 条），现状记在 `scripts/structure-caps.json`，只许变好：函数超过 300 行（已有的超长函数不许再变长）；往 `server/`、`shared/`、`web/src/lib/` 顶层加新文件；`TaskData` 顶层加字段；新加 `z.preprocess`；在 `server/orch-mcp.ts` 里直接写工具定义；`Orchestra` / `EngineHost` 或 `shared/host/` 里的小接口（`ConversationHost`、`OrchPlan` 这些）加成员；`server/exec/git.ts` 以外直接调 git；把整份任务交给 `store.update` 写回（改用 `store.edit`，见 [task-record.md](./task-record.md)）；模块顶层加 let / new Map；组件里直接读对话的 `status`、`working`、`cliAlive` 这类字段；新加 `setInterval`；前端手写 `request<T>()` / `request()`；`web/src/` 里直接用 `localStorage`（读写走 `web/src/lib/prefs` 的 `local.*`，新键登记族，ADR 0080）。报错会说该放哪。
- 规则：变好了（拆了函数、挪走了文件）跑 `node scripts/structure-check.mjs --update` 收紧基线，和改动一起提交。不许为了过检查手改基线放宽；确实要放宽时提交说明写清楚原因，并在回复里告诉用户。
- 规则：不许用改名、换写法来绕开检查（比如把 `task.cliAlive` 改成 `const { cliAlive } = task`、把函数拆成两个仍然共享同一批外层变量的闭包）。检查只是量出来的数字，它背后的规则才是要遵守的。
- 防线：`scripts/rules-check.mjs` 第 21 条。

## 模块的入口放进模块目录，不和目录同名并存

- 规则：一个模块有了自己的目录，入口就是目录里的 `index.ts`（`shared/plan/index.ts`、`server/tasks/index.ts`），不在上一层再放一个同名的 `plan.ts`：两边并存时新代码该放哪边说不清。插件开放模块（`shared/plugins/host-modules.json`）挪了旧插件会装不上，留在原处，列在结构检查的 `TWIN_OK` 里。
- 起因：2026-11-15 复查报告 B1，搬目录后留下 12 对同名文件 + 目录，f6c8ff7 起挪进目录。
- 防线：结构检查（`twins`）。

## 拆大函数按阶段拆，共享状态显式传

- 规则：碰到超长函数（尤其是 `runAgent`、`createRun`、`makeOrchestra` 这种闭包）时，新逻辑写成独立函数放进新文件，入参写清楚需要什么，不要读写外层闭包的变量。要动闭包本身时，先在模块文档里列出共享变量（谁读、谁写），收进一个显式的上下文对象再拆。拆的提交里不夹功能改动。
- 防线：结构检查（函数长度）；人工。

## Task 只放存盘的数据，运行时状态和列表摘要不往上加

- 规则：只在运行时算出来、不存盘的状态（CLI 活着没有、名下在跑的子对话数、后台命令……）不要再加成 Task 的字段；某个功能专属的数据放进这个功能自己的子对象（比如 `task.bug.*`），不在顶层平铺。界面上的对话状态只从 `convState` 派生，缺什么显示就在 `shared/task.ts` 或 `web/src/lib/` 的工具函数里加，不在组件里自己拼。
- 防线：结构检查（`TaskData` 字段数、组件读运行时字段）。

## 改数据格式写一次性迁移，不挂读时迁移

- 规则：改存盘格式时写成一次性迁移：迁完写回磁盘，迁之前先备份；不要在 zod schema 上挂 `z.preprocess`，那样每次读都要再迁一遍，旧格式永远删不掉。旧格式的兼容代码要写清楚哪个版本以后可以删。
- 防线：结构检查（`z.preprocess` 数）；人工。

## 一类事只有一个出口

- 规则：同一类操作只用一个公共入口，缺功能就补进那个入口，不在调用的地方另写一份包装：git 走 `server/exec/git.ts`；起子进程走 `server/exec/process.ts`；面板 MCP 工具一个工具一个文件（定义、给不给的条件、用法说明、处理函数放在一起，参照 `server/panel-tools/end-turn-tool.ts`），`server/orch-mcp.ts` 只负责接线；提示只用 `web/src/lib/toast.ts`。新加一类公共操作时先找有没有现成的入口。
- 防线：结构检查（git、内联工具）；rules-check 第 12 条（toast）。

## 前后端接口有契约

- 规则：新加或修改接口时，在 `shared/api-contract/<模块>.ts` 里写一条 `endpoint`（请求和响应的 zod 契约，写法见 `define.ts`，ADR 0062）。服务端路由用契约里的 `body` 校验入参；前端用 `web/src/lib/api/call.ts` 的 `call(ep, …)` 调，不再新写 `request<T>`；把它加进 `shared/api-contract/probe.ts`，正式后端（`scripts/e2e/17-contracts.mjs`）会按它查返回形状。
- 规则：`web/src/` 里手写的 `request<T>()` / `request()` 按文件记了基线（结构检查 `requests`，`web/src/lib/api/call.ts` 不算），只许变少：迁一批接口到契约后跑 `--update` 收紧；不要换个名字包一层 fetch 绕开。
- 防线：`server/tasks/api-contract.test.ts`、e2e `17-contracts`、结构检查（`requests`）。

## 前端拿实时数据用推送，不再加轮询

- 规则：界面要跟着服务端变化时，用已有的推送（`web/src/lib/task-stream.ts`、服务端的 `onTaskChange`），没有合适的就扩展推送，不在组件里加 `setInterval` 拉接口。走表用 `web/src/lib/useNow.ts`。
- 规则：页面取数据用 `web/src/lib/api/use-resource.ts` 的 `useResource`，不手写「`useEffect` 里调接口再 `setState`」。要跟着服务端变的：数据小、变得勤的让服务端推整份（`push`）；其余在 `shared/live/changed.ts` 登记一类，服务端写完数据调 `server/page-events.ts` 的 `resourceChanged`，页面用 `changed` 跟着重取（ADR 0109）。加了一类就在界面检查里加一步「别处改了、页面跟上」。确实只能定时的（比如外部进程没有事件），在那一行写 `interval-ok: 原因`。
- 起因（手写取数）：差异窗口自己在 `useEffect` 里取差异、没判断结果过没过期，连着翻文件时前一个文件晚到的结果顶掉了现在这个，窗口一直停在「正在读取差异…」（2026-12-23）。同一份东西变了要重取、又不想闪回加载中的，把它放在 `deps` 外面、用 `reload()`（`DiffDialog.tsx`）。
- 防线：结构检查（`setInterval` 数）；ui-check `02c`「差异-后一个文件先到」。

## catch 里什么都不做时写明为什么

- 规则：不留空的 `catch {}`。确实可以不管的错（进程已经退出、文件不在、存的内容不是合法 JSON），在 catch 里写一行注释说清楚「什么情况会到这里、为什么可以不管」；说不清的就不该吞，至少记日志或者让它抛出去。浏览器里记偏好走 `web/src/lib/prefs` 的 `local.*`，它自己兜住了存储不可用的情况，外面不用再包 `try`。
- 起因：2026-12-18 重构四期盘点，91 处空 catch 里有 29 处只是包着 localStorage 读写（改走 `local.*` 后去掉），其余补了原因；同一次把 89 处裸 `localStorage` 收到 6 处（剩下的是「写不进时退回内存」这类要自己接住异常的）。
- 防线：oxlint `no-empty`（`config/.oxlintrc.json`）；结构检查（`localStorage` 数）。
