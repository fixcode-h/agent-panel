/** 英文词典的一部分，键是中文原文：MCP 收进面板、给面板外用的工具和已挂载的技能的报错（ADR 0113，服务端发出的） */
export const EN_MOUNTS_MCP: Record<string, string> = {
  '{cli} 在「挂载到 Agent」里接：勾上这一组工具就行':
    '{cli} is connected through "Mount to agents": just select this group of tools there',
  '这是挂载到 {cli} 时发的：去「挂载到 Agent」取消勾选这一组工具，或者卸下，凭据会跟着作废':
    'This was issued when mounting to {cli}. Clear this group of tools in "Mount to agents", or unmount, and the credential stops working',
  'Agent 自己的配置里已经有「{name}」了：在「MCP 工具」页把它收进面板再改，或者换个名字':
    'An agent already has "{name}" in its own config. Copy it into the panel on the MCP tools page and edit it there, or pick another name',
  '「{name}」在 Agent 自己的配置里，面板不改它；先「收进面板」':
    '"{name}" is in the agent\'s own config and the panel does not change it. Use "Copy into panel" first',
  '{cli} 已经挂载了「{name}」，不用再装：要改去「挂载到 Agent」':
    '"{name}" is already mounted to {cli}, so there is no need to install it. Change it in "Mount to agents"',
  '只在你把插件的工具、一起用的工具接给它或撤掉，或者挂载接手那一条时改那一条，别的条目不动':
    "Only the one entry for a plugin's tools or a companion tool is changed: when you add it, remove it, or a mount takes it over. Other entries stay as they are",
}
