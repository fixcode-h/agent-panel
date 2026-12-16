# ADR 0104：面板的内容只在面板里生效，随包内容放安装目录原地读

状态：已接受（用户 2026-12-16 定，分期实施；一期已实现） · 2026-12-16

- 影响范围：`server/paths/`（`app.ts`、`resources.ts`）、`server/bundled-skills.ts`、`server/skills/`（`old-store.ts`、`store-move.ts`、`sync.ts`、`run-skills.ts`、`skill-body.ts`、`slash-skills.ts`）；后面几期会动 CLI 定义、`server/deploy.ts`、`server/skills/agent-install.ts`、`server/library.ts`、`server/mcp-store.ts`、`server/accounts.ts`。
- 关系：接着 ADR 0083（每轮按会话把技能交给 CLI）、2026-11-29「不污染 CLI 自己的配置」、ADR 0100（技能不写 Agent 目录）。取代 0083、0100 里「自带技能装到数据目录 `bundled-skills/`、自动更新」的部分。
- 设计稿：项目文件 `designs/面板内容与Agent环境隔离-设计稿.md`（盘点、各 CLI 注入机制核实、分期）。

## 背景

用户 2026-12-16：AGENTS.md、技能这些面板的内容不再往别处拷贝，就放软件安装目录；只有面板启动的 Agent 用得到，用户在面板外自己用 Codex、Claude Code 时完全不受影响。

盘点下来，「每轮启动时带过去」的通道四个 CLI 都已经有了（技能、全局说明、钩子、面板 MCP、API 密钥），但还有 12 处会在面板外留东西（清单见设计稿 2.2），自带技能也还在每次启动时复制一份到 `~/.agent-panel/bundled-skills/`。

## 决策

把面板碰到的内容分成三类，各守一条规矩：

| 类             | 是什么                                                     | 放哪                                           |
| -------------- | ---------------------------------------------------------- | ---------------------------------------------- |
| 面板的内容     | 自带技能、插件技能、全局说明、钩子、面板 MCP、角色和工作流 | 随包的在安装目录，只读；用户写的在面板数据目录 |
| CLI 自己的东西 | 登录凭据、用户在终端里自己配的技能、MCP、设置              | CLI 自己的目录，面板默认不改                   |
| 项目的内容     | 项目说明、项目技能、项目知识                               | 项目仓库里                                     |

1. **面板的内容永远不进 CLI 的目录**：没有开关、没有自动同步。
2. **随包内容原地读，不复制**：出包时仍写进 `server.mjs`，启动后第一次用到时解到 `<安装目录>/resources/<版本>/<种类>/`（`server/paths/resources.ts` 的 `ensureResources`），之后原地只读。仍然写进 `server.mjs` 再解，是因为老版本的「版本更新」只换 `server.mjs`、`dist` 和几个固定文件，新加的目录到不了安装目录。按版本分目录，升级后解到新目录、旧版本的目录顺手清掉。安装目录写不了时退到数据目录 `cache/resources/`。从源码运行时直接读仓库的 `skills/`。
3. **用户自己写的内容留在数据目录 `~/.agent-panel`**：安装目录升级会被换掉、也可能只读；数据目录是面板自己的，任何 CLI 都不读它。
4. **往 CLI 目录写只剩两种理由**：登录凭据；用户在「管理这个 CLI 的配置」的页面上明确操作。CLI 本身不给别的入口的（Pi、Command Code 的个别项）在 CLI 定义里登记成例外，界面上写明。
5. **「安装到 Agent」保留，只手动安装**：装出去之后那份归用户，面板不再自动更新；只能在面板里用的技能不给装（二期）。
6. **我的技能、自定义命令、MCP 库归面板存**，启动时带过去；CLI 目录里已有的只读展示、可以复制到面板（三期）。
7. **入向默认不隔**：用户在终端给 CLI 配的东西，面板里的 Agent 照旧读得到；另加一个「严格隔离」开关（四期）。

## 分期

