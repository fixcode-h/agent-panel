/** 英文词典的一部分，键是中文原文：技能装到 Agent、整理 Agent 目录、技能和面板的关联度（ADR 0100） */
export const EN_AGENT_SKILLS: Record<string, string> = {
  // 关联度
  离开面板也能用: 'Works outside the panel',
  面板增强: 'Panel-enhanced',
  只能在面板用: 'Panel only',
  仅面板: 'Panel only',
  '正文只写通用的规范和做法，装到 Agent 后在终端里直接用也一样。面板里才有的做法在技能的 panel.md 里，装出去的副本不带。':
    "The body only has general rules, so it works the same in a terminal once installed to an agent. Panel-only steps live in the skill's panel.md and are left out of the installed copy.",
  '主体离开面板也能用；其中用到面板工具的步骤离开面板时改成直接写在回复里。装到 Agent 时会在副本开头自动加一段「不在面板里时」的说明。':
    'Mostly works outside the panel; steps that use panel tools are written straight into the reply instead. Installing to an agent adds a "when not in the panel" note at the top of the copy.',
  '核心步骤靠面板或插件提供的工具，在终端里直接用 CLI 时这些工具不存在，Agent 照着技能去调就会失败。':
    'Its core steps rely on tools from the panel or a plugin. Those tools do not exist when you use the CLI directly in a terminal, so the agent will fail when it follows the skill.',
  '技能没写声明，按正文推断': 'Not declared by the skill; inferred from its text',
  '用到的工具：': 'Tools used: ',
  // 安装弹窗
  '把 {name} 安装到 Agent': 'Install {name} to an agent',
  '安装到 Agent…': 'Install to agent…',
  安装到: 'Install to',
  '装到哪个 Agent': 'Which agent',
  '已装 · 最新': 'Installed · latest',
  '已装 · 旧版': 'Installed · older version',
  '已装 · 你改过': 'Installed · edited by you',
  '有同名技能，不是面板装的': 'A skill with this name exists, not installed by the panel',
  '已装到 {cli}：{dir}': 'Installed to {cli}: {dir}',
  '只能在面板里用的技能不能装到 Agent': 'Panel-only skills cannot be installed to an agent',
  '这个 Agent 里已经是最新版': 'This agent already has the latest version',
  '面板里的对话已经能用它，不用安装。': 'Conversations in the panel can already use it; no need to install.',
  '装的话先把目录里那份挪进 ~/.agent-panel/trash/，30 天内可以恢复。':
    'Installing first moves the existing copy to ~/.agent-panel/trash/, recoverable for 30 days.',
  '{names} 也会读这个目录': '{names} also read this folder',
  '没有能装的 Agent：先在「设置 → Agent」里启用一个有用户级技能目录的 CLI。':
    'No agent to install to: enable a CLI with a user skill folder in Settings → Agent first.',
  '装进去的是一份副本，给你在面板外直接用这个 CLI 时读。面板里的对话不受影响，照样用随面板发布的那份。装出去的这份归你，面板不会自动更新它；想换成新版或卸载，在技能详情里点。':
    'This installs a copy for when you use this CLI directly outside the panel. Panel conversations are unaffected and keep using the copy shipped with the panel. The installed copy is yours: the panel will not update it automatically; update or uninstall it from the skill details.',
  '「{name}」只能在面板里用，不能装到 Agent': '"{name}" only works in the panel and cannot be installed to an agent',
  '「{name}」不是面板装到这个 Agent 的，面板不动它':
    '"{name}" was not installed to this agent by the panel, so the panel leaves it alone',
  // 详情页
  '装到 Agent': 'Installed to',
  旧版: 'older version',
  你改过: 'edited by you',
  '没有装到任何 Agent，只在面板里用': 'Not installed to any agent; used only in the panel',
  '换成最新版，你改过的那份挪进回收站（30 天内可恢复）':
    'Replace with the latest version; your edited copy goes to the trash (recoverable for 30 days)',
  '已更新 {cli} 里的 {name}': 'Updated {name} in {cli}',
  '从 {cli} 的技能目录移走，放进回收站（30 天内可恢复）':
    'Move out of the {cli} skill folder into the trash (recoverable for 30 days)',
  '已从 {cli} 卸载 {name}': 'Uninstalled {name} from {cli}',
  面板里: 'In the panel',
  随面板版本更新: 'Updates with the panel version',
  '所有项目的对话都能用，面板按情境带上；不写进 Agent 自己的目录':
    "Usable in every project's conversations, brought in by the panel when relevant; never written to the agent's own folder",
  '在左边选一个技能，看它带哪些文件、能不能装到 Agent。':
    'Pick a skill on the left to see its files and whether it can be installed to an agent.',
  '装到了 {cli}': 'Installed to {cli}',
  // 列表底部、整理 Agent 目录
  '随面板发布，放在面板的安装目录里；面板按情境交给 Agent，不复制到别处，也不写进 Agent 自己的目录。':
    "Shipped with the panel and kept in its install folder; the panel hands them to agents when relevant, never copies them elsewhere and never writes them to the agent's own folder.",
  'Agent 自己的目录里还有 {n} 个面板以前放的技能，在终端里用 CLI 时会读到。':
    "{n} skill(s) the panel placed earlier are still in agents' own folders and get read when you use the CLI in a terminal.",
  '整理 Agent 目录': 'Clean up agent folders',
  '会读到它的 Agent：{names}': 'Read by: {names}',
  '只能在面板用，留在 Agent 目录里会让 Agent 调不存在的工具':
    'Panel only; leaving it in the agent folder makes the agent call tools that do not exist',
  '移走了 {n} 个，{m} 个你装的转成了面板记账': 'Moved out {n}; {m} you installed are now tracked by the panel',
  '移走了 {n} 个': 'Moved out {n}',
  '移走的放进 ~/.agent-panel/trash/agent-skills/，30 天内可以恢复':
    'Moved items go to ~/.agent-panel/trash/agent-skills/, recoverable for 30 days',
  '移走 {n} 个': 'Move out {n}',
  'Agent 目录里没有面板以前放的技能，不用整理。':
    'No skills placed by the panel in agent folders; nothing to clean up.',
  '以前的面板把下面这些技能放进了 Agent 自己的目录，你在终端里直接用 CLI 时会读到它们。面板里的对话已经改成从 ~/.agent-panel 带技能，不需要这些副本。圆点是会读到它的 Agent。':
    "Earlier versions of the panel put these skills in agents' own folders, so they get read when you use the CLI directly in a terminal. Panel conversations now bring skills from ~/.agent-panel and do not need these copies. The dots show which agents read each one.",
  '面板放的，没改过': 'Placed by the panel, untouched',
  '和面板某一版一模一样，默认移走。': 'Identical to a panel version; moved out by default.',
  '面板放的，你改过': 'Placed by the panel, edited by you',
  '和面板的每一版都不同，默认保留在原处；不要了就选「移走」。':
    'Differs from every panel version; kept in place by default. Choose "Move out" if you no longer need it.',
  保留: 'Keep',
  移走: 'Move out',
  '你自己装到 Agent 的': 'Installed to agents by you',
  '从插件页「安装到 Claude Code」这类入口装的，算你装的：转成面板记账、留在原处，以后在技能详情里更新或卸载。':
    'Installed from places like a plugin\'s "Install to Claude Code" button. These count as yours: the panel starts tracking them in place, and you can update or uninstall them from the skill details.',
  // 设置 → 部署
  // 设置 → 说明与技能、API 方式（ADR 0104：不往 Agent 目录写）
  '内置角色都已经带上通用约束，这里只写你自己另外的约定：面板每次启动下面选中的 Agent 时随系统提示词带上，所有项目都适用，不写进 Agent 自己的目录。技能不在这里部署：面板的技能放在面板自己的目录里，启动 Agent 时交给它，要在面板外用就到「Skills → 自带 Skill」里把单个技能安装到 Agent。':
    "The built-in roles already carry the common rules, so write only your own extra conventions here. They go into the system prompt every time the panel starts one of the agents below, apply to all projects and are not written to the agent's own folder. Skills are not deployed here: the panel keeps them in its own folder and hands them to agents at start. To use one outside the panel, install it to an agent from Skills → Bundled skills.",
  '已修改，保存后生效': 'Changed. Save to apply',
  '已替换为 AI 给出的内容，保存后生效': 'Replaced with the AI version. Save to apply',
  '只在面板启动 Agent 时带上，在终端里直接运行 Agent 读不到。以前部署进 Agent 目录、没改过的那份，保存时会清掉，当初备份的 .bak 换回去。':
    "Only passed when the panel starts an agent; an agent you run in a terminal does not see it. A copy deployed to an agent's folder earlier and left unchanged is removed when you save, and the .bak made back then is restored.",
  不带: 'Not passed',
  '密钥只在面板启动 {cli} 时用环境变量带过去，{cli} 自己的配置文件里不留密钥，以前写进去的会清掉。在终端里直接运行 {cli} 时用它自己的登录。':
    "The key is passed in an environment variable only when the panel starts {cli}. {cli}'s own config file keeps no key, and one written there earlier is removed. {cli} run in a terminal uses its own sign-in.",
  'Codex 没有认面板带过去的信任': 'Codex did not accept the trust the panel passed',
  // 设置 → Agent：面板会动它的哪些地方（ADR 0104，shared/cli/outside.ts）
  面板会动它的哪些地方: 'What the panel touches here',
  '面板的技能、全局说明、钩子和工具只在启动 {cli} 时带过去，不放进它自己的目录，你在终端里直接用 {cli} 不受影响。下面是仅有的例外。':
    "The panel's skills, global instructions, hooks and tools are passed only when it starts {cli}. Nothing is placed in {cli}'s own folder, so {cli} in a terminal is unaffected. These are the only exceptions.",
  面板的工具服务: "The panel's tool server",
  '这个 Agent 只认项目里的配置文件：执行期间写进去，执行完还原':
    'This agent only reads a config file in the project: written during a run and restored afterwards',
  '这个 Agent 只认配置文件里的接口地址和模型：用自定义 API 时写进去，密钥不写，只写环境变量的名字':
    'This agent only reads the endpoint and models from its config file: written when you use a custom API. The key is not written, only the name of an environment variable',
  '不新写：只清面板旧版本写进去的接口地址和密钥':
    'Nothing new is written: only endpoints and keys written by older panel versions are removed',
  '在面板里登录、切换账号时换它的登录凭据':
    'Its sign-in credentials are swapped when you sign in or switch accounts in the panel',
  'MCP 工具库': 'MCP tool library',
  '不新写：只删面板旧版本写进去的条目，和你点「移到面板」的那一条':
    'Nothing new is written: only entries written by older panel versions, and the one you move with "Move to panel", are removed',
  '你在「MCP」里把工具开给这个 Agent 时写进它的配置':
    'Written to its config when you enable a tool for this agent under MCP',
  它自己的设置: 'Its own settings',
  你在这一页改它自己的设置项时写: 'Written when you change one of its own settings on this page',
  它自己的插件: 'Its own plugins',
  '你在面板里装、卸、开关它的插件时写': 'Written when you install, remove or toggle its plugins in the panel',
  '安装到 Agent': 'Install to agent',
  '你在技能详情里点「安装到 Agent」时复制一份过去，之后归你':
    'A copy is placed there when you click "Install to agent" on a skill. After that the copy is yours',
  它自己的技能和命令: 'Its own skills and commands',
  '你在「挂载到 Agent」里挂载时写一段指引（只有面板目录的路径），卸下时删掉；面板旧版本部署进去、没改过的整份会清掉':
    'Written when you mount the panel in "Mount to agents": a short pointer holding only the panel folder path, removed on unmount. A whole file deployed by an older panel version is cleaned up if unchanged.',
  每次执行: 'Every run',
  '用自定义 API 时': 'With a custom API',
  '登录、切换账号时': 'On sign-in or account switch',
  你操作时: 'When you act',
  只清理: 'Cleanup only',
  // 升级后的清理提示（ADR 0104）
  钩子信任: 'Hook trust',
  '自定义 API 的提供方': 'Custom API provider',
  自带技能的旧副本: 'Old copy of a bundled skill',
  '删掉了面板写的 {n} 条': 'Removed {n} entries the panel wrote',
  '已删掉，换回了你原来的文件': 'Removed, and your original file was put back',
  '你改过，放进了回收站，30 天内可以找回': 'You changed it. Moved to the trash, recoverable for 30 days',
  '你改过，没有动，需要的话自己处理': 'You changed it. Left as is, handle it yourself if needed',
  已删掉: 'Removed',
  '面板不再往 Agent 自己的目录放东西，以前放进去的 {n} 项已经清理':
    "The panel no longer places anything in the agents' own folders. {n} items placed there earlier were cleaned up",
  '清理了以前放在 Agent 目录里的内容': "Cleaned up what was placed in the agents' folders",
  '现在这些内容只在面板启动 Agent 时带过去，你在终端里直接用 Agent 不受影响':
    'These are now passed only when the panel starts an agent. Agents you run in a terminal are unaffected',
  // 装到 Agent 的技能下线了
  已下线的技能: 'Retired skill',
  '你装到 Agent 的技能里有 {n} 个已经下线': '{n} of the skills you installed to agents have been retired',
  '装到 Agent 的技能有变动': 'Changes to skills installed to agents',
  '接替它们的技能在 Skills 页，更新、卸载都在它的详情里':
    'Their replacements are on the Skills page. Update or uninstall them from their details',
  '换成了「{name}」，旧的放进了回收站': 'Replaced with “{name}”. The old one is in the trash',
  '放进了回收站；内容已经并进「{name}」，那里装着的「{name}」不是最新版，要更新后才有':
    'Moved to the trash. Its content is now part of “{name}”, but the “{name}” installed there is not the latest version. Update it to get the content',
  '放进了回收站，30 天内可以找回': 'Moved to the trash, recoverable for 30 days',
  '你改过，没有动；它的内容已经并进「{name}」':
    'You changed it, so it was left as is. Its content is now part of “{name}”',
  '不新写：只清面板旧版本写进去的信任条目，现在随启动参数带':
    'Nothing new is written: only trust entries written by older panel versions are removed. Trust is now passed as a launch argument',
  '已移到面板，{cli} 目录里的原件进了回收站（30 天内能找回）':
    "Moved to the panel. The original in {cli}'s directory went to the trash (recoverable for 30 days)",
  已复制到面板: 'Copied to the panel',
  看哪一份: 'Which copy to view',
  '这个 Agent 自己的目录': "This agent's own directory",
  '只有面板启动的 Agent 用得到，不放进 Agent 自己的目录':
    "Only agents started by the panel can use it. It is not placed in any agent's own directory",
  '这一份在 {cli} 自己的目录里，你在终端里用 {cli} 时也会读到。面板只看不改。':
    "This copy lives in {cli}'s own directory, so {cli} also reads it when you run it in a terminal. The panel shows it read-only.",
  '面板里已经有一份同名的。': ' The panel already has one with the same name.',
  移到面板: 'Move to panel',
  复制到面板: 'Copy to panel',
  '只删面板里的这一份，Agent 自己目录里的同名项不动。文件会从磁盘上删掉，不能撤销。':
    "Only the panel's copy is deleted. Items with the same name in an agent's own directory are left alone. The files are removed from disk and this cannot be undone.",
  '删掉后面板里的 Agent 都用不了它，文件会从磁盘上删掉，不能撤销。':
    'After deletion no agent in the panel can use it. The files are removed from disk and this cannot be undone.',
  '面板里已经有「{name}」了': 'The panel already has "{name}"',
  '用 {cli} 目录里的这一份盖掉面板里的？被盖掉的那份进回收站，30 天内能找回。':
    "Replace the panel's copy with the one from {cli}'s directory? The replaced copy goes to the trash and can be recovered for 30 days.",
  '已改成按项目。下面这些被改过，留在原处没动，仍对所有项目生效：{list}':
    'Switched to per-project. These were modified, so they were left in place and still apply to all projects: {list}',
  '只在项目「能力」里打开了它的项目里交给 Agent，每轮带上':
    'Given to agents only in projects that turned it on under Capabilities, on every turn',
  '面板里所有项目的对话每轮都带上；不写进 Agent 自己的目录':
    "Included on every turn for conversations in all projects in the panel. Not written to any agent's own directory",
  面板里的: 'In the panel',
  'Agent 自己目录里的': "In an agent's own directory",
  '你的技能存在面板里，只有面板启动的 Agent 用得到。各 Agent 自己目录里的只读，可以收进面板。':
    "Your skills are stored in the panel and only agents started by the panel can use them. Skills in each agent's own directory are read-only and can be brought into the panel.",
  '{cli} 自己的目录里也有': "Also in {cli}'s own directory",
  '在左边选一项，或新建一个：存在面板里，面板启动的 Agent 都能用。':
    'Pick one on the left or create a new one. It is stored in the panel and every agent the panel starts can use it.',
  '已创建「{name}」，存在面板里': 'Created "{name}" in the panel',
  面板里已经有同名的了: 'The panel already has one with this name',
  '存在面板里，面板启动的 Agent 每轮都带上；不放进 Agent 自己的目录，你在终端里用 CLI 时读不到它。':
    "Stored in the panel and included on every turn for agents the panel starts. It is not placed in any agent's own directory, so a CLI you run in a terminal will not see it.",
  '这一份在 {cli} 自己的目录里，面板不改它；先「移到面板」或「复制到面板」':
    'This copy is in {cli}\'s own directory and the panel does not change it. Use "Move to panel" or "Copy to panel" first',
  这一份已经在面板里了: 'This copy is already in the panel',
  '面板只看不改；你点「移到面板」时把那一份挪进回收站':
    'Read-only in the panel. When you click "Move to panel", that copy goes to the trash',
  '已把「{name}」移到面板，启动 Agent 时带上': 'Moved "{name}" to the panel. It is passed when an agent starts',
  '在这个 Agent 自己的配置文件里，你在终端里用它时也会加载。面板只看不改':
    "In this agent's own config file, so it also loads when you run the agent in a terminal. Read-only in the panel",
  'Agent 自己的配置': "Agent's own config",
  '存进面板的库，以后启动 Agent 时带上；能这样带的 Agent 配置里的那一份会删掉':
    "Stores it in the panel's library and passes it when an agent starts. The copy in the config of agents that support this is removed",
  '在面板里装的存在面板里，启动 Agent 时带过去，不写进 Agent 自己的配置。':
    "Tools added in the panel are stored in the panel and passed when an agent starts. They are not written to the agent's own config. ",
  '{names} 没有这样带的办法，交给它的会写进它自己的配置。':
    '{names} cannot take them this way, so tools given to it are written to its own config. ',
  '各 Agent 自己的配置文件：': "Each agent's own config file: ",
  '会从面板的 MCP 库里删掉它，从下一轮对话起不再带上；写进了 Agent 自己配置的那几份也一起移除。':
    "Removes it from the panel's MCP library, so it is no longer passed from the next turn. Copies written to agents' own configs are removed too.",
  '{names} 没有启动时带的办法，写进了它自己的配置：所有项目都会加载，你在终端里用它时也会。':
    '{names} cannot take it at launch, so it was written to its own config: every project loads it, and so does a terminal session.',
  '面板里所有项目的对话都带上，不写进 Agent 自己的配置。':
    "Passed to conversations in all projects in the panel. Not written to the agent's own config.",
  '只在项目设置「能力」里打开了它的项目里，每轮对话交给 Agent。':
    'Passed to agents on every turn only in projects that turned it on under Capabilities.',
  '{names} 没有启动时带的办法，对它仍写进它自己的配置。':
    ' {names} cannot take it at launch, so it is still written to its own config.',
  '「{name}」在 Agent 自己的配置里，面板不改它；先「移到面板」':
    '"{name}" is in the agent\'s own config and the panel does not change it. Use "Move to panel" first',
  '「{name}」已经在面板里了': '"{name}" is already in the panel',
  '没有这个工具：{name}': 'No such tool: {name}',
}
