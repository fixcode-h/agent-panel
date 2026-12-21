# shell：命令怎么切段、取词，程序是什么性质

- 状态：documented
- 职责：一条 shell 命令切成段、段切成词、取程序名；哪些程序是解释器、shell、删除、提权这类特征；一条命令算不算只读
- 源码：`shared/shell/`
- 入口：`shared/shell/parse.ts`
- 关键词：切段、splitTop、shellParts、shellWords、programName、命令特征、hasTrait、解释器名单、只读命令、readOnlyCommand、引号里的分隔符、wide
- 更新：2026-12-18

为什么这么定见 [ADR 0106](../../adr/0106-shell-parse-and-traits.md)。

## 入口

| 文件                           | 做什么                                                                                                                                  |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| `shared/shell/parse.ts`        | `splitTop`（严格切段，带连接符和位置，认不准返回 undefined）、`shellParts`（只要文字，认不准退回宽松切法）、`shellWords`、`programName` |
| `shared/shell/traits/index.ts` | 命令特征注册表：`script`、`shell`、`handoff`、`delete`、`privileged`、`dump`、`subcommands`；`hasTrait(程序名, 特征…)`                  |
| `shared/shell/read-only.ts`    | `readOnlyCommand`：整条是不是只读。git、p4、svn、gh 要看子命令和参数，所以规则在这里，不在特征名单里                                    |

## 用哪个切法

- 要按段改写、要知道段和段怎么连的（搜索改道）：`splitTop`，返回 undefined 就不动原命令。
- 要判断能不能自动放行的（放行规则 `shared/allow-rules.ts`、只读 `read-only.ts`、P4 签出 `server/grants/auto.ts`）：`splitTop`，返回 undefined 就不放行。
- 按段比命令开头的（钩子匹配、技能触发、知识匹配、长命令转后台）：`commandSegments` / `runSegments`（`shared/hooks/defs.ts`、`shared/command-scope.ts`，先剥 `cmd /c`、`bash -lc` 这类外壳和 heredoc 正文，再调 `shellParts`）。
- 拦危险操作的守卫（危险命令、推送、删文档、改文件前的检查、P4 签出目标）：同上，传 `wide = true`。两种切法的段都看，引号里藏着交给 `sh -c`、`ssh`、`find -exec` 跑的命令也看得到；多出来的段只会多看几眼。

不要在用的地方再写 `split(/&&|;/)`。唯一的例外是 `shared/knowledge/distill.ts` 生成的独立钩子脚本：它在面板外面跑，引不了面板的模块。

## 要加一个程序

- 新的解释器、删除命令、要带子命令看的工具：加进 `traits/index.ts` 对应特征的名单，一处就够。放行规则、知识捕获、自建工具匹配、文档守卫都读它。
- 新的只读命令：加进 `read-only.ts`。带子命令的工具照 git / p4 / gh 的样子列出只读的子命令。
- 判断「有没有重定向、变量、括号」只看引号外（`blankQuoted`）：`Write-Output '--- p4 opened (all) ---'` 的括号是字。双引号里出现 `\"` 认不准 bash 还是 PowerShell，整条不藏。
- 中性的一段（`envSetPart`）：只设 P4IGNORE / P4CLIENT 这类无害环境变量，不影响整条是不是只读，也不单独记放行规则；PATH、P4DIFF、P4EDITOR 这类会换掉后面程序的不算。
- for 循环（`for p in 字面量…; do …; done`）先用 `loops.ts` 的 `flattenLoops` 摊平成循环体的几段、循环变量换成普通的词，再按普通命令判断；列表里带变量、`~`、命令替换，或者嵌套、while、if 的，原样返回照常问。
- 放行规则（`shared/allow-rules.ts`）不挡参数里的 `$变量`，程序名、子命令、脚本路径位置的变量和名字像凭据的变量照常不给规则。
- p4 / git 子命令前的全局选项用 `p4Subcommand` / `gitSubcommand` 跳过（`p4 -c 工作区 opened`、`git -C 目录 status`），认不出的（`p4 -x`、`git -c`）照常问。

## 边界

- `splitTop` 遇到反引号、`$( )`、heredoc、没配对的引号一律返回 undefined，不猜。
- `shellWords` 去掉引号、不处理转义和变量展开：只用来认程序名、子命令和脚本路径，不用来还原参数的真实值。
- 放行规则里解释器按「程序 + 脚本路径」记（`command:node scripts/build.mjs`）。旧版记下的 `command:node` 不再命中任何命令，留在对话里不起作用，可以在「放行规则」里撤掉。
