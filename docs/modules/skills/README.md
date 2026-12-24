# skills：内置 Skill

- 状态：documented
- 职责：随面板发布的内置 Skill，在安装目录里原地读，启动时只带角色的，其余由面板按情境推正文
- 源码：`skills/`
- 入口：`skills/README.md`
- 关键词：Skill、技能、SKILL.md、内置技能、技能推送、技能目录、SkillWhen、Agent 工具
- 更新：2026-12-24

## 职责

随 Agent 面板一起发布的技能。2026-12-16 起（ADR 0104）**原地读随包的那份，不再往别处复制**：出包后解在 `<安装目录>/resources/<版本>/skills/<分类>/<名字>/`（`server/paths/resources.ts`，安装目录写不了时在数据目录 `cache/resources/`），从源码运行时直接读仓库的 `skills/`；插件带的技能读插件包里的目录。每个技能的目录在 `Entry.dir`，只读。
以前复制到数据目录 `bundled-skills/` 的那份启动时清掉（`server/skills/old-store.ts`：没改过的删掉，改过的进回收站并提示一次）；更早装在 `~/.agents/skills/<名字>` 的旧副本由 `server/skills/store-move.ts` 清一次（没改过的删掉，改过的原样留着；新装的数据目录不清：换成空数据目录时账是空的，那里可能有用户以前点「安装到 Agent」装给 Codex 的）。这些清理由 `server/skills/sync.ts` 在启动和插件变动后排队跑。
**面板不往 Agent 自己的目录写技能**，只有用户在技能详情里点「安装到 Agent…」才装一份出去（见下面「装到 Agent」）。

## 技能由面板推送（2026-11-26，ADR 0083）

- **启动时只带角色的技能**：每轮的技能目录 `run-skills/<项目>/<CLI>-<指纹>/` 只放角色点名的（含引入的角色、挂载能力）、用户设成「每个对话都带」的、项目打开了的按项目技能（`server/skills/run-skills.ts`，按要带的这组技能分目录，不同角色的对话同时跑互不覆盖）。
- **其余技能按条件推正文**：技能目录 `shared/skills/catalog.ts`（来源注册表：自带、插件；用户改动套在上面），条件 `shared/skills/when.ts`（命令类别在 `commands.ts`），工具调用时的条件生成情境规则（`shared/skills/rules.ts`，由 `server/hooks/situational.ts` 推），开跑时的在 `server/skills/launch-push.ts`。正文读 `server/skills/skill-body.ts`（缓存 60 秒），推送规矩（一次、补推、上限）在 `server/skills/push.ts`，推送记录在 `server/skills/push-ledger.ts`（`recordSkillPush` / `skillPushes` 签名固定）。推送文字在 `shared/skills/push-text.ts`。
- **设置**：「Agent 工具 → 技能」（`web/src/components/settings/agent-tools/`，接口 `shared/api-contract/agent-tools.ts`，服务端 `server/skills/api.ts`）。开关、条件、每个对话都带存在 `config/hooks.json` 的 `skills`；上限是内置钩子 `skill-push` 的 `tokens` 参数。
- **会话栏**：「环境 → 技能」读会话用量的 `skills`（`shared/skills/usage.ts`）。
- **改完的风格检查**（2026-12-05）：风格技能只推一次，长对话会忘，所以机器认得出的规则另有内置钩子 `code-style-check` 在改文件前对着新增的行提醒（检查表 `shared/code/style-checks.ts`，Lua 的在 `shared/code/lua-style.ts`，钩子 `server/hooks/style-check.ts`）。技能里加了机器认得出的规则就在检查表里加一条，只提醒不拦。
- **结构提醒**（2026-12-05）：同一张检查表里的 `struct-*`（`shared/code/structure-checks.ts`，函数和状态标记怎么认在 `shared/code/structure.ts`，按语言登记）在往已有文件里一次加好几个函数、又加一个状态标记时提醒先想新代码放哪，是建议（`advice`），由 Agent 判断；不按行数报警。配套技能 lua-code-style、ue-cpp-architecture、ts-architecture 按改的文件类型推送；评审提示词附「这次改动的结构」（`shared/review/structure.ts`）。
- 入口要短：面板整份推，入口不超过 8000 字，细节放子文件并写明什么时候读（`shared/skills/catalog.test.ts` 逐个核对）。入口大改过的技能把发布过的旧版指纹登记在 `server/skills/installed-record.ts` 的 `RELEASED_HASHES`，没改过的旧副本照样自动换新。

技能只写「这件事怎么做好」的规则；什么时候用哪个技能、按什么顺序走、哪一步要人确认，由工作流和 Agent 决定。

## 在界面上看和改技能

