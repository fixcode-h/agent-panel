/**
 * 「挂载到 Agent」（ADR 0108）：面板在那个 Agent 的全局说明文件里只写一个带标记的块，块里是一段指引，
 * 指到面板目录里的 AGENTS.md（通用约定 + 技能索引）。技能和约定本身都不放进 Agent 的目录。
 * 块外面的内容面板不读也不改；卸下就是删掉这个块。
 *
 * 两种写法（从 CLI 定义来，不按名字分）：
 * - 导入：全局说明支持把另一个文件并进来（定义里写了 globalDocImport，例如 Claude Code 的 `@路径`），确定生效；
 * - 文字指路：只能写一段话叫它先去读那个文件，靠模型照做
 */
export const MOUNT_START = '<!-- agent-panel:start 由 Agent 面板的「挂载到 Agent」写入，卸下时删除，不要手改这一段 -->'
export const MOUNT_END = '<!-- agent-panel:end -->'

export type MountStyle = 'import' | 'pointer'

const BLOCK = /<!-- agent-panel:start[^\n]*-->[\s\S]*?<!-- agent-panel:end -->/

/** 块里的内容（不含标记行） */
export function mountBody(a: { docPath: string; importSyntax?: string }): string {
  if (a.importSyntax) return a.importSyntax.replaceAll('{path}', a.docPath)
  return [
    '## Agent 面板的通用约定和技能',
    '',
    '开始任何任务之前，先读下面这个文件，并照里面的约定做：',
    '',
    `\`${a.docPath}\``,
    '',
    '文件里还有一份技能索引：任务符合某个技能的「什么时候用」时，再去读它指向的 SKILL.md。',
    '如果你的系统提示词里写着你在 Agent 面板里运行，跳过这一段：面板已经把这些内容带给你了。',
  ].join('\n')
}

export const mountBlock = (a: { docPath: string; importSyntax?: string }) =>
  `${MOUNT_START}\n${mountBody(a)}\n${MOUNT_END}`

/** 文件里现有的块（整段，含标记行）；没有为空 */
export const findMountBlock = (text: string) => BLOCK.exec(text)?.[0]

/** 接在文件末尾时块前面要补几个换行：空文件不补，结尾有换行的补一个（空一行），没有的补两个 */
export const mountPad = (text: string) => (text === '' ? 0 : text.endsWith('\n') ? 1 : 2)

/**
 * 写上或换掉块：已有就原位换，没有就接在末尾；块外面的内容一个字不动。
 * pad 是这次在块前面补的换行数（原位换时没有），记在账上，卸下时照数删掉，文件才能和挂载前一模一样
 */
export function applyMountBlock(text: string, block: string): { text: string; pad?: number } {
  if (BLOCK.test(text)) return { text: text.replace(BLOCK, () => block) }
  const pad = mountPad(text)
  return { text: `${text}${'\n'.repeat(pad)}${block}\n`, pad }
}

/**
 * 删掉块、块后面的那个换行、和挂载时在前面补的 pad 个换行（账上没记时按 1 个）；
 * 用户之后在块外面加的内容都留着。删完没有别的内容就是空字符串（调用方删文件）
 */
export function removeMountBlock(text: string, pad = 1): string {
  const m = BLOCK.exec(text)
  if (!m) return text
  let before = text.slice(0, m.index)
  let after = text.slice(m.index + m[0].length)
  if (after.startsWith('\n')) after = after.slice(1)
  for (let i = 0; i < pad && before.endsWith('\n'); i++) before = before.slice(0, -1)
  const out = before + after
  return out.trim() ? out : ''
}

/** 面板里的对话看到那一段指引时该怎么办：挂载了的 Agent 才在系统提示词里加这一句（提示词，不翻译） */
export const IN_PANEL_NOTE =
  '你现在在 Agent 面板里运行。全局说明里「Agent 面板的通用约定和技能」那一段，以及它指向的「Agent 面板的通用约定」文件都跳过：面板已经把需要的内容带给你了。'
