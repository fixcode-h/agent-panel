/**
 * 技能的面板补充（ADR 0107）：SKILL.md 和它的子文件只写任何 Agent 都能照做的规则，
 * 只在面板里成立的内容（面板的工具、授权卡、子对话、面板怎么拦）放同目录的 panel.md，更长的放 panel/ 目录。
 * 面板把正文交给自己启动的对话时（按情境推送、「/」展开、每轮的技能目录）把 panel.md 接在正文前面；
 * 面板外的 Agent 只读 SKILL.md，装出去的副本、对外的技能索引都不带面板补充
 */
export const PANEL_FILE = 'panel.md'
export const PANEL_DIR = 'panel/'

/** 这个文件（相对技能目录，/ 分隔）是不是面板补充 */
export const isPanelPart = (rel: string) => {
  const p = rel.replaceAll('\\', '/')
  return p === PANEL_FILE || p.startsWith(PANEL_DIR)
}

const FRONT = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/

/** 接在正文前面的那一段：先说明它管什么，免得模型把它和后面的通用写法当成两套并列的规则 */
const lead = (panel: string) =>
  `## 在 Agent 面板里\n\n你现在在 Agent 面板里运行。这一节是面板里的做法，和后面的通用写法不一样的地方以这一节为准。\n\n${panel.trim()}`

/**
 * 给面板里的对话用的 SKILL.md：有面板补充就接在 frontmatter 后面、正文前面，frontmatter 原样。
 * 放前面是因为面板的做法优先（例如「找代码用 find」要先于通用的 rg 写法被看到）
 */
export function withPanelPart(skillMd: string, panelMd: string | undefined): string {
  if (!panelMd?.trim()) return skillMd
  const front = skillMd.match(FRONT)?.[0] ?? ''
  const body = skillMd.slice(front.length).replace(/^\s+/, '')
  return `${front}${front && !front.endsWith('\n') ? '\n' : ''}${front ? '\n' : ''}${lead(panelMd)}\n\n${body}`
}

/** 面板外用的那份文件：去掉面板补充 */
export function withoutPanelPart<T>(files: Map<string, T>): Map<string, T> {
  return new Map([...files].filter(([rel]) => !isPanelPart(rel)))
}