内置技能（`skills/` 下）和用户目录里的技能，都能在「Skills」页看：左边列表按**装在哪几个 Agent** 分组浏览（同一个技能装了几个就出现在几组里），右边详情页能看和改 `SKILL.md`、看这个技能的文件结构（多文件的技能能看到 `references/` 这类子目录，可新建 / 重命名 / 删除附加文件），也能对当前技能做「AI 优化」（建议先看再应用，不直接写文件）。前端的组件划分、路由口径和文件树的排序约定见 [modules/web](../web/README.md) 的「Skills页」一条。

「自带 Skill」分页能看到每个自带技能带哪些文件：列表点开后右侧详情显示名称、分类、说明、关联度、装到了哪些 Agent、文件树（后端 `server/bundled-skills.ts` 的 `treeOf` 按内置文件算出 `BundledSkill.tree`，和用户技能同一个 `LibraryTree` 形状），点文件能读内容（只读接口 `/library/bundled/entry`，内容来自仓库 `skills/` 那份、不读用户目录）。**自带技能的内容随面板版本提供，界面上不能编辑**：改了既会被下次更新覆盖，也不影响真正生效的数据目录 `bundled-skills/` 那份；要改就复制一份到自己的技能目录。左栏行尾的颜色点是装到了哪些 Agent，「仅面板」标出离开面板用不了的；左栏底部是「整理 Agent 目录」。

注意两者的区别：这里说的是**浏览和编辑**，安装规则没变（见上：安装时按 `<技能名>/SKILL.md` 平铺，分类文件夹只用于整理）。

项目自己的技能（`.agents/skills`、`.claude/skills`……，「技能与 MCP」页「项目自己的」，`server/projects/skills.ts`）跟着仓库走：P4 项目里编辑时先签出、新建的 `p4 add`、删除记成 `p4 delete`（`writeTracked` / `removeTracked`）；没记上时接口带 `untracked`，页面用 `toastSaved` 提醒。技能目录是软链接的（`.claude/skills` 链到 `.agents/skills`）记在真实位置；某个技能自己是链接的，删除只删链接。
从 CLI 目录「复制到面板」的副本去掉只读（原件在 P4 里没签出时是只读的），面板这份要能接着改。

## 全局 / 按项目（2026-11-15，工作包 W4）

技能可以标成「按项目」（Skills 页、自带 Skill 详情页的「生效」一行；按技能名切，同名的自带技能和各 CLI 目录里的同名技能一起切，记在数据目录 `config/skill-activation.json`）：

- 按项目的**不放在共用目录**：自带技能只是记一笔（它本来就只在随包内容里；以前「部署」放进 `~/.agents/skills/<分类>/` 的副本撤掉，只撤和自带一模一样的）；自己的技能从 CLI 用户目录挪进数据目录 `project-skills/<CLI>/<名字>/`，技能库照样能看、能改。安装、部署、执行前补齐都跳过它们。
- 每轮只给项目「能力」里打开了它（`project.capabilities.skills`）的项目带上，角色点名要用的也带：放进数据目录 `run-skills/<项目>/<CLI>-<指纹>/`，按 CLI 定义的 `runSkills` 交给 CLI（Claude Code `--add-dir`、Codex app-server 的 extraRoots 请求、Pi 和 Command Code `--skill`）；没写 `runSkills` 的 CLI 在提示里列出技能路径。用户在话里点名、角色又没带的，另放一个 `run-skills/` 目录，路径写在这一轮的消息里（`server/exec/system-rules.ts` 的 `turnSkillsNote`）：混在一起放的话目录名每点一次名就变，写着这个目录的系统提示词跟着变。代码在 `server/skills/`。
- 改回全局时挪回原来的 CLI 用户目录；自带技能不用动。

## 插件带的技能

- 2026-11-18 起开着的插件带的技能每轮全放进技能目录、提示里另列一节；ADR 0083 起不再这样：插件技能进技能目录（来源「插件 · 名字」，默认条件是调这个插件的工具 `<插件 id>_*`），用得上时由面板推正文，角色点名的照旧开跑就带（`server/skills/plugin-skills.ts` 只负责算这个项目能用哪些）。
- 「/」菜单列出开着的插件带的技能和面板自带的技能，由面板把 SKILL.md 展开成要求（`server/plugins/contrib.ts` 的 `pluginSkillCommands`、`server/skills/slash-skills.ts`），对所有 CLI 都一样。

## 关联度和装到 Agent（2026-12-06，ADR 0100）

