# ADR 0088：教训的去处——优先打包成项目技能，必要的才写进项目 AGENTS.md

状态：已接受 · 2026-11-28

- 关系：接着 [0066 知识推送、候选与提炼](./0066-knowledge-push-triggers-candidates.md)；改「写成 AGENTS.md 补丁」「合进模块文档」两种提炼的做法。技能正文上限沿用 [0083](./0083-skills-pushed-by-panel.md)。
- 设计稿：项目文件 `designs/经验教训沉淀成技能-设计稿.md`、`designs/经验教训沉淀成技能-效果图/`。

## 背景

用户 2026-11-28 让查经验和教训模块的问题，并看教训能不能沉淀成技能或 AGENTS.md 里的约束。查出几处硬伤：

1. 随仓库存时教训目录是项目文档目录下的 `lessons/`，Git 项目就是 `docs/lessons/`——和本仓库自己手写的教训分片撞名：面板读到 80 个分片全报「在教训标记之外」，面板写进去的文件又让 `npm run lint`（rules-check「开头缺少 paths」）失败。
2. 「写成 AGENTS.md 补丁」交给 Agent 改文件，提示词里答应「确认后标成已提炼」，代码里没有任何地方去标：教训照推，AGENTS.md 里又写一遍。
3. 提炼页「n 条可提炼」按 lifecycle 的 promote 建议数，点进去按 distill 的另一套门槛挑，两边对不上。
4. 上下文压缩后推过的教训已经不在模型的上下文里，「推过」记录却还在，整个对话再也不推。

用户定：都按推荐来；**优先沉淀成技能，必要的才放 AGENTS.md，而且只写项目根目录的 AGENTS.md，不碰全局的**（也不写 CLAUDE.md）。

## 决策

1. **知识目录统一**：随仓库时教训、经验、技能都在项目文档目录的 `agent-knowledge/{lessons,experience,skills}/`（`server/projects/knowledge-place.ts` 的 `KNOWLEDGE_DIR`）。旧的 `docs/lessons/` 只读里面带教训标记的文件（仓库自己手写的分片不读、不碰），下次保存时搬过去，旧目录只剩面板写的 README 时一起删。
2. **去处按顺序机械判**（`shared/knowledge/destination.ts`，只看命中、反馈计数、触发键和标签，不调模型、不看回复文字）：
   1. 钩子：推了还犯 ≥2 次、错的做法认得出命令；
   2. 停用：沿用 lifecycle 的 stale 建议；
   3. 技能：同一主题（第一个标签 → 两层目录 → 命令前两个词）≥3 条、合计推过 ≥3 次；
   4. AGENTS.md：没有路径、没有命令（所有改动都适用），而且置顶或在 ≥3 个对话里帮上 ≥2 次；面板那一段最多 15 条、1500 字。
3. **文件由面板写，写完就标**：打包成技能写 `skills/<名字>/SKILL.md`（标准 frontmatter，拷进 `.claude/skills` 也能用）和 `skill.json`（来源教训）；AGENTS.md 只改起止标记 `<!-- agent-panel:knowledge … -->` 之间的内容，每条一行、行尾注释记教训 id，再写按 id 去重，文件里其余的字一个不动，超上限拒绝。写好后来源教训 `status=promoted`、`promotedTo={kind, ref, at, violated}`（`violated` 是沉淀那一刻的「推了还犯」）。在 P4 工作区里写文件先签出、新文件 add（`writeTracked`）。用户点的按钮就是确认，AGENTS.md 先给预览。
4. **技能不另造触发条件**：push-lessons 钩子把沉淀进技能的教训当成生效的拿去匹配，对上任何一条就推整份技能（一个对话一个技能一次），来源教训照样记命中和反馈。写进 AGENTS.md 的不推（常驻在上下文），报错还对得上就记「推了还犯」。知识页按 `violated - promotedTo.violated` 显示「沉淀后又犯 N 次」，可以恢复单条推送。
5. **提炼页只留面板改进建议和补没配上的查询**；`agents`、`docs` 两种提炼去掉（被去处取代），计数只标算得准的。教训转钩子也记成沉淀（`kind=hook`）。
6. **上下文压缩后清掉「推过」**：`context.restored`（source=compact）时清 push-lessons 和模块入口的推送记录，下次对上时再推。
7. 项目设置里教训、经验、候选、去处、提炼合成「知识」一项，页内页签（`web/src/components/projects/knowledge/knowledge-tabs.tsx` 注册表），节的键不变，旧链接照样能开。

候选方案：

- 让 Agent 写 AGENTS.md、再从它的回复里认「已提炼：id」：违反 ADR 0041 / 0049（不按回复文字判状态）。不选。
- 加一个 `mark_lessons_promoted` 工具给 Agent 调：过不了 ADR 0067 的准入四问（面板自己写文件就能标）。不选。
- 把本仓库自己的 `docs/lessons/` 分片也打包成技能：用户说先不动。

## 风险

- 阈值是按经验定的（`DESTINATION_RULES`），回放数据攒够了再调。
- 技能文件被手动删了、来源教训还标着沉淀：推送时找不到技能就退回单条推，不会丢。
- 用户在 AGENTS.md 里手动改了面板那一段的行：再写时按行尾 id 替换，没有 id 的行原样留着、也算进条数。
