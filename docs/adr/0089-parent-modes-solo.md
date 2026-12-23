# ADR 0089：父对话模式注册表与「全能」主对话

状态：已接受 · 2026-11-29

- 关系：协调器的做法见 [0026](./0026-advanced-role-mounts-user-owned.md)；放行卡沿用 [0070](./0070-user-instruction-override.md) 的 `request_override` / `gateDeny`；不按回复文字判状态沿用 0041、0049。
- 设计稿：项目文件 `designs/全能主对话角色-设计稿.md`。

## 背景

用户 2026-11-29 想「原汁原味」用 Claude Code：模型自己已经很强，不需要协调器那套约束（只统筹不动手、计划格式、写完必须评审、推「接着做」）。要的是一个角色，选了它主对话什么都自己做（设计文档、写代码、测试、提交），不开工作流；子对话只在用户明确分配时开（按设计文档落实、评审），子对话用中档、父对话用高档；评审不默认触发，只在用户要时跑；面板的其他能力照常能用。

以前「父对话怎么做」全挂在「是不是协调器」一个布尔量上：钩子身份、每轮提示、工具注册、子对话收尾门禁、推进各写一处，再加一种做法就会到处写 if。

## 决策

1. **父对话模式注册表** `shared/parent-modes/index.ts`：一种做法一行（`coordinate` 协调器原来的做法、`solo` 全能），字段有 `editFiles`、`workflows`、`delegate`（auto / explicit）、`subtasks`、`nativeAgents`、`nudge`（push / native）、`childRole`、`childReview`（required / onRequest）、`hooksOff`。角色上加 `parentMode` 字段（旧数据按 `coordinate`）。主流程只按字段取值，不按模式名写分支。
2. **内置角色**（`shared/builtin/solo-agents.ts`）：「全能」（父对话，高档）、「落实」（按设计文档实现的子对话，中档）、「评审对话」（只读评审子对话，中档）、「全能约束」（通用约束的精简版，去掉统筹、派单、收尾的规矩）。不是项目默认，按需选；同一项目里协调器和全能可以混用。
3. **子对话只在用户分配时开**：用户发 `/impl`、`/review`、`/sub`，展开成「用户分配」一节交给主对话，主对话照它调 `create_conversation`。面板判断看用户原话开头的命令（`userAssigned`），不看模型回复。没有分配而模型自己要开时，`create_conversation` 走 `gateDeny`（门禁 `child-assign`），用户在放行卡上同意才开，放行不记成「本对话不再询问」。
4. **评审只在用户要时**：子对话收尾门禁按父对话的模式判（`server/tasks/children/review-policy.ts` 的 `childReviewOn`，门禁、收尾提示、提醒共用这一个口径）；全能对话的子对话 `submit_merge` 不要求评审步骤。全能对话里点「审查改动」或发 `/review` 开一个只读评审子对话，不在主对话里就地审（别的对话派「评审」子任务，见 [ADR 0013](./0013-review-diff-only-with-brief.md) 的补充）。
5. **一轮做完就停**：`nudge: native` 时面板不推「接着做」，和终端里直接用 CLI 一样；待办用 CLI 自带的，对话页没有面板计划时显示它（Claude Code、Codex 的新版本已经不给模型待办工具，模型写在回复里，见 [ADR 0038](./0038-chat-roles.md)）。
6. **钩子只留安全类**：全能对话关掉引导模型怎么干活的内置钩子（续跑、恢复计划、只读身份、搜索规范、先读再改、计划节奏、收尾前验证等），推送、危险命令、凭据、临时文件这些守卫照常；它开出的子对话照常。搜索规范的正文照带，只是不写「不合规范的会被退回」（2026-12-23，[ADR 0087](./0087-search-spec.md) 补充）。
7. **CLI 自带的子代理**：全能对话保留 Claude Code 的 Task / Agent（只读调研、并行查找），面板的 `spawn_agents` 不给。按 CLI 定义的参数规则 `nativeAgents` 条件走（`shared/clis/claude.json`），不按 CLI 名字写分支。
8. **同批接进来的 Claude Code 新功能**：权限加「自动模式」（`--permission-mode auto`）；对话名同步给 Claude Code（`--name`，2.1.332 起，`minVersion` 拦老版本）。

候选方案：

- 在协调器角色上加参数「不统筹」：协调器的提示词、钩子、门禁到处要按参数判，等于把注册表拆散写进各处。不选。
- 让模型回复里写「用户要我开子对话」再放行：违反 0041 / 0049。不选。
- 加一个 `request_child` 工具专门请用户分配：放行卡已经能做，过不了 ADR 0067 的准入四问。不选。

## 风险

- 全能对话的约束少，模型可能在没验证的情况下说做完了；这是用户要的取舍，安全类守卫和推送授权照旧兜底。
- 用户用大白话要求开子对话时多一次卡片确认；想跳过就直接用 `/impl`、`/sub`。
