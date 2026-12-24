/** 英文词典的一部分，键是中文原文：挂载页「一起用的工具」、项目「能力」页的「项目指路」（ADR 0115） */
export const EN_MOUNTS_TOOLS: Record<string, string> = {
  // 一起用的工具（server/mounts/companions.ts、web 的 Companions.tsx）
  一起用的工具: 'Companion tools',
  '另外装的程序，自己带 MCP 服务。接上是往那个 Agent 自己的配置里写一条，和上面勾没勾、挂没挂载没关系，卸下挂载时也不会删。':
    "Separate programs that come with their own MCP server. Adding one writes an entry into that agent's own config. It does not depend on what is ticked or mounted above, and unmounting leaves it in place.",
  接上: 'Add',
  已接上: 'Added',
  没接: 'Not added',
  去安装: 'Get it',
  有提醒: 'Has a warning',
  一起删掉: 'Remove all of it',
  '往 {file} 里写一条': 'Writes an entry into {file}',
  '把 {tool} 接到 {name}': 'Add {tool} to {name}',
  '把 {tool} 从 {name} 撤掉': 'Remove {tool} from {name}',
  '从 {name} 撤掉 {tool}？': 'Remove {tool} from {name}?',
  '已接到 {name}（写在 {file}），新开的会话就能用': 'Added to {name} (in {file}). New sessions can use it',
  '已从 {name} 撤掉（{file}）': 'Removed from {name} ({file})',
  '{names} 配置里同名的那一条是你自己配的，面板不动它：不要了就手动删':
    'The entry with this name in the {names} config is your own, so the panel leaves it alone. Delete it by hand if you no longer want it',
  '{names} 由它自己的安装器来接，这里只看接没接上':
    'Its own installer connects it to {names}; this page only shows whether it is there',
  '{file} 里这一条多了几项你自己加的设置（例如给它的工具设过放行），会一起删掉。要留着就点取消，自己手动改。':
    'This entry in {file} has extra settings you added, such as tools you chose to always allow. They will be removed too. Cancel to keep them and edit the file yourself.',
  '没有这个工具，刷新一下页面再试': 'No such tool. Refresh the page and try again',
  '{name} 由它自己接到 {cli}，面板只看不写': '{name} connects itself to {cli}; the panel only shows it',
  '这台电脑还没装 {name}：装好再接': '{name} is not installed on this computer. Install it first',
  '{cli} 没有能写 MCP 服务的配置文件': '{cli} has no config file that takes MCP servers',
  '{file} 里的「{name}」和面板会写的不一样，是你自己配的，面板不删它：要去掉就手动删':
    '"{name}" in {file} differs from what the panel writes, so it is your own and stays. Delete it by hand if you want it gone',
  '{file} 里的「{name}」多了几项你自己加的设置，确认后再一起删':
    '"{name}" in {file} has extra settings you added. Confirm to remove them too',

  // 项目指路（server/mounts/project-guide.ts、web 的 ProjectGuide.tsx）
  项目指路: 'Tool guide',
  写着: 'In place',
  和现在的不一样: 'Out of date',
  看看写什么: 'Preview',
  看内容: 'View',
  换成现在的: 'Update',
  '写进 AGENTS.md': 'Write to AGENTS.md',
  '撤掉项目指路？': 'Remove the tool guide?',
  '在项目的 AGENTS.md 末尾加一小段，告诉 Agent 这个项目里什么事用什么工具。提交以后整个组都有，不开面板也管用。':
    "Adds a short section to the end of the project's AGENTS.md that tells agents which tool to use for what in this project. Once committed, the whole team has it, with or without the panel.",
  '项目的 AGENTS.md 里写着这个项目里什么事用什么工具。提交以后整个组都有。':
    "The project's AGENTS.md says which tool to use for what in this project. Once committed, the whole team has it.",
  '项目的 AGENTS.md 里有这一段，但被改过，或者是以前写的、已经过时。':
    "The project's AGENTS.md has this section, but it was edited or is an older version.",
  'AGENTS.md 还有没保存的修改，先保存或撤销再来。': 'AGENTS.md has unsaved changes. Save or undo them first.',
  'AGENTS.md 里这一段会整段删掉，包括在里面改过的。别的内容一个字不动。':
    'Deletes the whole section from AGENTS.md, including any edits made inside it. Everything else stays exactly as it is.',
  'AGENTS.md 里这一段会删掉，别的内容一个字不动。':
    'Deletes this section from AGENTS.md. Everything else stays exactly as it is.',
  '{file} 里现在写着：': '{file} now contains:',
  '会接在 {file} 的末尾，别的内容一个字不动，随时能撤掉。':
    'Goes at the end of {file}. Everything else stays exactly as it is, and you can remove it at any time.',
  '{file} 里那一段会整段换成下面这样，在里面改过的会丢掉。别的内容一个字不动。':
    'The section in {file} is replaced with the text below, and edits made inside it are lost. Everything else stays exactly as it is.',
  '项目里还没有 AGENTS.md：会新建 {file}，里面只有这一段，随时能撤掉。':
    'The project has no AGENTS.md yet: {file} is created with only this section. You can remove it at any time.',
  '点了马上写进文件，不等项目设置下面的「确认」。P4 里的会先签出。这段是给 Agent 看的，所以只有中文。':
    'This writes to the file right away, without waiting for "Confirm" below the project settings. Files in P4 are checked out first. The text is for agents and is only available in Chinese.',
  '已写进 {file}': 'Written to {file}',
  '已从 {file} 撤掉': 'Removed from {file}',
  '想让整个组的 Agent 都知道一个项目里什么事用什么工具：在它的 AGENTS.md 里写一段指路。':
    "To tell your whole team's agents which tool to use for what in a project, add a tool guide to its AGENTS.md.",
  '去「{name}」的能力页': 'Open "{name}" capabilities',
  选一个项目: 'Choose a project',
  '这一段的标记被改坏了（少了一头，或者不止一段），面板认不准哪些是自己写的：先手动删掉它':
    'The markers around this section are damaged (one is missing, or there is more than one section), so the panel cannot tell which part is its own. Delete it by hand first',
  '{file} 里这一段的标记被改坏了，面板认不准哪些是自己写的：先手动删掉「agent-panel:tools」那一段':
    'The section markers in {file} are damaged, so the panel cannot tell which part is its own. Delete the "agent-panel:tools" section by hand first',
  '{cli} 不读 AGENTS.md，这一段它看不到：在项目的 {doc} 里加一行 {line}':
    "{cli} does not read AGENTS.md, so it will not see this section. Add the line {line} to the project's {doc}",
  '项目里有 {over}，{cli} 只读那一份，这一段它看不到':
    'The project has {over}. {cli} reads only that file, so it will not see this section',
  '这个项目里没有要指路的：不是 UE 项目，没有 Lua，也不归 P4 管':
    'There is nothing to point to in this project: it is not a UE project, has no Lua and is not in P4',
  '{file} 里还有没解决的合并冲突：先解决了再来，免得这一段在冲突里丢掉':
    '{file} still has unresolved merge conflicts. Resolve them first so this section does not get lost',
  '{file} 里这一段被改过，确认后再继续': 'This section in {file} was edited. Confirm to continue',
}
