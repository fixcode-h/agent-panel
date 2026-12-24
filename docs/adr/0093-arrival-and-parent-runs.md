# ADR 0093：等你操作带到达条件，子对话请主对话代跑测试脚本

状态：已接受 · 2026-12-02（决策第 3、4 条「请主对话代跑」2026-12-23 已删除，见文末）

- 影响范围：`shared/user-action.ts`（`until`、`arrival`、`recording`）、`server/plugins/sdk.ts`（`ServerPlugin.arrival`、`McpCallContext.askParent`、`verified.scenario` / `run`，插件接口 22）、`server/plugins/arrival.ts`（新增）、`server/tasks/user-arrival.ts`（新增）、`server/tasks/user-action-settle.ts`（从 `user-actions.ts` 拆出）、`server/tasks/user-actions.ts`、`server/tasks/turn-caps-conv.ts`、`run-asks.ts`（shared 和 server 各一份，2026-12-23 已删）、`shared/bug/task-bug.ts`、`server/tasks/peer.ts`、`server/plugins/mcp.ts`、`server/exec/plugin-run.ts`、`server/exec/run-setup.ts`、`server/panel-tools/user-action-tool.ts`、`web/src/components/tasks/UserActionArrival.tsx`（新增）
- 承接：ADR 0092 的「后果」（设计稿第 8 节二、三期）
- 设计稿：项目文件 `designs/Bug模式自验证与GameTest-设计稿.md`（用户 2026-12-02 确认第 7 节全按推荐，第 2、3 条就是这里的两件事）

## 背景

ADR 0092 之后 Agent 能请用户「进到玩法点」再自己验，但到没到只能等用户点「完成了」：用户常常进了地图忘了点，或者点早了，Agent 拿到的现场不对。另一面，子对话不能跑 GameTest（只有主对话跑，避免几个子对话同时抢一个编辑器），一期只能在结果里写「请主对话跑：…」，主对话转述回来的结论不能当作原文核对，子对话的自证也就记不了脚本这一条。

## 决策

1. **`request_user_action` 加 `until`（到了的判断条件）**：只配 `collect.kind: confirm`。写法 `{by, label, all: [条件…], …}`，`by` 对得上的插件判断（插件接口 22 的 `ServerPlugin.arrival`），条件写法由插件定（UE 用 GameTest 统一条件，另认 `map`、`pie`），最多 12 条。面板在这一轮结束时请插件开始盯（`server/tasks/user-arrival.ts`），插件状态变了就推，卡片上逐条打勾；全部成立时面板替用户点「完成了」，把那一刻的现场（插件给的快照，最多 3000 字）交给 Agent。用户自己点完成 / 跳过 / 交回、对话停止时停掉。判断不了（编辑器没开、插件版本旧）照实写在卡片上，用户仍可以手动点；手动点的时候，交给 Agent 的话写明哪几条当时还没成立。
2. **卡片上「录一段给它」**：插件支持录制时（`watch` 返回的 `record` / `recorded`），用户点了就开始录接下来的操作，结束时录下的文件路径随完成的那句交给 Agent，照着写进脚本的「预备」段。
3. **子对话请主对话代跑（`ctx.askParent`）**：插件在子对话里拒绝跑测试脚本时，调 `ctx.askParent({text, scenario, expect, why})`。面板经 `messageParent` 的 `fix: 'run'` 交给主对话的 AI 马上处理（和请它安排修复同一条叫醒路，不出问用户的卡片）；用户报的 Bug 子对话带了脚本的记一条 `bug.runAsks`。主对话里插件的验证结果带 `verified.scenario` 时，面板按脚本（斜杠、`.json`、大小写、相对不同的根都算同一份）对上名下子对话还在等的请求，把结论作为一条 `ue_gametest` 工具结果写进子对话并叫醒它。
4. **代跑的结论走自证原来的路**：交回的工具结果和插件跑脚本的报告同形（`succeeded`、`outcome`、`runId`），子对话照常放进 `quotes`（kind: run）、`selfChecks` 用 `refs` 引用，核对、闭环判定（改前红、改后绿合进修复确认）都是 ADR 0092 那一套。设计稿原想由面板直接往子对话的自证里写一条，实现时改成交回原文：自证在冻结的报告版本里，面板中途插一条会和 Agent 的版本号、退回计数打架；交回原文后由 Agent 引用，期望对不上（期望 red 却通过了）时叫醒它的那句直接说，不会被悄悄记成验证结果。

## 放弃的做法

- **面板轮询插件问「到了没有」**：插件已经有推送（UE 的 `gt.watch` 只推变化），面板只接推送，不加轮询。
- **子对话直接跑 GameTest、加编辑器锁**：几个子对话抢一个编辑器、PIE 状态互相踩，主对话统一跑更稳。

## 后果

- 插件接口升到 22；不实现 `arrival` / 不调 `askParent` 的插件行为不变。
- 面板重启后正在盯的条件丢失（只在内存里），卡片照旧可以手动点；下一次这一轮结束时不会自动重新开始盯，直到 Agent 发起新的一件。
- 主对话没跑、或跑了别的脚本，子对话的请求一直挂着：子对话照常结束这一轮，主对话收件箱里有请求原文。

## 2026-12-03 更新：测试改成在子对话跑

用户 2026-12-03 改了主意：「父对话不应该能跑测试流程，让子对话跑」。UE 插件 0.86.0 起反过来：父对话（kind=parent）调 `ue_gametest run / step` 被拒并提示交给子对话（`send_to_conversation` / `create_conversation`），子对话、派出的子任务、Bug 对话、工作流直接跑（插件 `ue/server/uekit/gt-parent.ts`）。本 ADR 的「子对话请主对话代跑」那一半不再有插件调用；`McpCallContext.askParent`、`runAsks` 和交回逻辑先留着，兼容还没升级的 UE 插件，旧版插件都升级后可以删掉。Bug 模式提示词里「子对话跑不了测试脚本」的说法已经去掉。到达条件（`until`）那一半不变。

## 2026-12-23 更新：代跑那一半删掉了

决策第 3、4 条（`ctx.askParent`、`runAsks`、把结论写回子对话）整条删除：历史上只有 UE 插件 0.85.0 到 0.85.2 调用过，0.86.0 起测试在子对话里跑，留着只会被误当成现行规则。旧数据里的 `bug.runAsks` 读进来时丢掉，不迁移。

还装着 UE 插件 0.85 的人：插件照常加载、别的功能不受影响，插件卡片上写「先升级插件」（`shared/plugins/outdated.ts`）；子对话里它再请父对话代跑时，拿到的是一句「先升级插件」（`server/plugins/mcp.ts` 留着的 `askParent` 只回这句话），不会报「不是函数」。SDK 里 `askParent`、`ParentAsk` 的类型标了 `@deprecated`，`verified.scenario` / `run` 面板不再读，插件不用改。

到达条件（`until`、`ServerPlugin.arrival`）那一半不变。

## 2026-12-24 更新：全能对话可以自己跑

用户 2026-12-24 同意：全能对话什么都自己做，代码就是它自己改的，再开一个子对话只为跑测试是多绕一圈。UE 插件 0.94.2 起，`PluginRun.parentMode` 是 `solo` 的父对话调 `ue_gametest run / step` 不再被拒，照样先过授权卡，仍然只在用户明确要求在游戏里验证时才跑。协调器和它派出的子任务照旧拒绝；旧面板不给 `parentMode`，分不出全能对话，也照旧拒绝。
