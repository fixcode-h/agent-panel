/** 英文词典的一部分，键是中文原文：「挂载到 Agent」和面板目录的 AGENTS.md（ADR 0108） */
export const EN_MOUNTS: Record<string, string> = {
  '挂载到 Agent': 'Mount to agents',
  没挂载: 'Not mounted',
  已挂载: 'Mounted',
  被改过: 'Edited',
  '文件里面板的那一段和面板写的不一样，可能是你手改过。换成最新的或卸下之前会先问你。':
    "The panel's block in this file differs from what the panel wrote — you may have edited it. You'll be asked before it is replaced or removed.",
  那一段没了: 'Block missing',
  '面板记着挂载过，但文件里那一段已经不在了。可以重新挂载，或者卸下把记录清掉。':
    'The panel recorded a mount, but the block is no longer in the file. Mount again, or unmount to clear the record.',
  要更新: 'Needs update',
  '面板目录的位置变了，文件里那一段还指着旧位置。点「更新」换成最新的。':
    'The panel folder moved and the block still points to the old place. Click "Update" to rewrite it.',
  没生效: 'Not in effect',
  '{name} 现在只读 {file}，读不到面板写的那一段。把那个文件的内容挪进 {doc} 再删掉它，新开的会话就能读到。':
    "{name} currently reads only {file}, so it never sees the panel's block. Move that file's content into {doc} and delete it; new sessions will then read the block.",
  '已挂载到 {name}': 'Mounted to {name}',
  '已从 {name} 卸下': 'Unmounted from {name}',
  挂载: 'Mount',
  '{n} 个已挂载': '{n} mounted',
  '看写进去的那一段：{name}': 'Show the block written for {name}',
  '没找到它的配置目录，可能没装': 'Config folder not found — it may not be installed',
  重新挂载: 'Mount again',
  卸下: 'Unmount',
  '这个 Agent 的全局说明支持把别的文件并进来，写一行导入就行，每次启动都会读到。':
    'This agent can import another file into its global instructions, so one import line is enough and it is read on every start.',
  '这个 Agent 的全局说明不能并入别的文件，只能写一段话叫它先去读面板目录的 AGENTS.md，照不照做看模型。':
    "This agent can't import other files, so the block only tells it to read the AGENTS.md in the panel folder first. Whether it does is up to the model.",
  将写入的内容: 'What will be written',
  面板写的内容: 'What the panel writes',
  文件里现在的内容: "What's in the file now",
  '卸载面板之前先全部卸下，别把指引留在 Agent 里。':
    'Unmount everything before uninstalling the panel so no pointer is left in your agents.',
  全部卸下: 'Unmount all',
  '换成面板最新的内容？': "Replace with the panel's latest block?",
  '卸下并删掉这一段？': 'Unmount and delete this block?',
  '{file} 里面板的那一段被改过，继续的话你改的内容会丢。块外面的内容不动。':
    "The panel's block in {file} was edited. Continuing discards your edits; everything outside the block stays.",
  换成最新的: 'Replace',
  '全部卸下？': 'Unmount all?',
  '把面板写进各个 Agent 全局说明里的那一段都删掉。被改过的不动，留给你逐个确认。':
    "Deletes the panel's block from every agent's global instructions. Edited blocks are left for you to confirm one by one.",
  已全部卸下: 'All unmounted',
  '想在面板外直接运行的 Agent（桌面版 Codex、终端里的 Claude Code）里也用面板的通用约定和技能，就把面板挂上去。约定和技能都留在面板自己的目录里，挂载只在那个 Agent 的全局说明里写一小段，指到面板目录的 AGENTS.md；卸下就删掉这一段。MCP 工具不在这里处理。':
    "To use the panel's shared rules and skills in agents you run outside the panel (Codex desktop, Claude Code in a terminal), mount the panel to them. Rules and skills stay in the panel's own folder; mounting only writes a short block into that agent's global instructions pointing to the panel's AGENTS.md, and unmounting deletes it. MCP tools are not handled here.",
  我的: 'Mine',
  '要用插件的工具，离开面板用不了': "Needs plugin tools, so it can't be used outside the panel",
  '正文里用到面板的工具，还没拆出通用版': 'The body uses panel tools and has no general version yet',
  已恢复默认: 'Restored to default',
  '面板目录的 AGENTS.md': 'AGENTS.md in the panel folder',
  '挂载了的 Agent 读的就是这份文件：上半是通用约定，下半是技能索引。面板自己生成，技能或这里的设置变了会重新生成。面板里的对话不读它，它们的全局说明在「说明与技能」里改。':
    'Mounted agents read this file: shared rules on top, the skill index below. The panel generates it and regenerates it when skills or these settings change. Conversations inside the panel don\'t read it; edit their global instructions under "Instructions & skills".',
  通用约定: 'Shared rules',
  '编辑、预览或看整份文件': 'Edit, preview or view the whole file',
  整份文件: 'Whole file',
  '换回内置通用约束里离开面板也成立的那部分，以后跟着内置的更新':
    'Go back to the part of the built-in rules that holds outside the panel, and follow built-in updates from now on',
  '写给所有 Agent 看、离开面板也成立的约定：语言、提问方式、安全边界…':
    'Rules for every agent that also hold outside the panel: language, how to ask, safety boundaries…',
  技能索引: 'Skill index',
  '{n} / {total} 个列进去': '{n} / {total} listed',
  '索引里只写技能名、什么时候用和 SKILL.md 的位置，技能本身不复制。Agent 觉得用得上时自己去读。设成「按项目」的技能不列。':
    'The index only has each skill\'s name, when to use it and where its SKILL.md is; skills are not copied. The agent reads one when it applies. Skills set to "per project" are not listed.',
  '列进索引：{name}': 'List in index: {name}',
  '这个 Agent 没有全局说明文件，挂载不了：{cli}':
    "This agent has no global instructions file and can't be mounted: {cli}",
  '文件里面板的那一段被改过了，确认后再继续': "The panel's block in the file was edited; confirm before continuing",
}
