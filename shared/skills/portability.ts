/**
 * 技能和面板的关联度（ADR 0100）：决定能不能单独装到 Agent、装的时候提示什么。
 * - standalone：只写规范和做法，不调用面板的工具，离开面板也能用；
 * - enhanced：主体离开面板也能用，个别步骤调面板工具（set_plan、submit_* 这类），装出去时副本开头加一段「不在面板里时」的说明；
 * - panel-only：核心步骤靠面板或插件的 MCP 工具（ue_*、blender_*、gptimage_*），离开面板基本用不了，装之前要用户确认。
 *
 * 声明用 Agent Skills 规范自带的字段（CLI 不认识会忽略）：frontmatter 里 compatibility 写给人看的一句话，
 * metadata.agent-panel 写级别，metadata.agent-panel-tools 写用到的面板工具（逗号分隔）。
 * 没写的（用户自己的、第三方的）按正文扫描推断；检查脚本也用同一个扫描拦漏写（scripts/rules-check.mjs）
 */
export type SkillPortability = 'standalone' | 'enhanced' | 'panel-only'

export const PORTABILITY_LEVELS: readonly SkillPortability[] = ['standalone', 'enhanced', 'panel-only']

export interface PortabilityInfo {
  level: SkillPortability
  /** 用到的面板工具 */
  tools: string[]
  /** 没写声明，按正文推断出来的 */
  inferred?: boolean
}

/** 插件的工具前缀：用到这些就离不开面板（插件只经面板接到 Agent） */
const PLUGIN_TOOL = /\b(?:ue|blender|gptimage)_[a-z][a-z0-9_]*\b/g
/** 面板自己的工具：离开面板这一步做不了，但技能主体还能用 */
const PANEL_TOOL = /\b(?:set_plan|submit_[a-z_]+|custom_tool|request_build|message_parent|create_conversation)\b/g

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
  return { plugin: uniq(body.match(PLUGIN_TOOL) ?? []), panel: uniq(body.match(PANEL_TOOL) ?? []) }
}

/** 按正文推断：用了插件工具就是 panel-only，只用了面板工具是 enhanced */
export function inferPortability(text: string): PortabilityInfo {
  const s = scanPanelTools(text)
  if (s.plugin.length) return { level: 'panel-only', tools: uniq([...s.plugin, ...s.panel]), inferred: true }
  if (s.panel.length) return { level: 'enhanced', tools: s.panel, inferred: true }
  return { level: 'standalone', tools: [], inferred: true }
}

/** SKILL.md 里写的声明；没写或写错时为 null */
export function declaredPortability(text: string): PortabilityInfo | null {
  const level = metaField(text, 'agent-panel') as SkillPortability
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
