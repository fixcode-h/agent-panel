# vcs：版本管理服务

- 状态：documented
- 职责：判断目录归哪种版本管理、跑 p4 / svn（设 PWD、限流、计数、服务器没响应时短期不再等）、P4 改文件前后的签出规则、改名和删除记进 P4；面板和插件共用
- 源码：`server/vcs/`
- 入口：`server/vcs/detect.ts`、`server/vcs/run.ts`、`server/vcs/p4-plan.ts`、`server/vcs/p4-path.ts`、`server/vcs/tracked-files.ts`、`server/vcs/pending.ts`
- 关键词：版本管理、detectVcs、p4 edit、p4 add、签出、changelist、P4CONFIG、vcsExec、p4WritePlan、p4Esc、文件名带 @、moveTracked、removeTracked、p4 move、p4 delete、服务器没响应、pendingChanges、待提交、已暂存
- 更新：2026-12-23

为什么这么定见 [ADR 0073](../../adr/0073-vcs-service.md)。

## 入口

| 文件                          | 做什么                                                                                                                                                                                                                                                       |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `server/vcs/detect.ts`        | `detectVcs(dir)`：往上找 `.git` / P4 配置文件 / `.svn`，同一层 git → p4 → svn，最多 12 层，不跑 `p4 where`                                                                                                                                                   |
| `server/vcs/run.ts`           | `vcsExec(cmd, args, cwd)`：唯一起 p4 / svn 的地方；`vcsWhy` 拼失败原因、`vcsDown` 认「服务器连不上」                                                                                                                                                         |
| `server/vcs/stall.ts`         | 服务器没响应时的短期熔断，只有 run.ts 用：带 `auto: <工作区根>` 的调用（存盘、Agent 改文件前后的自动签出）等到超时一次后，45 秒内直接按连不上返回，到点放一个去试、最多等 8 秒                                                                               |
| `server/vcs/p4-path.ts`       | 文件路径和 p4 参数的换算：`p4Esc` 转义、`p4Unesc` 还原、`p4Tree` 整个文件夹、`p4Pattern` 可能已经是 p4 写法的                                                                                                                                                |
| `server/vcs/p4-plan.ts`       | `p4WritePlan` 算出 edit / add / 已打开 / 标着删除的 / 落后资源；`p4Open` 执行 edit / add，返回没办成的原因                                                                                                                                                   |
| `server/vcs/tracked-files.ts` | `moveTracked(from, to)`、`removeTracked(abs)`：磁盘上改名、删除，同时记成 `p4 move` / `p4 delete`（不提交）；返回没记进 P4 的原因                                                                                                                            |
| `server/vcs/pending.ts`       | `pendingChanges(dir)`：dir 下没提交的改动，P4 按变更列表、Git 按已暂存 / 未暂存 / 未跟踪分组（契约 `shared/vcs/pending.ts`）；按版本管理种类登记提供者（`registerPendingProvider`），接 SVN 等只加一个文件（P4 在 `pending-p4.ts`、Git 在 `pending-git.ts`） |

`server/p4-split.ts` 的 `p4Runner`、`server/exec/vcs-run.ts` 的 `vcsRun` 是 `vcsExec` 上的两种写法（返回行文本 / 失败就抛），签名为了插件兼容保留。git 只走 `server/exec/git.ts`。

## 谁在用

- 内置钩子 `p4-auto-open`（`server/hooks/p4-open.ts`）：Agent 改文件前后签出。
- UE 插件：`ue/server/vcs.ts`（所有 p4 / svn / git 调用）、`ue/server/p4-checkout.ts`（保存资源前后签出）、`ue/server/detect.ts`。
- UE 插件：资源页左栏「版本管理」（`ue/server/vcs-pending.ts` 经 `pendingChanges` 取数）。
- 表格插件：`tables/server/tables/routes.ts` 的 `p4Edit`、`write.ts` 的 `ensureWritable`、`vcs-ops.ts`。

## 接新的调用方

- 判断版本管理用 `detectVcs`，不要自己往上找配置文件。
- 要改 P4 里的文件：`p4WritePlan` → 有 `stale` 先问用户（Agent 发起的改动）→ `p4Open(run, 'edit', plan.edit)` → 写 → `p4Open(run, 'add', plan.add)`。写项目数据直接用 `writeTracked`（[project-data](../project-data/README.md)），不自己拼这几步。
- 改名、删除用 `moveTracked` / `removeTracked`，不要先 `rename` 再想办法补：旧名字会留在库里。
- `p4Open`、`writeTracked`、`moveTracked`、`removeTracked` 返回的原因要带给用户或 Agent：文件已经写好了，不说的话提交时才发现漏了。
- 顺带跑、用户没在等结果的 p4 给 `p4Runner(cwd, { auto: 工作区根 })`；用户自己点的（刷新、提交、历史）不给，照常等满，跑通了会顺便解除熔断。
- 插件里 import `@panel/server/vcs/...`（开放模块）；不照面板布局放文件的插件（UE）在 `panel-modules.d.ts` 里声明类型，并且在函数里动态 import，免得纯逻辑单测要拉起面板。

## P4 的几个坑（用 2025.1 的 p4d 试过）

- **文件名带 `@ # % *`**：命令参数里要写成 `%40 %23 %25 %2A`（`p4Esc`）；只有 `p4 add` 认原样的文件名、还要加 `-f`，传转义过的会加成另一个文件。`p4Open` 收原样的本地路径，两种都替你处理。输出里 `clientFile`、`path`、`%path%` 是原样的，库路径（`depotFile`、`movedFile`）是转义过的，拿来和本地文件比要先 `p4Unesc`。
- **没办成也可能退出码 0**：`can't edit / add …`、改名盖到库里已有文件上时的 `is synced; use -f to force move` 写在 stdout 上，`file(s) not on client` 写在 stderr 上，退出码都是 0；反过来 `add -d` 拆开改名时本地没有新名字那份会退出码 1，其实已经拆开了。认「没办成」的写法集中在 `P4_REFUSED`，判断签出用 `p4Refusals`，不看 `ok`。
- **标着删除又有新内容**（先删掉又在老位置建同名、A 改名成 B 再建一个 A）：不管的话提交时库里的文件照样被删，新内容只留在本机。`p4WritePlan` 把它列进 `edit`（同时列在 `dropped`），`p4Open` 取消删除再签出，留在原来的变更列表；改名走的，新名字那头变成单纯的新增，内容都在，历史不连着。本地没有这个文件时不替用户撤删除；库里这期间也被别人删掉了的按新文件 `add`（签出的话提交会被拒）。
- **`-k` 只改服务器上的记录**：改名、删除都先动磁盘再用 `-k` 记，P4 连不上时磁盘操作照样成功。新位置在库里已经有文件的，`p4 move` 不肯，记成「删旧的 + 改新的」。
- **只改大小写的改名**：不分大小写的服务器（Windows 上的常见）把两个名字当成同一个文件，记不了；`moveTracked` 返回原因，不标删除。
