import type { ProjectLesson } from '../schema.ts'
import { DESTINATION_RULES } from './destination.ts'

/**
 * 项目 AGENTS.md 里面板管的那一段（知识页「去处 → 写进 AGENTS.md」，2026-11-28 用户定：只写项目根目录的 AGENTS.md，
 * 不碰全局的、也不写 CLAUDE.md）。面板只改起止标记之间的内容，文件里其余的字一个不动；没有这一段时追加在文件末尾。
 * 每条一行，行尾用 HTML 注释记来源教训的 id（渲染出来看不见），再写入时按 id 去重。写进文件的规则是给 Agent 看的，不翻译
 */

export const AGENTS_FILE = 'AGENTS.md'
const START = '<!-- agent-panel:knowledge'
export const AGENTS_START =
  '<!-- agent-panel:knowledge 由 Agent 面板从项目教训沉淀；在项目设置「知识 → 去处」里管理，标记之间的内容会被面板改写 -->'
export const AGENTS_END = '<!-- /agent-panel:knowledge -->'
const HEADING = '## 项目约束（从项目教训沉淀）'

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim()
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

/** 一条教训写成一行规则：标题 + 做法（截短），行尾记 id */
export function agentsRuleLine(l: Pick<ProjectLesson, 'id' | 'title' | 'rule' | 'wrong'>): string {
  const rule = l.rule ? `：${clip(oneLine(l.rule), 160)}` : ''
  const wrong = l.wrong ? `（别这样：${clip(oneLine(l.wrong), 60)}）` : ''
  return `- ${oneLine(l.title)}${rule}${wrong} <!-- lesson:${l.id} -->`
}

export interface AgentsBlock {
  /** 文件里有没有这一段 */
  has: boolean
  /** 段里的规则行（原样） */
  lines: string[]
  /** 段里记着的教训 id */
  ids: string[]
  /** 段里规则的字数（不算 id 注释） */
  chars: number
}

const idOf = (line: string) => /<!-- lesson:([^ ]+) -->/.exec(line)?.[1] ?? ''
const visible = (line: string) => line.replace(/\s*<!-- lesson:[^>]*-->/, '')

/** 读出面板那一段 */
export function readAgentsBlock(text: string): AgentsBlock {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  const s = lines.findIndex((l) => l.trim().startsWith(START))
  const e = s < 0 ? -1 : lines.findIndex((l, i) => i > s && l.trim() === AGENTS_END)
  if (s < 0 || e < 0) return { has: false, lines: [], ids: [], chars: 0 }
  const rules = lines.slice(s + 1, e).filter((l) => l.trim().startsWith('- '))
  return {
    has: true,
    lines: rules,
    ids: rules.map(idOf).filter(Boolean),
    chars: rules.reduce((n, l) => n + visible(l).length, 0),
  }
}

/** 加几条进去后的整份文件：已有同 id 的那一行换成新的，其余追加；没有这一段时在末尾新建 */
export function withAgentsRules(text: string, lessons: Pick<ProjectLesson, 'id' | 'title' | 'rule' | 'wrong'>[]) {
  const nl = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  const add = lessons.map(agentsRuleLine)
  const s = lines.findIndex((l) => l.trim().startsWith(START))
  const e = s < 0 ? -1 : lines.findIndex((l, i) => i > s && l.trim() === AGENTS_END)
  if (s < 0 || e < 0) {
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop()
    const block = [HEADING, '', AGENTS_START, ...add, AGENTS_END, '']
    return [...lines, ...(lines.length ? [''] : []), ...block].join(nl)
  }
  const ids = new Set(lessons.map((l) => l.id))
  const body = lines.slice(s + 1, e).filter((l) => !ids.has(idOf(l)))
  // 段尾的空行留在最后，新规则接在已有规则后面
  while (body.length && !body[body.length - 1].trim()) body.pop()
  return [...lines.slice(0, s + 1), ...body, ...add, ...lines.slice(e)].join(nl)
}

/** 写进去以后会不会超过上限（条数或字数）：超了界面上拦着，建议先把旧条目换成技能或钩子 */
export function agentsOver(text: string) {
  const b = readAgentsBlock(text)
  return {
    rules: b.lines.length,
    chars: b.chars,
    over: b.lines.length > DESTINATION_RULES.agentsMaxRules || b.chars > DESTINATION_RULES.agentsMaxChars,
  }
}

/** 改动预览：只给段落附近的行（前后各留几行），界面画成 diff */
export interface AgentsPreview {
  file: string
  before: string
  after: string
  rules: number
  chars: number
  over: boolean
}
