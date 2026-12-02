# 一个分支的模块文档被另一个分支判成过时清理掉

- 状态：已修复（`server/docs/group.test.ts`、`server/hooks/guards-docs.test.ts` 通过）
- 症状：P4 各分支共用项目外文档根，A 分支写的模块文档到了 B 分支对不上 B 的代码，子任务「清理 xxx 过时模块文档」把它删掉
- 入口：`server/module-map.ts` 的 `goneModulesNote` / `moduleIndexText`、`server/docs/group.ts` 的 `resolveDocGroup`、「文档」角色 `task=清理`
- 根因类型：分支认不准 + 删除规则只在一处看分支
- 模块：`server`（`server/docs/`、`server/hooks/guards-docs.ts`）、`shared`（`shared/module-docs.ts`、`shared/doc-root.ts`、`shared/builtin/agents.ts`）
- 关键词：共用文档根、跨分支、过时文档、清理模块文档、误删、分支列表、P4 stream、p4 switch、svn switch、shared-doc-guard、ProjectDoc

## 根因

ADR 0052 只在合回提醒里跳过别的分支写的文档，但：分支按项目目录上一级的名字认，同一个工作区切 stream 时所有分支同名；没写分支的老文档算本分支的；「文档」的通用规则、`task=清理`、技能都写着「代码里没有就删目录」，Agent 自己发起清理时不看分支；「分支」只记最后一个改它的分支。

## 修复

见 [ADR 0091](../../../adr/0091-shared-docs-branch-list.md)：按 P4 stream / SVN 分支认分支（项目设置可手填）；「分支」改成列表，只清理本分支独有的；内置守卫 `shared-doc-guard` 拦下删除共用文档根里的模块文档，用户在卡片上确认后才删；提示词和技能统一。

## 回归

- `server/docs/group.test.ts`「分支是列表…」「同一个工作区切 stream…」「合并旧文档：两个分支的模块 README 只差分支…」
- `server/hooks/guards-docs.test.ts`
