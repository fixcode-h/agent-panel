/** 英文词典的一部分，键是中文原文：项目设置 →「能力」和项目工具里的「技能与 MCP」页 */
export const EN_PROJECT_CAPS: Record<string, string> = {
  能力: 'Capabilities',
  项目能力: 'Project capabilities',
  '只有打开的能力会交给这个项目里的 Agent：工具清单短，省上下文，也不会在网页项目里误用 UE 的工具。以后在项目设置里随时增删。':
    "Only capabilities turned on here are given to this project's agents: a shorter tool list saves context, and a web project won't misuse UE tools. You can change them in project settings any time.",
  全部关掉: 'Turn all off',
  '按目录里的内容推荐了 {names}，已经替你打开；其余默认不加载。':
    'Based on the folder contents, {names} were recommended and turned on; everything else stays off.',
  '关掉的能力从下一轮对话起不再交给 Agent；插件的设置会留着，再打开时接着用。':
    'Capabilities you turn off are no longer given to agents from the next turn on; plugin settings are kept for when you turn them back on.',
  '{on} / {n} 已打开': '{on} / {n} on',
  '{on} / {n} 生效': '{on} / {n} active',
  插件页装了新插件会出现在这里: 'New plugins from the Plugins page show up here',
  '还没有按项目生效的插件。全局生效的插件（例如视频截帧）装好就对所有项目生效，这里没有开关。':
    'No per-project plugins yet. Global plugins (such as Video Frames) apply to every project once installed and have no switch here.',
  '插件页里全局关着，先去插件页打开': 'Turned off globally. Turn it on in the Plugins page first',
  '保存项目后，这里会列出项目目录里的技能。':
    "After the project is saved, skills in the project's folder are listed here.",
  推荐: 'Recommended',
  去设置: 'Set up',
  还缺设置: 'Setup incomplete',
  本项目已打开: 'On in this project',
  本项目没打开: 'Off in this project',
  始终启用: 'Always on',
  未导入: 'Not imported',
  项目里: 'In project',
  全局: 'Global',
  '{names} + 面板自带': '{names} + built-in',
  面板自带: 'Built-in',
  '交给 Agent 的': 'Given to agents',
  个工具: 'tools',
  '工具说明约 {k} tokens；全部打开是 {n} 个、约 {all}。':
    'Tool descriptions take about {k} tokens; with everything on it would be {n} tools, about {all}.',
  '工具说明约 {k} tokens。': 'Tool descriptions take about {k} tokens.',
  '{n} 个': '{n}',
  无: 'None',
  '技能与 MCP · {name}': 'Skills & MCP · {name}',
  '这个项目里的 Agent 实际能用到的能力。项目自己的写在项目目录里、跟着仓库走；全局的对所有项目生效，在图标栏的 Skills、MCP 里管。':
    "What agents in this project can actually use. The project's own live in its folder and travel with the repository; global ones apply to every project and are managed under Skills and MCP in the icon bar.",
  新建技能: 'New skill',
  管理能力: 'Manage capabilities',
  '项目还没设本地目录，先在项目设置里选目录。':
    'The project has no local folder yet. Pick one in project settings first.',
  面板插件: 'Panel plugin',
  按类型筛选: 'Filter by type',
  '全部 {n}': 'All {n}',
  '技能 {n}': 'Skills {n}',
  'MCP {n}': 'MCP {n}',
  搜索能力: 'Search capabilities',
  项目自己的: "Project's own",
  '{n} 项 · 在项目目录里': "{n} · in the project's folder",
  '{n} 项': '{n} {n|item|items}',
  '项目目录里还没有技能和 MCP 配置。': "The project's folder has no skills or MCP configs yet.",
  从全局继承: 'Inherited from global',
  '全局 Skills': 'Global Skills',
  '全局 MCP': 'Global MCP',
  '{name}（插件）': '{name} (plugin)',
  '{clis} 能读到': 'Read by {clis}',
  '识别到，未导入': 'Found, not imported',
  '全局 MCP 库': 'Global MCP library',
  '还没写进任何 Agent': 'Not added to any agent yet',
  '来自插件 {name}': 'From plugin {name}',
  用户目录: 'User folder',
  '派子对话、问你、等你操作、记教训等面板自带的工具':
    'Built-in panel tools: sub-conversations, asking you, waiting for you, recording lessons and more',
  探查项目能力的参数不对: 'Invalid parameters for probing project capabilities',
  // 盖住侧栏的项目工具页（UE、表格）和「知识」整页
  回到项目对话: 'Back to project chats',
  '回到项目对话：{name}': 'Back to project chats: {name}',
  '知识 · {name}': 'Knowledge · {name}',
  '教训管防错，经验管提速。和项目设置里的「知识」是同一个页面、同一份数据，改哪边都一样。':
    'Lessons prevent mistakes, experience speeds things up. This is the same page and data as "Knowledge" in project settings; edits on either side are the same.',
  在项目设置里打开: 'Open in project settings',
  '教训有未保存的修改，点保存后才会生效': 'Lessons have unsaved changes; they take effect after you save',
  '项目在别处被修改过，已刷新，请再点一次「保存」':
    'The project was changed elsewhere and has been refreshed. Click "Save" again',
  // 「技能与 MCP」页只留一排筛选，项目自己的技能、MCP 的操作都在「项目自己的」行上
  '全部导入 MCP（{n}）': 'Import all MCP ({n})',
  '用 AI 排查项目的 MCP 配置': "Diagnose the project's MCP configs with AI",
  '没有符合筛选的条目。': 'Nothing matches the filter.',
  '技能目录：': 'Skill folders: ',
  '（还没有）': ' (not created yet)',
  'MCP 配置：.mcp.json、.claude/settings*.json、.cursor/mcp.json、.vscode/mcp.json、.codex/config.toml':
    'MCP configs: .mcp.json, .claude/settings*.json, .cursor/mcp.json, .vscode/mcp.json, .codex/config.toml',
  '添加 MCP': 'Add MCP',
  // 项目里也有、却装成全局的 MCP；只在某些页面里挂的插件
  按场景: 'By context',
  '写在各 Agent 的全局配置里，所有项目的对话都会带上':
    "Written to each agent's global config, so chats in every project get it",
  全局生效: 'Global',
  改为只在本项目: 'Make project-only',
  '把「{name}」改为只在本项目生效？': 'Make “{name}” apply to this project only?',
  '会从各 Agent 的全局配置里移走它，改成只在这个项目生效并打开；别的项目要用，在那个项目的「管理能力」里打开。项目里的配置文件不会改动。':
    "It is removed from each agent's global config and turned on for this project only; to use it in another project, turn it on under that project's Manage capabilities. Config files in the project are left untouched.",
  '已改为只在本项目生效：{name}': 'Now applies to this project only: {name}',
}
