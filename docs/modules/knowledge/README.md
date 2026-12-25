# knowledge：项目教训、经验和它们的去处

- 状态：documented
- 职责：项目教训和经验的存取、从以前的对话里找、推送（push-lessons 钩子）、当场捕获和反馈、候选、提炼，以及按去处沉淀成项目技能、写进项目 AGENTS.md、转钩子
- 源码：`shared/knowledge/`、`shared/lessons.ts`、`shared/experience.ts`、`server/knowledge/`、`server/projects/lessons.ts`、`server/projects/experience.ts`、`server/hooks/knowledge-*.ts`、`web/src/components/projects/knowledge/`
- 入口：`server/hooks/knowledge-push.ts`、`server/knowledge/destination-routes.ts`
- 关键词：从以前的对话里找、项目教训、项目经验、knowledge_lookup、knowledge_record、push-lessons、候选、提炼、去处、沉淀、项目技能、AGENTS.md、agent-knowledge、promotedTo、又犯
- 更新：2026-12-25

为什么这么定见 [ADR 0066](../../adr/0066-knowledge-push-triggers-candidates.md)（推送、候选、提炼）和 [ADR 0088](../../adr/0088-knowledge-destinations.md)（去处）、[ADR 0118](../../adr/0118-lessons-from-history.md)（从以前的对话里找）。

## 存在哪

| 位置                                                 | 存什么                                                                 |
| ---------------------------------------------------- | ---------------------------------------------------------------------- |
| 项目文档目录 `agent-knowledge/lessons/`（随仓库时）  | 教训，一条一个文件；不随仓库时在数据目录 `knowledge/<项目>/lessons/`   |
| `agent-knowledge/experience/`                        | 经验，一条一个文件                                                     |
| `agent-knowledge/skills/<名字>/`                     | 由教训打包的项目技能：`SKILL.md`（标准格式）+ `skill.json`（来源教训） |
| 项目根目录 `AGENTS.md` 里 `agent-panel:knowledge` 段 | 写进 AGENTS.md 的教训，一条一行，行尾注释记 id；段外的内容面板不碰     |
| 数据目录 `knowledge-history/<项目>.json`             | 从以前的对话里找到了什么、看过哪些对话（有用户原话，只在本机）         |
| 数据目录                                             | 候选、没配上的查询、命中和反馈计数（`server/knowledge-hits.ts`）       |

旧的 `docs/lessons/`（Git 项目以前的位置）只读带教训标记的文件，下次保存时搬到 `agent-knowledge/lessons/`；仓库自己手写的分片不读、不碰。

## 入口

| 文件                                                           | 做什么                                                                                                                                                                                |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `shared/knowledge/push.ts`                                     | 匹配规则：命令、路径、报错指纹；`pushable` 不推已沉淀的                                                                                                                               |
| `server/hooks/knowledge-push.ts`                               | push-lessons 钩子：工具前推教训和经验、报错后推、标到工具行；上下文压缩后清「推过」                                                                                                   |
| `server/hooks/knowledge-skill-push.ts`                         | 沉淀进技能的教训对上时推整份技能；写进 AGENTS.md 的报错对上记「又犯」                                                                                                                 |
| `server/hooks/knowledge-capture.ts`                            | 当场捕获（失败后改对）和反馈（帮上 / 推了还犯 / 漏推）                                                                                                                                |
| `shared/knowledge/destination.ts`                              | 去处判定（钩子 → 停用 → 技能 → AGENTS.md）、标已沉淀、恢复、沉淀后又犯的计数                                                                                                          |
| `shared/knowledge/skill-draft.ts`、`agents-block.ts`           | 技能草稿和 SKILL.md 读写；AGENTS.md 里面板那一段的读写和上限                                                                                                                          |
| `shared/knowledge/destination-view.ts`                         | 去处接口的共用逻辑                                                                                                                                                                    |
| `server/knowledge/destination-routes.ts`、`skills.ts`          | 去处接口（契约 `shared/api-contract/knowledge.ts`）、技能文件读写                                                                                                                     |
| `server/knowledge/distill-routes.ts`                           | 提炼：面板改进建议、补没配上的查询（开对话）；教训转钩子（并标已沉淀）                                                                                                                |
| `shared/knowledge/history/`                                    | 从以前的对话里找：挑对话（`pick`）、哪些是用户亲口说的（`said`）、整理成材料（`material`）、提示词和核对回答（`find`）、合并和对照已有规则（`sort`、`written`）、换成教训（`lesson`） |
| `server/knowledge/history/`                                    | 同上的接口（契约 `shared/api-contract/knowledge-history.ts`）、后台作业 `scan`、记下 `record`；对话从 `server/tasks/talks.ts` 取                                                      |
| `knowledge/history/HistoryPage.tsx`                            | 「从以前的对话里找」那一页（`#/projects/<项目>/experience/history`）；入口按钮是 `FindInHistory.tsx`                                                                                  |
| `web/src/components/projects/knowledge/`                       | 项目设置「知识」：页签注册表 `knowledge-tabs.tsx`、去处页、技能草稿、AGENTS.md 预览、候选、提炼                                                                                       |
| `knowledge/ProjectKnowledgePage.tsx`、`use-knowledge-draft.ts` | 侧栏项目工具「知识」整页：和项目设置同一个 `KnowledgeSection`，自带草稿和保存条                                                                                                       |
| `knowledge/lesson-list.tsx`                                    | 教训列表共用的搜索、按标签分页、分批显示（项目教训和全局教训都用）                                                                                                                    |
| `web/src/components/settings/KnowledgeSettingsSection.tsx`     | 设置「知识」（全局）：教训、经验两个页签，同一个页签条；旧节 id `experience`、`global-lessons` 映射过来                                                                               |
| `web/src/components/ui/destination-badge.tsx`                  | 沉淀去处小标（组件微调「沉淀去处小标」）                                                                                                                                              |

## 要注意

- 从以前的对话里找：模型只回原话的编号，原话、文件、命令都由面板对着消息记录核；要加字段先想清楚能不能核，核不了的只能给用户看、不能拿来触发提醒。
- 找到的里有用户原话，只留在本机：写进教训、经验的内容不带原话（它们默认跟着仓库提交），对话彻底删掉时 `forgetTalks` 一起清。
- 没写文件、命令、报错的教训（`alwaysApplies`）执行中推不到，只有新对话开头能给：开头至少列标题（`ALWAYS_CAP`），放不下的由 `unseenAtStart` 数出来告诉用户，不能写成「会提醒」。
- 加一种面板替用户写好、点一下就发的消息，开头那句加进 `shared/knowledge/history/said.ts` 的 `WRITTEN_BY_PANEL`，不然会被当成用户说的规矩。
- 状态只看工具调用和命中计数，不看模型回复的文字（ADR 0041 / 0049）。写技能、写 AGENTS.md 都是面板自己写文件，写完当场标已沉淀。
- 去处页直接改服务端的教训，写完要把返回的教训换进项目设置的草稿，不然随后「确认」会把已沉淀盖回去（`KnowledgeSection.tsx` 的 `onSaved`）。
- 「知识」三个入口（项目设置、侧栏整页、设置里的全局）用同一套组件（用户 2026-11-30 指出侧栏「经验与文档」和项目设置不一样后统一）：加页签只改 `knowledge-tabs.tsx` 的注册表，别再给某个入口单写一页。
- 只写项目根目录的 AGENTS.md（用户 2026-11-28 定），不写全局的、不写 CLAUDE.md。
