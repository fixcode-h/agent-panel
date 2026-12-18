# ADR 0107：技能拆成通用正文和面板补充

状态：已接受（用户 2026-12-18 定「按推荐的来，三期按顺序做」） · 2026-12-18

- 影响范围：`skills/`、`shared/skills/panel-part.ts`（新）、`shared/skills/portability.ts`、`server/skills/skill-body.ts`、`server/bundled-skills.ts`（`writeSkill`）、`server/slash.ts`、`server/skills/agent-install.ts`、`shared/builtin/bug-method.ts`、`scripts/gen-debug-skill.mjs`、插件仓库各插件的 `skills/` 和它的技能检查脚本
- 关系：改 ADR 0100 第 2、3 条（关联度的分级、装出去时加说明）；接着 ADR 0083（面板推正文）、ADR 0104（随包内容原地读）。模块说明见 `docs/modules/skills/README.md`
- 设计稿：「让技能给桌面版 Codex 等 Agent 共用」（2026-12-18），这是三期里的第一期

## 背景

用户要让面板外的 Agent（桌面版 Codex 等）也能用面板的技能，做法是在它的全局说明里插一段指引，指到面板目录里的技能索引，技能本身不复制。这要求技能的正文离开面板也能照做。原来 9 个自带技能标着「面板增强」，正文里直接写着 `set_plan`、`submit_verdict`、面板的 `find`、授权卡这些只在面板里有的东西。

## 决策

1. **每个技能目录里，`SKILL.md` 和它的子文件只写任何 Agent 都能照做的规则。** 只在面板里成立的内容放同目录的 `panel.md`，篇幅长的子文件放 `panel/` 目录，由 `panel.md` 指过去。
2. **面板把正文交给自己启动的对话时，把 `panel.md` 接在 frontmatter 后面、正文前面**（`withPanelPart`）。三处都接：按情境推送（`skill-body.ts`）、每轮的技能目录（`writeSkill`，合并后不再单独放 `panel.md`）、「/」展开（`slash.ts`）。放前面是因为面板的做法优先，例如「找代码用 `find`」要先于通用的 `rg` 写法被看到。
3. **面板外用的那份不带面板补充**：「安装到 Agent」的副本去掉 `panel.md` 和 `panel/`（`withoutPanelPart`）；二期的对外技能索引只指向 `SKILL.md`。
4. **关联度改成两级**：`standalone`（通用正文，可以有面板补充）和 `needs-tools`（主体靠插件的工具，原来叫 `panel-only`，旧写法读进来按新名字算）。`enhanced` 只留给还没拆分的技能（用户自己的、第三方的、旧版插件带的），它们装出去时照旧加「不在面板里时」的说明；自带技能不许再用。
5. **检查**（`shared/skills/portability.test.ts`）：自带技能 `panel.md`、`panel/` 以外的 `.md` 里不出现面板工具名，标成 `standalone` 的也不出现插件工具名。面板工具名从工具总表 `PANEL_TOOL_NAMES` 取；单个词的名字（`find`、`remember`）只认「面板的 find」「find action=…」这类写法，命令行的 `find` 不算。

## 没按设计稿做的地方

- **systematic-debugging 的完整流程没有拆出通用版。** `full-flow.md` 是围着面板的诊断报告弹窗写的八个阶段，和面板派 Bug 子对话、`/bug` 展开给的是同一份文字。这一期把它整份挪进 `panel/full-flow.md`，通用正文里用户报的 Bug 写成「按简易版查到根因，写给用户，同意后再改」。面板外因此没有级别、版本归因、方案比较这些步骤，要补的话另写一份通用的完整流程。
- **project-vcs 里「父对话 / 子对话」的分工没有改写。** 它描述的是多个 Agent 分工时谁合并、谁推送，不是面板的工具；通用正文加了一句「没有这种分工时父对话的职责就是你的」。
- openspec 里 UE 的 GameTest 和加载冒烟步骤整段靠 UE 插件的工具，挪进了 `panel/gametest.md`、`panel/smoke.md`。

## 没选的做法

- 面板内容集中放进面板代码目录：写技能的人要两头对照着改。
- 在正文里用标记包住面板段落、装出去时剪掉：一个文件里混着两种读者，检查也难写。
- 把 `panel.md` 接在正文后面：弱模型看到前面的通用写法就照做了。

## 后果

- 面板里的对话拿到的技能文字和以前内容相同，顺序变了：面板的做法集中在开头的「在 Agent 面板里」一节。
- 「安装到 Agent」装出去的自带技能不再带「不在面板里时」的说明，也不带面板工具名。
- 新写技能：通用规则写 `SKILL.md`，面板的工具和流程写 `panel.md`，否则单测不过。
