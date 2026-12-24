# tool-gateway：工具网关

- 状态：documented
- 职责：所有 Agent 工具调用都过面板：认调用、算它归哪个能力、记调用记录和统计，不改 Agent 的调用；改完对得上的文件面板自己跑校验工具、只推报错；工具卡片上显示经面板路由的调用实际走的路
- 源码：`server/tool-gateway/`、`shared/tool-gateway/`、`shared/capability-router/capabilities.ts`、`shared/capability-router/tool-route.ts`、`shared/api-contract/tool-gateway.ts`、`web/src/components/settings/agent-tools/`、`web/src/components/ui/route-badge.tsx`
- 入口：`server/tool-gateway/gateway.ts`
- 关键词：工具网关、调用记录、CallLog、记录工具调用、能力表、capabilityOf、本可以并行、网关耗时、路由小标、ToolUse.route、查找分类、categories、mcpOnlyPanel、parallelTools、searchTools、改完自动校验、verify、replaces
- 更新：2026-12-23

为什么这么定见 [ADR 0084](../../adr/0084-tool-gateway.md)；改完自动校验见 [ADR 0086](../../adr/0086-verify-and-apply.md)。以前的查找接管（把 Agent 的 rg / Grep 改走 find）和改道模式 2026-12-23 删了，原因在 ADR 0084 文末。这里只写现在怎么工作、怎么接。

## 一次调用怎么走

1. `server/hooks/dispatch.ts` 的 `hookOptions` 调 `gatewayForCall`（`for-call.ts`）：「记录工具调用」开着（`HooksData.gateway.mode` 不是 `off`）就开一个网关，把 `onHook` 包起来、工具前 / 工具后都装、`hookTools` 加 `any`。
2. 工具前（`gateway.ts`）：
   - `classifyCall`（`shared/tool-gateway/classify.ts`）认成 read / edit / shell / mcp / panel / other，shell 再按 `parseCommand`（`commands.ts`）认程序、类别（search / lint / test / build / vcs / read / long）和段数；CLI 自带搜索工具名来自 CLI 定义 `hooks.searchTools`；
   - 调里面的工具前管线（下一节），跑的时候 `noteTrigger` 把谁拒绝、补了哪些说明交给收集器（`sink.ts`）；
   - `capabilityOf`（`shared/capability-router/capabilities.ts`）按能力表算它归哪个能力；
   - 记一条 `CallRecord`（`shared/tool-gateway/types.ts`，决定只有放行、拒绝），回原来的回答（有没查过的改动时加上自动校验的报错，见下）。
3. 工具后：按工具名 + 输入配对，补 `durMs`、`failed`、工具后推的东西，再落盘、推送一次。
4. 网关里任何一步出错：原回答照样返回，记一条带 `error` 的记录。

## 工具前管线（网关里面那一层）

工具调用前所有拦截、推送、签出都登记在 `server/hooks/dispatch.ts` 的 `preToolStages`，由 `server/hooks/pre-tool.ts` 的 `runPreTool` 按顺序跑：第一个拒绝的说了算、后面的不跑；都放行时按 `rank` 把各阶段的说明拼起来（rank 只排说明先后，不改执行顺序）。

| 顺序 | 阶段               | 做什么                                                                                  | 说明 rank |
| ---- | ------------------ | --------------------------------------------------------------------------------------- | --------- |
| 1    | `guards`           | 内置守卫（`GUARDS` 数组，`firstDeny`）                                                  | —         |
| 2    | `user-hooks`       | 用户钩子脚本                                                                            | 50        |
| 3    | `bug-probe`        | 补排查窗口开着时给要改的文件拍快照                                                      | —         |
| 4    | `push-lessons`     | 升级成拦截的教训先拒绝；放行就推送教训、经验                                            | 20        |
| 5    | `situation`        | 情境规则推送                                                                            | 30        |
| 6    | `code-style-check` | 改 Lua / C++ 前推代码风格要点                                                           | 40        |
| 7    | `p4-auto-open`     | P4 签出（可拒绝）                                                                       | 10        |
| 8    | `baseline`         | 版本管理外的文件改前留底（给评审出差异）                                                | —         |
| 9    | `turn-files`       | 不是 git 的项目：每轮改动的改前留底，见 [ADR 0112](../../adr/0112-kept-turn-changes.md) | —         |