- **一期（已实现）**：`server/paths/`；自带和插件技能原地读（`Entry.dir`），删掉 `bundled-skills/` 的同步、安装、指纹跟新版那一套；启动时清旧的 `bundled-skills/`（没改过的删掉，改过的、认不出来的进回收站 `trash/bundled-skills/` 并提示一次，`server/skills/old-store.ts`）；更早装在 `~/.agents/skills/<名字>` 的旧副本没改过的直接删，不再搬进数据目录。
- **二期（已实现）**：
  - 「安装到 Agent」只手动更新（去掉 `refreshAgentInstalls`），只能在面板里用的技能不给装。
  - 去掉「也写进 Agent 的全局文件」（`DeployConfig.writeFiles`）和 API「也写进配置文件」（`CliSettings.apiWriteConfig`、CLI 定义的 `auth.api.configEdits`）：全局说明只随系统提示词带，密钥只走环境变量。
  - Codex 钩子信任随启动参数带（`-c hooks.state={…}`，CLI 定义的 `hooks.trustArgs`，`server/exec/rpc/hook-trust.ts`）：第一次起一个只握手的进程问出哈希、确认 CLI 认，记在 `cache/hook-trust.json`。Codex 0.178 实测；更旧的版本不认时这一轮钩子不生效并提示，不回退成写配置。
  - 外写清单从 CLI 定义算出来（`shared/cli/outside.ts` 的 `outsideWrites`），不另外手写；设置页每个 Agent 下列出「面板会动它的哪些地方」。写 CLI 配置文件（`server/cli/config-write.ts`）必须在 `outsideScope(cli, 种类, …)` 里，种类不在清单里直接抛错；每次写记账 `config/outside-writes.json`。
  - 守护测试 `scripts/e2e/18-outside.mjs`：假主目录里四个 CLI 各跑一轮（账号、自定义 API），多出或改动的文件必须在清单里且记了账。它当场查出「保存设置会在 CLI 目录建空的 settings.json / config.toml」，已修（没有要改的不写）。
  - 升级后清一次旧内容（`server/cli/outside-cleanup.ts`，在启动后的技能同步里跑，每步只跑一次）：写进 CLI 全局文件的全局说明、Codex 配置里面板钩子的信任条目；连同 `bundled-skills/` 里改过的副本一起进报告 `config/outside-cleanup.json`，界面提示一次（`OutsideCleanupNotice`）。
  - 没做成静态检查的：「别处不许往 CLI 目录写」靠运行时的 `outsideScope` 和守护测试拦，`rules-check` 里没有加规则（静态认不出哪个路径是 CLI 目录）。技能库、命令库（`server/library.ts`）和「安装到 Agent」复制目录不经过 `config-write`，清单里登记了、还没记账，三期改造时一起收。
- **三期**：
  - 我的技能、命令归面板（已实现）：用户的技能存数据目录 `user-skills/<名字>/`（不分 CLI，库里是「所有 Agent」那一个位置，和命令的 `commands/` 一样）。全局的每轮都放进这一轮的技能目录（`panelGlobalSkills`，等于以前 CLI 每次都读自己的用户目录），按项目的只给打开了它的项目带；切换生效方式只记一笔、不再挪文件。以前按 CLI 分开放的 `project-skills/<CLI>/` 由迁移 0022 并进来。
  - 各 CLI 自己目录里的技能、命令在库里只读（`server/library.ts` 的 `panelOnly`），左栏单独一组；详情页给「移到面板」（原件进回收站）和「复制到面板」（`adoptLibrary`，接口 `/library/adopt`）。移走是面板唯一会动这些目录的地方，记在 `library` 这一种外写名下；「安装到 Agent」的复制和卸载记在 `skill-install` 名下。
  - 迁移时不自动搬 CLI 目录里已有的技能：那些可能就是用户给终端里的 CLI 准备的，由用户自己点。
  - MCP 库归面板（已实现）：面板里装的 MCP 工具全存 `config/mcp-library.json`（以前只有「按项目」的存这里，全局的写在各 CLI 配置里），条目多一个 `activation`，老文件没写的当按项目。全局的每轮都带（没有项目的 Chat 也带），按项目的只给打开了它的项目带，都走 `mcpStore.inject`；没写 `inject` 的 CLI（Pi、Command Code）退回写进它自己的配置，界面注明。各 CLI 自己配置里已有的条目只读（`McpEntry.own`），一行一个「移到面板」（`adoptMcpEntry`，`POST /mcp-tools/:name/adopt`）：存进库、把能注入的 CLI 配置里那一份删掉。升级时不自动搬：以前面板写进 CLI 配置的全局条目升级后显示成「Agent 自己的配置」，由用户点。
  - 还没做：插件入口和检查规则同步。
- **四期**：Pi、Command Code 没有注入入口的几项；「严格隔离」开关。

## 放弃的做法

- 用户内容也放安装目录：升级会被覆盖，手动升级还是解压到新目录，只读安装也用不了。
- 随包内容作为普通文件放进包里、不写进 `server.mjs`：从老版本在线更新上来时拿不到。
- 给每个 CLI 换一个独立的配置目录（`CLAUDE_CONFIG_DIR`、`CODEX_HOME`）来隔离：会连登录和会话记录一起换掉。

## 后果

- 数据目录里不再有 `bundled-skills/`；自带技能详情页显示的路径变成安装目录里的那份，只读。
- 以前在 `bundled-skills/` 里改过自带技能的，改过的那份进回收站；要自己的版本就另存成自己的技能。
- 每轮的技能目录（`run-skills/`）还在：Claude Code 要 `.claude/skills/<名字>` 这个形状，而且每轮只带角色要的那几个。它是可以随时删的缓存。
- 加新的随包内容：调 `ensureResources(种类, 文件表)`，不要自己往数据目录或 Agent 目录复制。
