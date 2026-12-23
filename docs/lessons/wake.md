---
paths: shared/wake.ts, server/tasks/wake-conv.ts, server/tasks/peer.ts, server/tasks/child-messages.ts, server/tasks/budget.ts, server/tasks/state-sweep.ts, server/tasks/asks.ts, server/tasks/jobs.ts, server/tasks/conv-watch.ts, server/tasks/stuck-child.ts, server/tasks/run-settle.ts, server/tasks/merge/wake.ts, server/tasks/user-arrival.ts, server/tasks/run-asks.ts, server/tasks/bug-recheck.ts
---

# 面板替别人叫醒对话

## 叫醒只走 wakeConv，闸门装在它里面，来源必须写明

- 规则：面板替别人叫醒一个对话只调 `wakeConv`（`server/tasks/wake-conv.ts`），`by` 必填（`shared/wake.ts` 的 `WAKE_BY`）。规则只写在 `wakeHold`，事实由 `budget.ts` 的 `holdWake` 取：用户亲手停下（含执行位上刚按停止）、因用量上限停下、核对收成 `lost`、整棵树已超限（空闲的父对话不会被记成 budget，要现算）、发件的子对话自己正在停 → 不叫。随父对话停下的，父对话还停着就按父对话停下的原因算。`by: 'user'`（用户亲手点的）不拦，`by: 'parent'`（父对话交代的）只看超限。直接 `followUp` 只给用户自己的操作用，要写 `follow-up-ok: 原因`。
- 规则：挡下的内容不能丢。`wakeConv` 默认替它记进对话和收件箱（`inbox[].held`，下一轮单独一节交给 Agent），返回 `hold`；调用方有自己的去处（上报走 `noteParent`、催促到时再算）才写 `drop`，并且要看返回值。排着队等这一轮结束的（`followHeld`）、被停下时还排着的（`stashHeld`）同样过闸门。叫没叫、谁叫的、被什么挡住都在对话日志的「叫醒」。
- 规则：不经 `wakeConv` 又会开新一轮的（卡住重启、换人接手）自己先问 `holdWake`。预热着的 CLI 不算在执行（`live.prewarmFrom`），按预热前的状态判。
- 规则：叫醒前写进收件箱、消息用 `readTask` 现取的那份，落盘也用它（等过之后要重新取，见 `task-record.md`）；叫醒文案直接带上报错正文，不只说「在收件箱里」。
- 起因：先是 noteParent、messageParent 各写一份守卫且只认 `user`（复核 2bb92363），抽成 `holdWake` 让调用方自己记得先问；2026-12-23 复查发现后台命令结果、等的对话到了、代跑测试结果等七处没问，到用量上限停下的对话照样被叫起来接着花。靠调用方记得的闸门迟早漏，要装进唯一的入口里。
- 防线：`scripts/rules-check.mjs` 第 26 条（`scripts/lib/wake-check.mjs`）、`shared/wake.test.ts`、`server/tasks/wake-conv.test.ts`、`server/tasks/peer.test.ts`、`server/tasks/child-messages.test.ts`、`scripts/e2e/19-let-stop.mjs`。

## 计划挂着等父对话的请求，交出时就要叫醒父对话

- 规则：子对话给步骤挂上 kind `parent` 的等待后，`planStalled`、`reportChild`、idle-ask 都不会再替它推父对话，请求本身（`message_parent` 的 wait_fix）必须在父对话没在执行时 `wakeConv`；叫醒丢了（重启）或那一轮没回它，由定时核对（`state-sweep.ts` 的 `remindParent`）连看两次后提醒一次。新加「挂等待 + 发消息」的工具照这条检查。
- 起因：审计发现（df820f2 起）父对话空闲时修复请求只进收件箱，父子互等到用户介入；带了提问标记的还会被并进阶段汇报、永远交不出去。
- 防线：`server/tasks/peer.test.ts`、`server/tasks/state-sweep.test.ts`。

## 兜底收口把子对话落成停下后也要上报父对话

- 规则：任何把子对话落成 stopped 的路径都走 `reportToParent`，父计划里等它的那一步才会收口、该叫的父对话才会被叫醒；兜底模块的依赖（上报、提醒）写成必填参数，不写成可选回调（漏接线时 tsc 会报）。
- 起因：审计发现 ADR 0033 的定时核对只留了可选的 `settled` 又没接，孤儿子对话落成「已中断」后父对话一直停在等它。
- 防线：`server/tasks/state-sweep.test.ts`「子对话落成已中断后交给父对话上报」。
