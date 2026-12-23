---
paths: server/vcs/**, server/hooks/p4-open.ts, server/hooks/p4-gone.ts, server/p4-split.ts, server/tasks/p4-owner.ts, server/p4-review-diff.ts, server/cherry-pick.ts, server/exec/vcs-history.ts, server/exec/vcs-run.ts, server/file-index/vcs.ts, server/files.ts, server/projects/skills.ts, server/project-data/**
---

# 版本管理（P4 / SVN）

## P4 的假应答用录下来的，新加的 p4 用法先在真 p4d 上跑一遍

- 规则：单测里要 p4 的回话时用 `p4Reply`（`server/vcs/fixtures/p4-replies.ts`），没有的加进 `record-p4.ts` 再录，不照印象手写；新写一条 p4 命令，或者改了怎么认它的输出，在 `server/vcs/real-p4.test.ts` 里加一条真跑的。判断「没办成」看三样：退出码、stdout、stderr——p4 常常退出码 0、什么都不说。
- 起因：手写的假应答写错了几处（层级、退出码、写在哪个流），单测一直是绿的；817ad197a 用真 p4d 一核对就查出六个用户能碰到的毛病（文件索引一直是空的、历史版本当成空文件……）。
- 防线：`npm run test:p4`、CI 的「真 P4 测试」（`.github/workflows/real-p4.yml`）；`server/vcs/fake-p4.test.ts` 拿假 p4 和真的逐字对照。

## 几个对话共用一个 P4 工作区：动「全部打开的文件」之前先分清是谁的

- 规则：default changelist 是整个工作区共用的，里面有别的对话正在改的、用户自己在 P4V 里打开的。面板工具没收到文件清单时只动这个对话自己的（`server/tasks/p4-owner.ts`），剩下的列出来说明是谁的，不能当成「全部都是这次的」。只对子对话做限制不够，几个顶层对话也共用一个目录。
- 起因：`p4_split_changelists` 不写 `files` 就分来源里的全部文件，只有子对话限定了范围：一个顶层对话分的时候，把另一个对话改到一半的和用户打开的一起分进了自己的 changelist（2026-12-23）。
- 防线：`scripts/e2e/21-p4.mjs`「两个对话同时改不同文件」、`server/tasks/p4-owner.test.ts`、`server/p4-split.test.ts`。

## P4 里没签出的文件是只读的，复制它按内容写，不用 copyFile

- 规则：`copyFile` 连只读属性一起带走：从 P4 工作区或 `p4 print -o` 的结果复制出来的副本改不动，复制到签出着的文件上还会把它变回只读。要接着改的副本用 `readFile` + `writeFile`；新文件要留可执行位时复制完再 `chmod(mode | 0o200)`。断言搬完的文件还写得动（`mode & 0o200`），不只比内容。
- 起因：cherry-pick 到没签出的目标文件时，合并结果写不进只读的副本，整次失败；新增的、直接覆盖的资源文件搬过去成了只读。本机一直是 root 在跑、只读拦不住，测试是绿的，c9be08060 把真 P4 测试接到 CI，第一次用普通用户跑就现出来了（2026-12-23）。
- 防线：`server/cherry-pick.test.ts`、`server/vcs/real-p4.test.ts` 的 cherry-pick 用例；`npm run test:p4` 用 root 跑时会提醒。

## 往项目目录里写用户的文件，走会签出的那几个入口

- 规则：面板替用户写、改名、删除项目目录里跟着仓库走的文件时，用 `writeTracked` / `trackWrite`（`server/project-data/index.ts`）和 `moveTracked` / `removeTracked`（`server/vcs/tracked-files.ts`），不直接 `writeFile` / `rename` / `rm`：P4 里没签出的文件是只读的，直接写报 EACCES，直接改名、删除则磁盘上变了、P4 不知道。它们返回的「没记进 P4 的原因」放进接口的 `untracked`，页面用 `toastSaved` / `toastUntracked` 提醒。要在 root 以外的用户下验证：root 写得动只读文件，测试会假绿。
- 起因：项目技能、文件浏览页、一键修改、项目设置里的说明文件都是直接 `writeFile`，P4 项目里没签出就存不进（f0ad11d5e）。
- 防线：`server/project-data/team-files-p4.test.ts`、`server/vcs/real-p4.test.ts` 的项目技能一条。
