# server · 每轮改动卡片与撤销

[server 模块](README.md)的子页面：对话每轮的改动记录和撤销。模块的状态块、`server/tasks/index.ts` 拆分表、入口、依赖和回归验证见 [README.md](README.md)，Bug 记录见 [bugs.md](bugs.md)。

2026-10-31 从 `README.md` 原样挪出（文字没改），各条的日期和结论以当时为准。

## 每轮改动卡片与撤销（2026-10-31）

对话每轮总结下面的「已更改 N 个文件」：`TaskMessage.turnChanges` 存，`web/src/components/tasks/TurnChanges.tsx` 画。怎么记按项目分两种，`server/turn/track.ts` 在一轮开始时选；差异、撤销都经 `server/turn/spans.ts` 按段的编号分过去，用的地方不用管是哪一种：

- git 项目：开始、结束各拍一张快照，`server/turn/changes.ts`，见下面几条。
- 不是 git 的项目（P4、SVN、没有版本管理）：Agent 改文件前后各留一份原始字节，`server/turn/keep/`，见「不是 git 的项目」。

git 项目的快照：

- runner 在对话自己的一轮开始时用 `gitSnapshot` 给工作区拍快照（不碰暂存区和提交，从真正的暂存区拷一份起步，只重新读改过的文件），`endTurn` 时再拍一张，差就是这一轮的改动，挂在这一轮最后一条有正文的回复上。被停下、出错的一轮在进程收尾时照样记。
- 范围：用户的新消息重新拍起点（空档里用户自己改的、子对话合进来的都不算）；子任务、计划交回结果后接着做的一圈（`AgentCall.carry`、runner 里等子任务时收到的消息）沿用上一圈终点，子任务和工作流节点在空档里改的算进来。子对话合回这个目录的那一下（`children.ts` 的 `integrate`、`mergeWorktree`）用 `aroundMerge` 切掉，一轮可能因此有几段 `spans`。父对话在这一轮里验收了共用目录的子对话，从那一刻起也另开一段（`cutTurnChanges`），收尾门禁靠它认验收之后又改了什么（`filesSinceAccept`）。
- 撤销（`POST /tasks/:id/turn-revert`，`undoSpans`）：每个文件从现在的内容按从后往前撤每一段；现在就是改完的样子直接换回；现在已经是某一段改之前的样子（先单独撤过这个文件、用户自己还原过），或者比更早几轮（`shared/conv-changes.ts` 的 `earlierSpans`）还早、就是对话开始时（`baseRef`）的样子，就不用再撤；之后又改过就用 `git merge-file` 三方合并只撤这段；改到同一处、二进制、新建后又改、删掉后又建回都算冲突，有冲突时一个文件都不写，把冲突交回页面。内容按 `cat-file --filters` 取，Windows 的 autocrlf 不会让每一行都对不上。对话正在回复、或有节点 / 子任务在跑时拒绝。快照树没有引用，过了 git 的清理期限（默认两周）就撤不了，会报「改动记录已经被 git 清理」。
- 卡片先看哪一段（`shared/conv-changes.ts` 的 `firstScope`，2026-12-23）：默认看这一轮，这一轮没改文件时看整个对话；这一轮改过、已经撤掉的仍停在这一轮写「已撤销」，不跳去整个对话。
- 每轮的起点、切段和终点存进任务数据（`Task.turnTrack`，分析稿 A10）：面板重启后内存里没有这个对话时，存着的那一轮还开着（`open`）或这一轮接着上一轮做，就从存着的起点接上，进行中那一轮照样有卡片。重启打断的那一轮如果之后是用户发新消息接着的，两段改动合成一张卡片（用户这段时间自己改的也会算进去）。同目录别的对话的归属登记（`server/turn/owners.ts`）仍只在内存里，重启后那一轮不剔除别人的文件。

## 不是 git 的项目：改前留底（2026-12-23）

为什么这么定、上限、和快照的关系见 [ADR 0112](../../adr/0112-kept-turn-changes.md)。

