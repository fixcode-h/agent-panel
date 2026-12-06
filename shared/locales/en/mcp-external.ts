/** 英文词典的一部分：设置 →「MCP」插件页的「在面板外使用」、手动安装（ADR 0098） */
export const EN_MCP_EXTERNAL: Record<string, string> = {
  '{cli} · 手动': '{cli} · manual',
  '{cli} · 本机': '{cli} · this computer',
  '{n} 分钟前用过': 'used {n} min ago',
  '{n} 天前用过': 'used {n} days ago',
  '{n} 小时前用过': 'used {n} h ago',
  一键接入: 'Connect',
  '会发一个新的接入凭据，然后给出各个 Agent 的安装命令和配置片段，复制到那台电脑上执行或粘贴就行。面板不改任何文件。':
    'This issues a new access credential and then shows the install command and config snippet for each agent. Run or paste them on that computer. The panel does not change any files.',
  '其他 Agent': 'Other agent',
  再拿一次安装命令和配置: 'Show the install command and config again',
  '凭据刚发出就失效了，请重试': 'The credential stopped working right after it was issued. Please try again.',
  '凭据在配置的环境变量里，别发给别人；不用了在这一页撤销，它马上失效。':
    "The credential is in the config's environment variables, so don't share it. Revoke it on this page when you no longer need it and it stops working right away.",
  '凭据马上失效，一键接入写进 Agent 配置的那一项也会删掉；它正在跑的任务会被取消。':
    "The credential stops working right away, the entry written into the agent's config is removed, and any tasks it is running are cancelled.",
  刚刚用过: 'used just now',
  在终端里执行这一行: 'Run this line in a terminal',
  在面板外使用: 'Use outside the panel',
  '已接入 {cli}：新开的 {cli} 会话里就有这些工具': 'Connected {cli}: new {cli} sessions will have these tools',
  '已撤销「{name}」': 'Revoked "{name}"',
  或者把这段合并进配置文件: 'Or merge this into the config file',
  手动安装: 'Manual install',
  把这段合并进配置文件: 'Merge this into the config file',
  接入方: 'Connected agents',
  接入方名字: 'Agent name',
  插件接入: 'Plugin access',
  '插件给面板外的 Agent 接入时写的，在设置 →「MCP」里那个插件的页上管理':
    "Written by a plugin to connect an agent outside the panel. Manage it on that plugin's page under Settings → MCP.",
  '撤销「{name}」的接入？': 'Revoke access for "{name}"?',
  '有同名条目，凭据可能已失效': 'An entry with this name exists; its credential may no longer work',
  '正在跑 {n} 个': '{n} running',
  没接入: 'Not connected',
  没有这个接入方: 'No such connected agent',
  生成凭据和配置: 'Create credential and config',
  '让面板外的 Agent（终端里的 Claude Code、Codex 等）也能用这个插件的工具，面板没开时也能用。每个接入方有自己的凭据，可以随时撤销。一键接入写进那个 Agent 的全局 MCP 配置；手动安装给出命令和配置片段，自己执行或粘贴。':
    "Let agents outside the panel (Claude Code, Codex and others in a terminal) use this plugin's tools, even when the panel is closed. Each connected agent has its own credential that you can revoke at any time. Connect writes into that agent's global MCP config; Manual install gives you a command and config snippet to run or paste yourself.",
  还没用过: 'not used yet',
  '这个接入方的名字，例如 公司电脑的 Claude Code': 'A name for this agent, e.g. Claude Code on my work computer',
  '这个来源没有提供面板外使用（插件没开或版本太旧）':
    "This source can't be used outside the panel (the plugin is off or too old)",
  连着: 'Online',
  重新接入: 'Reconnect',
  '面板管不了这个 Agent 的 MCP 配置': "The panel can't manage this agent's MCP config",
}
