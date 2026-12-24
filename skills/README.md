# 内置 Skills

随 Agent 面板一起发布的技能。出包后放在安装目录的 `resources/<版本>/skills/` 里原地读（ADR 0104），不往数据目录复制，也不装进 `~/.agents/skills` 这类 Agent 自己的目录（那里各 CLI 会启动时全部读进去，用户在面板外用 CLI 时也会看到）。下面的分类文件夹只用于整理。

**启动时只带角色的技能，其余由面板推**（ADR 0083）：每轮只把角色点名的、用户设成「每个对话都带」的技能交给 CLI；其他技能在用得上的那一刻（改某类文件、跑某类命令、命令失败、要收尾、项目里有某种文件、节点参数……）由面板把 `SKILL.md` 正文直接推给模型。每个技能的默认条件写在 `shared/skills/catalog.ts`，用户在设置「Agent 工具 → 技能」里改。

技能只写「这件事怎么做好」的规则。什么时候用哪个技能、按什么顺序走、哪一步要人确认，由工作流和 Agent（Agent 里列出它用的技能名）决定。

## 分类

| 分类             | 技能                    | 用途                                                                                                                                                      |
| ---------------- | ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 流程 `workflow/` | `grilling`              | 动手前把需求和方案聊清楚：按改动大小决定聊多深、比较方案、沿设计树一次问一个问题，最后请用户确认共识                                                      |
|                  | `openspec`              | OpenSpec 各阶段的产物、门禁、回流和归档规则                                                                                                               |
| 编码 `coding/`   | `coding-standards`      | 不分语言的编码规矩：先找能共用的、代码放哪与状态组织、数值配置化、设计模式和扩展点、交付前自查                                                            |
|                  | `ts-architecture`       | TypeScript / React / Node 的目录、类型约束、注册表、状态和组件结构                                                                                        |
|                  | `systematic-debugging`  | 先查历史 Bug，从模块逐层定位，找到根因再修、修完就停                                                                                                      |
| 文档 `docs/`     | `project-documentation` | DOC_ROOT、AGENTS.md 分工、模块地图与文档骨架、更新规则；跨会话大任务的过程记录和交接（`worklog.md`）                                                      |
| 项目 `project/`  | `ue-project-structure`  | UE 工程：怎么搜、模块与依赖、编译和验证、反射与资产、Cook                                                                                                 |
|                  | `project-testing`       | 测试先行、按改动选测试、找项目自己的验证命令、写验收证据；没有这一轮的新鲜证据不说「做完了」                                                              |
| 版本控制 `vcs/`  | `project-vcs`           | 版本控制与交付的唯一入口：保护既有改动；Git 的分支、worktree 与合并方向，P4 的签出和 pending 分桶，SVN 的本地纳管分在技能内的 `git.md`、`p4.md`、`svn.md` |
| UE `ue/`         | `cpp-code-style`        | C++ / UE C++ 换行与格式、日志、模块导出                                                                                                                   |
|                  | `ue-cpp-architecture`   | UE C++ 的结构：子系统 / 组件 / 函数库怎么选、GC 与生命周期、Tick、状态和注册表；框架类、联机和存档在 `gameplay-framework.md`                              |
|                  | `lua-code-style`        | Lua 怎么写、怎么组织：门面加职责文件、会话对象、状态枚举加转移表、类成员声明、注释、换行、日志                                                            |

## 新增技能

- 放在合适的分类下：`<分类>/<技能名>/SKILL.md`，并在 `shared/skills/catalog.ts` 的 `BUILTIN_SKILLS` 加一行：什么时候用（guide）和默认的推送条件（when）。只在用户主动走流程时才用的，不写条件、`autoPush: false`（单测核对每个技能都有一行）。想让面板外的 Codex、Claude Code 也能挂上就写 `mount`（哪一类、默认勾不勾、一句话，ADR 0113），不写就是不对外；默认勾的只留给外面的 Agent 自己做不到的规矩和项目知识。
- 文件夹名必须等于 frontmatter 的 `name`，且在所有分类里唯一（安装后是平铺的）。
- frontmatter 只写 `name`、`description`，需要时加 `user-invocable: true`。`description` 不超过 1024 字，写清楚做什么、什么时候用。
- 脚本、模板、参考资料都放在技能文件夹里，正文用「本技能目录下的 `scripts/…`」引用，不引用仓库里其他位置的文件。
- 同一个能力块的细则放在一个技能里：入口 `SKILL.md` 只管识别和路由，具体规则放同目录的子文件（例如 `project-vcs` 的 `git.md`、`p4.md`、`svn.md`），不拆成多个顶层技能。面板推送时整份推入口，**入口不超过 8000 字**，入口里写明什么时候读哪个子文件。入口大改时在 `server/skills/installed-record.ts` 的 `RELEASED_HASHES` 登记发布过的旧版指纹，用户没改过的旧副本才会自动换新。
- 针对某类项目的技能（例如 `ue-project-structure`）自己就能单独用，只写这类项目特有的规矩；不分项目的常识不写，要引用别的技能就写名字。
- 下线技能时：
  - 在 `shared/skill-guide.ts` 的 `RETIRED_SKILL_MAP` 写上接替它的技能（没有就写空串）。角色里点的旧名、用户在话里或「/」打的旧名、用户装到 Agent 的副本都按这张表换。
  - 在 `server/bundled-skills.ts` 的 `RETIRED_BUNDLED` 记下旧文件的 sha256，用户机器上没改过的旧副本会被清掉。
  - 用户按旧名存着的设置（每个对话都带、推送条件）写一次性迁移换到接替者名下，「不列进索引」的名单只去掉旧名字，照 `server/migrations/0025-retired-skills.ts`。
- 不在技能里写「加载某某技能」「每轮默认使用」之类的编排；引用别的技能写成「需要时配合 X 技能」，X 必须是这里已有的技能。
- **通用正文和面板补充分开写**（ADR 0107）：`SKILL.md` 和子文件只写任何 Agent 都能照做的规则，不出现面板的工具名（`set_plan`、`submit_*`、面板的 `find`……）、授权卡、面板怎么拦；这些写进同目录的 `panel.md`（一条一行的列表，不用写标题），长的子文件放 `panel/`。面板交给自己的对话时把 `panel.md` 接在正文前面，面板外的 Agent 只读 `SKILL.md`。frontmatter 的 `metadata.agent-panel` 写 `standalone`；主体靠插件工具的写 `needs-tools`，并在 `agent-panel-tools` 列出工具。`shared/skills/portability.test.ts` 会拦。
- 文本文件用 UTF-8（无 BOM）和 LF 换行。

## 运行依赖

| 技能       | 依赖                                   |
| ---------- | -------------------------------------- |
| `openspec` | `openspec` 命令行和 `/opsx-*` 斜杠指令 |