| 文件                                     | 做什么                                                                                                                  |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `server/hooks/turn-files.ts`             | 工具前后钩子：编辑工具点名的文件、命令里看得出要动的文件，改之前留底                                                    |
| `server/turn/keep/ledger.ts`             | 正在记的这一轮：每个文件的首尾、几个对话轮流改时分成几步；评审（`markKept`）、验收（`cutKept`）时断开，之后的每一步     |
| `server/turn/keep/store.ts`              | 存在 `<数据目录>/tasks/files/<对话 id>/turn-files/`，上限（单个 2 MB、一个对话 64 MB）和清理（归档 1 天、没动过 30 天） |
| `server/turn/keep/commands.ts`           | 命令行改了哪些文件：P4 里打开着的、命令里写着的路径、目录监听（只有 P4，Windows / macOS）                               |
| `server/turn/keep/missed.ts`             | 钩子没到时的退路：看到调用时读的和 P4 库里一字不差才信，已经写完的照样列出                                              |
| `server/turn/keep/undo.ts`、`p4-undo.ts` | 撤销：三方合并、按字节写回、P4 的签出和变更列表跟着回去                                                                 |
| `server/turn/keep/read.ts`               | 差异、行数、某一轮之前的内容（`keptBefore`）                                                                            |
| `server/turn/keep/since.ts`              | 某次评审之后这个对话又改了什么（`markReview` / `keptSince`），收尾门禁和复看的差异都用它                                |
| `server/turn/keep/p4-pending.ts`         | 命令、用户动过的文件在 P4 里算不算数：签出着、和库里不一样、不在库里、一样、还原掉了                                    |

- 没有留底的（`TurnChanges.unkept`：命令行改的、二进制、太大、到上限、没赶上）照样列在卡片上，看不到差异，撤销时不动，撤完在 `left` 里告诉用户是哪几个。
- 右栏「本对话改动」、`/diff`、`/revert` 都按 `shared/conv-changes.ts` 的 `changeList` 认有哪些文件：`Task.changes` 只记 CLI 报的写文件，命令改的按每轮的记录补上，撤掉的、改了又改回去的去掉。单独撤一个文件时在算到的那几轮记 `TurnChanges.undone`（git 项目也记），卡片、右栏都不再列它；之后又改了它，差异和撤销只算后来的几段（`fileSpans`）。这一轮动过、最后又改回去的记一条 `files` 为空的 `turnChanges`，不然消息里只剩改文件的工具调用，看着像还没记上。
- 撤掉了什么记两处：消息里（`revertedAt`、`undone`）给界面和清单用，留底里（`Step.undone`）给评审、收尾门禁用。「更改」清单、评审从工具调用推「这个对话改过哪些」时都要减去撤掉的（`server/own-changes.ts` 的 `undoneFiles`、`since.ts` 的 `keptLeft`），git 项目也一样：以前撤掉以后别的对话又改了同一个文件，会算回这个对话头上。一轮里还剩哪些改动（撤光了没有、收下以后又改了没有、同目录提醒）都问 `shared/turn/left-files.ts` 的 `leftFiles`，不各自判断 `revertedAt`：一个个撤光的和撤了整轮的一样。
- 一次撤一批文件时，每个文件只撤记着改过它、没单独撤掉过的那几段（`fileSpans`）：git 的快照拍整个目录，别的轮里别的对话改的也在里面。撤销写文件的那几下不算同目录里正在做的别的对话改的：git 项目用 `aroundMerge` 切掉（和合并一样，不切撤的这个对话自己），留底用 `touchedByUndo` 登记。
- 「有没有记录」按轮算（`recorded`）：执行中插进来的、还排着的用户消息不是新的一轮，排着的从 `delivery.at`（开始处理）那一刻起才是；没改成的编辑不算又改了。
- 撤销的返回（`/revert`、`/turn-revert`、`/conv-revert`、`/rewind`）可能带 `left`（没动的）、`note`（P4 那边没跟上的原因）和 `resolve`（P4 里同步过别人的新版本、还没 resolve 的：已经撤了，签出留着，提交前要用户先 resolve），页面用 `undo-toast.ts` 弹出来。
- 测试：`server/turn/keep/keep.test.ts`（不起服务器）、`keep-p4.test.ts`（真的 p4d）、`server/tasks/routes/actions/kept.test.ts`、`undo.test.ts`（接口）、端到端 `scripts/e2e/22-p4-turns.mjs`。评审之后又改了什么在 `since.test.ts`、`since-p4.test.ts`、`scripts/e2e/23-p4-review.mjs`。

## 开着对话页时的撤销和撤回

开着对话页，一轮说完以后 CLI 进程还留着等下一句，任务的 `status` 一直是 `running`。能不能撤只看 `taskInTurn` / `restingTask`（`shared/tasks/resting.ts`，页面和服务端同一条，三个撤销接口共用 `revert.ts` 的 `undoTask`）：在说话、停下等子任务、有步骤在跑才不行，改动卡片的「撤销」这时也是灰的。撤文件不动进程；撤回、分叉、审查先把等着的进程关掉（`closeWaiting`），下一轮再续接会话。

卡片是一轮收尾时补到消息上的：`messageStamp`（`shared/task.ts`）算进了 `turnChanges`（文件数、撤销和合回的时间），推送和落盘才知道它变了。给消息加会在事后补上的字段时要一起加进去。

