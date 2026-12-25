---
paths: shared/shell/**, shared/allow-rules.ts, shared/grants/**, server/grants/**, server/hooks/guards.ts, server/hooks/guards-danger.ts, server/hooks/guards-docs.ts, server/hooks/shell-write-targets.ts
---

# 命令授权和命令守卫

## 命令授权默认放行，只列「必须问」的；勾选框不分程序

- 规则：命令要不要弹卡按「要确认的清单」判断（`shared/shell/risky.ts`：删除、提权、版本管理里收不回的、发布、结束进程、看不出在跑什么），不在清单里的直接放行；不要反过来只放行认得出的只读命令。唯一的例外是用户特意选的「只读」档位（CLI 定义的 `askWrites`，用户 2026-12-23）：那一档只放行认得出的只读命令，别的档位不许跟着收紧。命令卡上的「本对话不再询问」就是这个对话所有命令（`command:*`），不按程序、子命令、串联段细分，也不因为命令里有变量、括号就不给勾选框。
- 起因：2ea2fa798 之前按只读白名单放行，for 循环、PowerShell 的 P4 查询每次都弹卡，带 `$` 的命令还没有勾选框；用户 2026-12-21 纠正为「命令勾选就表示当前会话的所有命令不再弹窗」「缩减要权限的命令，必要的才弹窗」。
- 防线：`server/hooks/command-table.test.ts`、`shared/allow-rules.test.ts`、`server/grants/mode.test.ts`（每个 CLI 每一档弹不弹卡）。

## 命令实际在跑什么只认一份：授权卡和守卫都吃 `commandsOf`，不在用的地方写正则

- 规则：要看一条命令会跑哪些程序、推不推送、删什么，用 `shared/shell/` 的 `commandsOf` / `pushes` / `deletionOf`（守卫里用 `shellCommands(facts)`），不对命令原文写 `/git\s+push/` 这类正则：外面套一层括号、`.exe`、全局选项、PowerShell 写法就认不出，提交说明和 heredoc 里的字又会误拦。报来新的漏拦或误弹，先在命令表里加一行（授权卡、推送守卫、危险守卫三个结论一起写），再改认的那一处；平常命令的那几组必须一直全不弹。
- 起因：9cabf0364 把授权卡改成只问危险命令时，认命令的写法已经有四份，`(git push)`、`git.exe push` 过得了推送守卫，`Remove-Item -Recurse` 删整个项目过得了危险命令守卫，`git commit -m "x; git push"` 反而被拦。
- 防线：`server/hooks/command-table.test.ts`、`shared/shell/commands.test.ts`；多弹还是少弹用 `node scripts/command-replay.mjs` 拿本机的真实命令前后各跑一次看差别，平时的整条写法锁在 `server/grants/replay.test.ts`。

## 换个入口跑同一件事，要过同一道授权

- 规则：面板给 Agent 的工具里，凡是能跑任意命令的（`run_background` 这类），执行前要过和 CLI 自己跑命令一样的守卫和授权（`server/hooks/dispatch.ts` 的 `commandGuard`、`server/grants/background.ts`），放行规则也共用一个键；用户已经同意的不再问，平常命令不因此多弹卡。
- 起因：run_background 只过守卫不过授权，`rm -rf dist`、`npm publish` 在 CLI 里要点头，换成交给后台就直接跑了。
- 防线：`server/orch-mcp.test.ts`、`server/grants/gate.test.ts`「后台命令」。

## 「只读」放行看整条命令实际跑什么，不只看每段开头的程序

- 规则：拿只读名单当放行依据时，先问「这个只读程序能不能替别人干活」：PowerShell 会先跑参数里的 `( … )`、`{ … }`，还能在结果上调方法、改属性；程序自己的参数也能写文件或带出别的程序。前者由 `shared/shell/read-only.ts` 的 `hidesWork`（吃 `commandsOf`）管，后者登记进同文件的 `WRITES`。会写文件的短选项按程序登记，不用一个字母通吃：`-o` 在 `sort` 里是输出文件，在 `rg`、`grep` 里是只输出匹配的部分，在 `find` 里是「或者」（以前一律当写文件，「只读」档位下每条都弹卡）。原来只当小标用的判断改成放行依据时，要按放行的标准重新核一遍名单。
- 起因：1bee5f763 让「只读」档位按原来只管小标的 `safeKind` 放行，`Write-Output (npm install)`、`(Get-Item a.txt).Delete()` 都算整条只读，不弹卡。
- 防线：`server/exec/redirect.test.ts`「会写东西、跑测试、等外部状态的命令不当只读」、`server/grants/mode.test.ts`。

## 「不再问」记允许按类、记拒绝只记那一个询问；勾着时按钮上写明会记住

- 规则：同一个勾选框两边的后果差得很远：允许记宽一点只是少弹几张卡，拒绝记宽了会把 Agent 后面的活悄悄堵死。所以拒绝按 `shared/grants/ask-key.ts` 的「同一个询问」记（内容一模一样才算），拿不准就多问一次；默认勾着的选项如果对另一个按钮也生效，后果写在那个按钮上，不能只写在悬停说明里。新加一种弹卡的操作走 `grantGate` 就自带；卡片详情里有每次不同的话（Agent 转述的理由）时给 `same`，不然每次都算新的询问；CLI 自己发的确认也一样（Codex 写沙箱外目录、要额外权限的卡，详情是模型写的理由，漏给过）。判断「用户后来有没有再提起」用 `shared/tasks/own-words.ts` 的 `heardSince`：在提问卡上的回答记成系统消息，只看用户消息会当成没开过口。
- 起因：用户 2026-12-23 同意「拒绝也认『本对话不再询问』」；以前拒绝一条命令后，模型隔几步又请求同一条，用户只能一遍遍点。
- 防线：`server/grants/denied.test.ts`、`scripts/e2e/05-workflow-edge.mjs`「拒绝也认本对话不再询问」。

## 照常放行的不标，只标没按 Agent 想的执行的

- 规则：对话和工具卡片上的小标只给用户要留意的（被拒绝、出错、走了别的路）；默认就该发生的事（自动允许、只读、不用确认）不标，记录照留，放到点开卡片和「放行规则」这种要查时才看的地方。加新小标前先想：平常一轮里会不会每张卡都带着它，会就不加，或者默认关。
- 起因：命令默认放行以后（用户 2026-12-21），几乎每条命令都带着「不用确认，自动允许」「只读，自动允许」，把命令和耗时挤没了；用户 2026-12-25 截图「自动允许的不需要显示这个」。
- 防线：`shared/grants/notes.test.ts`、`scripts/ui/02q-grant-deny.mjs`「自动允许-不标」。
