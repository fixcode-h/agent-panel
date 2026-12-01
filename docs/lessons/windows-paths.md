---
paths: server/exec/worktree.ts, server/exec/git.ts, server/turn/changes.test.ts, server/tasks/merge.test.ts, server/open.ts
---

# Windows 上的路径和换行

## 拿路径去比 git 注册表前先解析成真实路径

- 规则：和 `git worktree list` 的输出比路径时两边都过 `realNorm`（`realpath` 后再 `normPath`），不能只 `path.resolve`：git 记的是真实长路径，面板手里的可能是 Windows 8.3 短名（`RUNNER~1`）或经过符号链接（macOS `/var` → `/private/var`）。对不上时在用的工作区会被当成「注册表外的残留」整个删掉，包括没收口的任务。
- 起因：6458a042 加了 Windows 单测后，「守护清理：任务没收口的不碰」在 Windows 上把注册表里的 `pending1` 当残留清了。
- 防线：`server/exec/worktree.test.ts` 的「守护清理」用例（Windows CI 的临时目录就是短名；Linux 上用指向符号链接的 `TMPDIR` 跑能复现）。

## 工作区文件和 git 里的内容比，只差换行不算改过

- 规则：`git cat-file --filters` 按 autocrlf 取出来是 CRLF，Agent / 用户写的常是 LF。撤销这类「工作区内容 vs 快照内容」的比较用 `sameText`（忽略 CRLF/LF），三方合并前统一成 LF，写回时按工作区原来的换行风格（`eolLike`），不顺手把整个文件的换行换掉。
- 起因：6458a042 加了 Windows 单测后，`server/turn/changes.test.ts` 里三条撤销用例全挂（Windows 上 Git 默认 `core.autocrlf=true`），真实用户在 Windows 上撤销 LF 写的文件也会误报「后来又被改过」。
- 防线：`server/turn/changes.test.ts`；Linux 上用 `HOME` 指向一个写了 `core.autocrlf = true` 的 `.gitconfig` 跑能复现。

## 测试里读 git 检出的文件，比对前先把换行统一成 LF

- 规则：合并、切分支、checkout 之后再读工作区文件做断言时，先 `.replace(/\r\n/g, '\n')` 再比（`server/tasks/merge.test.ts` 的 `readText`）；测试自己 `writeFileSync` 写、没经过 git 检出的文件不用。
- 起因：860d4ae7 补的合并用例在 Windows CI 上挂了（`'b\r\n' !== 'b\n'`），Git 默认 `core.autocrlf=true`，检出的文件是 CRLF。
- 防线：CI 不再跑 Windows 单测（2026-11-02 用户去掉了 `unit-windows`）；Linux 上用 `HOME` 指向写了 `core.autocrlf = true` 的 `.gitconfig` 跑能复现。

## 起文件管理器这类窗口程序不设 windowsHide，/select 的路径先 resolve

- 规则：`windowsHide` 只给命令行程序用（git、taskkill 这类，防黑框）。起 explorer、默认程序这类窗口程序时不设：它把 SW_HIDE 写进启动参数，explorer 交给已在运行的资源管理器时一起带过去，文件夹窗口建出来是隐藏的。`explorer /select,"路径"` 的路径先 `path.resolve` 成反斜杠的绝对路径。这类调用一律走 `server/open.ts` 的 `launch` / `revealItem`，不在别处另起。
- 起因：2026-12-01 用户报表格页右键「在文件管理器中显示」点了没反应（面板里所有「在文件夹中显示」共用 `revealItem`）。
- 防线：`server/open.test.ts`（`launch` 不带 windowsHide）。