会改东西的阶段（签出、留底）排在能拒绝的阶段后面：被拒绝的调用不会执行，先签出会在 changelist 里留一个没改的文件。加新的工具前逻辑只往这个数组里登记一个阶段，不在 `onHook` 里另写分支。

外层顺序：CLI 钩子 → 网关 `wrap`（认调用）→ 本管线 → 网关归能力 / 自动校验 / 记录。能力路由（`server/capability-router/`）不在这条链上，它是 `find` 工具自己按标签分流。

## 查找按类型分流

用户 2026-11-27 定：不是所有查找都先问 VS、IDEA。分类表在 `shared/capability-router/find/categories.ts`（一类一行：扩展名、目录、名字写法、走法 `order`），`FindRequest.lang` 就是类别：

- `cpp`（项目和引擎的 C++，含工作目录外的引擎目录，按 `wide` 查）、`lua`：`specialist`，先问插件登记了这一类的外部服务，不够再用面板按文本补；
- `data`（给了扩展名但不是代码的：json、ini、csv、md、uasset……）：`panel`，只走面板（文件索引 + rg）；
- `other`（看不出）：`panel-first`，面板先查，一条没有才挨个问外部服务。

`server/capability-router/find/order.ts` 按 order 排路，`run.ts` 不按类别名写分支。搜索命令的扩展名从 `-t`、`*.ext` / `**/*.ext` / `*.{a,b}` 和单个文件路径来。设置「工具路由」页的「查找按类型分流」照这张表只读显示。

## find 收数组

`find` 的 `query` 可以给数组（最多 10 个，`server/panel-tools/find-multi.ts`）：同时查、按词分组（`## 词`），几组平分 4000 字。共用身份提示（`server/orch-hint.ts`）有 find 时说「查几个名字时 query 给数组」。

## 调用记录（call-log.ts）

- 内存：每个项目最近 500 条；`recentCalls(projectId?)` 新的在前。
- 磁盘：`<数据目录>/logs/tool-calls/<YYYY-MM-DD>.jsonl`，一行 `{"t":"call",…}` 或 `{"t":"done","id",…}`，只追加，留 14 天。写不进去后本次运行不再试，只记日志。
- 推送：`signalPages({ type: 'tool-call', call })`；页面用 `web/src/lib/live/tool-calls.ts` 的 `useToolCallFeed`。

外部 MCP 工具记 `mcp: { server, tool, proxied? }`：经面板代理的（Agent 经 `more_tools` 写「服务/工具」调的，ADR 0085）在认调用时先由 `proxiedCallOf`（`shared/mcp-proxy/names.ts`）换成真正的服务和工具，`kind` 是 `mcp`、能力表按外部工具认；代理那一侧见 [mcp-proxy](../mcp-proxy/README.md)。

字段要点：`ms` 网关自己（认调用 + 记录），`hookMs` 整个工具前回答，`durMs` 工具前到工具后；`pushes` 钩子补的说明（id + 字数），`skills` 推的技能（`server/skills/push-ledger.ts`）；`serial` 本可以并行（判定见 `stats.ts` 的 `isSerial`）。

## 能力表

`shared/capability-router/capabilities.ts`：一个能力 = id、显示名、说明（设置页上有几条路可走的才写）、`claims(call, ctx)`（这次调用归不归它）。现在有 find（搜索命令、Grep / Glob、外部查找 MCP、面板 find）、verify（和自建工具同一个程序、工具 `role.replaces` 登记的程序、luac 这类检查器）、read-asset（.uasset / .umap）、apply（UE 编译、`role=build` 工具的程序）。归属只用来记录、统计和筛选，不改调用。加能力：在表里加一项，不改网关。设置页上每条路的状态在 `routes-state.ts`。外部查找工具的名单 `EXTERNAL_FIND_TOOLS` 也在这个文件，[mcp-proxy](../mcp-proxy/README.md) 按它不把这些工具给 Agent。

