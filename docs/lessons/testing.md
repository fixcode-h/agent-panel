---
paths: server/**/*.test.ts, shared/**/*.test.ts, web/src/**/*.test.ts, scripts/unit-tests.mjs, scripts/lib/**
---

# 测试：增删、降级和断言

e2e 和假 CLI 在 [e2e.md](./e2e.md)，界面检查在 [ui-check.md](./ui-check.md)。

## 加测试前先查重，同一行为只断言一处

- 规则：先在同名 / 相邻测试文件和 `scripts/ui/` 里搜这条断言再写；输入矩阵已被穷举时派生值只留一条恒等断言（`childSpinning(x) === (childIcon(x) === 'running')`）。
- 起因：`task-stage.test.ts` 13 条 `childSpinning` 期望和 `task.ts` 一行派生重复（12c62bf0）。
- 防线：人工（`changed-tests.mjs --files` 列出附近已有测试）。

## 删测试只有三种理由，都不能是「跑得慢」

- 规则：纯重复、被更强断言完全覆盖、被测代码已删，满足其一才删，结论写明属于哪种和提交。
- 起因：18466ce8「测试精简 7 项」删的都是这三类（`worktree.test.ts` 转 `worktree-merge.test.ts`）。
- 防线：人工。

## 慢或偶发失败的用例降级，不删

- 规则：对时钟敏感、依赖并发窗口的单测改断言（注入时钟 / 事件驱动 / 放宽窗口），不要再拆串行批（2026-11-02 用户嫌慢，`TIMING_FILES` 串行批已去掉）；只等外部事件的用例给事件循环保活（`net.test.ts` 的 `setTimeout` 补 `unref` 空转）；并行跑时分不清是哪一通调用就别取「最后一通」，按本轮提示词匹配再 `waitFor`（`03-chat.mjs`）。
- 起因：拆成计时批和并发批后 `worktree.test.ts` 201s→17s（accfdd85）；并发上限 4 下两处「取最后一通」偶发取错（f0c802d5）。
- 防线：`test:unit`、`test:e2e`。

## 等真实落盘用轮询，不用固定 sleep

- 规则：单测里等定时器触发的真实写盘（`task-store` 合并窗口、`writeJsonAtomic` 的 fsync + rename）要轮询到目标内容出现再断言（`task-store.test.ts` 的 `until`，超时 5s 报出等的是什么）；固定 `setTimeout(r, 600)` 只适合「到点后不该写回来」这种否定式断言。
- 起因：9e0d885 的「窗口内的最后一次一定落地」固定等 600ms，Windows CI 上写盘慢过 200ms，偶发读到 `[]`。
- 防线：人工。

## 这几类测试一条都不能删

- 规则：用户报过的 Bug 的回归用例（`docs/modules/*/bugs/` 每个至少一条）、数据丢失与不可逆路径（`readJson` / `writeJsonAtomic`、回收站、`task-store` 落盘窗口）、凭据与安全边界（访问令牌、越权 403）、执行器与合并流程的关键分支（`server/exec/**`、`submit_merge` 的 hold）。
- 起因：这几类失败重跑救不回来。
- 防线：人工。

## 测试数量和耗时要可见，涨了写清原因

- 规则：看两处——`test:unit` 的分批汇总（计时批 / 并发批各自条数和耗时）、`ui-timings.json`（界面检查分片耗时的快照，不提交）；涨了写一句原因。机器防护是 `rules-check.mjs` 第 14 条（分片要被 `SHARD_FILE` 收录、截图前缀认得出来，见 [ui-check.md](./ui-check.md)）、第 14c 条（分片都登记进 `covers.mjs`）和第 4b 条（文本文件不许含裸 NUL，否则 grep 跳过整份文件）——几条管的事不同，别混说。
- 起因：分片文件、`covers.mjs` 登记和文档三处曾经对不上（2d7daabe、af32cff0）。
- 防线：`npm run lint`。

## 断言要真的打到被测逻辑，且不依赖界面语言

- 规则：e2e 请求要走中间件（Host/Origin、JSON 体，否则 415）。文案断言的期望值都取 `t()`：能 `assert.equal(x, t('…', { name }))` 就别 `assert.match(x, /中文/)`；要正则就 `new RegExp(t('…'))` 并转义。或顶部 `setLang('zh')`（环境变量会被盖掉）。
- 起因：3aa0b22 被 415 拦；3ab9a8d、ded5239c 英文环境挂；`summary.test.ts` 先例又在 `cleanup.test.ts` 4 处、`schedules.test.ts` 8 处写死中文。
- 防线：改断言后 `LANG=en_US.UTF-8` 跑该文件；全量同前缀。

## 临时改坏代码验证失败后，还原别用 git checkout

- 规则：验证测试会失败时可以临时去掉修复，还原别用 `git checkout -- <文件>` / `git restore <文件>`（会丢掉未提交改动）；先 `cp` 或 `git stash push <文件>`，验证完恢复，再用 `git diff --stat` 确认改动还在。
- 起因：修 Pi 面板工具时临时去掉 `process.ts` 兜底，`git checkout --` 还原抹掉了整份修复。
- 防线：人工（还原后看 `git diff --stat`）。

## 用例数只报不拦，拦的是本次净新增

- 规则：各层用例总数不设上限（ADR 0031）；`npm run lint` 只看本次净新增（新增 - 删掉，改名合并不算），大于 0 时提交说明写「测试预算:」理由。不要再加「总数超过 N 就失败」的检查：上限一顶满，之后每个提交都要补说明。重复和过时的用例用「测试验收」的「清理用例」定期一批删。
- 起因：ADR 0024 的硬上限上线两天集成层就停在 740～742，2 条合成 1 条的提交也被当成新增拦下；用户 2026-10-29 要求改成只拦新增、出包报数、批量清理。
- 防线：`scripts/lib/test-budget.test.mjs`。

## e2e 里加一个 step 也算新增用例；提交前的检查和提交用 && 串

- 规则：端到端分片里新加一条 `step(...)` 和单测加一条 `test(...)` 一样算净新增，提交说明要有「测试预算:」段。提交命令把检查和 `git commit` 用 `&&` 串起来（`node scripts/test-budget.mjs --check --message <文件> && git commit -F <文件>`），不要用 `;`，检查命令后面也不要接 `| tail` 这类管道（管道的退出码是后一个命令的，`&&` 照样往下走）：检查没过也会照样提交、推送，而预算检查只看 HEAD 这一个提交，推上去以后只能再补一个提交。
- 起因：910fecd，15-browser 加了一步「授权卡在真服务端上点一遍」，说明里没写测试预算，检查报了未通过，但命令是用 `;` 连的，提交和推送照做了，那次推送的 CI 代码检查失败。这一步覆盖的是：正式版前端连真实服务端时，页面上勾着「本对话不再询问」点允许、规则记下、同类不再弹卡、在「放行规则」里撤销；以前这条链路只在演示后端上点过，真实接口和推送没有一起验证过。
- 防线：`npm run lint` 的 `test-budget --check`（CI 会拦）。

## 测试里还原环境变量按键还原，不给 process.env 整个赋值

- 规则：`finally` 里删掉多出来的键再 `Object.assign(process.env, old)`，不写 `process.env = old`：换成普通对象后再设 `HOME`，`os.homedir()` 读不到，后面的用例会写进前一条用例的临时目录（`server/deploy.test.ts` 加第二条用例时挂了）。
- 防线：`scripts/rules-check.mjs` 第 17 条。

## 带随机编号的结果按编号对照，不排序后和固定顺序比

- 规则：编号是随机生成的（`randomUUID`），断言写成 `Object.fromEntries` 按编号对照，不写 `.sort()` 后和手写顺序的数组比。
- 起因：1a703f0 的 `server/bg/persist.test.ts` 约一半概率失败（另一个线程本地单测报）。
