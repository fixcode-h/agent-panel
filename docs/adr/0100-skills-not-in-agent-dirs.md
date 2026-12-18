# ADR 0100：面板的技能不写进 Agent 自己的目录，单个技能按需安装到指定 Agent

状态：已接受 · 2026-12-06

- 关系：接着 ADR 0083（技能装在数据目录、每轮按会话交给 CLI）；和 2026-11-29「不污染 CLI 自己的配置」同一个思路。设计稿和效果图在项目文件 `designs/技能不污染Agent目录-设计稿.md`、`designs/技能不污染Agent目录-效果图/`，用户 2026-12-06 定「自动安装、自动更新到 ~/.agent-panel」，其余按推荐。

## 背景

很多技能和面板强关联（调 `set_plan`、`submit_*`、插件的 `ue_*` / `gptimage_*` 工具）。面板以前会往 Agent 自己的目录里放技能：「设置 → 部署」放 `~/.agents/skills/<分类>/<名字>`（Codex、Pi、Command Code 都读），旧版自带技能页放 `~/.agents/skills/<名字>`，GPT 生图插件「安装到 Claude Code」放 `~/.claude/skills`。用户在终端里直接用 CLI 时就会读到这些技能，照着去调不存在的工具。

## 决策

1. **面板的技能只放数据目录**：自带和开着的插件带的技能自动装进 `~/.agent-panel/bundled-skills/`，始终是这一版（`syncBundled`，启动、插件变动、每轮执行前同步；同一组技能一个进程只比一次）。界面上不再有「安装 / 更新」。以前被改过的那份换之前整份挪进回收站 `trash/bundled-skills/<日期>/`，界面提示一次（`config/bundled-skills-edited.json`，读了就清）。
2. **关联度三级写在 SKILL.md**：用 Agent Skills 规范自带的字段，`compatibility` 写给人看的一句话，`metadata.agent-panel` 写 `standalone` / `enhanced` / `panel-only`，`metadata.agent-panel-tools` 写用到的面板工具。没写的按正文扫描推断（`shared/skills/portability.ts`）：用了插件工具是 panel-only，只用了面板工具是 enhanced。自带技能由 `portability.test.ts` 核对都写了、且不低于推断；插件仓库（agent-plugins）的技能声明检查核对插件技能。
3. **单个技能「安装到 Agent」**：技能详情的主按钮，弹窗一次选一个 Agent（只列启用了、有用户级技能目录的 CLI；同一目录还会被谁读写在选项下）。目录来自 CLI 定义：`skills.install`（Codex 是官方的 `~/.agents/skills`），没有就用 `skills.user[0]`（`shared/skills/agent-dirs.ts`）。panel-only 要勾「我知道离开面板用不了，仍要安装」；enhanced 的副本 frontmatter 后面插一段「不在面板里时」的说明（`withOutsideNote`）。只装用户级，不装项目级。
4. **装出去的记账**：`config/agent-installs.json`（技能、Agent、目录、来源、装进去时的指纹）。状态分 missing / same / old / changed / foreign。没改过的跟着自动更新（`refreshAgentInstalls`）；改过的只标出来；技能没了（插件关掉）时 panel-only 且没改过的一起卸掉。账上没有的目录面板一概不碰；覆盖或卸载前先挪进回收站 `trash/agent-skills/`。
5. **整理 Agent 目录**：「自带 Skill」页左栏底部的按钮，扫所有 CLI 的读取目录和 `~/.agents/skills`（含分类子目录）。三组：面板放的没改过（默认移走）、面板放的改过（默认保留，可选移走）、你自己装的（插件页那种，转成记账留在原处）。移走都进回收站。
6. **回收站**：`trash/<种类>/<YYYY-MM-DD>/<名字>`，保留 30 天，同步时顺手清过期的（`server/skills/trash.ts`）。
7. **部署页只管全局说明**：不再部署技能；迁移 0017 把 `deploy.json` 里勾过的技能改成「每个对话都带」（`hooks.json` 的 `skills[name].always`），并清空部署里的技能。部署进 `~/.agents/skills/<分类>/` 的旧副本交给「整理 Agent 目录」。
8. **插件页的安装入口改用共用弹窗**：`InstallToAgentDialog` 开放给插件（host-modules），GPT 生图插件的「自带技能」每个技能一个「安装到 Agent…」。`server/skills/cli-install.ts` 留作旧接口，装完记账，目录走同一个注册表。

## 放弃的做法

- 「整理」里把改过的副本「存成我的 Skill」：要再做一套导入和重名处理，实际用处少，只留「保留 / 移走」。
- 关掉插件时弹清单让用户确认卸哪些：panel-only 且没改过的留着只会出错，直接卸掉；改过的照样留。

## 后果

- 面板里的对话照旧从 `bundled-skills/` 和每轮的 `run-skills/` 拿技能，行为不变；终端里的 CLI 默认看不到面板的技能。
- 新加技能（自带或插件）必须写关联度声明，否则单测 / 插件检查不过。
- 演示后端 web/src/lib/demo/demo-agent-skills.ts（已删） 用 shared 的同一份目录和关联度逻辑。