## 改完自动校验（ADR 0086）

- `gateway.ts` 在原来的回答之后调 `server/tool-gateway/verify/index.ts` 的 `before`：改文件时按校验工具的 `role.paths` 记进这一批（`shared/tool-gateway/verify/batch.ts`）；下一个不是改文件的调用前整批取走、每个工具跑一次（`verify/run.ts`，走 `server/custom-tools/run.ts` 的 prepare + execute，整次限时 45 秒），报错写成补充说明（`shared/tool-gateway/verify/text.ts` 的 `verifyNote`），通过时为空。没有文件参数、查整个项目的工具把报错分成两份：在改过的文件里的算这次的，别处的另外列，写清「是你的改动引起的才去改」；同一条只说一次，说过的不再为它拦结束。每次跑记一行 `CallRecord.verify`（`verify/record.ts`）。
- 收尾前：`dispatch.ts` 把收尾前判断交给 `gw.wrapEnd`，还有没查的改动先跑，有报错拦下收尾。

## 工具卡片的路由小标

- 数据：`ToolUse.route`（`shared/capability-router/tool-route.ts`）：`capability`、`served`（给出结果的路，`{source, label, via: mcp | panel}`）、`steps`（每条路的结果、原因、用时）、`ms`。是这次调用的事实记录，跟着消息存盘。
- 写入：`find` 工具执行完调 `o.noteRoute(route, 查询词)`（`shared/host/tool-route.ts`），`server/exec/real-turn.ts` 接到 `server/capability-router/tag-route.ts`：在最近 3 条回复里按「`· find` 标题 + 输入里有这个查询词」找没挂过的那一行，挂上后推送；没找到等 1.5 秒再认一次。路由结果换成 route 用 `router.ts` 的 `toolRouteOf`，路的显示名和 via 登记在 `RouteSource.label` / `via`。找文件那一半写一条「文件索引」。
- 显示：`RouteBadge`（耗时前面，`RowShell` 的 `tail`）+ `RouteSteps`（点开最上面）。设置 → 组件微调「路由小标」能关（`--c-routeBadge-show`），示例在 `RouteBadgeSpecimen.tsx`。

## 设置「Agent 工具」

`web/src/components/settings/agent-tools/`：页签登记在 `tabs.tsx`（技能 10、工具路由 20、调用记录 30，新页签加一项）。「调用记录」：搜索 + 项目 / 对话 / 决定 / 能力筛选、四张统计卡、可展开的表格；「工具路由」：开关「记录工具调用」、查找的几条路和状态、改完会自己跑的校验工具（`runsAfterEdit`，别的自建工具不列，一个都没有时不出这一组）、各 CLI 支不支持一条回复发几个调用（CLI 定义 `features.parallelTools`）和能不能只挂面板的 MCP（CLI 定义 `takeover.mcpOnlyPanel`）。最下面「给 Agent 的工具」（代理开关和每个外部服务怎么给，见 [mcp-proxy](../mcp-proxy/README.md)）。

## 耗时

`node scripts/bench-tool-gateway.mjs [条数] [往返次数]`：网关自身（几百条样例调用的 `ms`）和三种钩子往返（HTTP 直连、起 curl、起 node 转发脚本）。

## 注意

- 网关不改 Agent 的调用：命令照原样跑，回给 CLI 的回答除了自动校验的报错一个字不加。要拦、要改写的写成守卫或搜索规范，不写在网关里。
- 测内置钩子装不装哪类工具时先 `setGatewayMode('off')`（`server/hooks/dispatch.test.ts`），网关行为在 `server/tool-gateway/gateway.test.ts` 测。
