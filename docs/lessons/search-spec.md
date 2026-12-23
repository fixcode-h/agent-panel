---
paths: shared/search-spec/**, server/hooks/enabled.ts, server/hooks/tool-after-hints.ts, server/exec/run-setup.ts
---

# 搜索规范和退回说明

## 给 Agent「改成：……」的命令，照抄必须能跑、意思不变

- 规则：退回、报错里给出能照抄的命令前，先确认换算不丢东西：有变量或命令替换、后面接着 PowerShell 管道、引号括号通配认不准的不给（`shared/search-spec/copyable.ts`），只说规则、原因和写法示例；改好的命令自己再过一遍同一套规则。加一个换算函数就在测试里补「选项的值会不会被当成词或路径」「反义的选项（-not、-v）还在不在」，再把原命令和改好的命令放到临时目录里真跑一遍比结果：看着对的常常一条都搜不到，而且不报错。
- 起因：72 份导出（2026-12-23 核对）里 49 条退回至少 5 条的改法照抄会坏：双引号里的变量被换成单引号，`Get-ChildItem … | Select-Object` 换成 rg 后管道后面取不到属性。同一天评审真跑时又发现 `\bfoo\b`、`--include=\*.ts`、`->Foo`、`struct Foo {` 这些常见写法照抄也搜不到或报错。
- 防线：`shared/search-spec/search-spec.test.ts`。

## 退回一次就多一次请求：不影响结果的小毛病放行，事后提醒

- 规则：守卫要不要退回，先看「照跑会怎样」：结果会错、会卡住、收不回的才退回；命令照跑没有坏处、去掉一处就合规范的（现在只有搜索带 `2>/dev/null`、`2>$null`），放行并在工具结果后面提醒一句，一个对话只说一次。放宽哪一处写在规则表那一行（`soft`），不在守卫里另写判断；同一条命令还差别的就整条照旧退回。
- 起因：核对真实导出，仍会退回的 38 条搜索里 13 条只差 `2>/dev/null`，用户 2026-12-23 同意放行。
- 防线：`shared/search-spec/search-spec.test.ts`、`server/hooks/guards.test.ts`、`server/hooks/dispatch.test.ts`。

## 提示词里「面板会拦 / 会退回」的话跟着实际开关走

- 规则：提示词要说某个守卫会拦时，开没开由 `server/hooks/enabled.ts` 算好传进去，和装钩子用同一份；不在提示词里写死。
- 起因：全能对话一直关着搜索守卫，规范标题却固定写「面板强制：不合规范的会被直接退回」。
- 防线：`server/hooks/enabled.test.ts`。
