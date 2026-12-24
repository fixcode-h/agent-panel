---
paths: server/turn/**, server/tasks/routes/actions/revert.ts, server/tasks/routes/actions/history.ts, server/tasks/merge/merged-*.ts, server/tasks/children/unaccepted.ts, shared/conv-changes.ts, shared/turn/**, shared/review/edited-since.ts, shared/summary/index.ts, server/summary/diff.ts
---

# 每轮改动的撤销

## 几个撤销入口会接连着用：按文件现在的样子判断还要撤哪几步

- 规则：撤一个文件、撤一轮、撤整个对话、撤回消息记的不是同一处（撤一个文件不标整轮，只在那几轮上记 `undone`），用户还会自己把文件改回去。撤之前先看现在的内容是不是已经是某一步改之前的样子，是就当撤完了，不拿早就不在的改动去合。各个入口会把文件带回到哪些样子都要算进去：git 项目撤一个文件回到的是对话开始时的提交，用户先改过再让 Agent 改的，那个样子不是任何一轮改之前的；不用写的文件，签出、「更改」清单也要照样收拾。
- 撤销有两份实现（git 快照 `server/exec/git.ts`、留底 `server/turn/keep/undo.ts`）：改一边的规则，另一边同一次改完、各补一条测试。
- 起因：8543dd5f0 只看「现在是不是改完的样子」，同一处改过两轮的文件单独撤掉以后，再撤这一轮、整个对话都报冲突，一个文件都撤不了；用户自己改回去的，撤完还留在 P4 待提交里。当时只修了留底那份，git 项目里同样的问题一直留到 2026-12-23。
- 防线：`server/turn/keep/keep.test.ts` 和 `server/turn/changes.test.ts` 的「先单独撤过」、`server/tasks/routes/actions/undo.test.ts`、`keep-p4.test.ts` 的「用户自己把内容改回去了」、`kept.test.ts` 的「已经自己还原了」。

## 撤一批文件时按每个文件给段，不拿整轮的段去撤每个文件

- 规则：一轮里有的文件单独撤掉过、有的只有别的对话改过（git 的快照拍整个目录）。撤整个对话、撤回消息时，每个文件只用 `fileSpans` 给的那几段；留底那份跳过标了 `undone` 的几步。撤过的再撤一次，会把别的对话后来在同一处改的带走。
- 起因：b45cd22a1 先拿全部的步子去撤，撞上冲突才跳过撤掉了的；别的对话改成一样的内容时不冲突，就被撤掉了，git 那份则整个对话都撤不了（2026-12-23 评审查出）。
- 防线：`server/turn/keep/keep.test.ts`、`server/tasks/routes/actions/undo.test.ts` 的「别人的留着」「只有别的对话改了它」。

## 面板自己写工作区的文件，要让同目录里正在做的别的对话知道

- 规则：撤销、合并这类由面板写文件的操作，写的那几下不是任何一个正在做的对话改的。留底的项目写完调 `ledger.ts` 的 `touchedByUndo`，git 项目包在 `changes.ts` 的 `aroundMerge` 里。漏了的话，别的对话收尾时把撤掉的那几行记成自己改的，撤它的时候又把撤掉的改动写回磁盘。
- 起因：ADR 0112 只登记了各对话自己动的，撤销没登记；git 那份只切了合并（2026-12-23 评审查出）。
- 防线：`server/turn/keep/keep.test.ts` 的「撤一个对话的时候别的对话还在做」、`undo.test.ts` 的「别的对话还在做」。

## 「这一轮还剩哪些改动」只问 leftFiles，不自己判断 revertedAt

- 规则：撤销有整轮的（`revertedAt`）和单个文件的（`undone`）两种记法，要知道一轮还有没有改动、撤光了没有，用 `shared/turn/left-files.ts` 的 `leftFiles`；要知道撤哪几轮、标哪几轮，用 `undoable`（合回去的几轮不算），不直接用 `convChanges`。给每轮改动加新的标记时，把读 `turnChanges` 的地方全搜一遍，和已有的标记两两对一次。
- 起因：2e68255aa 加了 `undone`，别处照旧只看 `revertedAt`。212e2f9cc 把一个个撤光的子对话当成已经合回，5633beb6a 把单独撤掉的还算没收下、一直「未完成」；工作总结照样贴单独撤掉的代码，`/revert` 又把已经合回的那一轮标成撤掉（2026-12-24 合起来以后查出，分开评审时都看不到）。
- 防线：`server/tasks/routes/actions/undo-merged.test.ts` 的「合回之后又改出来的照样能撤」「合回以后又改的全撤掉」「共用目录的子对话收下以后」、`shared/review/edited-since.test.ts`、`server/summary/diff.test.ts`。

## 拿文件的修改时间和时钟比先后，要留 `EARLY_MS` 的余量

- 规则：「这一轮里写过它没有」「是不是命令跑着的时候写的」这类判断，时钟那一头减掉 `server/turn/keep/ledger.ts` 的 `EARLY_MS` 再比：文件系统的时间比 `Date.now()` 粗，刚写的文件看上去会早几毫秒。测试里要固定时钟、把文件时间设成早几毫秒，不靠碰运气。
- 起因：de48bd505 直接拿修改时间和这一轮开始的时间比，本机全过，云端偶尔漏掉一个改过的文件（2026-12-24）。
- 防线：`server/turn/keep/keep.test.ts` 的「工具前钩子没到」。
