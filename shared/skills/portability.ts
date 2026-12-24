/**
 * 技能和面板的关联度（ADR 0100、0107）：决定能不能单独装到 Agent、要不要列进给面板外 Agent 的技能索引。
 * - standalone：SKILL.md 和子文件只写任何 Agent 都能照做的规则；面板里才成立的内容在同目录的 panel.md（shared/skills/panel-part.ts），
 *   离开面板照常能用；
 * - needs-tools：主体靠插件的 MCP 工具（ue_*、gptimage_*），工具没接上就用不了，不装出去、不列进对外索引。
 *   以前叫 panel-only，旧包里的旧写法读进来按 needs-tools 算；
 * - enhanced：只给还没拆分的技能（用户自己的、第三方的、旧版插件带的）：正文里直接写了面板工具，装出去时副本开头加一段说明。
 *   自带技能不许再用这一级（portability.test.ts 拦）。
 *
 * 声明用 Agent Skills 规范自带的字段（CLI 不认识会忽略）：frontmatter 里 compatibility 写给人看的一句话，
 * metadata.agent-panel 写级别，metadata.agent-panel-tools 写依赖的工具（逗号分隔）。
 * 没写的（用户自己的、第三方的）按正文扫描推断
 */
import { PANEL_TOOL_NAMES } from '../panel-tools.ts'

export type SkillPortability = 'standalone' | 'enhanced' | 'needs-tools'

export const PORTABILITY_LEVELS: readonly SkillPortability[] = ['standalone', 'enhanced', 'needs-tools']

/** 旧写法 → 现在的级别 */
const LEVEL_ALIAS: Record<string, SkillPortability> = { 'panel-only': 'needs-tools' }

export interface PortabilityInfo {
  level: SkillPortability
  /** 用到的面板工具 */
  tools: string[]
  /** 没写声明，按正文推断出来的 */
  inferred?: boolean
  /** 只给 needs-tools 的：要用的工具能在「挂载到 Agent」里跟着技能一起带过去（插件清单写明了要哪组），不是只能在面板里用 */
  mountable?: boolean
}

/** 插件的工具前缀：用到这些就离不开工具本身（插件只经面板接到 Agent）。技能自带的脚本文件（ue_preview.py）不是工具 */
const PLUGIN_TOOL = /\b(?:ue|blender|gptimage)_[a-z][a-z0-9_]*\b(?!\.py\b)/g
/**
 * 面板自己的工具，名字从面板工具总表取（不另外手写一份）。带下划线的名字整词匹配；
 * 单个词的（find、remember、dispatch）和普通英文、命令行的 find 分不开，只认「面板的 find」「find action=…」「find 的 action」这几种写法
 */
const [COMPOUND, SINGLE] = [
  PANEL_TOOL_NAMES.filter((n) => n.includes('_')),
  PANEL_TOOL_NAMES.filter((n) => !n.includes('_')),
]
const PANEL_TOOL = new RegExp(
  `\\b(?:${COMPOUND.join('|')})\\b|面板的 ?\`?(?:${SINGLE.join('|')})\\b|\`?\\b(?:${SINGLE.join('|')})\`?(?: 的)? \`?action=`,
  'g',
)
const toolNameIn = (hit: string) => PANEL_TOOL_NAMES.find((n) => new RegExp(`\\b${n}\\b`).test(hit)) ?? hit

const frontmatter = (text: string) => text.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] ?? ''

/** metadata 下一层的键（只认两格缩进的简单写法，和 shared/library.ts 的 frontField 一样不引 YAML 库） */
function metaField(text: string, key: string) {
  const fm = frontmatter(text)
  const m = fm.match(/^metadata:\s*\r?\n((?:[ \t]+.*(?:\r?\n|$))*)/m)
  if (!m) return ''
  const line = m[1].split(/\r?\n/).find((l) => l.trim().startsWith(`${key}:`))
  return line
    ? line
        .trim()
        .slice(key.length + 1)
        .trim()
        .replace(/^(["'])(.*)\1$/, '$2')
    : ''
}

const uniq = (xs: string[]) => [...new Set(xs)].sort()

/** 正文（去掉 frontmatter）里提到的面板和插件工具 */
export function scanPanelTools(text: string) {
  const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---/, '')
  return { plugin: uniq(body.match(PLUGIN_TOOL) ?? []), panel: uniq((body.match(PANEL_TOOL) ?? []).map(toolNameIn)) }
}

/** 按正文推断：用了插件工具就是 needs-tools，只用了面板工具是 enhanced */
export function inferPortability(text: string): PortabilityInfo {
  const s = scanPanelTools(text)
  if (s.plugin.length) return { level: 'needs-tools', tools: uniq([...s.plugin, ...s.panel]), inferred: true }
  if (s.panel.length) return { level: 'enhanced', tools: s.panel, inferred: true }
  return { level: 'standalone', tools: [], inferred: true }
}

/** SKILL.md 里写的声明；没写或写错时为 null */
export function declaredPortability(text: string): PortabilityInfo | null {
  const raw = metaField(text, 'agent-panel')
  const level = LEVEL_ALIAS[raw] ?? (raw as SkillPortability)
  if (!PORTABILITY_LEVELS.includes(level)) return null
  const tools = metaField(text, 'agent-panel-tools')
    .split(/[,，\s]+/)
    .filter(Boolean)
  return { level, tools: uniq(tools) }
}

export const portabilityOf = (text: string): PortabilityInfo => declaredPortability(text) ?? inferPortability(text)

/** 装出去的「面板增强」技能：副本 frontmatter 后面插这一段（发给 Agent 的说明，不翻译） */
export function outsidePanelNote(tools: string[]) {
  const list = tools.length ? tools.map((x) => `\`${x}\``).join('、') : '面板提供的工具'
  return `> **不在 Agent 面板里运行时**：本技能是给 Agent 面板写的，其中 ${list} 只在面板里有。直接在终端用这个 CLI 时跳过要调用它们的步骤，改成把相应内容直接写在回复里，其余照常按本技能做。\n\n`
}

/** 给副本插上「不在面板里时」那一段：放在 frontmatter 后面，没有 frontmatter 就放最前 */
export function withOutsideNote(text: string, tools: string[]) {
  const m = text.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/)
  const note = outsidePanelNote(tools)
  if (!m) return note + text
  return `${m[0]}${m[0].endsWith('\n') ? '' : '\n'}\n${note}${text.slice(m[0].length).replace(/^\r?\n/, '')}`
}
