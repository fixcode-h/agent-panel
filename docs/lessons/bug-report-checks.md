---
paths: shared/bug/diagnosis.ts, shared/bug/dropped.ts, shared/bug/quotes.ts, shared/bug/quote-shift.ts, shared/bug/stack-check.ts, shared/bug/diagnosis-schema.ts
---

# Bug 诊断报告：交报告时的核对和退回

## 一次列全问题，schema 丢掉的字段要说出来，行号能校准就校准

- 规则：Agent 交上来的结构化报告，核对不过时把各组问题一次列全（编号），不要只报第一处——连续退回有次数上限，三个独立的小问题各退一次就把额度用完了。schema 为容错写的 `.catch`（数组超上限变 `[]`、字符串超长变 `''`）不能静默：交报告和记档案时用 `shared/bug/dropped.ts` 对一遍原样输入和解析结果，丢了的按路径说清上限，排在最前面；否则后面的编号核对会把锅甩给别的字段。Agent 写的行号（代码、日志）能按原文或关键值在附近找到的就校准过去并告诉它，不退回。
- 起因：用户 2026-11-18 导出的 Bug 对话：codeRefs 写了 8 条被 `.max(6).catch([])` 整组丢掉、hop 写成「S2 → S9」、日志行号按 `sed -n | rg -n` 的相对行号算错，三处各退一次，报告没交上去还被说成「换能力更强的模型」。见 [bugs/diagnosis-rejects-silent-drop](../modules/shared/bugs/diagnosis-rejects-silent-drop.md)。
- 防线：`shared/bug/dropped.test.ts`、`shared/bug/quotes.test.ts`「日志引用行号偏了」、`shared/bug/report-check.test.ts`、`shared/bug/tidy.test.ts`、`shared/bug/text-fit.test.ts`、`shared/bug/unchecked.test.ts`。
- 补充（2026-12-23）：「一次列全」在每一组里面也要做到，不只是组和组之间——根因那一组原来缺小节、没评级、没归因会各退一次。档案字段改成先用 `update_bug_case` 记、再交之后，每退一次是两次调用，更不能一处一处退；新加检查时往 `checkReport` 的 `lack` 里加一条，不要提前 `return`。
- 补充（用户 2026-11-18 定）：退回次数只数「问题没变少」的，问题比上次少算在往前改；另设这一段一共 6 次兜底。停下时警告和父对话上报都带最后一次退回原文，不说「换能力更强的模型」。关键代码 codeRefs 不限条数。
- 补充（2026-12-23）：退回只留给「内容缺了、写错了」。Agent 照退回的话机械改一遍就能过的，由面板当场改正、写进回执：编号没写、两个出错点、「S2 → S9」、重写时漏了还在引用的条目（`shared/bug/tidy.ts`）；空白、大小写、省略号、grep 行号前缀、标记偏得远、一段超过 30 行、写的是函数里面的行号（`text-fit.ts`、`quotes.ts`、`stack-check.ts`）；`fromChat` 写得不合适的当没带。判断标准是「改完之后报告的意思有没有变」：把 `n > max` 抄成 `n >= max` 仍退回，那是看错了代码。拿 59 份真实报告回放过：退回的 27 份里 12 份只因为格式，改完一份都不再退。
- 补充（2026-12-23）：到退回上限时，最后一版原样记成报告交给用户（`Diagnosis.unchecked`，弹窗标「未通过核对」并列出没过的条目），不只给一行警告；只有流程没走到这一步、没有内容能给用户看的才停下。这一版不自动通过、不按对话里的话记成确认、不算自证闭环，用户的决定连同没过的条目一起交回给 Agent。

## 沿用上一版的引用不按现在的文件重核；「同样的问题」按原话算

- 规则：档案字段不传就是沿用（`mergeCase`），所以沿用的 codeRefs（有快照）和 quotes（之前某一版原样交过）已经核对过，交新一版时不按现在的文件、日志重核——修复会挪行号、日志会轮转，重核只会退回 Agent 改不了的东西（`resolveSources` 的 `given`）。Agent 这一轮自己写的（用 `update_bug_case` 记的、交报告时直接带的，`BugCase.noted`）照常核对。编号对不上而 chain / hypotheses 是沿用的，退回里说清是哪组没传、要按新编号一起重写。连续退回只把原话一样的算「同样的问题」，换了一处问题从 1 重新数，和退回时说的「同样的问题连着退回 3 次」一致。
- 起因：用户 2026-11-25 导出的 Bug 对话（管家换局部包围盒后仍浮空）：修完验证后出第 2 版方案，沿用的 C2 因删临时日志挪了 29 行、Q1 所在的日志轮转只剩 37340 行，Agent 不传也被退回；「行号不存在」「编号对不上」各一处被算成「3 次问题没有变少」，两次停下等用户。
- 防线：`shared/bug/quotes.test.ts`「沿用上一版的引用」、`shared/bug/diagnosis.test.ts`「换了一处问题不算同样的问题」。

## 「这一轮写过没有」从用户最近一次给东西算起，不从上一份交成功算起

- 规则：面板替 Agent 记「哪些字段是这一轮写的」（`BugCase.noted`）时，凡是会开始新一轮的事（用户贴来日志）都要把每轮必须重写的那几项（`logPlan`、`collect`）去掉；只在交成功时清空，中间更新过的旧计划会冒充新一轮的。
- 起因：3b1904fc4 把「要在这次参数里写」换成按 `noted` 判断，加日志时更新过计划的，用户贴日志后不重写也能交上去。
- 防线：`shared/bug/report-check.test.ts`「日志计划和复现步骤每一轮重新记」。
