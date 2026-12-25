---
paths: web/src/lib/fold.ts, web/src/components/tasks/ToolRow.tsx, shared/shell/early-stop.ts, shared/display-rules/registry.ts, shared/display-rules/text-form.ts, web/src/lib/fold-roles.ts, web/src/lib/fold-dispatch.ts, web/src/lib/fold-state.ts, web/src/components/tasks/FoldedRun.tsx, web/src/components/tasks/DispatchRow.tsx, web/src/components/tasks/route-context.tsx, shared/panel-tools.ts
---

# 回复的折叠和派单行

## 重要的话按种类和形式定必显，不按位置挑「总结」

- 规则：回复收尾时只折过程、不折话（ADR 0090）。每块按 `shared/display-rules/registry.ts` 的规则定档：报告（够长、带标题 / 表格 / 代码块 / 几项列表，`text-form.ts` 只看形式）、每段最后一段话、提问、对话间消息、报错和授权、没办完的派单都是必显，在哪儿出现就在哪儿显示；相邻的过程合成一行折叠条。不要再加「第几段算总结」这种按位置的挑法，也不要让收尾、切段、用户发下一条改变摆法。新的「要人看」的东西加一条规则，不在 FoldedRun 里另写判断。面板工具的种类仍写在 `shared/panel-tools.ts` 的 `PANEL_TOOL_ROLE`（折叠行归总用）。
- 起因：cf842fd 起按「最后一次干活之后的第一段话」挑总结；用户 2026-12-02 报 3000 多字的对比报告前面多了一句预告、后面多了一次 `end_turn`，报告被算成「说明」折进了协调小行；同一对话里夹在派单和验收中间的汇报也被折了。更早一次（2026-11-09）是总结后接着派单被挤进折叠。
- 防线：`web/src/lib/fold.test.ts` 的不变量用例（任何设置下报告和最后一段话不在折叠里）和用户报的那次对话回放；`fold-dispatch.test.ts`；`scripts/ui/02b-subagent.mjs` 的派单行断言。

## 子对话、子任务的派单行做完了也不折

- 规则：新开 / 交回子对话、派子任务这几种派单行一直留在原位，做完了只把行尾胶囊换成「已完成」，不收进折叠（`fold-dispatch.ts` 的 `staysOut`）；后台命令、就地微改动还是办完才收。调用本身失败、旧记录里合成一行的群发照常收进去。
- 起因：8a6e9a0 按设计稿让做完的派单跟着折叠收起，用户 2026-11-09 要求「完成也显示在那个地方不折叠」。
- 防线：`web/src/lib/fold-dispatch.test.ts` 的 staysOut 用例，`scripts/ui/02b-subagent.mjs` 的「派单行-做完不折」。

## 运行中的子对话、子任务固定列在运行区

- 规则：还在跑、等你处理的子对话和子任务一律在输入框上方的运行区（`RunningNow`）固定列一行，带实时状态、去操作、终止；派单行在原位只写派单本身和状态胶囊，不把运行区那一行搬过去，运行区也不因为「原位已经画了」就跳过。
- 起因：8a6e9a0 让最新一轮的派单行就地画现场行、运行区跳过它们；派单行一被滚上去或回复后面接了别的卡片，底部只剩「等待你的下一条消息」，用户 2026-11-09 要求「运行中的子对话子任务还是需要在这个下面固定显示，参照原来的逻辑」。
- 防线：`runningRows`（`web/src/components/tasks/RunningNow.tsx`）不再接受跳过名单；`scripts/ui/02b-subagent.mjs` 的「父对话在跑时运行区列出子对话」。

## 不单独显示的消息也不能切断折叠，折叠行上别只写「其他操作」

- 规则：放行记录这类合并进别处显示、本身画成空的消息（`grantNotes().hidden`），在 `foldLayout` 里直接跳过，不当成「留在外面的一项」切断相邻的过程；以后再加「不单独画」的消息种类，也要在 `foldLayout` 里同样跳过。折叠行归总插件和别家 MCP 工具时按显示名写（「执行 Lua 5 次」），种类多了才把少的合成「其他操作」。插件工具请确认时认工具行，「还在执行」包括还没记耗时的调用（多数 CLI 的调用事件不带 running）。
- 起因：用户 2026-12-05 截图，DeepSeek 连续在 UE 里执行 Lua，每次自动放行都记了一条没挂上卡片的系统消息（`running` 匹配一条都没认上），页面把它们合成一行「自动允许 28 次」，但每条都把折叠切成一行「其他操作 1 次 · 思考 1 次」，几十行都要单独展开。
- 防线：`web/src/lib/fold.test.ts` 的「自动放行记录不显示，也不把相邻的过程切成一行一行」「别的工具按名字归总」，`server/grants/record.test.ts` 的「还没记耗时的插件工具也算在执行」。

## 没做成的不算做过：被拦下、报错的写文件不写「修改 xxx」

- 规则：把工具调用归总成「改了什么」的地方（折叠行、步骤的改动文件数、评审门禁的「改过没有」）都跳过 `failed` 的编辑，只计进「n 次失败」；工具行上不写 `+44`，写「没改成」。反过来，退出码不是 0 不一定是失败：`… | Select-Object -First 40` 取够行数就停掉前面的程序，退出码 255 但结果拿全了（`shared/shell/early-stop.ts`）。
- 起因：用户 2026-12-25 的真实对话：只读子任务写脚本被拦，折叠行显示「修改 find_chest.py」，用户追问「你改代码了？」。
- 防线：`web/src/lib/fold.test.ts`、`shared/review/edited-since.test.ts`、`shared/shell/early-stop.test.ts`。
