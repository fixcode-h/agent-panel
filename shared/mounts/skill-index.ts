/**
 * 「什么情况用哪个技能」的短索引（ADR 0113）：Codex 的技能清单只给模型看名字和路径、不带说明，
 * 光看名字常常想不起来用，所以在写进它全局说明的那一段里每个技能补一句。每个会话都带着，要短
 */
export interface IndexedSkill {
  name: string
  /** 什么时候用（给 Agent 看的说明，不翻译） */
  when: string
}

/** 整段索引最多多少字 */
export const SKILL_INDEX_MAX = 1500
/** 每一句最多多少字：技能多时一档一档收短，都放得下为止 */
const STEPS = [90, 70, 50, 36, 24]

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim()

/** 截短一句话：尽量断在标点上，不留半个词 */
export function clipWhen(text: string, max: number): string {
  const s = oneLine(text).replace(/[。；]$/, '')
  if (s.length <= max) return s
  const cut = s.slice(0, max)
  const at = Math.max(...['，', '、', '；', '：', '。', ', ', '; ', ': '].map((p) => cut.lastIndexOf(p)))
  return at > max / 2 ? cut.slice(0, at) : `${cut.slice(0, max - 1)}…`
}

/** call 是点名的写法（CLI 定义的 mount.skillCall），{name} 换成技能名 */
export function skillIndexLines(skills: readonly IndexedSkill[], call: string): string[] {
  const line = (s: IndexedSkill, max: number) => {
    const name = `\`${call.replaceAll('{name}', () => s.name)}\``
    const when = clipWhen(s.when, max)
    return when ? `- ${name}：${when}` : `- ${name}`
  }
  const size = (lines: string[]) => lines.reduce((n, l) => n + l.length + 1, 0)
  for (const max of STEPS) {
    const lines = skills.map((s) => line(s, max))
    if (size(lines) <= SKILL_INDEX_MAX) return lines
  }
  // 技能太多，最短的一档也放不下：放得下几个算几个，剩下的它自己看技能清单
  const kept: string[] = []
  for (const s of skills) {
    const next = line(s, STEPS.at(-1)!)
    if (size([...kept, next]) > SKILL_INDEX_MAX - 30) break
    kept.push(next)
  }
  return [...kept, `- 另外 ${skills.length - kept.length} 个看技能清单`]
}
