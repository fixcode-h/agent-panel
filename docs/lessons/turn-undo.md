---
paths: server/turn/**, server/tasks/routes/actions/revert.ts, server/tasks/routes/actions/history.ts, shared/conv-changes.ts
---

# 每轮改动的撤销

## 几个撤销入口会接连着用：按文件现在的样子判断还要撤哪几步

- 规则：撤一个文件、撤一轮、撤整个对话、撤回消息记的不是同一处（撤一个文件不标整轮，只在那几轮上记 `undone`），用户还会自己把文件改回去。撤之前先看现在的内容是不是已经是某一步改之前的样子，是就当撤完了，不拿早就不在的改动去合。各个入口会把文件带回到哪些样子都要算进去：git 项目撤一个文件回到的是对话开始时的提交，用户先改过再让 Agent 改的，那个样子不是任何一轮改之前的；不用写的文件，签出、「更改」清单也要照样收拾。
- 撤销有两份实现（git 快照 `server/exec/git.ts`、留底 `server/turn/keep/undo.ts`）：改一边的规则，另一边同一次改完、各补一条测试。
- 起因：8543dd5f0 只看「现在是不是改完的样子」，同一处改过两轮的文件单独撤掉以后，再撤这一轮、整个对话都报冲突，一个文件都撤不了；用户自己改回去的，撤完还留在 P4 待提交里。当时只修了留底那份，git 项目里同样的问题一直留到 2026-12-23。
- 防线：`server/turn/keep/keep.test.ts` 和 `server/turn/changes.test.ts` 的「先单独撤过」、`server/tasks/routes/actions/undo.test.ts`、`keep-p4.test.ts` 的「用户自己把内容改回去了」、`kept.test.ts` 的「已经自己还原了」。
