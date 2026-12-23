# shell：命令实际在跑什么、怎么切段，程序是什么性质

- 状态：documented
- 职责：一条 shell 命令实际会跑哪几个程序（剥掉 bash -c、cmd /c、循环、括号这些外壳）；哪些命令要用户确认、哪些会删东西；切段、取程序名；程序的性质名单；一条命令算不算只读
- 源码：`shared/shell/`
- 入口：`shared/shell/commands.ts`
- 关键词：commandsOf、riskyCommand、deletionOf、要确认的命令、命令授权、危险命令、推送守卫、剥外壳、bash -c、cmd /c、PowerShell、xargs、heredoc、切段、splitTop、shellParts、programName、命令特征、hasTrait、解释器名单、只读命令、readOnlyCommand、引号里的分隔符
- 更新：2026-12-23

为什么这么定见 [ADR 0106](../../adr/0106-shell-parse-and-traits.md)（2026-12-23 的补充说明为什么合成一份）。

## 入口

| 文件                           | 做什么                                                                                                                                                                         |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `shared/shell/commands.ts`     | `commandsOf(命令)`：实际会跑的程序，一个一条。带子命令、换过的目录、是不是提权、输入从哪来；看不出在跑什么的标 `opaque`，只是引号里像命令的标 `guess`                          |
| `shared/shell/lex.ts`          | `commandsOf` 的底层：一份读法同时认 bash、PowerShell、cmd 的引号、转义、heredoc、注释、括号和花括号                                                                            |
| `shared/shell/subcommands.ts`  | `subcommandOf`：git、p4、npm、gh、docker 这些工具跳过全局选项后的子命令；`gitExecKey`（`git -c` 里会运行别的程序的键）、`gitRestores`（会丢掉没提交改动的 checkout / restore） |
| `shared/shell/deletions.ts`    | `deletionOf`：这个程序删什么。rm、del、rd、Remove-Item、`find -delete`、`robocopy /MIR`、`git rm`、`p4 delete` 都归到「删哪些目标、是不是连目录一起删」                        |
| `shared/shell/risky.ts`        | `riskyCommand`：要不要弹授权卡，要问时返回原因；`pushes`：会不会推到远端                                                                                                       |
| `shared/shell/parse.ts`        | `splitTop`（严格切段，带连接符和位置，认不准返回 undefined）、`shellParts`（只要文字，认不准退回宽松切法）、`programName`、`stripHeredocs`                                     |
| `shared/shell/traits/index.ts` | 命令特征注册表：`script`、`shell`、`handoff`、`delete`、`privileged`、`dump`；`hasTrait(程序名, 特征…)`                                                                        |
| `shared/shell/read-only.ts`    | `readOnlyCommand`：整条是不是只读。只决定小标怎么写、这一轮算不算动过手、插话时要不要等它跑完，不决定弹不弹卡                                                                  |

## 用哪一个

- 要知道「真正在跑什么」的，都用 `commandsOf`：授权卡（`risky.ts`）、推送守卫和丢改动守卫（`server/hooks/guards.ts`）、危险命令守卫（`server/hooks/guards-danger.ts`）、删文档守卫（`guards-docs.ts`）、命令改了哪些文件（`shell-write-targets.ts`）。守卫里用 `shellCommands(facts)` 取。
- 要知道段和段怎么连的、认不准就不动的（搜索规范给改好的写法）：`splitTop`，返回 undefined 就不给。
- 要判断只读、P4 签出的（`read-only.ts`、`server/grants/auto.ts` 的 `safeKind`）：`splitTop`，返回 undefined 就当不是。
- 按段比命令开头的（钩子匹配、技能触发、知识匹配、长命令转后台）：`commandSegments` / `runSegments`（`shared/hooks/defs.ts`、`shared/command-scope.ts`，先剥 `cmd /c`、`bash -lc` 这类外壳和 heredoc 正文，再调 `shellParts`）。

不要在用的地方再写 `split(/&&|;/)`。唯一的例外是 `shared/knowledge/distill.ts` 生成的独立钩子脚本：它在面板外面跑，引不了面板的模块。

## 漏拦、误弹了怎么改

