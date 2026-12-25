---
paths: shared/engine/review-loop.ts, shared/review/gate.ts, shared/review/since.ts, server/exec/review-since.ts, server/exec/review-kept.ts, server/turn/keep/since.ts, server/tasks/merge/checks.ts, server/review-gate.test.ts, shared/builtin/agents.ts, server/orch-mcp.ts, server/exec/git.ts, shared/review/ask.ts, server/tasks/routes/actions/review.ts
---

# 收尾评审

## 评审只出意见，采不采纳由执行方核实后定，门禁不只认「通过」

- 规则：收尾门禁（`shared/review/gate.ts`）放行的条件是「评审通过」或「执行角色对最近一次评审的每条 🛑 写了处置」（`submit_merge` 的 `review_triage`：fix / reject / defer + 怎么核实的）。不要在提示词里写「不要自己把 🛑 判成不重要」「复看到通过为止」这类把评审当裁判的规则；评审的 🛑 要有门槛（需求要求、用户可见可复现），复看接着上次的会话（`spawn_agents` 的 `resume`）只看增量，有轮数上限。
- 起因：b027ca9 起门禁只认评审的「通过」，执行角色又不许驳回 🛑：一组统计口径被评审连退八次，三个小修复 1h22m 没交付（见 [ADR 0009](../adr/0009-review-findings-triaged.md)）。
- 防线：`server/review-gate.test.ts`（不通过时按处置放行）、`server/core-agents.test.ts`（执行、评审的提示词）。

## 子任务交回不限字数，全文交回

- 规则：子任务交回派它的对话不设字数上限，也不按一批的个数分份额：总结、原文、失败原因都给全文（`shared/helper-batch.ts` 的 `batchOutputs`、`shared/engine/helpers.ts` 的 `settleHelperBatch`）。只去掉前面边查边说的过程话（`finalReport`、`conclusionOnly`），去的时候从第一条像样的报告开始整段留着，不能按字数切。工作流节点交给下游的仍走 `storeOutput`（超过 `MAX_OUTPUT` 存文件、写明路径）。
- 起因：先是评审输出 3～4 万 token，执行只看到开头 4000 字；加了「存文件 + 写路径」和一批 12000 字的份额后，用户 2026-12-25 的真实对话里过程话占满份额，近一万字的报告一个字没交回去，用户定「子任务交回不要限制字数」。
- 防线：`server/engine-steps.test.ts`「子任务交回不限字数」、`server/tasks/helper-full-return.test.ts`。

## 评审花的是回合数：通过就收尾，别为建议再开一轮，评审只看代码

- 规则：意见分高级 / 中级 / 低级 / 建议：高级、中级逐条处置；评审通过后只顺手改不改变行为的低级，改行为 / 布局的低级和建议记进交接的「遗留和后续」。评审只做代码层面的审查（用户要求）：不跑测试、不搭测试环境、不写测试或复现脚本，改动由面板一次附进提示词（`reviewDiff`，复看只附增量），怀疑从代码推导写成失败场景，复现交给执行者；所以它的结论不当真，执行者对每条要改的意见重新评估真假、级别和改法再动手（[ADR 0010](../adr/0010-review-code-only.md)）。
- 起因：2026-10-24「状态栏拆三行」第 1 轮已通过，执行去落 5 条 💭，其中一条（+N 移进卡片容器）改出窄屏被裁的 🛑，又多两轮；三轮共 20 分钟，工具本身只用了约 4 分钟，其余是评审每轮重跑 typecheck / lint / 演示构建 / 界面检查、摸索本机 Playwright 路径的来回。
- 防线：`server/core-agents.test.ts`（执行、评审的提示词）。

## 要不要再评看评审之后改没改过文件，不看计划换没换、改了几行

