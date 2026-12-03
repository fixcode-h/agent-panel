---
paths: server/tasks/run.ts, server/tasks/experience.ts, server/experience/learn.ts, server/plugins/runtime.ts, server/exec/plugin-run.ts, server/exec/run-wait.ts, server/plugins/task-modes.ts
---

# 一轮结束时要做的事挂在哪

## 「每轮结束都要做」的事挂 onTurnEnd，不挂 run 的收尾处

- 规则：对话每一轮结束都该做的事（学经验、核用量、推它接着做计划）挂在 `server/tasks/run.ts` 的 `onTurnEnd` 上；run 的收尾处（`finally` 那一段）只在进程真的退出时才到。保活的 CLI（CLI 定义 `keepAlive: true`，且对话页开着）回复完停在等下一句，run 一直不返回，挂在收尾处的事要等闲置回收才做，等到的往往已经不是「已完成」了。收尾处留一份只是为了接住不保活的 CLI 和工作流，排的动作要能重复调用（去抖、幂等）。
- 起因：53774d0 把经验学习改成「对话完成就学」，排的位置仍在 run 收尾处，保活的对话做完了一直不学（用户 2026-11-05 报）。
- 防线：e2e `03-chat`「保活的对话一轮结束就学经验，不等进程退出」。测保活路径要先报 `/presence`（有页面在看），否则进程不保活、测不出来。

## 按「一次 CLI 进程」挂的插件钩子，在保活进程上不是每轮触发

- 规则：插件的 `tools(run)`（含 `turnNote`）每次起 CLI 进程问一次、`onEnd` 在进程退出时调（`server/exec/run-finish.ts` 的 `afterProcess`）。保活的对话回复完停在等下一句，下一句进同一个进程，这两个都不会按轮来。要按轮拿说明、轮末收口的对话（清单 `taskModes` 登记的插件对话类型）由 `pluginTurnScoped` 关掉保活（`server/exec/run-wait.ts`）；以后再加「每轮都要」的插件钩子，先想清保活时怎么触发。
- 起因：7872e1a 加插件对话（onEnd 收口），云端实点 UI 设计发一句，回复完设计一直停在「改设计中」，画布只读。
- 防线：`server/exec/rpc/keepalive-next.test.ts`（pluginTurns 不保活）；实测要先报 `/presence`。
