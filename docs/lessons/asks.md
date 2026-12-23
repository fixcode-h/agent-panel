---
paths: server/asks.ts, server/custom-tools/agent.ts, shared/custom-tools/expand.ts, server/exec/panel-requests.ts, shared/push-auth.ts, web/src/components/chat/QuestionPanel.tsx, web/src/components/tasks/ChildAskCard.tsx, web/src/components/tasks/RequestCard.tsx, scripts/ui/02c-element-pick.mjs, server/exec/rpc/codex-ask.ts, web/src/components/tasks/FlowAskCard.tsx, web/src/components/chat/question-draft.ts, server/tasks/flow-ask.ts, shared/flow/ask-again.ts
---

# 提问窗口

## 提问窗口的关闭：这个问题不回答，终止当前对话

- 规则：凡是弹 `QuestionPanel` 的地方，右上角的关闭都是「不回答 + 终止对话」，不是收起、也不是只暂停：任务页走停止并当场作废 `task.requests`（`dropRequests`），子对话请你决定的走 `/tasks/:id/parent-asks/close`（父对话卡片记 `declined`、子对话连进程终止），其他会话走 `/asks/:id/close`（`askSession` 的 stop）。接口返回的状态里不能再带着提问，不能等进程收尾再清。
- 起因：c649562 之前停止接口返回的任务还带着提问，窗口关不掉；子对话的选择窗口关闭只是收起，用户纠正为「关闭表示不回答，终止当前对话」。
- 防线：`scripts/e2e/05-workflow-edge.mjs`、`scripts/e2e/04-subagents.mjs`、`server/asks.test.ts`、`scripts/ui/02c-element-pick.mjs` 的提问窗口和子对话提问截图。

## 授权不是提问：要用户点头的事走「允许 / 拒绝」卡，不借提问工具

- 规则：要用户授权才能做的事（推送并合并主干这类）由面板工具发 `kind: 'tool'` 的授权卡、`purpose` 标明用途（见 `server/exec/panel-requests.ts`），回答由面板记下；不让模型用 ask_user / AskUserQuestion 问：提问的回答面板认不出用途、记不下，「提问」关着时还会被自动答成「按你的判断继续」，等于模型自己决定。自动作答只管 `kind: 'question'`。
- 起因：c5e5c5d8 起项目推送策略「第一次需要推送时问一次」靠提问工具问，「提问」默认关着，推不推实际由模型自己定。
- 防线：`server/exec/panel-requests.test.ts`、`scripts/e2e/07-local.mjs`「推送授权」。

## CLI 发来的请求先分清是授权还是提问，再决定走哪张卡

- 规则：接 CLI 的一种新请求（Codex 的 elicitation、request_user_input 这类）时，先看它是在「要用户点头」还是「问用户问题」：要点头的发 `kind: 'tool'` / `'command'` 的授权卡，不发 `kind: 'question'`。「提问」开关关着时所有 `question` 都由面板自动答成不同意，授权混在里面就是全部被拒。面板自己挂的 MCP 服务在 CLI 定义里直接放行（Codex `default_tools_approval_mode="approve"`、Claude Code `--allowedTools mcp__{name}`）。自动作答的那句话要交到模型手里，协议的回答里带不了就写进答案正文。
- 起因：8baadbd 接上 Codex 的 elicitation 时一律当提问，Codex 0.129 起对没标只读的 MCP 工具逐个发确认（`_meta.codex_approval_kind = mcp_tool_call`），用户 2026-12-18 导出的对话里面板的 5 次工具调用全部「user rejected MCP tool call」。
- 防线：`server/exec/rpc/codex-ask.test.ts`；协议形状用真的 Codex 二进制 + 假 Responses 接口实测（办法见 `docs/lessons/cli.md`「CLI 升级先看变更」）。

## 用户自己存下、看过的东西，Agent 调用时默认不弹授权卡；要确认的做成可选开关

- 规则：用户审过并保存的能力（自建工具这类）默认和普通工具调用一样直接跑，不按「会改文件」「影响外部」自动弹卡；需要每次过目的给一个按项开的开关（默认关），保存弹窗和管理页都能改。Agent 刚拼、用户还没看过的（草稿试跑）才默认问。
- 起因：自建工具一期按影响弹卡（ADR 0082），用户 2026-11-26 问「为何调用自建工具弹这个窗口，默认调用不就好了」，改成 `confirm` 字段默认关。
- 防线：`shared/custom-tools/custom-tools.test.ts`（needsConfirm）、界面检查 `scripts/ui/07b-custom-tools.mjs`。

## 用户的选择交出去了才标成已回答；等回答的那一方没了，写清原因并给一条能接着做的路

- 规则：回答要交给别的执行单元（节点、子对话）时，先按服务端当时的状态看它还收不收，收不了就返回照实的原因、不动「已回答」；重跑、再起一次这类贵的动作先占住标记防止点两次，交接失败再改回来。卡片和服务端用同一份判定（「待你决定」是 `shared/flow/ask-again.ts` 的 `flowAskRoute`），不各写一份条件。嵌在对话里的 `QuestionPanel` 传 `draftKey`：运行状态变了、切视图会重挂它，没提交的选择要留得住。
- 起因：「待你决定」做成能直接回答的卡片时（2026-12 初）先标已回答再交，运行已经结束时只回一句「这次运行已经结束了」，用户的选择白点；2026-12-23 改掉。
- 防线：`server/tasks/flow-ask.test.ts`、`shared/flow/ask-again.test.ts`、`scripts/ui/02r-flow-ask.mjs`。
