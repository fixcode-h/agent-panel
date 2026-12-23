# P4 cherry-pick 第二个目标一直搬不过去，再试又被说「最近没有要求」

- 状态：已修复（真的 P4 服务器 2025.1 上按导出的情形重现并验证；`server/vcs/p4-workspace.test.ts`、`server/cherry-pick.test.ts`、`server/exec/cherry-pick-asked.test.ts` 通过）
- 症状：把一个已提交的 changelist 搬到两个 P4 目标，一个搬好、另一个报「没能在目标工作区建 changelist：Client '机器名' unknown」；用户说「这个分支也搬运下」「你帮我加下」之后再搬，被「用户最近没有要求 cherry-pick」拒绝，授权卡点了允许也没用；中间还为一次 Glob 弹授权卡等了两分钟
- 入口：`server/cherry-pick.ts` 的 `cherryPickP4` / `cherryPickFor`、`server/vcs/p4-workspace.ts`、`server/exec/cherry-pick-asked.ts`
- 根因类型：目标目录没有 p4config.txt 时 p4 拿机器名当工作区名，面板没有自己认；「用户要求过」只看最近三条消息的固定说法，认不出就拒绝、没有出路
- 模块：`server`（`server/cherry-pick.ts`、`server/vcs/p4-workspace.ts`、`server/vcs/p4-config-file.ts`、`server/grants/cherry-pick.ts`）、`shared`（`shared/search-spec/filter-args.ts`、`shared/projects/cherry-pick-assets.ts`）
- 关键词：cherry-pick、P4、p4config.txt、P4CONFIG、P4CLIENT、Client unknown、工作区、多个目标、用户最近没有要求、luac、重新编译、Glob 授权卡

## 根因

- 面板在目标目录里直接跑 p4。p4 只看目录往上的 P4CONFIG 文件和全局的 P4CLIENT，都没有就用机器名。全局 P4CLIENT 指着别的工作区时更糟：changelist 会建到那个工作区里。
- `userAsked` 只看最近三条用户消息，「搬运下」不认；第一次搬没成后来回说几句，最初那句就被挤出去。`cherry_pick` 又不在授权卡的体系里，用户没有地方点「允许」。
- `.lua` 是三方合并进目标的（目标原有的不同留着），`.luac` 按资源文件整个覆盖，两边合出来对不上，结果里没说。
- Claude Code 的 Glob / Grep / Read 看项目外的目录时会来请求权限，面板只对只读**命令**自动放行，没管只读**工具**。
- 搜索规范把 `p4 clients | Select-String … -CaseSensitive:$false` 当成搜索退回：要换算得出 rg 才认成「过滤别的命令输出」。

## 修复

- 按目录认工作区（`p4WorkspaceOf`）：p4 自己认出来的根目录包含这个目录就照用；否则从用户名下的工作区里按根目录（含 AltRoots）、机器名找，找到后命令都带 `-c`；目标连服务器地址都没有时借来源目录的 P4PORT / P4USER（不读密码）。同一个目录有几个工作区时不猜，列出来问用户。根目录读出来是乱码（不是 unicode 的服务器 + 中文路径）时比不出来，用 `p4 where` 问 p4 自己；工作区名是乱码时不带 `-c`（传回去 p4 认不出），照 p4 自己认的跑。
- 认出后在**目标目录**里建好 p4config.txt（`ensureP4Config`，用户 2026-12-23 要求）：文件名按 P4CONFIG；已有的不改，只说清缺什么；建完用 p4 核对，不起作用就删掉。不建在工作区根目录：配置文件管它下面所有目录，根目录在上层时会把旁边的来源项目也换了工作区。
- 用户要求过的「批次 + 目标」记住，重搬不再问；说过「先别搬」的不算要求、以前要求过的也作废；认不准时弹授权卡（规则键 `cherry-pick:start`），不直接拒绝；`resume` 不用再要求。
- 多个目标只搬成一部分时，开头写几个好了、几个没好、几个还有冲突要解，结尾写怎么只重搬没成的。
- 编译产物和目标里的源文件对不上时提醒重新编译（`server/exec/cherry-pick-compiled.ts`）；`.luac` 加进默认的资源文件清单。
- 只读的查找工具直接放行（`server/grants/auto.ts` 的 readonly 来源）；管道里只过滤前一段输出的不算搜索（`shared/search-spec/filter-args.ts`）。
