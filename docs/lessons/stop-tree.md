---
paths: server/tasks/keepalive.ts, server/tasks/flow-runs.ts, shared/plan/ask-first.ts, shared/plan/settle.ts, server/tasks/routes/actions/stop.ts, server/tasks/routes/conversation/resume.ts, server/tasks/quota-resume.ts, server/restart-interrupted.ts, server/exec/steering.ts, server/exec/parsers.ts, shared/task.ts, shared/engine/index.ts, shared/engine/helpers.ts, shared/run/stops.ts, web/src/components/tasks/**
---

# 对话停止、续接和「在跑」的显示

## 等不到执行收尾就收口并让出执行位，不能只写「不再等它」

- 规则：限时等一份执行收完（`endLive`、停止后）等不到时，走 `server/tasks/keepalive.ts` 的 `abandonLive`：杀进程、按停止（收尾的按完成）落盘、`release` 执行位、`abandon()` 让 `done` 结束；之后引擎收完也不写盘（`Live.orphaned`）。执行位留着不放，`runningConv` 就一直把消息交给这份没有进程的执行，排着的消息永远等不到「这一轮结束」。「停下没有」按进程判断：用户停止后名下 CLI 进程没了就是停下了（`watchStop`），不等引擎走完收尾。
- 起因：用户 2026-11-02 报「子对话完成后父对话再交代任务，子对话一直等待模型；停止再继续也不知道那条任务」——4fd28a6 给 `endLive` 加了限时，但超时后只是「不再等它」，执行位没让出来。
- 防线：`server/tasks/keepalive-endlive.test.ts` 的「强制停止后执行仍收不完」「用户停止后进程已经没了」。

## 连带停的一律记成 parent；没有进程在做的不转圈；CLI 自己的重试要显示出来

- 规则：停一棵对话树自上而下：先停发起的对话，再一层层往下，每层停对话本身，它的子任务和工作流跟着中断信号停、记成「被打断」（不用它们各自的终止开关，那会记成「已终止」、继续时接不上）；上面先停，它就不会处理下面停下的消息、也不会重派。随父对话停的子对话不再往父对话发「子对话停止」。子树里在执行或在等子任务的对话都走 `stopTask(kid, 'parent')`，不能只 `cancelWait`：只取消等待既不中断子任务，也不记停止原因，收口时会被当成用户停的，父对话继续时 `resumeKids` 不会拉起它。只有停在等下一句（`awaitingUser`）的只取消等待。收口的兜底原因写 `parent`，不写 `user`。等子对话停稳统一用 `settleBefore`，不各写一个更短的超时。
- 规则：`childIcon` 的转圈只给会自己往前走的状态；`unfinished`（计划没做完、分支没合回）只在 `cliAlive` 时转圈。需要「按状态」判断的地方（重启迁移 `restartInterrupted`）直接读 `childState`，不借图标。
- 规则：CLI 自己重试模型请求时一定要映射成 `notice`（kind `retry`）+ `retry_ok`，Claude Code 是 stream-json 的 `{"type":"system","subtype":"api_retry"}`；没映射的话界面只显示「等待模型」，插话也要等重试完。
- 起因：用户 2026-11-02 报「父对话总在等待模型、子对话的消息不处理」「子对话进程回收了还在父对话里转圈」「停了父对话子对话不停 / 再启动子对话起不来」；后两条里有 PR #152 的 `stopTree` 只取消等待、兜底原因写成 `user` 的问题。
- 规则：界面上「在跑」只给真的有人在推进的：对话停下后计划按暂停画（`PlanPanel` 的 `planPaused`），排着的子任务只在对话执行时进运行区（`helperShown`），图标不转圈；用户亲手停的对话不因为「名下还有东西在跑」藏「继续执行」。
- 规则：只写在提示词里的「不要重派」靠不住：被打断的子任务由 `spawn_agents` 强制，要么 `resume` 它，要么 `stop_subtask` 终止后再派。
- 防线：`server/tasks/keepalive-endlive.test.ts` 的「停父对话：在等子任务的子对话按随父对话停收口」；`shared/tasks/stage.test.ts` 的「运行区的子任务」；`server/engine-steps.test.ts` 的「有中断没做完的子任务时不能另派新的」；`web/src/components/tasks/child-line.test.ts` 的「独立分支还没合回」；`server/exec/parsers.test.ts` 的「Claude Code：网关出错时自己重试」。流程总表见 `docs/modules/server/README.md` 的「对话进程的生命周期」。

## 停下就是暂停：子任务只用 pauseUnit / cancelUnit 收，暂停的子对话不结算父计划的等待

- 规则：子任务、工作流节点停下只走 `shared/run/stops.ts` 的 `pauseUnit`（会接着做）或 `cancelUnit`（明确不做了），不在别处手写 `status` / `interrupted` / `apiWait`。子对话停下时父计划等它的那一步只有 `stopEnds`（归档、删除、被接手、`lost`）才收成失败；拉起子对话后用 `rearmKidWait` 恢复等待。继续执行时被打断的子任务由引擎 `resumePausedHelpers` 在原记录续跑。
- 起因：用户 2026-11-03 要求「停了再启动不新开，子对话、父对话复用」，梳理出随父对话停下的子对话被收成失败、拉起后做完叫不醒父对话（ADR 0042）。
- 防线：`shared/pause-unit.test.ts`、`shared/resume-kids.test.ts`；`scripts/e2e/09-subagent-runtime.mjs` 的「停下就是暂停」「被打断的子任务由面板接着跑」。

## 用户结束一次运行要一次收全，收全了也不能替他往下推；「结束了没有」只问 flowOver

- 规则：结束工作流运行（`closeFlow`）除了把没跑的节点标跳过，还要把 `flowRun.phase` 改成 `cancelled`、运行记录（`task.runs`）收成停止、节点上的「等确认」清掉、给发起它的对话写信、把它计划里等这次运行的那一步收口。只改其中一样，按阶段判断的地方（待你决定、已暂停、重启）和按节点判断的地方就各说各的。界面和服务端判断「这次运行还会不会往下走」一律用 `shared/flow/index.ts` 的 `flowOver`，不单看 `flowClosed` 或 `phase`；真的又跑起来时清掉 `flowClosed`。改了结束时记哪些字段，旧记录同一个提交里写迁移（`0024-ended-runs`）。
- 规则：用户亲手喊停一件事，面板不能接着推它后面的步骤：后面多半是推送、合并，收不回来。计划停在「先问用户」（`shared/plan/ask-first.ts`），推步骤、每轮提示、end_turn、重启恢复都只问 `askFirst`；用户发话（发消息、答提问、点继续）解除，那次运行又接着跑也解除，没能交给 Agent 的放回去。「不催着修」和「可以往下做」是两件事：标成跳过只解决了前一件。
- 规则：判断「用户发话了」看是不是他本人在这件事上开的口、话有没有真的交到 Agent 手上，不看走了哪个接口。面板自己调「继续执行」（到点、重启后自动继续）带 `auto: true`；同一个接口上失败后的「重试」、重启后的「全部继续」只是把没跑完的一轮跑完，也不算（只认他自己暂停又点继续）；点「审查改动」带 `review`；排到下一轮、没建起来的话不算，交出去那一刻才记（`heardUser`）。给已有接口加「顺带解除某个停点」时，先 `grep` 谁还在调它，面板自己调的都要分出来。
- 规则：开了口不等于同意往下做，面板又不读他说了什么：解除以后到 Agent 动计划之前（`justHeard`），每轮提示、中途提醒、收尾、重启恢复只说「按他说的做」、合起来只问一次，不点名下一步（`shared/drive.ts` 的 `planAsk`）。只有他点了「继续执行」才照常推。
- 规则：等的结果是「失败」还是「用户喊停」记在那条等待上（`PlanWait.stopped`），不靠收口那一次的参数：同一步挂着几个结果时先后到，后到的那次会把前面的原因盖掉。收口只走 `shared/plan/settle.ts` 的 `settleItem`。
- 规则：给 Agent 的信里写「改动在哪、怎么处理」要按实际情况分：独立分支的、直接改在它目录里的、只读的说法不一样，做不到的事（没有分支却叫它放弃）不写。
- 起因：2026-12-23 合并后点测（305db1090 之后）：结束暂停的运行后，卡片说「流程没有停下等你」、发起它的对话显示「已暂停 · 重启」、点了报错、计划一直等。a870f44fe 把那一步标成跳过，独立评审又查出：面板当场推着父对话去做收尾的推送，信里还叫它「放弃分支上的改动」，而改动就在它自己的目录里；两个运行挂同一步时又回到「需要修复」。
  fae953ba6 加了停点，解除却挂在 `/resume` 接口上：额度恢复、重启后自动继续调的是同一个接口，等于替用户解除，之后一直催着推送合并；用户只问一句「改了哪些文件？」、点「审查改动」也一样。
- 防线：`shared/plan/ask-first.test.ts`、`server/tasks/awaiting.test.ts` 的「用户结束了一次运行」、`server/tasks/ask-first.test.ts`、`server/tasks/let-stop.test.ts` 的「只回了一句」、`server/tasks/flow-ask.test.ts` 的「暂停以后点「结束流程」」「结束以后…」、`shared/pause-unit.test.ts`、`shared/flow/run.test.ts`、`server/migrations/migrations.test.ts` 的 0024。

## 停下以后才到的结果不交回、不标执行中

- 规则：中断信号发出后，子任务的进程、后台等待还会晚几十毫秒到几秒才真的结束。凡是「等到了就接着写对话、标 `working`」的地方，等到以后先问这一轮收完没有（对话里用 `shared/engine/helpers.ts` 的 `turnOver`），收完了只收口计划、不写消息、不动状态。开始等之前也要先看信号：已经断了的信号不会再触发 `abort` 监听。停止接口遇到「没有执行、记录却写着执行中」要当场收口，不能直接返回成功。
- 起因：用户 2026-12-25 报「点了停止还这样」：子任务的 CLI 比对话晚约 70 毫秒退出，结果照常交回，`working` 又变回 true，之后怎么点停止都没反应。
- 防线：`server/tasks/stop-late-helpers.test.ts`。