- 规则：收尾门禁拿评审那一刻（`TaskStep.snapshot`：git 项目是快照，P4、SVN、没有版本管理的是留底的标记，[ADR 0112](../adr/0112-kept-turn-changes.md)）和现在比，都经 `server/exec/review-since.ts` 的 `sinceReview`，不另写一套判断：没再改就算评过，换了新计划也一样；又改了就要 `resume` 那次评审看增量，只改了注释、文档、配置值的逐个文件写 `skip`。不设行数阈值，不给「补了断言就不复看」这类例外；说不清（旧记录、快照或留底被清、重启漏了命令）看整份并写明原因，读不出来（git 出错、P4 忽然连不上）要报错，都不能当成没改过。看不到增量的文件（脚本改的、二进制）单独写明、附整份，别的照样只附增量；跑命令产生的、没加进版本管理的文件不算又改了，不然编译一次就要再评一遍。快照在不在看 `cat-file --batch-check` 的输出，不认 git 的英文报错（报错跟着系统语言走）。拿哪次评审比，只认跑完并交了结论的；和它同时派的另一份没跑完，不能拿它顶。排除合并带进来的文件时，解冲突亲手改的要留下（提交过的看 `git show --remerge-diff`，没提交的和 `MERGE_HEAD` 比）。门禁、计划里那条评审步骤（`shared/plan/review.ts`）、复看附的差异三处用同一份清单，别各算各的。
- 起因：门禁原来只看计划步骤的状态和最近一次结论：评审通过后又改了逻辑照样放行，换一份新计划却要从头再评一遍（2026-12-23）。同一天复查：第一版把解冲突时改的逻辑当成「合并带进来的」、把同时派的两份评审当成一份，都会没人看过就放行。
- 防线：`server/exec/review-since.test.ts`、`server/review-gate.test.ts`、`server/tasks/merge.test.ts`、`scripts/e2e/21-review-delta.mjs`；不是 git 的在 `server/turn/keep/since.test.ts`、`since-p4.test.ts`、`server/exec/review-kept.test.ts`、`scripts/e2e/23-p4-review.mjs`。

## 判断「又改了没有」：读不出来算改过，分界的那一刻要把正在记的断开

- 规则：收尾门禁里问「改没改过」的地方，读取失败不能 `catch` 成空数组，要么说明原因请它稍后再试，要么当成改过往下查。以评审、验收为界的，界线那一刻把正在记的那一轮断开（git 项目是 `server/turn/changes.ts` 的 `cutTurnChanges`，别的是 `server/turn/keep/ledger.ts` 的 `markKept`、`cutKept`）；消息里的改动要到一轮结束才有，同一轮里收尾的直接看快照、留底。独立分支不看时间，看还有什么没合回去：请求收尾之后、父对话合并之前改的不在那次合并里，时间却比验收早。用哪种办法比，看当时记下来的是哪种编号，不按目录再认一遍版本管理。
- 起因：P4 增量评审第一版：断线时只用 `sed` 改过的子对话被当成没改过文件；验收之后同一轮里又改的直接放行；`.git` 用不了的目录每次都「接不上」，评审多少次都收不了尾（2026-12-23）。修的时候只修了 P4 那一半，git 项目同样的漏洞是合并前复查才补上的：一条规则有几种实现时，改了一种就把别的都试一遍。
- 防线：`server/tasks/merge.test.ts`、`server/turn/keep/since-p4.test.ts`。

## 说「没有可审的」「撤回去了」只认和改之前一样，不拿为别的目的筛过的清单反推

