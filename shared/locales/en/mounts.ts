/** 英文词典的一部分，键是中文原文：设置 →「挂载到 Agent」页、MCP 页的「外面也用」和插件页跳过去的入口（ADR 0108、0113） */
export const EN_MOUNTS: Record<string, string> = {
  // 挂到哪
  '挂载到 Agent': 'Mount to agents',
  '在面板外直接打开的 Codex、Claude Code 里，也能用面板的约定、技能和工具。内容都留在面板自己的目录里，那边只放一个指过来的入口；改了勾选，新开的会话就按新的来，卸下就全部撤掉。面板里的对话不受影响。':
    "Use the panel's rules, skills and tools in Codex or Claude Code opened outside the panel. Everything stays in the panel's own folder and the agent only gets a pointer to it. New sessions follow whatever you tick here, and unmounting removes it all. Conversations inside the panel are not affected.",
  挂到哪: 'Where to mount',
  '{n} 个已挂载': '{n} mounted',
  没挂载: 'Not mounted',
  已挂载: 'Mounted',
  旧挂法: 'Old mount',
  要检查: 'Check',
  配置读不通: 'Config unreadable',
  没生效: 'Not in effect',
  少了一处: 'Entry missing',
  被改过: 'Edited',
  对不上账: 'Not on record',
  等你信任: 'Needs your trust',
  挂载: 'Mount',
  换成新的: 'Switch to new',
  重新写: 'Rewrite',
  卸下: 'Unmount',
  全部卸下: 'Unmount all',
  '全部卸下？': 'Unmount all?',
  已全部卸下: 'All unmounted',
  '{names} 里有被改过的，先留着没动。看过以后在它那一行点「卸下」。':
    'Some entries in {names} were edited, so they were left alone. Check them, then click "Unmount" on that row.',
  '已挂载到 {name}，新开的会话就能用': 'Mounted to {name}. New sessions can use it',
  '已从 {name} 卸下': 'Unmounted from {name}',
  '约定和技能是文件，面板没开也能用；标着「要开面板」的工具，面板开着才有用。':
    'Rules and skills are files and work even when the panel is closed. Tools marked "Panel must be open" only work while it runs.',
  '卸载面板之前先全部卸下，别把入口留在 Agent 里。':
    'Unmount everything before uninstalling the panel, so no pointer is left in your agents.',
  '面板写进各个 Agent 配置里的都撤掉，它们的文件恢复成原来的样子。被改过的不动，留给你逐个确认。':
    "Removes everything the panel wrote into each agent's config and puts the files back as they were. Entries that were edited stay for you to confirm one by one.",
  '没找到它的配置目录，可能没装': 'Config folder not found; it may not be installed',
  '只能写一段文字，叫它自己来读约定和技能': 'Text only: it is told to come and read the rules and skills itself',
  '只写了一段文字，叫它自己去翻技能目录': 'Text only: it is told to look through the skill list itself',
  '{n} 个技能': '{n} skill(s)',
  '{n} 组工具': '{n} tool group(s)',
  '{n} 个钩子': '{n} hooks',
  只有通用约定: 'Shared rules only',
  下面还什么都没勾: 'Nothing is ticked below yet',
  '挂上去会带：{what}': 'Will bring: {what}',
  '看写进去的内容：{name}': 'Show what is written for {name}',
  '这个 Agent 没有能指到面板的入口，只能在它的全局说明里写一段，叫它先去读面板的约定和技能目录，照不照做看模型；下面「挂什么」里的勾选对它不起作用。':
    'This agent has nothing that can point to the panel, so a short text in its global instructions tells it to read the panel\'s rules and skill list first. Whether it does is up to the model, and the ticks under "What to mount" have no effect on it.',
  '现在还是旧挂法：只写了一段文字，叫它自己去翻技能目录，没有工具。换成新的以后，技能和工具直接出现在它自己的清单里。':
    'This is still the old mount: a short text telling it to look through the skill list, with no tools. After switching, skills and tools show up in its own lists.',
  挂载时会写这几处: 'Mounting will write these',
  写了这几处: 'Written here',
  没有要写的: 'Nothing to write',
  '这个 Agent 没有全局说明文件，挂载不了：{cli}':
    "This agent has no global instructions file and can't be mounted: {cli}",
  '只加这几处，你原来的内容不动；卸下时按记录撤掉，文件恢复成原来的样子。':
    'Only these are added; your own content is left alone. Unmounting removes them by record and the files go back to how they were.',
  全局说明里加一段: 'A block in the global instructions',
  设置里加一项: 'A setting',
  设置的列表里加一条: 'An entry in a settings list',
  配置里加一节: 'A section in the config',
  配置里加一个钩子: 'A hook in the config',
  '放一个链接，指到': 'A link pointing to',

  // 哪里有问题
  '{name} 现在只读 {file}，读不到面板写的约定。把那个文件里的内容挪进它平时的全局说明、再删掉那个文件，新开的会话就能读到。':
    "{name} currently reads only {file}, so it never sees the panel's rules. Move that file's content into its usual global instructions and delete the file; new sessions will then read them.",
  '{file} 里由面板写的那一处被改过。点「重新写」换成面板的，或者点「卸下」；动它之前会先问你。':
    'The panel\'s entry in {file} was edited. Click "Rewrite" to replace it or "Unmount" to remove it; you will be asked first.',
  '{name} 还没信任这几个自动保护，信任之前它们不会跑：开一个 {name} 会话，弹出 Hooks need review 时选 Trust all and continue。':
    '{name} has not trusted these automatic guards, so they do not run yet. Open a {name} session and choose "Trust all and continue" when "Hooks need review" appears.',
  '{file} 里由面板写的那一处不见了，多半是被删掉或者被别的程序覆盖了。点「重新写」补上。':
    'The panel\'s entry in {file} is gone, probably deleted or overwritten by another program. Click "Rewrite" to put it back.',
  '{file} 指过去的目录或文件不在了。点「重新写」会重新生成一份。':
    'The folder or file that {file} points to is gone. Click "Rewrite" to generate it again.',
  '{file} 的格式有错、读不通，面板不敢往里写。先把这个文件修好，再点「重新写」。':
    '{file} has a syntax error, so the panel will not write to it. Fix the file first, then click "Rewrite".',
  '{file} 里有面板写过的内容，但这个面板没有记过账：可能是另一个面板写的，也可能是记录丢了。点「重新写」归到这个面板名下，或者点「卸下」清掉。':
    '{file} has content written by a panel that this panel has no record of: another panel may have written it, or the record was lost. Click "Rewrite" to take it over or "Unmount" to clear it.',

  // 动手之前的确认
  '从 {name} 卸下？': 'Unmount from {name}?',
  '{name} 换成新的挂法': 'Switch {name} to the new mount',
  '挂载到 {name}': 'Mount to {name}',
  '重新写进 {name}？': 'Rewrite the entries in {name}?',
  '下面这几处被改过，或者不是这个面板写的，继续的话里面的改动会丢。文件里别的内容不动。':
    'These entries were edited, or were not written by this panel. Continuing discards the changes in them; everything else in the files stays.',
  '以前只在它的全局说明里写一段文字，叫它自己去翻技能目录。换成新的以后，技能和工具直接出现在它自己的清单里，点名一个技能打 {call}。':
    'So far a short text in its global instructions told it to look through the skill list. After switching, skills and tools show up in its own lists; type {call} to call a skill by name.',
  '这 {n} 个技能现在能读到，换过去默认不带。还要用的在这里勾上：':
    'It can read these {n} skills now, but they are not included by default after switching. Tick the ones you still need:',
  '这些不再给外面用，换过去以后就没有了：{names}':
    'These are no longer offered outside the panel and will be gone after switching: {names}',
  '{name} 里以前单独装过这几个技能，两份会重复。没改过的这几份挂载时移进回收站，30 天内可以恢复：':
    'These skills were installed to {name} separately before and would appear twice. The unmodified copies go to the recycle bin when mounting and can be restored within 30 days:',
  '这几份是你自己放的，或者装上以后改过：留着不动，面板的同名技能就不挂：':
    "You added or edited these copies, so they stay and the panel's skills of the same name are not mounted:",

  // 挂什么
  挂什么: 'What to mount',
  '勾一个分类就是整组一起挂，技能要用的工具会跟着勾上。改了马上换好，新开的会话就按新的来。':
    'Ticking a category mounts the whole group, and tools a skill needs are ticked with it. Changes apply right away and new sessions follow them.',
  我的: 'Mine',
  恢复推荐: 'Restore recommended',
  已恢复推荐: 'Recommended set restored',
  现在就是推荐的那一套: 'This is already the recommended set',
  '插件「{name}」': 'Plugin "{name}"',
  还没开放: 'Not available yet',
  '{n} 个新的': '{n} new',
  要开面板: 'Panel must be open',
  打开这个技能: 'Open this skill',
  挪到分类: 'Move to category',
  放回原来的分类: 'Move back to its original category',
  '{name} 自己就会，默认不勾': '{name} can already do this, so it is not ticked by default',
  '{name}：跟着勾上了 {items}': '{name}: also ticked {items}',
  '{name}：以前单独装的 {items} 移进了回收站，免得同一个技能出现两次。30 天内可以恢复。':
    '{name}: the separately installed copy of {items} went to the trash so the skill does not show up twice. You can restore it within 30 days.',
  '{name}：离不开它的也取消了：{items}': '{name}: also unticked what depends on it: {items}',
  这一组现在都用不了: 'Nothing in this group can be used right now',
  '这一组还没对外开放，后面的版本放开了就能勾':
    'This group is not available outside the panel yet. You can tick it once a later version opens it up',
  '插件没跑起来或版本太旧，开着并升级到最新版后就能勾':
    'The plugin is not running or is too old. Turn it on and update it to tick this',
  '正文里要用面板的工具，离开面板用不了': "It uses the panel's tools, so it doesn't work outside the panel",
  '离不开「{needs}」，它现在用不了': 'Needs "{needs}", which can\'t be used right now',
  离不开的那组工具现在用不了: "The tool group it needs can't be used right now",
  '{agent} 自己的配置里已经有同名的，不重复挂；想换成面板带的，先把它自己那份删掉':
    "{agent} already has one with the same name in its own config, so it isn't mounted twice. To use the panel's, delete that one first",
  '{agent} 的配置里，你自己的钩子写在一行里（hooks = {…}），面板的接不上去：先改成 [[hooks.事件名]] 的写法':
    "Your own hooks in {agent}'s config are written inline (hooks = {…}), so the panel's can't be added. Rewrite them as [[hooks.EventName]] first",
  '{agent} 的技能目录里已经有一份同名的，是你自己放的或者改过，这个就不挂了；要用面板的，先把那份挪走':
    "{agent}'s skill folder already has a skill with this name that you added or edited, so this one is not mounted. To use the panel's, move that copy away first",

  // 约定
  约定: 'Rules',
  通用约定: 'Shared rules',
  已恢复默认: 'Restored to default',
  '勾了「通用约定」的 Agent 每次启动都会读到这一段。你在「说明与技能」里写给它的全局说明，也会接在后面一起带过去。':
    'Agents with "Shared rules" ticked read this on every start. The global instructions you wrote for them under "Instructions & skills" are added after it.',
  去改全局说明: 'Edit global instructions',
  '上面哪个 Agent 都没勾「通用约定」，这一段现在不会带过去。':
    'No agent above has "Shared rules" ticked, so this text is not included right now.',
  '换回内置通用约束里离开面板也成立的那部分，以后跟着内置的更新':
    'Go back to the part of the built-in rules that holds outside the panel, and follow built-in updates from now on',
  '写给所有 Agent 看、离开面板也成立的约定：语言、提问方式、安全边界…':
    'Rules for every agent that also hold outside the panel: language, how to ask, safety boundaries…',

  // 技能详情、「安装到 Agent」
  '挂载时带过去的，在「设置 → Agent → 挂载到 Agent」里管':
    'Included when mounted. Manage it in "Settings → Agent → Mount to agents"',
  '挂载时已经带过去了，不用再装': 'Already included when mounted, no need to install',
  '存在面板里，面板启动的 Agent 每轮都带上，不放进 Agent 自己的目录。想在面板外也用，建好以后去设置 →「挂载到 Agent」勾上它。':
    'Stored in the panel and passed to every agent the panel starts, not placed in the agent\'s own folder. To use it outside the panel too, tick it in Settings → "Mount to agents" after creating it.',

  // 「说明与技能」页
  '内置角色都已经带上通用约束，这里只写你自己另外的约定：面板每次启动下面选中的 Agent 时随系统提示词带上，所有项目都适用。技能不在这里部署：面板的技能放在面板自己的目录里，启动 Agent 时交给它。面板外直接打开的 Agent 想用上这些，要先挂载。':
    "Built-in roles already carry the shared rules, so only write your own extra rules here. They are passed with the system prompt each time the panel starts one of the agents below, in every project. Skills are not deployed here: the panel's skills live in its own folder and are handed to agents when they start. To use all this in agents opened outside the panel too, mount it.",
  '面板启动勾上的 Agent 时带上；挂载了面板的，在面板外直接打开也读得到，没挂载的读不到。以前部署进 Agent 目录、没改过的那份，保存时会清掉，当初备份的 .bak 换回去。':
    "Passed when the panel starts a ticked agent. Agents the panel is mounted to also read it when opened outside the panel; others don't. Unmodified copies deployed to agent folders before are removed when you save, and the original .bak backup is put back.",

  // MCP 页的「外面也用」
  'MCP 工具让 Agent 能连上外部的服务和数据（文档、数据库、浏览器…）。在这里装的存在面板里，面板启动 Agent 时带过去：「全局」的所有项目都带，「按项目生效」的只在项目设置「能力」里打开了它的项目里带。交给哪个 Agent 由右边的开关决定；勾上「外面也用」，不经面板打开那个 Agent 时也有。Agent 自己配置里已有的也会列出来，只读，可以收进面板。':
    'MCP tools let agents connect to outside services and data (docs, databases, browsers…). Tools you add here are stored in the panel and passed when it starts an agent: "Global" ones in every project, "Per project" ones only in projects that turned them on under "Capabilities" in project settings. The switches on the right decide which agents get a tool; tick "Use outside too" to have it when you open that agent without the panel. Tools already in an agent\'s own config are listed read-only and can be copied into the panel.',
  '你自己装的 MCP 服务：在面板里加的存在面板里，启动 Agent 时带过去；各 Agent 自己配置里的（用 claude mcp add 这类加的）也列在这里，只读。工具说明由服务自己提供，面板不改写。':
    "MCP servers you installed yourself. Ones added in the panel are stored there and passed when an agent starts; ones in an agent's own config (added with claude mcp add and the like) are listed here read-only. Tool descriptions come from the server and are not rewritten.",
  '在面板里装的存在面板里，启动 Agent 时带过去；勾了「外面也用」的，挂载时也写进那个 Agent 的配置，不经面板打开它、面板没开都能用。':
    'Tools added in the panel are stored there and passed when an agent starts. Ones with "Use outside too" ticked are also written to that agent\'s config when mounted, so they work without the panel, even when it is closed. ',
  外面也用: 'Use outside too',
  '不经面板、直接打开 Agent 时也能用这个工具，面板没开也行':
    'Have this tool when you open the agent without the panel, even when the panel is closed',
  '在面板外的 {cli} 里也用 {name}': 'Use {name} in {cli} outside the panel too',
  '{names} 自己的配置里也有一份，在外面用的是那一份，面板不动它。':
    '{names} also has it in its own config and uses that copy outside the panel. The panel leaves it alone.',
  '{names} 还没挂载，先记着，挂上去才写进它的配置。':
    '{names} is not mounted yet. Your choice is saved and written to its config once you mount it.',
  去挂载: 'Go to mount',
  收进面板: 'Copy into panel',
  '复制一份进面板，以后启动 Agent 时带上；它自己配置里那份留着，外面照常用':
    "Copy it into the panel and pass it when agents start. The one in the agent's own config stays and keeps working outside",
  '「{name}」收进面板了，启动 Agent 时带上；外面也继续用它原来那份':
    'Copied "{name}" into the panel; it is passed when an agent starts. The original keeps working outside',
  '在这个 Agent 自己的配置文件里，不经面板打开它时也会加载。面板只看不改':
    "In this agent's own config file, so it also loads when you open the agent without the panel. The panel only reads it",
  '会从面板的 MCP 库里删掉它，从下一轮对话起不再带上；勾了「外面也用」的，写进 Agent 配置的那份也一起撤掉。Agent 自己配置里原来就有的不动。':
    "Removes it from the panel's MCP library; it is no longer passed from the next turn on. If \"Use outside too\" was ticked, the copy written to the agent's config is removed as well. What was already in the agent's own config stays.",
  '{names} 没有启动时带的办法，写进了它自己的配置：所有项目都会加载，在面板外打开它时也会。':
    "{names} can't take it at startup, so it was written to its own config: it loads in every project, and when opened outside the panel too.",
  '{names} 自己的配置里还有一份同名但不一样的：在面板里用面板这份，在外面用它那份。':
    "{names} has a different one with the same name in its own config: the panel's is used inside the panel, its own one outside.",
  '面板里所有项目的对话都带上。': 'Passed to conversations in every project in the panel.',

  // 插件页的「在面板外使用」
  '不经面板直接打开的 Agent 也能用这个插件的工具，面板没开时也行。{names} 在「挂载到 Agent」里勾上就有；别的 Agent 用「手动安装」拿到命令和配置，自己执行或粘贴。每个接入方有自己的凭据，可以随时撤销。':
    'Agents opened without the panel can use this plugin\'s tools too, even when the panel is closed. For {names}, tick it under "Mount to agents"; for other agents, "Install manually" gives you the command and config to run or paste yourself. Each client has its own credential, which you can revoke at any time.',
  旧的接入: 'Old connection',
  '以前一键接入的还能用；挂载时换成新的，旧凭据跟着作废。':
    'What you connected with one click before still works. Mounting replaces it and the old credential stops working.',
  '插件升级到新版后能挂载，现在先用「手动安装」':
    'You can mount it after updating the plugin; use "Install manually" for now',
  '挂载时发的凭据：在「挂载到 Agent」里取消勾选或卸下，它跟着作废':
    'Issued when mounting. Untick it or unmount under "Mount to agents" and it stops working',

  // 设置 → 组件里的样例
  分组勾选表: 'Grouped pick table',
  任何项目都用得上: 'Useful in any project',
  出图: 'Images',
  '插件没开，勾不了': "The plugin is off, so this can't be ticked",
}
