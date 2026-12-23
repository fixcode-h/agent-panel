# conv-watch：对话之间的等待

- 状态：documented
- 职责：子对话登记「等别的对话到某个状态」（message_parent 的 wait）和派单时的先后（after），面板按对话状态盯着，到了叫醒或启动它
- 源码：`shared/conv-watch/`、`server/tasks/conv-watch.ts`、`web/src/components/tasks/WaitBar.tsx`
- 入口：`shared/conv-watch/conditions.ts`、`shared/conv-watch/register.ts`、`server/tasks/conv-watch.ts`、`server/panel-tools/child.ts`
- 关键词：等待、wait、watch、等别的对话、after、条件、叫醒、WaitBar、在等它
- 更新：2026-12-06

为什么这么定见 [ADR 0099](../../adr/0099-conv-watch.md)。

## 怎么用

- 加一种条件：`shared/conv-watch/conditions.ts` 的 `CONDITIONS` 加一条（`state` 看现在、`event` 只认登记之后），说法写进 `text.ts` 的 `condLabel`，英文进 `shared/locales/en/conv-watch.ts`。`message_parent` 的 `until` 枚举从注册表取，不用另改。
- 被等对话的样子只经 `targetView(task, convState)` 得出；服务端的 convState 来自 `liveOf`，不在别处另拼「做完了没」。
- 登记前的核对（认对象、死锁、件数、马上判一次）是纯函数 `prepareWait`，正式后端和演示后端都先调它。
- 收口一律走服务的 `settle`：结束这条、放开计划里 `PlanWait` kind `conv` 的那一步、叫醒（工具里还在等的直接交回）。

## 注意

- 记录只在等的一方（`Task.watch.waits`）。被等的一方不写；「N 个对话在等它」用 `waitersOf` 从列表摘要算（`taskSummary` 留着还在等的记录）。
- `then: 'start'` 的（after）由 `server/tasks/after-deps.ts` 启动，conv-watch 服务只管 `then: 'wake'`。
- 等待中的对话不会被「重启后恢复」自动接着跑（`restartUnfinished`），到了由服务叫醒。
- 等的一方自己停着（用户停下、到了用量上限）时，等到了也不把它叫起来，结果留在对话和收件箱里；用户在等待条上点的照常叫（`server/tasks/wake-conv.ts`）。
- 设置在 `Settings.convWait`，设置页 `ConvWaitGroup` 自己保存。