- **关联度**（ADR 0107 改过）：每个技能的 SKILL.md frontmatter 写 `compatibility`（一句话）和 `metadata.agent-panel`：`standalone` 通用正文、离开面板也能用；`needs-tools` 主体靠插件的工具（原来叫 `panel-only`，旧写法照认），`metadata.agent-panel-tools` 列依赖的工具；插件清单的 `mount.skills` 写了要哪组工具的，能在「挂载到 Agent」里连工具一起带过去，页面标「要和工具一起用」（`mountable`，`server/skills/outside-copy.ts`），没写的才标「只能在面板用」。`enhanced` 只留给还没拆分的技能（用户自己的、第三方的、旧版插件带的）。读和推断在 `shared/skills/portability.ts`。新加技能必须写。
- **通用正文和面板补充**（2026-12-18，ADR 0107）：`SKILL.md` 和子文件只写任何 Agent 都能照做的规则；面板的工具、授权卡、子对话、面板怎么拦写在同目录的 `panel.md`，长的子文件放 `panel/`。面板交给自己的对话时把 `panel.md` 接在正文前面（`shared/skills/panel-part.ts` 的 `withPanelPart`，用在 `server/skills/skill-body.ts`、`server/bundled-skills.ts` 的 `writeSkill`、`server/slash.ts`）；装出去的副本不带（`withoutPanelPart`）。`shared/skills/portability.test.ts` 核对通用正文里不出现面板工具名（名单取 `PANEL_TOOL_NAMES`）。`systematic-debugging` 由 `shared/builtin/bug-method.ts` 生成三个文件：`SKILL.md`、`panel.md`、`panel/full-flow.md`。
- **装到 Agent**：详情页「安装到 Agent…」弹窗（`web/src/components/library/agent-install/`，开放给插件），接口契约 `shared/api-contract/agent-skills.ts`，服务端 `server/skills/agent-install.ts`。目录走 CLI 定义的 `skills.install`，没有就 `skills.user[0]`（`shared/skills/agent-dirs.ts`）。装出去的记在 `config/agent-installs.json`，面板不自动更新、不自动卸载（ADR 0104），覆盖和卸载前挪进 `trash/agent-skills/`。详情页那一行只列账上的（`recorded`）；装过以后停用、删掉的 Agent 也列（`off`），写「已停用」、照样能卸载。needs-tools 的不给装；副本不带面板补充，还没拆分的 enhanced 技能照旧在副本开头加「不在面板里时」的说明。
- **整理 Agent 目录**：`server/skills/agent-cleanup.ts` 扫各 CLI 的读取目录和 `~/.agents/skills`（含部署时的分类子目录），分「面板放的没改过 / 改过 / 你自己装的」，移走进回收站、你装的转成记账。
- **技能下线以后**（2026-12-24，五个自带技能并进别的技能）：接替关系只有一张表 `shared/skill-guide.ts` 的 `RETIRED_SKILL_MAP`，空串是没有接替。
  - 角色、工作流里点的旧名拼提示词时换（`resolveSkills`），角色的内容不改；用户在话里点旧名走 `namedSkills`，打「/旧名」由 `server/slash.ts` 展开接替的那个并说明换了。用户自己有同名技能时以他那份为准。
  - 用户按旧名存的设置由迁移 0025 换一次：每个对话都带、还开着的推送条件加到接替者上；关掉旧技能的自动推不带过去（接替的正文多得多，跟着关等于把别的规矩也停了）；不列进索引的换成接替的。
  - 插件带的技能并掉时写另一张表 `RETIRED_PLUGIN_SKILL_MAP`（同一个文件）：插件和面板各自更新，装着的还是旧版插件（清单里还有旧技能的说明）时不换。用户按旧名存的设置写进新的迁移（第一批是 0027，UE 的 `ue-gametest-verify` 并进 `ue-gametest-authoring`）。
  - 装到 Agent 的副本由 `server/skills/retired-installs.ts` 在启动后的技能同步里换：没改过的换成接替的、旧的进回收站（接替的早就装在那里时不替用户更新，那份不是最新版就在提示里写明要自己更新）；用户改过的留在原处、不再记账；结果走升级提示（`OutsideCleanupNotice`）告诉用户。
  - 以前「部署」放进 `~/.agents/skills` 的旧副本按 `RETIRED_BUNDLED` 的指纹认，列进「整理 Agent 目录」。
- **回收站**：`server/skills/trash.ts`，`trash/<种类>/<日期>/<名字>`，保留 30 天。
- **旧接口**：`server/skills/cli-install.ts`（`installSkillToCli`）还开放给插件，目录走同一个注册表、装完记账；新插件直接用共用弹窗。
- 「设置 → 部署」不再部署技能，迁移 0017 把以前勾的改成「每个对话都带」。

## 入口

`skills/README.md`：分类表和新增技能的规则。当前分类：`workflow/`、`coding/`、`docs/`、`project/`、`vcs/`、`ue/`、`art/`。

## 依赖

不参与应用编译，没有代码依赖。部分技能有运行依赖（Blender、openspec 命令行等），列在 `skills/README.md` 的「运行依赖」表。

## 回归验证

- `npm run typecheck`、`npm run test:unit`（服务端读取内置技能的相关逻辑在 `server/bundled-skills.ts`）。
- 新增或改名后：文件夹名必须等于 frontmatter 的 `name` 且在所有分类里唯一，安装后才能平铺、引用才对得上。

## 待确认

- 技能改名或删除后，内置 Agent 里引用的技能名也要同步（待确认是否有检查覆盖）。
