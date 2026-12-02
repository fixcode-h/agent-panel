# ADR 0091：共用文档根按版本管理认分支，模块文档的「分支」改成列表，删除先确认

状态：已接受 · 2026-12-02

- 影响范围：`server/docs/branch-probe.ts`（新增）、`server/docs/group.ts`、`server/docs/group-api.ts`、`shared/doc-root.ts`、`shared/module-docs.ts`、`server/module-map.ts`、`server/hooks/guards-docs.ts`（新增）、`server/hooks/dispatch.ts`、`shared/hooks/builtins.ts`、`shared/builtin/agents.ts`、`skills/docs/project-documentation`、`web/src/components/projects/DocRootHint.tsx`
- 修订：ADR 0052 的决策 1（分支只按项目文件夹认）和决策 4（「分支」只记最近一次更新的分支）

## 背景

用户 2026-12-02 报：P4 各分支共用一个项目外文档根，A 分支写的模块文档到了 B 分支对不上 B 的代码，被子任务当成过时文档清理掉。ADR 0052 只在合回提醒（`goneModulesNote`）里跳过了别的分支写的文档，但有四个漏洞：

1. 分支按项目目录上一级的名字认：同一个工作区里切 stream（`p4 switch`）时目录不变，所有分支都是同一个名字，「别的分支写的」认不出来；
2. 没写「分支」的老文档按当前分支算，照样被判过时；
3. 「文档」的通用规则、`task=清理`、project-documentation 技能都写着「代码里没有就删整个目录」，协调器、子任务自己发起清理时不看分支；
4. 「分支」只记最近一次改它的分支，A 写的文档被 B 改一次就成了 B 的。

## 决策

1. **按版本管理认分支**：P4 读工作区的 Stream（`p4 -ztag -F %Stream% client -o`，取最后一段；不跑 `p4 where`，用户 2026-11-23 嫌它慢），没有 stream 的经典 depot 认不出；SVN 读 `svn info --show-item relative-url` 里的 `branches/<名字>`、`tags/<名字>`、`trunk`。问不出来时退回按目录名认。不让版本管理拖慢对话：结果按项目目录记 30 分钟，过期先用旧的、后台再问；第一次最多等 3 秒，没问完先按目录名认。项目设置「文档」一栏显示认出来的分支和来源，可以手动填一个名字（存在文档组的 `names` 里，优先于自动认），留空回到自动认。分组（哪些项目共用一个文档根）仍按项目文件夹认，不变。
2. **「分支」是列表**：模块 README 的「- 分支：Main、Dev」记有这个模块的分支。写或核对过就把当前分支加进去，不覆盖别的；合并旧文档根时两份 README 只差「分支」的合成一份、分支都记上，不再另存 `.from-`。
3. **只清理本分支独有的**：本分支找不到源码时，列表只有当前分支的才提醒删目录；还有别的分支的只提醒把当前分支从列表里去掉、在「## 分支差异」写一句；列表里没有当前分支的是别的分支的；没写分支的来源不明，不派清理（模块索引里标出来）。
4. **删除先确认**：新内置守卫 `shared-doc-guard`（最小档就开）在共用文档根时拦下删除 `modules/` 下文件的命令（rm / Remove-Item / git rm / p4 delete / svn delete、脚本里的 rmtree / remove、补丁的 Delete File），Agent 调 `request_override` 请用户在卡片上确认后才删；派出的子任务请不了确认，把要删的列进结果交回。
5. 提示词（文档根一段、「文档」角色、`task=清理`）和 project-documentation 技能统一成上面这套。

## 放弃的做法

- **每份文档单独记来源分支和版本号（changelist）判过时**：改一行代码就要改文档头，Agent 很难填准；列表加确认已经够挡住误删。
- **只加删除确认、不改分支认法**：每次清理都要用户点，分支认准后大部分误判从根上就没了，确认只是最后一道。
- **文档按分支各存一份**：ADR 0052 定了共用，新分支读得到老分支的分析是用户要的。

## 后果

- 切 stream 的工作区也能认出各分支；版本管理认出的名字和以前按目录认的不同时，老文档上记的是目录名，按「别的分支」处理（只引用、不清理），Agent 核对后会把新名字加进列表。
- 删共用文档根里的模块文档至少要用户点一次卡片。
- P4 慢时第一次算文档根最多多等 3 秒；切了 stream 最多晚半小时认出来，急的话在项目设置里手填。经典 depot（没有 stream）同一个工作区切分支仍认不出，要在项目设置里手填。