## 子对话已经合回父对话的几轮（2026-12-23）

子对话的独立分支合回以后、收掉以前，在子对话里撤只撤得到分支里那一份，父对话目录里的还在。所以合回去的几轮不在这里撤，三个撤销接口、连文件一起撤的 `/rewind` 都回 409 和同一句话（`mergedBackText`），页面上改动卡片的「撤销」换成「已合回父对话」、点了去父对话，单文件差异窗口的「撤销改动」换成同一句话，撤回确认框写明这几个文件撤回后还在。合回之后又改出来的照样能撤，只撤到合回时的样子。

- 哪几轮合回去了记在那一轮上（`TurnChanges.mergedAt`，`server/tasks/merge/merged-turns.ts` 的 `markMergedTurns`），不在对话上记一个时间：合的时候可能还有一轮在跑。记的地方就是已有的那几处：点「合并」和查分支状态认出合回（`afterBranchMerged`）、`finish_child`（`afterMerged`）、子对话一轮结束查分支（`advanceChildTo`）；分支收掉以后又继续、重新开分支时补记（`markRebuilt`）。撤之前再问一次 git（`askMerged`），父对话、用户自己 `git merge` 的也认得出来。
- git 说「没有要合的」不等于合过（几轮改动互相抵消、改完自己还原）：和这几轮之前的样子比过，确实有文件进了分支才记。
- 算不算由 `shared/turn/merged-back.ts` 的 `undoable` 一处判，页面和服务端都用它。分支收掉以后（`worktree.state` 不是 `active`）子对话的目录就是父对话的目录，撤的就是父对话里那份，照常能撤；撤销过的照旧是「已撤销」；顶层对话不受影响。
- 单个文件（`/revert`）合回过的恢复到上次合回的提交（`undoRef`，和原分支最近的共同提交），不是对话开始时。合回过没有由 `mergedOnce` 判，菜单上的字（`fileMerged`）也看它：带记号的那几轮被撤回、重新生成截掉了，或者是没有这个记号的旧版本合回的（只有 `Task.mergedAt`），一样只退到合回时的样子。
- 合回以后用户在原分支上把合并退掉了（`git reset`），记号跟着去掉（`merged-turns.ts` 的 `forgetLostMerge`，查分支状态、撤之前问 git 时顺手看）：只在分支上没有一个提交还在原分支里、这几轮碰过的文件在原分支上和父对话目录里都是这几轮之前的样子时才去，否则留着。只退掉最近一次合并、子对话自己合过原分支的认不出来，照旧写「已合回父对话」。

### 撤回时截掉的几轮（2026-12-24）

撤回、重新生成把消息截掉，记在上面的改动、合回和撤销的记号就没了。子对话的这些还要用来判断合没合回过、还剩什么没收下、是不是撤光了，所以撤回时把截掉的几轮留在 `TaskChild.cutTurns`（`server/tasks/children/cut-turns.ts` 的 `keepCutTurns`）：连文件一起撤的标上 `revertedAt`，没撤的照旧算没收下；git 项目里和父对话共用目录的，趁工具调用还在先筛掉别人改的（留底本来就按对话记，不用筛）；撤光了又没合回过的只留最近一轮。

- 读的地方用 `shared/turn/turn-records.ts` 的 `turnRecords`（消息里的加上这几轮，按时间排）：`mergedOnce`、`markMergedTurns`、`undoneSince`、没收下的数目、`editedSince`、「更改」清单、右栏点开文件的 `/diff` 和 `/revert`（右栏列得出来的，就要看得到差异、撤得掉）。改动卡片、撤销整个对话只管页面上还有的几轮，直接看消息。
- 列表摘要（`taskSummary`）不带它；分叉出来的新对话不带它。
- 测试：`server/tasks/routes/actions/undo-merged.test.ts`、`shared/turn/merged-back.test.ts`、`server/tasks/children/unaccepted.test.ts`、`server/tasks/routes/actions/kept.test.ts`。

## 项目外的改动（2026-11-05）

`Task.outsideChanges` 记项目根之外、这个对话的 Agent 用写文件工具写过的文件（绝对路径）：`server/own-changes.ts` 的 `outsideFiles` 从 runner 的 `touched`（CLI 工具的 `file` 事件）里筛，`mergeOutside` 去重后写进任务。项目内的 `changes` 仍只放相对项目根、能算 git 差异的文件，审查、差异和撤销只认它；项目外没有快照，右栏只列路径供查看（`FileDialog` 的 `local`），不算增删行数、不能撤销。面板自己的产物在收集时排除：数据目录（拷进来的附件、对话目录的截图 / 临时文件、任务交接）和系统临时目录，避免把面板写的文件算成 Agent 的改动。
