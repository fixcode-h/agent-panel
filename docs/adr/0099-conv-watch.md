# ADR 0099：子对话等别的对话到某个状态，面板盯着、到了叫醒它

状态：已接受 · 2026-12-06

- 关系：沿用 ADR 0005 的 convState（状态只从这里判）、ADR 0067 第 5 节（一分钟内能等到的在工具里等到）；把 `create_conversation` 的 `after`（排在别的子对话之后）并进同一套数据。设计稿在项目文件 `designs/子对话等待其他对话-设计稿.md`，用户 2026-12-06 选「全部按推荐」。

## 背景

用户要求子对话能请父对话盯着某个对话的状态，到了通知它接着做，没到就一直等。以前子对话只能自己反复查（`list_conversations`）或者干等，父对话 AI 被叫起来转述也费 token、会漏；`after` 只能在父对话派单时排先后，子对话自己做到一半发现要等别人时没有办法。

## 决策

1. **面板按状态盯，不叫醒父对话 AI**：状态只认 convState；条件做成注册表 `shared/conv-watch/conditions.ts`（`done` 完成 / `merged` 合回 / `wrapup` 请求收尾 / `turn_end` 说完这一轮 / `idle` 停下来 / `needs` 等用户处理 / `failed` 失败 / `step` 计划某一步完成 / `report` 交下一封汇报）。加条件只加一条，服务不用改。不支持自然语言条件。
2. **不加新工具**：`message_parent` 加 `wait`（`targets`、`until`、`mode` all/any、`step`、`plan_step`、`timeout_min`）和 `wait_cancel`；带 `wait` 时消息不交给父对话，`text` 只当原因。工具挂 `waits`，登记后在工具里先等 `convWait.inlineSec` 秒（默认 30），等到了直接当工具结果返回。
3. **能等谁**：兄弟子对话、自己的子对话、上级。按 id、标题全等、标题包含认，认不准返回候选。等上级的「完成 / 合回 / 停下来」会死锁，登记时拒绝（`blocksAncestor`）；所有在等的记录连成图查环（`graph.ts`）。
4. **数据只记在等的一方**：`Task.watch.waits`（`shared/conv-watch/schema.ts`），在等的在前、结束的留最近 10 条。被等的一方不写任何东西，「N 个对话在等它」从列表摘要算（`waitersOf`）。计划里被卡住的步骤挂 `PlanWait` kind `conv`，到了退回进行中（`releaseWait`）。对话状态：`ConvFacts.watching` 算「等结果」，短词「等别的对话」。
5. **叫醒**：`server/tasks/conv-watch.ts` 挂在 `onTaskChange` 上（按被等对话去抖 300 毫秒），另有 60 秒兜底扫（超时、失败宽限期）。到了 / 等不到 / 超时 / 用户跳过或强制都用 `wakeConv` 交一句固定中文（`wakeLetter`），`panel: 'watch'`。对方失败先挂着，`convWait.failGraceMin`（默认 10 分钟）还没恢复才算等不到。默认不超时（`convWait.timeoutMin` 0）。面板重启时从盘上恢复，期间已经到了的马上叫醒。对话自己停着（用户停下、到了用量上限）时等到了也不叫起来，结果留在它的对话和收件箱里；用户在等待条上点的照常叫（`docs/lessons/wake.md`）。
6. **一个对话同时一件**（`convWait.maxPerConv` 默认 1），一件可以等几个对象。
7. **用户优先**：等待条（`WaitBar`）上有「打开对方」「已经好了，继续」（`forced`，信里写明以用户为准）、「不等了」（`skipped`）、「取消等待」（不叫醒）。用户在等待中发消息不撤等待，交给 CLI 的内容前面提醒一句；停止对话时它挂的等待一起撤掉。不弹授权卡：只是等，不改东西。
8. **`after` 并进来**：派单时的 `after` 存成 `then: 'start'`、`by: 'parent'` 的一条等待（迁移 0016 把旧的 `waitAfter` 换过来），判定用同一份条件；启动仍由 `server/tasks/after-deps.ts` 做。
9. **等不到只叫醒等的一方**，不另外写信给父对话；它要协调时自己用 `message_parent`（question）。

## 后果

- 子对话不再需要反复查状态，父对话不被转述叫醒；等待条、子对话栏、状态条「在等它」都从同一份记录画。
- 设置 →「常规 → 对话等待」可调四项；设置 →「组件」有 WaitBar 样张。逐条打勾的清单抽成共用的 `ui/condition-checklist`（等你操作的到达条件也用它）。
- 条件判定是纯函数，演示后端（web/src/lib/demo/demo-conv-watch.ts（已删））和正式后端用同一份。
