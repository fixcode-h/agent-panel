# mounts：挂载到 Agent（面板外的 Agent 共用约定和技能）

- 状态：documented
- 职责：生成面板目录里给面板外 Agent 读的 AGENTS.md（通用约定 + 技能索引），并在用户点了之后往 Agent 的全局说明里写、换、删指过去的那一段
- 源码：`shared/shared-doc/`、`server/shared-doc/`、`shared/mounts/`、`server/mounts/`、`web/src/components/settings/mounts/`
- 入口：`server/mounts/index.ts`
- 关键词：挂载、卸下、桌面版 Codex、共用技能、shared/AGENTS.md、技能索引、通用约定、agent-panel:start、globalDocImport、agent-mounts.json、shared-doc.json
- 更新：2026-12-18

为什么这么定见 [ADR 0108](../../adr/0108-mount-to-agents.md)；技能怎么拆出通用正文见 [ADR 0107](../../adr/0107-skill-panel-part.md)。

## 两块

**面板目录的 AGENTS.md**（`<数据目录>/shared/AGENTS.md`）

- 内容由 `composeSharedDoc`（`shared/shared-doc/compose.ts`）拼：开头的说明、通用约定、技能索引。
- 通用约定存 `config/shared-doc.json` 的 `body`；没写过时用 `sharedRulesTemplate()`（`shared/shared-doc/rules.ts` 从内置「通用约束」筛）。要改默认筛掉什么，改 `DROP_SECTIONS` 和 `PANEL_WORD`。
- 技能行由 `sharedSkillRow`（`shared/shared-doc/skill-row.ts`）算。来源：用户的全局技能、自带技能、开着的插件带的技能；能不能列只看关联度。
- 重新生成的时机：`server/skills/sync.ts` 末尾（启动、插件变动）、技能库有写操作之后（`server/library.ts` 的中间件）、保存这一页。都走 `refreshSharedDoc()` 排队，内容没变不写。

**挂载**

- 块的文字和增删在 `shared/mounts/block.ts`（纯函数）：`mountBlock`、`applyMountBlock`、`removeMountBlock`。
- `server/mounts/index.ts`：`mountRows`（每个 Agent 的状态）、`mountAgent`、`unmountAgent`、`unmountAll`、`isMounted`。状态有五种：没挂、已挂载、被改过、那一段没了、要更新。
- 哪些 Agent 能挂：CLI 定义里有 `globalDoc` 的。写导入还是写文字看定义里有没有 `globalDocImport`，不按名字分。
- 定义里写了 `globalDocOverride`（Codex 的 `AGENTS.override.md`）的，那个文件有内容时 Agent 只读它：`mountRows` 带上 `overriddenBy`，页面把「已挂载」换成「没生效」并说明怎么办。
- 面板启动挂载了的 Agent 时，`server/exec/system-rules.ts` 在系统提示词里加 `IN_PANEL_NOTE`。

## 改这里时注意

- 往 Agent 的文件写东西只能经 `outsideScope(cli, 'global-doc', …)` + `noteOutside`，e2e `18-outside` 会查主目录里多出的文件都记了账，并查卸下后和挂载前一模一样。
- 块外面的内容一个字不能动；改 `applyMountBlock` / `removeMountBlock` 后跑 `server/mounts/mounts.test.ts`。
- 界面检查分片 `05e-mounts` 连真服务端跑，Agent 的全局说明是临时用户目录里真的文件。
- MCP 不在这里处理（用户 2026-12-18 定）。