- 规则：不是 git 的项目里，还剩哪些可审用 `keptLeft`（`server/turn/keep/since.ts`）看。只拿现在的内容和改之前比不够：撤完以后别的对话又改了同一个文件就对不上了，撤销要留记录，自己改回去的再按留底认。改文件的工具调用撤了也还留在消息里，拿它反推的地方（git 项目的「更改」清单也是）都要减去撤掉的（`own-changes.ts` 的 `undoneFiles`）。`keptWhole` 给的是「算数的改动」，已经筛掉了脚本新建没 add 的、新生成的二进制，用「不在里面」当「撤回去了」，这些文件就没人看了。没有留底的（脚本改的）在 P4 里能看出是不是 `p4 revert` 掉了，别的说不清，算还在；撤销时留下没动的文件（那一轮已经标成撤销过）也还在。页面上能不能审、交给评审哪些文件要用同一份结果，不然会派出空评审。
- 起因：96c258db5、3c49fa3f2、6a1357c07 按 `keptWhole` 有没有它来判断，只用脚本生成过文件的对话被说成「没改过文件」（2026-12-23 评审查出）；改成只比内容以后，撤掉了、别的对话又改过的文件仍会派出一次空评审。
- 防线：`server/exec/review-kept.test.ts` 的「脚本新生成的二进制」「脚本新建没 add 的源码」「撤掉以后别的对话又改了」、`server/tasks/routes/actions/review.test.ts` 的「都撤回去了」「这个对话改的已经撤掉」、`server/turn/changes.test.ts` 的「撤掉以后别的对话又改了」、`scripts/e2e/23-p4-review.mjs`。

## 只读评审：背景由对话交，边界写成数字

- 规则：评审只评改动的行；需求、改动、检查结果由派它的对话写进交接单 `review`（第一次 `goal`、`checks` 必填），读代码次数、时限放 `shared/review/limits.ts`，差异只取该评的文件、不带整个函数，提示词开头不带搜索排除、编译收尾这些写给动手角色的段落（[ADR 0013](../adr/0013-review-diff-only-with-brief.md)）。
- 起因：ADR 0010 之后一次评审仍要二十多分钟：`-W` 把几千行组件整个带进差异，「全部改动」混进别人的提交，设定又要它先读模块地图、模块文档和 bugs.md 再去找调用方。
- 防线：`server/core-agents.test.ts`、`server/engine-steps.test.ts`（没带交接单拒绝派、只取点名的文件）、`server/exec/review-diff.test.ts`。

## 节点验收退回时交回 submit_verdict 的意见清单，按进展计轮，到上限问用户

- 规则：工作流节点的验收循环只走 `shared/engine/review-loop.ts`：返工提示和停下提示都带 `submit_verdict` 交的 blockers 原文（必须改 / 建议分开），不能只转验收 Agent 回复里的文字（回执叫它别在回复里重复结论）；轮次只数必须改的问题没比上一轮少的，另有 maxRounds 两倍的总兜底；到上限用 `reviewLimit` 弹卡让用户选按现状通过 / 再改一轮，不直接按失败停下；重新执行没通过的节点用 `carriedFeedback` 带上最后一轮意见。门禁角色的不通过只认出口门禁，其余写成建议。
- 起因：2026-11-25 用户导出的「碰杯玩法」任务：「写规范」被规范门禁连退 3 轮停下，必须改的问题 6 → 3 → 1 一直在收敛，节点却每轮都说「F7–F9 原文没看到」，最后一轮的意见在重跑时也丢了。
- 防线：`shared/engine/review-loop.test.ts`、`scripts/e2e/05-workflow-edge.mjs`（轮数用完弹卡、两种选择）。

## 替用户开一轮的按钮，把对话的每种状态都走一遍，尤其是「已经合回去」和「名下有父对话」

- 规则：按钮、命令替用户发一条消息时（审查、重试这类），先列出对话会停在哪些状态再写：正常停着、答完留着进程、独立分支在用、已经合回去（目录回收了，再开一轮会重建分支并把 `baseRef` 换成新的起点，「这个对话的改动」变成空的）、分支丢弃了、是别人的子对话（要走 `trackDirect` 挂到父对话的计划上）。评审收到「没有改动」会给出「没问题」，比报错更误导人，拿不到差异就当场说。
- 起因：9292ecd06 把「审查改动」改成派评审，只测了还没合回的子对话：合回去的点了，评审收到「没有改动」。
- 防线：`scripts/e2e/21-review-delta.mjs` 的「已经合回去的子对话点审查改动」、`server/tasks/routes/actions/review.test.ts`。
