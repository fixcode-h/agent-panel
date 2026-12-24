/**
 * 「挂载到 Agent」（ADR 0108、0113）：面板在那个 Agent 的全局说明文件里只写一个带标记的块，块里是一段指引，
 * 指到面板目录里的 AGENTS.md。技能和约定本身都不放进 Agent 的目录；能挂成原生技能的，指引里不再说技能目录。
 * 块外面的内容面板不读也不改；卸下就是删掉这个块。
 *
 * 两种写法（从 CLI 定义来，不按名字分）：
 * - 导入：全局说明支持把另一个文件并进来（定义里写了 globalDocImport，例如 Claude Code 的 `@路径`），确定生效；
 * - 文字指路：只能写一段话叫它先去读那个文件，靠模型照做
 */
import { cutRange, newlineOf } from './cut.ts'

export const MOUNT_START = '<!-- agent-panel:start 由 Agent 面板的「挂载到 Agent」写入，卸下时删除，不要手改这一段 -->'
export const MOUNT_END = '<!-- agent-panel:end -->'

export type MountStyle = 'import' | 'pointer'

// 中间不许再出现一个开始标记：用户删掉过结束那一行时，从旧的开始一直认到新写的结束，会把夹在中间的用户内容当成面板的
const BLOCK = /<!-- agent-panel:start[^\n]*-->(?:(?!<!-- agent-panel:start)[\s\S])*?<!-- agent-panel:end -->/

export interface MountBlockInput {
  /** 约定那份文件的完整路径 */
  docPath: string
  /** 全局说明支持并入别的文件时的写法（CLI 定义的 globalDocImport） */
  importSyntax?: string
  /** 技能挂成了这个 Agent 的原生技能（ADR 0113）：约定里没有那份技能目录，不再叫它去找 */
  native?: boolean
  /** 技能清单里只给模型看名字的 CLI：什么情况用哪个技能，一行一个（./skill-index.ts） */
  index?: readonly string[]
}

/** 导入写法里路径遇到空格就断开，要写成反斜杠加空格；不转义时那份约定读不到，也不报错（Claude Code 2.1.358 实测） */
const importLine = (syntax: string, docPath: string) =>
  syntax.replaceAll('{path}', () => docPath.replaceAll(' ', '\\ '))
/** 从导入那一行里取回路径（importLine 反过来） */
export const importedPath = (written: string) => written.replaceAll('\\ ', ' ')

const SKIP_IN_PANEL = '如果你的系统提示词里写着你在 Agent 面板里运行，跳过这一段：面板已经把这些内容带给你了。'

/** 块里的内容（不含标记行） */
export function mountBody(a: MountBlockInput): string {
  const index = a.index?.length ? ['下面这些情况先用对应的技能，再动手：', '', ...a.index] : []
  if (a.importSyntax) return [importLine(a.importSyntax, a.docPath), ...(index.length ? ['', ...index] : [])].join('\n')
  return [
    '## Agent 面板的通用约定和技能',
    '',
    '开始任何任务之前，先读下面这个文件，并照里面的约定做：',
    '',
    `\`${a.docPath}\``,
    '',
    ...(index.length ? [...index, ''] : []),
    ...(a.native ? [] : ['文件里还有一份技能索引：任务符合某个技能的「什么时候用」时，再去读它指向的 SKILL.md。']),
    SKIP_IN_PANEL,
  ].join('\n')
}

export const mountBlock = (a: MountBlockInput) => `${MOUNT_START}\n${mountBody(a)}\n${MOUNT_END}`

/** 文件里现有的块（整段，含标记行）；没有为空 */
export const findMountBlock = (text: string) => BLOCK.exec(text)?.[0]

/** 接在文件末尾时块前面要补几个换行：空文件不补，结尾有换行的补一个（空一行），没有的补两个 */
export const mountPad = (text: string) => (text === '' ? 0 : text.endsWith('\n') ? 1 : 2)

/**
 * 写上或换掉块：已有就原位换，没有就接在末尾；块外面的内容一个字不动。
 * pad 是这次在块前面补的换行数（原位换时没有），记在账上，卸下时照数删掉，文件才能和挂载前一模一样
 */
export function applyMountBlock(text: string, block: string): { text: string; pad?: number } {
  // 跟着文件用哪种换行：混着写的话，有的编辑器会提示、有的会把整份都改掉
  const nl = newlineOf(text)
  const own = block.replaceAll('\n', nl)
  if (BLOCK.test(text)) return { text: text.replace(BLOCK, () => own) }
  const pad = mountPad(text)
  return { text: `${text}${nl.repeat(pad)}${own}${nl}`, pad }
}

/**
 * 删掉块、块后面的那个换行、和挂载时在前面补的 pad 个换行（账上没记时按 1 个）；
 * 用户之后在块外面加的内容都留着。没有块时原样返回
 */
export function cutMountBlock(text: string, pad = 1): string {
  const m = BLOCK.exec(text)
  if (!m) return text
  const end = m.index + m[0].length
  return cutRange(text, m.index, end + (/^\r?\n/.exec(text.slice(end))?.[0].length ?? 0), pad)
}

/** 同上，但剩下的只有空白时返回空字符串（文件是面板新建的，调用方删文件） */
export function removeMountBlock(text: string, pad = 1): string {
  const out = cutMountBlock(text, pad)
  return out.trim() ? out : ''
}

/** 面板里的对话看到那一段指引时该怎么办：挂载了的 Agent 才在系统提示词里加这一句（提示词，不翻译） */
export const IN_PANEL_NOTE =
  '你现在在 Agent 面板里运行。全局说明里「Agent 面板的通用约定和技能」那一段，以及它指向的「Agent 面板的通用约定」文件都跳过：面板已经把需要的内容带给你了。'

/**
 * 挂载到 Codex 的技能放在 ~/.agents/skills 下面，Pi、Command Code 也读那个目录，又没有「只关这几个」的参数：
 * 面板启动它们时用这一句叫它别用那一份（提示词，不翻译）
 */
export const LINKED_SKILLS_NOTE =
  '技能清单里路径在 .agents/skills/agent-panel/ 下面的几个是给面板外用的，不要用：需要的技能面板已经另外带给你了。'
