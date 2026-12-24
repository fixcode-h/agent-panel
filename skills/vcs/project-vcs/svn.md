# SVN 细则

认出是 SVN 工作副本之后读。SVN 的改动直接落在工作副本里，没有本地提交：`svn commit` 就是写远端，等同于推送。

## 动手之前

- `svn info` 看工作副本根、仓库地址和修订号；认不清就停下来，不凭目录猜。
- `svn status <任务路径>` 记下已经有的改动，那是用户的，不覆盖、不认领、不还原。
- `status`、`diff`、`log` 都限定到任务路径，不扫整个工作副本。

## 不许跑的命令

用户点名要求的照做（见 `SKILL.md`「听谁的」），否则不跑：不带任务路径的 `svn update`，`svn commit`、`svn revert`、`svn cleanup`、`svn switch`、`svn relocate`、`svn merge`、`svn copy`、`svn lock` / `unlock`、`svn add --force .`。

要按分支并行时，先弄清项目自己的分支约定并取得授权；默认不开分支，靠文件范围分工。

## 收尾

1. 新文件逐个 `svn add <文件>`，删除的逐个 `svn delete <文件>`，不对整个目录加，不用 `--force`。文档根在项目外面的，那里的文档不 `svn add`。
2. 再跑 `svn status <任务路径>`：任务文件是 `M` / `A` / `D`，范围外的改动保持原样。
3. 默认停在这里，报告写清「已登记，还没 commit」：改动清单、`svn diff --summarize` 的摘要、基线修订号、验证命令和结果。
4. 授权过才提交：`svn commit <任务文件> -m "<改了什么>"`，不带整个工作副本。提交后看 `svn info` 的新修订号，再跑 `svn status <任务路径>`，应该是干净的，也没有把范围外的文件带进去。

## 更新和冲突

- 需要别人的改动、并且用户要求了才更新，限定路径：`svn update <任务路径>`。
- 冲突（`C`）先看懂双方意图，逐文件手工合并，按 `git.md`「合并审查」的思路做。不用 `svn resolve --accept=theirs-full` / `mine-full` 整份覆盖，也不用 `svn revert` 把别人的改动丢掉。
- 合好之后用 `svn resolve --accept=working <文件>` 标记解决，再跑受影响范围的测试。
- 更新又带来新冲突，或者工作副本被锁（`L`）时，把涉及的文件告诉用户，不抢别人的锁。
