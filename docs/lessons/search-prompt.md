---
paths: shared/engine/prompt-parts.ts, shared/capability-router/find/**, server/capability-router/find/**, shared/mcp-catalog/code-index.ts, shared/mcp-catalog/tool-params.ts, server/hooks/tool-after-hints.ts, server/mcp-catalog/code-index.ts, server/mcp-catalog/external-titles.ts, skills/project/**
---

# 找代码的提示词

## 找代码只写「用面板的 find」，不点名各家工具

- 规则：给 Agent 的提示词、角色、Skill 里找文件、找代码只写「用面板的 find」（ADR 0081，`shared/engine/prompt-parts.ts` 的 `searchPart`），走 VS、IDEA 还是文本由面板定；新接一家的查找工具在插件的 `findSources` 里登记，不改提示词，也不让用户在设置里手填工具名。
- 规则：提示词换了写法、不再用某份数据时，同一个提交里把只为它存在的设置项、拼文字的函数和登记表一起删掉。项目设置的「代码索引工具」在改成 find 之后填什么都不起作用，还写着「指定后只用这里的」，留到 2026-12-23 才删。
- 起因：2026-11-14 用户报协调器查 GM 无效时先 grep 整个目录（还失败一次），追问后用 UEToVS 的 `search_lua` 一下就定位；C++ 也一样。搜索规则散在 7 处、都只写 rg，UEToVS 的工具名从没出现在提示词里，Claude Code 还把 MCP 工具延迟加载。
- 防线：`scripts/rules-check.mjs` 第 24 条、`server/engine-steps.test.ts`「在项目里：找文件、找代码只有一句……」。

## 别家工具的参数名不手写进提示词，从探测到的参数表生成

- 规则：提示词里要说某个别家 MCP 工具该传什么参数时，从缓存的参数表生成（`shared/mcp-catalog/tool-params.ts`，`ideMcpLines` 的写法），没有参数表就只写「照工具自己的参数表传」，不点名参数。面板自己工具的参数名写进提示词、说明、报错时，用真实的参数名（「`knowledge_lookup` 的 query 写 id」，不写「带 id」）。
- 起因：9545c4d（#398）提示词里手写了「传 `projectPath`」，Agent 照着给 `lua_code` 也传了，被当成未知参数整次失败；A2 的扫描又查出面板自己的提示词里三处写了不存在的参数（`knowledge_lookup` 带 id、`end_turn` 的 blocked、`message_workflow` 的 later）。
- 防线：`server/panel-tools/prompt-params.test.ts`、`shared/mcp-catalog/code-index.test.ts`；运行时由内置提醒「参数传错时补参数表」兜底。

## IDE 的 projectPath 是 IDE 定项目用的，不按工具参数表决定传不传

- 规则：JetBrains IDE 的 MCP 服务器在调任何工具（含插件的 `lua_code`）之前先按调用里的 `projectPath`、请求头 `IJ_MCP_SERVER_PROJECT_PATH`、客户端 roots 定项目，开着多个项目又都没有时直接报 `Unable to determine the target project`，工具跑不到。提示词不再写「只有参数表里列了 projectPath 的工具才传」；报这个错时由工具后提醒（`server/hooks/tool-after-hints.ts` 的 `ideProjectHint`）按工作目录从报错的 `Currently open projects` 挑出路径让 Agent 带上重调，并记下来写进之后每轮的调用规矩，挑不出来就列编号让用户选。
- 起因：#398 之后提示词按参数表只让带 projectPath 的工具传它，`lua_code` 的参数表里没有，Agent 不传，IDE 开着两个项目时整次失败（2026-11-23 用户截图）。
- 防线：`server/hooks/tool-after-hints.test.ts`、`shared/mcp-catalog/ide-project.test.ts`、`shared/mcp-catalog/code-index.test.ts`。

## 能力路由按目标类别选路，不一条路挨个试到底

- 规则：查找按目标类别走（`shared/capability-router/find/categories.ts`）：项目和引擎的 C++ 先问 VS、Lua 先问 IDEA，给了扩展名但不是代码的（json、ini、csv……）只走面板（文件索引 + rg），看不出类型的先走面板、没查到才问外部服务。新能力有几条路时同样先按目标认类别再排路，不把所有外部服务挨个试一遍。
- 起因：2026-11-27 用户截图：查一个只在 `*.json` 里的词，find 先调了 `uetovs·find_references` 和 `idea·lua_code` 才走面板，白等一秒多；当时语言推不出（other）就把外部路都试一遍。
- 防线：`shared/capability-router/find/categories.test.ts`、`server/capability-router/find/order.test.ts`。

## 用户点名的技能面板带上，翻技能目录的搜索退回

- 规则：用户（或对话目标、工作流节点）在话里点名的技能，只要面板放得进技能目录（自带、开着的插件、按项目的、`~/.agents/skills` 里的），就给它另放一个技能目录，并在这一轮的消息里说路径（不进系统提示词，`skillsNamedIn` + `prepareRunSkills` 的 `named`）。在 `~/.agents/skills`、各 CLI 的用户目录（CLI 定义 `auth.home`）、`run-skills` 里搜的命令按搜索规范 `skill-dir` 退回，说技能在这一轮的技能目录、没有就告诉用户；`$HOME`、`$env:USERPROFILE`、`%USERPROFILE%` 按用户目录换算。
- 起因：2026-12-01 实跑（碰杯三份 GameTest 脚本）：用户说「按新技能 ue-gametest-verify 重写」，角色没带这两个 UE 插件技能，Agent 照「<技能目录>/<名字>/SKILL.md」猜路径读失败，接着 6 次 rg 在 `$HOME/.agents/skills`、`~/.claude`（连会话记录）、项目里翻 SKILL.md；`$HOME` 没换算，守卫当成工作目录下的相对路径放过了。
- 防线：`shared/skills/activation.test.ts`、`server/skills/run-skills.test.ts`、`shared/search-spec/search-spec.test.ts`。
