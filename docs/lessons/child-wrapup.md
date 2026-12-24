---
paths: server/tasks/merge/**, server/tasks/children/**, server/tasks/run.ts, server/tasks/helpers.ts, server/orch-mcp.ts, server/exec/worktree.ts, server/exec/worktree-status.ts, server/no-push.test.ts, server/tasks/routes/conversation/merged-kids.ts, shared/turn/undone.ts, web/src/components/tasks/Worktrees.tsx, shared/plan/index.ts
---

# 子对话收尾和独立分支

## 必备的收尾步骤不跟着版本管理方式变

- 规则：评审、测试记录、交接要点、父对话验收、做完没请收尾的提醒是交付的必备步骤，Git 独立分支、共用目录、P4、没有版本管理都要做；版本管理方式只决定最后一步是合回分支（`merge`）、分 changelist（`p4`）还是直接验收（`deliver`）。新加按 `isolated()` / `isP4()` / `isGit` 分叉的代码时先问：这一支是不是把必备步骤也一起跳过了；门禁、提醒按「改没改文件」（`task.changes`）判，不按有没有分支判。状态也一样：独立分支有「没合回」，共用目录就要有对应的「没收下」（`shared/children/unaccepted.ts`），只加一边的话另一边会走到「已完成」。
- 起因：用户 2026-10-31 报 P4 项目的子对话改完代码不评审：`submit_merge` 只开给独立分支，P4 的收尾是 Agent 自己标完成，评审门禁、交接、父对话验收全被跳过。后来补了提醒（到 6ca807e69 为止），状态没跟着补：催过一次再停下，父对话收到「已完成」，改动没人看过（2026-12-23）。
- 防线：`shared/plan/index.test.ts`（每种版本管理组合的子对话都落到 `panelWrap`）、`shared/children/unaccepted.test.ts`、`server/tasks/children/unaccepted.test.ts`、e2e `04-subagents`「共用目录的子对话」。

## 面板的提醒不能把用户停下的对话又推起来

- 规则：一轮结束时面板推对话接着做（`nudgeMerge`、`nudgePlan` 这类）之前，先看这次是不是被叫停的（`live.stop` / `stopReason`：用户暂停、父对话收尾、归档删除），是就不推；页面切走、闲置回收照常推。用户在卡片上放行过、或关掉了「没做完不收尾」的也不推，只问 `server/hooks/keep-going.ts` 的 `stopFree`（和结束前钩子同一个判断）。
- 起因：同一次改动里 e2e 保活子对话那段，按了停止后面板的收尾提醒又开了一轮，任务一直停不下来。
- 防线：e2e `04-subagents`「保活的子对话跑完一轮」、`19-let-stop`。

## 对话的独立分支不推远端，标记完成就删

- 规则：子对话的 worktree 里给 CLI 和后台命令都带 `noPushEnv`（`pushInsteadOf` 指向不存在的协议），用户明确要求才由父对话推当前分支；子对话标记完成时删掉它的 worktree 和分支，还有没合回的改动就拒绝，其余条件见下一条。
- 起因：用户要求「对话的 worktree 不能推送到远端」「子对话标记完成就删除对应的 worktree」。
- 防线：`server/no-push.test.ts`、`scripts/e2e.mjs`。

## 合并成功不等于做完了：置完成和删 worktree 必须过同一套「彻底完成」判定

- 规则：`shared/task.ts` 的 `childFlowOf` / `childHolds` 是唯一判定，置 `resolved`、回收独立分支、面板阶段和转圈都读它；任何路径（合并成功、一轮结束、后台命令结束、面板或父对话手动标记完成）都只走 `server/tasks/children/complete.ts` 的 `advanceChildTo`（第 4 步置完成 → 第 5 步上报父对话 → 第 6 步列表刷新），顺序和幂等由 `shared/task.ts` 的 `advanceChild` 管，不许直接调 `removeWorktree` 或写 `resolved`；条件不满足就保留目录和分支并把 `childHoldText` 的原因显示给用户。用户显式「删除独立分支 / 丢弃」照旧直接删。
- 起因：合并本改动的那次提交（2026-10，子对话 worktree-ed7cb8cc）——用户报「还有后台命令、计划没完成就被标成已完成」，worktree 也跟着被删了；后来用户要求完成状态只能单向流转，父对话不许跳步直接改子对话的最终状态。
- 防线：`shared/children/flow.test.ts`、`shared/tasks/stage.test.ts`、`server/exec/worktree.test.ts`。

## 等子对话的步骤只由面板标完成；子对话收尾只走 submit_merge

- 规则：计划里挂着等待（子对话、后台命令）的步骤，Agent 自己标完成不算，面板在结果推回时标；父对话开子对话、交消息没写 step 时挂在正在做（或在等）的那一步。独立分支里的子对话不派「版本控制」收尾（`spawn` 直接拒），自己或子任务 `git merge` 过去后计划停在「合回」时也要提醒它 submit_merge。finish_child 每条出口都由 syncParentPlan 刷新父计划。
- 起因：2026-10-24 父对话把子对话的计划抄进自己的计划一口气标完成，界面显示「计划已完成」；子对话的工具搜索没找到 submit_merge，派「版本控制」直接合进 dev，分支已合进去所以面板不提醒，子对话在收尾卡了 13 分钟。
- 防线：`shared/plan/index.test.ts` 的「还在等子对话的步骤」「刷新计划」；`scripts/real-cli/pi-handoff.mjs`（真实 Pi + 模拟模型，不进 CI）。

## 状态字段是记录不是事实，判据按实际情况算

- 规则：`task.worktree.state` 只记面板自己走过的动作（合并、丢弃），分支被手动删掉或 `submit_build` 合完清掉后它可能还停在 `active`。判「合没合回原分支」在 `worktreeStatus()` 里按 `ahead`/`dirty` 算（分支已经不存在时按 `state` 兜底），`merged`、合并按钮和界面上的数字都从这一个判据出来，不要一处看 `state`、一处看数字。页面上要说「合没合回」的地方都用 `useWorktrees` 的那一份（会话栏「状态」也是，2026-12-23 以前它只看 `state`，点完「合并」绿勾出来了还写「改动还没合回」）。
- 起因：分支已经通过 `submit_build` 合进原分支、分支也删了，`state` 还是 `active`，`ahead`/`dirty` 都是 0 却算出 `merged: false`，界面显示「未合并到「…」：」后面空着，还挂着没用的合并按钮。
- 防线：`server/exec/worktree-merge.test.ts` 的「分支已经删掉时」用例；`shared/tasks/diagnosis.test.ts` 的「合没合回按 git 查到的说」。

## git 没读出来不等于「没有」：删东西之前的查询失败要抛错

- 规则：决定删目录、删分支、标完成的 git 查询，退出码不对（含超时的 `null`）一律抛错，不拿 0、空字符串、「分支不在」顶替；`rev-parse --verify` 只有退出码 1 才是没有这个分支，而且要先看 `killed`：Windows 上超时是 taskkill 结束的，退出码也是 1。`status` 写明 `--untracked-files`，不照用户的 `status.showUntrackedFiles` 走，否则新建的文件一个都看不到。主仓库的查询走 `worktree-status.ts` 的 `gitRepo`。调用方接住后保留东西、把原因显示给用户，也不改已有的完成状态。查到了也要看查的是不是全部：目录停在分离 HEAD 时，提交不在分支上，只数分支会漏；.git 断了只说明 git 用不了，不说明目录里没东西。删除函数返回的「没删掉的原因」要有人看，不能一律当删掉了。只为看清状态的步骤不改暂存区：变基停在冲突上时先 `git add -A` 再判断，会把没解决的冲突标成已解决（21505b98e）。
- 起因：2026-12-23 代码检查时用真仓库复现，索引写坏或 `git status` 超时时 `worktreeStatus` 得出 `merged: true`，收尾把没提交的改动连目录一起删；定时清扫那一路早就单独修过，这一路没跟着改。同一天复查又找到几处同类的：分离 HEAD 上的提交被当成没有新提交、主仓库挪走后断链的目录直接删、「删除独立分支」没删掉也标已删除、一键删除对话查不到就当没有独立分支。
- 防线：`server/exec/worktree-status.test.ts`、`server/tasks/worktree-unreadable.test.ts`、`server/tasks/flow-finish.test.ts`、`web/src/lib/worktrees.test.ts`。

## 「停下了」「合回了」都不等于「做完了」：收口前先看是不是又开工了、是不是失败了、验收记没记下来

- 规则：一轮结束后的收口、上报要查 git、读盘，等结果回来时常常已经接着做了：用 `server/tasks/read.ts` 的 `turnAgain` 再看一次，执行位占住了还在启动也算忙（只看 `working` 会漏掉启动那一段）。子任务交回结果、接着交给 CLI 的那段也要标 `working`。执行失败的不自动收口：刚开好分支、一行没改就失败时，分支和原分支一样，按 git 看就是「合回了」。父对话收下时子对话还在一轮里的，要存一个标记（`task.child.accepted`）等它说完再收：独立分支能靠 git 认出来，共用目录没有别的地方记着。这个标记只对收下的那一刻作数，之后又改了就要清掉，三条路都要想到：再请收尾被退回、再请收尾过了门禁（要等父对话再收一次）、没再请就停下。只清了退回那一条的话，另外两条照样凭它标完成，父对话再收时只看到「已经完成了」（2026-12-23 页面点测和评审发现）。
- 规则：上报时正在合并、正在收口（`completing`）的，或者查 git 这段时间里已经收完的，不报：目录删到一半时 git 读不出来，会按「没合回」算。
- 规则：一轮进行中调用的面板工具要用改动清单（`task.changes`）做判断时，先补到现在（`server/tasks/merge/fresh-changes.ts` 的 `catchUpChanges`）：清单写文件后隔 1.5 秒才刷新，用命令改的文件要到一轮结束才记上。
- 起因：2026-12-23 云端 e2e 偶尔失败，加压并行跑才复现：子对话刚开好分支 CLI 就退出，被标成已完成、目录删掉；共用目录的子对话在说最后一句话时被验收，之后一直不标完成、文件认领也不放；两段执行之间父对话误收「已完成」「未完成」；刚合完又收到「还没请你收尾」。共用目录的子对话按评审意见刚改完就调用 submit_merge，清单还是空的，被当成没改过文件，没评审就收了。
- 防线：`server/tasks/child-turn-end.test.ts`、`server/tasks/child-report.test.ts`、`server/tasks/merge.test.ts`、`server/tasks/worktree-unreadable.test.ts`、`shared/engine/turn.test.ts`。偶发失败先并行加压复现（几份分片同时跑），不要当成用例抖动重跑过去。

## 按「合回了」「做完了」往下走之前先问 undoneSince：改动撤光了，看着和合回去一模一样

- 规则：从没收下（合回）过、改动又被用户撤光的子对话，分支没有要合的，也没有没收下的文件。要记合回时间、收口、删分支、放行排在后面的、标父计划那一步、拉起被打断的、替父对话收下、给父对话写续接说明的，都先问 `shared/turn/undone.ts` 的 `undoneSince`（父对话收不收、父计划怎么写用 `needsRedo`），不在各自的地方补一个判断。列表里的那份（`childrenOf`、`list`）没有改动记录，要读完整的对话再问。
- 规则：新加一处「做完了就接着往下」时，独立分支和共用目录、用户点「撤销」和「撤回到前面」、父对话自己继续和用户点「继续执行」、子对话又说了一句没改东西，都走一遍；撤光以后的几条路也要走：又重做完了、重做到一半被父对话停下 / 面板重启 / 用户单独停掉、撤之前已经请过收尾。
- 规则：问之前先用 `countedTask` 读：一轮改了什么说完以后才记进消息，直接 `readTask` 看到的还是上一轮的样子。「撤光了没有」不逐轮看记录猜：记录里混着用户改的、改了又改回去的，用户撤完那一刻按实际内容对一次、记下时间（`child.undoneAt`），以后只看那之后的。
- 规则：一种新状态会让哪些「已经提出来的请求」落空（收尾请求、催过的提醒），认出这种状态时一起作废；只在收的那头拒绝，推的那头不知道，会一直推着去做一件做不成的事。
- 规则：判断「什么都不剩、可以删」之前，先确认看的就是要删的那份：独立目录可能没停在这条分支上（用户让出来在别处提交），子仓库里没提交的在主仓库的比较里看不到。认不准就不删，让用户自己定。
- 规则：没交东西就收掉的，不能记成别人会读成「做完了」的状态：计划标跳过、信里写清没有交付，父对话提示词里的子对话列表、分支列表、失败停下的也一样，逐个看过。再把它叫起来的每条路（发消息、交给还停着的进程、继续执行、重试、额度恢复自动继续、压缩、页面上「重新打开」）都要把这个标记清掉、分支改回能重建的状态：放在开跑的那一处统一做，不在各个入口补，不然它重做完、合回了还说「没有交付」，或者直接改到父对话的目录里。
- 起因：45a406b53 只在认出合回（`noteMerged`）那一处判断，50fb42c69 的父对话继续、共用目录的撤销、子对话又说一轮后的收口都没问：没交出东西的子对话被标成已完成、删掉分支，还告诉父对话「活做完了、不要重做」（2026-12-24 评审查出）。5e76bb0d7 提出共用判断以后只想着「撤光了、停在那里」：重做完没等记录写完就问，照旧报「等它重做」、没人催合回；重做到一半被打断的，父对话继续时不再拉起；请过收尾的，父对话一直被推去收、收又一律收不了（同一天复核查出）。5233b01f8 把收掉的分支改记成 `merged`、再叫起来时照旧记「已了结」：分支列表写「已合并」，再重做又撤光说成「交付完了」，页面上「重新打开」没清标记，合回以后父计划仍标跳过（同一天复核和页面实点查出）。c495143e8 改记成 `discarded`，只在发消息和「重新打开」两处改回来：继续执行、到点自动继续不重建分支，直接在父对话的目录里写文件（同一天实点查出）。5aaf5a7f4 让点过「解决」的到点不再自动继续，却没把排着的那次等待清掉：又重新打开、面板重启后自己接着改（同一天实点查出）。「不做了」就把已经排上的事一起作废，不只在到点时拦。
- 防线：`shared/turn/undone.test.ts`、`server/tasks/routes/actions/undo-merged.test.ts`、`server/tasks/child-turn-end.test.ts` 的「撤光的子对话又说了一轮」、`server/tasks/before-end.test.ts`。

## 新加一种「没做完」，收口、上报、列表、会话栏、顶层对话五处一起过

- 规则：给 `childFacts` 加一项「还没做完」的事实（例如 `diagnosisLeft`）时逐处核对：一轮结束的自动收口（`settleChildWorktree`）会不会先把它标完成、删掉目录；上报的去重键（`reportKey`）在它停第二次时变不变，不变就要像「只剩合回」那样数次数、封顶；`childState` 和 `childWord` 是不是读同一个判定；顶层对话也走 `diagnoseTask`，该不该算；没做完的说法是不是还写着「改动还没合回」。
- 规则：动手时就清掉的提醒（复看派出去清掉「要修」）要有写回来的路：失败、被停掉、没结论都算没办成，重启来不及写回的由下一次检查补上。
- 起因：0b1b29ca1 只改了上报和列表，独立分支没改文件的诊断子对话照样被标完成，停第二次父对话收不到；a8a842383 只清不写回，复看失败后计划里只剩一条没有说明的「进行中」。
- 防线：`server/tasks/child-turn-end.test.ts`、`server/tasks/child-report.test.ts`、`shared/tasks/diagnosis.test.ts`、`shared/engine/turn.test.ts`、`shared/plan/review.test.ts`。
