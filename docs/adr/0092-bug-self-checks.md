# ADR 0092：Bug 流程记 Agent 亲手验证（自证），验证阶段按缺口收放

状态：已接受 · 2026-12-02

- 影响范围：`shared/bug/diagnosis-schema.ts`（`BugSelfCheck`、`selfChecks`）、`shared/bug/self-check.ts`（新增）、`shared/bug/self-check-md.ts`（新增）、`shared/bug/quotes.ts`、`shared/bug/recheck.ts`（`mergesVerify`）、`shared/bug/diagnosis.ts`、`shared/bug/auto.ts`、`shared/bug/phase.ts`、`shared/bug/diagnosis-md.ts`、`shared/bug/diagnosis-card.ts`、`shared/user-action.ts`、`shared/builtin/bug-method.ts`、`server/panel-tools/diagnosis-tool.ts`、`server/panel-tools/user-action-tool.ts`、`web/src/components/tasks/DiagnosisDialog.tsx`
- 修订：ADR 0045 的「验证固定请用户复现」；`request_user_action` 在 Bug 对话里一律拒收的做法（`shared/user-action.ts`）
- 设计稿：项目文件 `designs/Bug模式自验证与GameTest-设计稿.md`（用户 2026-12-02 确认第 7 节全按推荐）

## 背景

用户 2026-12-02 导出的一次 Bug 子对话（内景装修换色，家具切回后颜色不恢复）：Agent 在修复确认之前就已经在 PIE 里用 Lua、Python 构造故障拿到「改前错、改后对」，但报告里没有地方放这些证据，只能写进描述；修复确认后流程固定要它交验证、请用户复现，用户 5 秒就点了「结束」；它想请用户进到那张地图，`request_user_action` 在 Bug 对话里被直接拒收。另一面，真实界面上的「点家具页签 → 选中 → 切回」从来没人走过，出错条件是 Agent 造出来的，报告也没说。

## 决策

1. **档案加 `selfChecks`（自证）**：一条一项，编号 V1、V2…，写证明什么、在哪验（编辑器世界 / PIE / 独立游戏 / 真机日志 / 单测）、手段（flow 真实流程 / inject 构造故障 / direct 直接调接口 / script 测试脚本）、改前改后、期望和实际、覆盖调用栈的哪几跳、验了影响面哪几条、结论（red / green / fail / observe）。`update_bug_case` 随查随记，`submit_diagnosis` 冻结进那一版，不加新工具。
2. **面板核对，不信 Agent 抄的**：`refs` 只认 `quotes` 里的 run / log（原文已逐字核对过）；`actual` 里的键=值、引号里的字、两位以上的数字要在被引用原文所在的那次工具输出里找得到；工具输出带世界、地图时面板按它标环境；`method: script` 的通过没有由面板从测试报告（`succeeded`）取，和 Agent 写的 red / green 对不上就退回。问题一次列全，退回计数和别的核对一样。设计稿原想给每次工具调用一个短编号来引用，实现时改成引用 `quotes` 的编号：原文本来就要放进 quotes，少一套编号。
3. **「还没验到」由面板算**：flow / script（没失败的）覆盖整条调用链；direct / inject 只覆盖写了的那几跳和往下的；inject 记成「出错条件是构造的」；影响面每条要么有自证、要么有 `result.impactChecks`。只在记过自证的报告上出这一节，免得纯单测的 Bug 满屏缺口。
4. **验证按缺口收放**：测试脚本改前 red、改后 green（面板从报告取的结论），且影响面都有记录时，用户确认修复就同时算验证通过（和回归测试命令复核通过一样记 `merged`，`mergesVerify`）。否则修复确认后的提示词要它先补齐自己能补的，只把只有用户能补的缺口交 `phase: verify`；验证页把「还没验到」放最前，已验的收进「依据和背景」。用户在验证页点结束时，交给 Agent 的话写明哪些没验到，收尾总结不能写成验证通过。
5. **Bug 对话放开「准备环境」的 `request_user_action`**：只认 `collect.kind: confirm`（进到玩法点、开 PIE、打开某个界面），到了 Agent 自己验；复现贴日志、交验证结果照旧走诊断报告。一期没有自动判断「到了没有」，用户点「完成了」就算（用户 2026-12-02 定第 3 条）。

## 放弃的做法

- **另加一个 `submit_self_check` 工具**：自证和档案其他字段一样随查随记、随报告冻结，进档案就够，不过 ADR 0067 的准入。
- **只检查引用的调用存在、不核内容**：Agent 抄错值、转述成「通过了」的情况拦不住（用户 2026-12-02 定第 5 条按推荐核内容）。
- **始终保留验证这一步、只把已验的折叠**：脚本改前红、改后绿已经比用户手动复现一次更可靠，再请一次只会被跳过（用户定第 1 条）。

## 后果

- 报告根因、修复页多「Agent 亲手验证」一节，修复页和验证页多「还没验到」；没记自证的旧报告不变。
- 脚本由子对话交主对话跑、结果自动记回自证，到玩法点的条件监听，现场改动进账，分别在设计稿第 8 节的二、三期做；一期里子对话仍按 `CHILD_DENY_TEXT` 写「请主对话跑：…」交回，结果由它自己原样引用进 quotes。
- 自证核对依赖对话里留着工具输出：输出被截断时关键值可能找不到，Agent 要引用能看到值的那一段，或换一次能打出值的调用。
