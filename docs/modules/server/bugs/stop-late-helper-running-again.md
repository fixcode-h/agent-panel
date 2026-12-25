# 等子任务时点停止，停下后又变回执行中

- 状态：已修复（`server/tasks/stop-late-helpers.test.ts` 通过）
- 症状：对话在等子任务时点停止，停止按钮变不回来、输入框仍写「执行中也可以输入」，对话末尾还冒出一行「子任务结果 1 个子任务交回了结果」
- 入口：`shared/engine/helpers.ts` 的 `settleHelperBatch` / `turnOver`，`shared/engine/index.ts` 的 `helperGate`，`server/tasks/routes/actions/stop.ts` 的 `settleLeftover`
- 根因类型：停止后才到的结果照常处理（没有判断这一轮已经收完）
- 模块：`shared`（`shared/engine/helpers.ts`、`shared/engine/index.ts`）、`server`（`server/tasks/routes/actions/stop.ts`）
- 关键词：停止、停不下来、停止按钮、执行中、子任务结果、交回、working、等子任务

## 根因

1. 点停止后对话先收完、记成「已停止」；子任务的 CLI 晚几十毫秒才退出（用户那次约 70 毫秒）。
2. 引擎里挂着的「等这批子任务」这时才等到，照常把结果写进对话，并把 `working` 又标成 true。
3. 这时已经没有执行在跑，没人会再把它收掉；再点停止，接口发现没有在跑的，直接返回，状态还是执行中。

## 修复

- 引擎记下「这一轮收完了」（`turnOver`）：之后才结束的子任务不再交回、不再标执行中，只把计划里等它的那一步收口。没做完的子任务留着，继续执行时在原记录里接着跑；已经做完但没交回的，续接说明里告诉对话去取。
- 等子任务的闸口开始等之前先看停止信号，已经断了的马上返回。
- 点停止时发现没有在跑的执行、记录却还写着执行中，当场按用户停止收口。

## 防线

- `server/tasks/stop-late-helpers.test.ts`；教训 `docs/lessons/stop-tree.md`「停下以后才到的结果不交回、不标执行中」。
