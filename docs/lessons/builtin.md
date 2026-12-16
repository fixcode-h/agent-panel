---
paths: shared/builtin/**, web/src/lib/data-load/**, server/plugins/task-modes.ts, skills/**, server/builtin*.ts, server/bundled-skills.ts, server/agent-params*.ts, docs/agent-catalog.md
---

# 内置角色、工作流和 Skill

提示词怎么写在 [prompts.md](./prompts.md)。

## 按能力块加角色，不按动作拆

- 规则：增删合并内置 Agent 前对照 `docs/agent-catalog.md`；测试、构建、编译、回归都归 `tester`，差别放参数和 `Project.testSteps`。合并掉的记进 `MERGED_AGENTS`。引用的 Skill 名必须在 `skills/` 里存在。
- 起因：c3678e9 把「编译 / 单测 / 验收」等切碎的角色收回成能力块。
- 防线：`server/agent-params.test.ts`（通用测试 Agent 只能有一个）、`server/builtin.test.ts`（Skill 名存在）。

## 改内置定义要带升级

- 规则：内置角色启动时直接按定义同步，内置工作流按副本的 `builtinHash` 判断定义更新了就覆盖（ADR 0061，改过的也覆盖、不备份）。改定义不用登记旧版本，别改参数 key。升级要幂等并补测试。**不要再写「和历史版本逐字一致才升级」**，也不要再加历史快照：漏登记一版就永远卡住。
- 起因：5edc8a2；2026-10-25 四个内置角色卡在没登记的 10-21 版（ADR 0015）。
- 防线：`server/builtin.test.ts`。

## 自制 Skill 改名或合并后要清用户目录的旧副本

- 规则：内置 Skill 改名、合并或删除时，把旧目录名和旧版每个文件的 sha256 记进 `server/bundled-skills.ts` 的 `RETIRED_BUNDLED`；不登记的话用户目录里以前装的旧副本（`~/.agents/skills`、数据目录旧的 `bundled-skills/`）清不掉，CLI 会同时看到新旧两个入口。只删内容和旧版完全一致的，用户改过或自己加过文件的保留。
- 起因：project-workflow / git-workflow / p4-workflow 合并成 project-vcs。
- 防线：`server/builtin.test.ts` 里 retireBundled 的单测。

## 改参数默认值要升级已装的副本

- 规则：角色参数的取值存在副本的 `default` 里，只改内置定义不会影响已装的副本（分不清用户关掉的和旧默认）。改必备角色的参数默认值时，在 `shared/builtin/core.ts` 的 `DEFAULT_CHANGES` 加一条，启动时只升级一次并记进 `upgrades`。
- 起因：89dbf5a 把文档角色「写 Bug 记录」改成默认开，用户界面上还是关的。
- 防线：`server/builtin.test.ts`。

## 能力正文的推送规则只引用「授权情况」，按调用者不同的做法靠参数派出

- 规则：能力和通用角色的正文会被父对话就地、非统筹的顶层对话、子对话、派出的子 Agent、工作流节点同时读到，模板分不出调用者，角色名也靠不住（项目默认角色设成「执行」时顶层对话读到「你是子对话」）。推送、PR、合并主干、submit 推不推、问不问，正文只写「看提示词里『授权情况』那段」，不按身份分支、不写无条件的「不推送 / 不 submit」；每种调用者的授权段由 engine 给（对话 `policyPart`，子任务、「版本控制」子任务、顶层工作流节点在 `shared/sub-policy.ts`），新的调用者不能落到父对话那份（它带「比角色设定优先」）。派出的子 Agent 不能问用户（会被自动回答成直接继续），要确认的交回派它的一方，resume 时由派它的一方贴回确认的内容。角色的不同做法（「测试验收」的 task 这类）派出时用 spawn_agents 的 `params` 点名，正文和挂载规则写明 params 怎么写，否则子任务按默认值渲染。临时文件按「截图和临时文件放哪」放对话目录。
- 起因：审计发现（df820f2 起）「版本控制」写死「你不执行」，父对话就地用时和授权段打架；75e52882 按身份分开写后，顶层工作流节点和非统筹顶层对话仍读到互相打架的两段，「清理用例」的子 Agent 分支也因为派单带不了参数根本走不到。
- 防线：`server/engine-steps.test.ts`「推送由父对话决定」（真实内置角色拼完整提示，按调用者断言授权段）和「resume 接着之前那个子任务的会话」（params 交给 runner、resume 沿用、写错报错）；`server/core-agents.test.ts`（版本控制 git / p4 / svn / 自动 × 两种提交方式没有无条件禁令）。

## 技能装在哪，要核对每个 CLI 真的会读

- 规则：面板把技能装进某个目录前，先确认每个 CLI 定义的 `skills.user` / `repo` 里有这个目录；不读的 CLI 要在 CLI 定义里写出怎么每轮带给它（`runSkills`）。ADR 0083 起自带技能装在面板数据目录、每轮只带角色的技能，`shared: true` 已去掉。验证看 CLI 自己报的技能清单（Claude Code 的 init 事件 `skills`、上下文面板的 Skill 数），不看文件在不在。
- 起因：自带技能统一装到 `~/.agents/skills`，注释写「各 CLI 共用」，但 Claude Code 只读 `~/.claude/skills`，用户在上下文面板看到 Skill 是 0（2026-11-15）。
- 防线：`server/skills/run-skills.test.ts`「每轮带技能」。

## 翻译自带技能只译正文

- 规则：把英文技能改成中文时只译正文和表格；代码块（含 dot 流程图、命令、示例输出）保持原文不动。提问方式（弹不弹窗）由面板的提问设置决定，技能里只写问法（一个问题配几个选项），不指定提问工具，原来写了的保持原样。
- 起因：9bb4e7b 把 brainstorming 的流程图和 verification-before-completion 的代码块也译成了中文，还在技能里指定了提问弹窗，用户纠正。

## 必须守的技能规则不能只靠模型自己去读

- 规则：CLI 只把技能的名字和描述放进上下文，正文要模型自己决定去读，弱模型常常整轮都不读。技能什么时候用写成技能目录 `shared/skills/catalog.ts` 里的条件（改什么文件、跑什么命令、失败、收尾、项目特征、参数），由面板在对上的那一刻把正文推给模型（ADR 0083）；角色设定里不再常驻某个技能的要点。新加自带技能就在目录里加一行写好默认条件，入口不超过 8000 字。
- 起因：2026-11-26 子对话（「执行」角色，没点名 lua-code-style）整轮改 Lua 一次也没读这个技能，日志调用被拆成三行。
- 防线：`shared/skills/catalog.test.ts`（每个自带技能都有一行、Windows 路径也认）、`server/skills/push.test.ts`（推一次、压缩后补推、上限）。

## 代码风格规则要配改完的机器检查

- 规则：代码风格技能的正文只在第一次改这类文件时推一次，长对话后半段模型照样会忘。机器认得出的写法（声明、注释形状、日志位置、续行……）登记进 `shared/code/style-checks.ts` 的检查表，由内置钩子 `code-style-check` 在改文件前对着新增的行提醒，只提醒不拦；技能里加了这类规则就同时加一条检查。入口大改过的自带技能把上一版指纹登记进 `server/skills/installed-record.ts` 的 `RELEASED_HASHES`。
- 起因：2026-12-05 用户反馈 Agent 写的 Lua 系统文件：成员一个 `---@field` 都没有、注释占四分之一、满屏函数入口日志、一堆布尔标记拼状态，技能里写着的「只在必要路径打日志」也没守。
- 防线：`shared/code/style-checks.test.ts`、`server/hooks/style-check.test.ts`。

## 随包的内容原地读，不往别处复制

- 规则：面板自带的内容（技能等）只读随包的那份：出包后在 `<安装目录>/resources/<版本>/`（`server/paths/resources.ts` 的 `ensureResources`），从源码运行时读仓库目录。不往数据目录复制一份再用，更不放进 `~/.agents/skills`、`~/.claude` 这类 Agent 自己的目录（用户在面板外用 CLI 时会被影响）。复制品一多就要记指纹、判断改没改过、跟新版、清旧的，每一步都出过问题。CLI 要求固定目录形状时，只在数据目录的缓存里拼这一轮用的（`run-skills/`）。用户自己写的内容放数据目录，不放安装目录（升级会被换掉）。
- 起因：2026-11-26 lua-code-style 更新后用户本机还是旧版，于是加了指纹记录和自动跟新版；2026-12-06 又改成自动装、改过的进回收站；2026-12-16 用户要求不再拷贝、只在面板里生效（ADR 0104），整套同步删掉。
- 防线：`server/skills/bundled-store.test.ts`「原地读随包的那份……面板数据目录以外没有多出任何文件」、`server/paths/resources.test.ts`。

## 服务端会补角色、工作流的操作，网页也要跟着重取

- 规则：插件装上、升级、开关时服务端按清单补上或清掉角色和工作流（`server/plugins/manager.ts` 的 `turnOn`）；网页的角色表是启动时取的，要跟着插件表变化重取（`web/src/lib/data-load/plugin-content.ts`）。以后再有「服务端自己建角色」的入口，也要让网页知道，不能只靠刷新页面。
- 起因：7872e1a 让 UI 设计的对话固定用插件带的角色，升级插件后不刷新页面，对话运行条显示「无角色」、输入框没有模型标签（用户 2026-12-03 截图）。
- 防线：人工。

## 结构规则讲「放哪」，不设行数阈值

- 规则：文件长不是问题，职责混在一起才是（用户 2026-12-05 定：不设行数阈值、不强制）。结构规则写成「新代码放哪、状态怎么组织」：coding-standards 第二节 + 各语言的架构技能（lua-architecture、ue-cpp-architecture、ts-architecture），改代码时 `code-style-check` 的 `struct-*` 检查（`shared/code/structure-checks.ts`）在往已有文件一次加好几个函数、又加一个状态标记时提醒先想结构，标成 `advice`，由 Agent 判断要不要动；评审提示词附「这次改动的结构」（`shared/review/structure.ts`），只评这次改动自己造成的结构问题。修 Bug 时动不动结构由 Agent 自己判断，不弹卡问用户。不要再加按行数报警或拦截的检查。
- 起因：Agent 在一个文件里一直堆代码：规则只到函数级、技能只推一次、评审「不评架构」、修时序 Bug 求最小改动于是一次加一个布尔标记。
- 防线：`shared/code/style-checks.test.ts`、`shared/code/structure.test.ts`、`shared/review/structure.test.ts`；评测 `scripts/real-cli/eval-tasks.mjs` 的 `new-duty-new-file`、`timing-state-not-flag`。
