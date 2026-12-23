# ADR 0106：命令切段只有一份，程序的性质登记在特征注册表

状态：已接受（用户 2026-12-18 定「按推荐的来」） · 2026-12-18

- 影响范围：`shared/shell/`（新）、`shared/allow-rules.ts`、`shared/hooks/defs.ts`（`commandSegments`）、`shared/command-scope.ts`、`server/exec/redirect.ts`、`server/grants/auto.ts`、`server/hooks/guards*.ts`、`shared/knowledge/capture.ts`、`shared/custom-tools/match.ts`、`server/exec/rpc/claude.ts`。
- 关系：接着 ADR 0105（授权入口）、ADR 0084（搜索改道，2026-12-23 已删；`splitTop` 原来在 tool-gateway 目录下的 shell-split 文件里，这次搬过来）。模块说明见 `docs/modules/shell/README.md`。
- 设计稿：「授权体系优化与重构设计」（2026-12-18）第 4.2 节，对应问题 A7、B2、B3。

## 背景

切段写了好几处，除了搜索改道那一份都是不看引号的正则：`rg "A|B"` 在引号里被切开，后半段认不出是什么，于是这条只读命令也要弹卡；`git commit -m "a; b"` 拿不到「本对话不再询问」。解释器名单两份、互相不一样；删除命令的名单文档守卫里有 `Remove-Item`，放行规则里没有，`Remove-Item` 能被「本对话不再询问」记住。放行规则对解释器只记程序名，放行一次 `node a.js` 等于放行所有 `node …`；MCP 工具只记工具名，放行 `list` 等于放行 `delete`。

## 决策

1. **切段、取词、取程序名只在 `shared/shell/parse.ts`**。`splitTop` 是严格的（认不准返回 undefined），`shellParts` 是宽松的（认不准退回按符号切）。
2. **判断「能不能放行」的用严格切法，认不准就不放行；拦危险操作的守卫两种切法的段都看**（`wide`）。只按引号切的话，`find -exec sh -c "…; rm -rf ~"` 这类藏在引号里的命令守卫就看不到了，切换时把测试和样本里 617 条命令按新旧切法逐条比过：59 条不同，全是「引号里的分隔符不再切」，对守卫来说只有这一类会变松。
3. **程序的性质登记在 `shared/shell/traits/`**，用的地方只问 `hasTrait`。只读要看子命令和参数，单独放 `read-only.ts`。
4. **解释器的放行规则按「程序 + 脚本路径」记**，`-e` / `-c` 直接带代码的不给规则；`python -m 模块` 按模块记。
5. **用 `action` 分动作的工具，放行规则带上动作**（`tool:<工具名>:<action>`）。

## 没选的做法

- 引一个完整的 shell 解析库：要处理 bash、cmd、PowerShell 三种写法，库只管 bash；现在的用途只需要切段和认程序名。
- 守卫也只用严格切法：更干净，但会漏掉引号里转手执行的命令。
- 给旧的 `command:node` 规则写迁移：没法知道当时放行的是哪个脚本，留着不起作用、下次重新问更稳妥。

## 后果

- 带引号的只读命令（`rg "A|B" src | head`）不再弹卡，带引号的提交说明能拿到「本对话不再询问」。
- `Remove-Item`、`erase`、`nohup`、`watch` 这类不再能被记住。
- 之前勾过「本对话不再询问」的 `node` / `python` 命令会再问一次（按脚本）；MCP 工具带 `action` 的也会按动作再问一次。
- `shared/knowledge/distill.ts` 生成的独立钩子脚本里还有一份正则切法，它在面板外跑，引不了模块。

## 补充（2026-12-23）：命令实际在跑什么也只认一份

决策 2 让守卫「两种切法的段都看」（`wide`），授权卡、推送守卫、危险命令守卫、删文档守卫、P4 签出目标拿到段之后仍各写各的正则去认程序和参数。结果同一条命令这处认得、那处认不得：`(git push)`、`git.exe push`、`timeout 60 git push` 过得了推送守卫，`Remove-Item -Recurse` 删整个项目过得了危险命令守卫；反过来 `git commit -m "x; git push"`、写文件的 heredoc 里出现 `git push` 又被误拦。

1. **`commandsOf`（`shared/shell/commands.ts`）是「这条命令会跑哪几个程序」的唯一出处**，取代 `wide`：先用 `lex.ts` 读成一句一句（bash、PowerShell、cmd 的引号、heredoc、括号、花括号都认），再剥外壳、记换过的目录和输入来源。上面五处都改吃它的结果，`commandSegments` 的 `wide` 参数删掉。
2. **看不出在跑什么的分两种标**：`opaque`（`curl … | sh`、`powershell -enc`）授权卡要问；`guess`（引号里像命令，但看不出谁会去跑）只有守卫看，授权卡不为它弹。守卫宁可多看一眼，授权卡不能让平常命令多弹。
3. **删什么只在 `deletions.ts` 认一次**，授权卡看「是不是在删」，危险命令守卫看范围，删文档守卫看路径。
4. **命令的结论用一张表锁住**：`server/hooks/command-table.test.ts` 每行写一条命令和授权卡、推送守卫、危险守卫三个结论。新报的漏拦、误弹先加一行再改。

决策 4（解释器的放行规则按脚本路径记）和「后果」里相应的两条，已经被用户 2026-12-21 的「命令勾选就表示当前会话的所有命令不再弹窗」取代：命令卡的规则键只有 `command:*`。

没选：引一个 shell 语法树库（理由同上，PowerShell 和 cmd 仍要自己写）；让危险命令守卫把项目里的普通子目录也拦下（`rm -rf dist` 天天在跑，授权卡已经会问）。

代价：`commandsOf` 比正则切段多认很多写法，词法器约 500 行要自己维护；认不全时按「宁可漏认、不多弹」处理，漏掉的靠命令表补。

## 补充（2026-12-23）：改规则前后拿真实命令回放

命令表守得住「认不认得出」，守不住「平时会多弹多少」：放行规则改过几版，弹卡的比例从 49% 降到 1.8%，都是事后翻导出才知道的。

1. `server/grants/replay.ts` 把一条命令过一遍守卫和授权判断，给出退回、弹卡、只读、放行四种结果；`scripts/command-replay.mjs` 读本机的数据目录或导出的对话来跑，输出比例、原因和上一次的差别，结果只写本机。
2. 仓库是公开的，只放自己编的命令形状（`server/grants/replay-shapes.txt`），单测逐条核对。真实的用户目录、项目目录、P4 仓库和工作区名由 `scripts/secret-check.mjs` 的 `SAMPLE_RULES` 拦：只认几个编出来的名字，不在检查里列真实名字（列出来就等于泄露）。
3. 第一次回放看出 48 条要问的里有 24 条是 `p4 set P4IGNORE=…` 后面跟着查询，这一个变量改成不问；`P4CLIENT`、`P4PORT` 等照旧要问，`-s`、`-S`（给整台机器、给服务设的）也要问。