1. 先在 `server/hooks/command-table.test.ts` 的命令表里加一行：命令、授权卡弹不弹、推送守卫拦不拦、危险守卫拦不拦。平常命令加进 `PLAIN` / `PLAIN_WIN`，那里的一律断言三样都不拦。
2. 再改对应的一处：外壳没剥开改 `commands.ts` 的 `WRAPPERS`；子命令认错改 `subcommands.ts`；删除命令漏了改 `deletions.ts`；要不要问改 `risky.ts` 的 `RISKY_SUBS`。
3. 命令默认放行（用户 2026-12-21），认不出的不问；权限选了「只读」的档位反过来，只放行 `read-only.ts` 认得出的（用户 2026-12-23，见 [授权模块](../grants/README.md)）。要加一种「要问」的，先确认它真的收不回或会影响项目外。

4. 改之前、改之后各跑一次 `node scripts/command-replay.mjs`：拿本机的真实命令回放，看弹卡的比例和哪些命令结论变了。Agent 平时整条怎么写的样本在 `server/grants/replay-shapes.txt`（`server/grants/replay.test.ts`），真实命令里新见到的形状换成编的路径加进去。

`p4 set 变量=值` 要问，它会改这台机器的 P4 环境（连哪台服务器、用哪个工作区）；只有 `P4IGNORE` 不问（2026-12-23）：Agent 习惯在每条查询前面带一句，回放里弹的卡一半是它，而它只换忽略名单的文件名。

危险命令守卫只拦「删项目根、家目录、盘符根、面板数据目录、整个工作区」这一级，勾过「本对话不再询问」也拦；删项目里的普通子目录只弹授权卡。

## 要加一个程序

- 新的解释器、删除命令：加进 `traits/index.ts` 对应特征的名单，一处就够。知识捕获、自建工具匹配、文档守卫都读它；删除命令的参数写法特别的，再在 `deletions.ts` 里说明怎么读。
- 新的带子命令的工具：在 `subcommands.ts` 登记它带值的全局选项。
- 新的只读命令：加进 `read-only.ts`；程序只读、但有参数能写文件或带出别的命令的（`sort -o`、`fd -x`），在同一个文件的 `WRITES` 里挡掉，「只读」档位靠它把关。PowerShell 会先跑参数里的 `( … )`、`{ … }`，还能在结果上调方法（`Write-Output (npm install)`、`(Get-Item a).Delete()`），由同文件的 `hidesWork` 用 `commandsOf` 看里面跑什么。带子命令的工具照 git / p4 / gh 的样子列出只读的子命令。
- 判断「有没有重定向、变量、括号」只看引号外（`blankQuoted`）：`Write-Output '--- p4 opened (all) ---'` 的括号是字。双引号里出现 `\"` 认不准 bash 还是 PowerShell，整条不藏。
- 中性的一段（`envSetPart`）：只设 P4IGNORE / P4CLIENT 这类无害环境变量，不影响整条是不是只读；PATH、P4DIFF、P4EDITOR 这类会换掉后面程序的不算。
- for 循环（`for p in 字面量…; do …; done`）判断只读前先用 `loops.ts` 的 `flattenLoops` 摊平成循环体的几段、循环变量换成普通的词；列表里带变量、`~`、命令替换，或者嵌套、while、if 的，原样返回、不算只读。

## 边界

- `commandsOf` 不展开变量、不看文件系统：`rm -rf "$DIR"` 只知道删的是 `$DIR`。`$HOME`、`$PWD`、`$env:USERPROFILE`、`%CD%` 这几个由危险命令守卫认。
- 换目录在 `cd x && …` 时算一定成功；`cd x; …`、`cd x || …` 按「可能没换成」算，守卫两种情况都看。例外：`cd x; …` 是这一串的第一句、目录在磁盘上也确实在时算换成了（PowerShell 5 没有 `&&`，`cd Saved; Remove-Item * -Recurse` 是平常写法）。
- `docker exec`、`tmux send-keys` 这类引号里的命令标 `guess`：守卫会看，授权卡不为它弹。
- 一条命令最多往里读 12 层、300 段，换过的目录最多记 20 个；超出的按已经读到的判断。
- `splitTop` 遇到反引号、`$( )`、heredoc、没配对的引号一律返回 undefined，不猜。
