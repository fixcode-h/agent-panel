# 目录结构和各文档的职责

新建文档、拿不准一类内容写进哪个文件、划分模块，或者几个分支共用一个文档根时读。

## 推荐结构

```text
DOC_ROOT/
├── README.md                 # 项目入口、用途、快速开始和文档索引
├── MODULE-MAP.md             # 可选：模块路径、职责、入口和关联文档
├── modules/<模块名>/
│   ├── README.md             # 这个模块的说明，骨架见 templates.md
│   ├── bugs.md               # Bug 索引，第一次记录这个模块的 Bug 时才建
│   └── bugs/<bug-id>.md      # 单个 Bug 的现象、根因、修复和回归
├── CONTEXT.md                # 领域术语和概念边界（有稳定术语时才建）
├── CONTEXT-MAP.md            # 多个上下文之间的关系（只有多个上下文时才建）
├── architecture.md           # 当前已落地的架构快照
├── adr/                      # 难逆转、有真实权衡的决策
├── tech/                     # 资产、API、持久化等跨模块契约
├── runbooks/                 # 构建、部署、迁移和排障操作
├── openspec/                 # 用 OpenSpec 流程时：specs/ 和 changes/<change>/
├── worklog/<任务标识>/       # 跨会话大任务的过程记录，写法见 worklog.md
├── p4change/                 # 仅 P4 项目：外部文件变更台账
├── contributing.md           # 人类开发者协作说明
├── lessons/<id>.md           # 项目教训，一条一个文件
├── agent-knowledge/experience/<id>.md  # 项目经验（找位置、叫法、命令）
└── CHANGELOG.md              # 有发布或用户可感知变化时维护
```

**没有内容依据的类别不建空文件或空目录**，都在第一次有内容时才建。`tests/` 属于 `PROJECT_ROOT`，跟随代码的版本控制；测试结果、验收命令和报告属于 `DOC_ROOT`。

## 各分支共用文档根

P4 / SVN 项目的文档根在项目外面时，同一工程的各分支共用一份：按项目文件夹认，如 `D:/P4/Main/Game` 和 `D:/P4/Dev/Game`；同一个工作区切 stream 的按 P4 stream / SVN 分支认。自己分支旁边的 `ProjectDoc/docs` 里只有一份 `MOVED.md` 时，按它写的新位置走。

- **共用的**：模块说明、ADR、技术契约、Bug 记录、openspec、项目教训，直接写在文档根下。
- **只属于某个分支的**：`p4change/` 和 `worklog/`，放在 `DOC_ROOT/branches/<分支>/` 下。
- **模块 README 的元数据写「- 分支：Main、Dev」**，列出有这个模块的分支。写过或按本分支代码核对过，就把当前分支加进去，别的分支保留不删。
- 读到别的分支写的模块文档照常引用，用到的部分以本分支代码为准。两个分支确实不同的，写进「## 分支差异」，不各写一份。
- **本分支找不到源码，不等于模块删了**：只把当前分支从列表里去掉，不删目录；列表里只剩当前分支才算真的删了。没写分支的来源不明，不删。

## 模块怎么划

按职责划，不按目录层级机械地取一级目录：

- 一级目录就是职责边界时（`server/`、`web/`、`shared/`）直接用它；代码都在 `src/` 下时按 `src/<子目录>` 划。
- monorepo 按包（`packages/*`、`apps/*`）划；UE 项目按 `Source/<模块>`（有 `Build.cs` 的）和 `Plugins/<插件>` 划，Lua 脚本按功能目录划。
- 资源、生成物、第三方代码（`vendor/`、`ThirdParty/`、`Content/`）不建模块文档，在文档根 README 里一行说明。
- 小项目（不到 3 个职责块）不拆模块，只写 `README.md`。

模块名用目录名或项目里通用的叫法，不自造名字。

## 各类文档写什么

- `CONTEXT.md`：只记稳定术语、概念定义和边界；`CONTEXT-MAP.md` 只记多个上下文的关系、责任边界和交叉术语。
- `architecture.md`：只描述当前已落地的模块、依赖、数据流和运行边界，架构变了同步更新。
- `adr/`：只记难逆转、缺少背景会令人困惑、确实有取舍的决策；被替代的 ADR 标状态并链接新 ADR。
- `tech/`：跨模块必须遵守的资产、API、持久化和兼容性契约；已有 schema 或生成文档时引用它们，不维护重复的字段表。
- `runbooks/`：人能照做的构建、部署、迁移和排障步骤，关键命令写适用条件和怎么算成功。
- `openspec/specs/` 是已确认行为的规范；`openspec/changes/<change>/` 记一个变更从提案到验收的过程，不当永久的架构总览。
- `contributing.md`：写给人类开发者，不替代 AGENTS.md。
- `CHANGELOG.md`：只记发布或用户可感知的变化。
- `p4change/<任务标识>.p4change.md`：记开工时的基线、任务文件进了哪个 changelist 和验收结果；什么时候建、模板在哪见 `project-vcs` 的 `p4.md`。

## 开发前读什么

按需读，小改动不必读全：`AGENTS.md` → 文档根 `README.md` → 对应模块的 README 和 `bugs.md` → `CONTEXT.md`、`architecture.md` → 相关的 ADR、技术契约、runbook 和当前 OpenSpec change。

## 交付状态怎么说

区分三个状态：**工作区已实现**（本地通过验证，可能还没提交）、**已提交**（进了版本历史：Git commit、P4 submit 等）、**已发布**（用户能拿到的版本已更新）。只在工作区里做完的，不写成已提交或已发布；提前记录时标「已验收，待提交」。
