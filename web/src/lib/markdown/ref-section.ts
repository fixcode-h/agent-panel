/**
 * 回复末尾的「涉及的代码」一节画成带边框、能折叠的卡片（用户 2026-12-10：照效果图，出处收在一块、不和正文抢）。
 * 提示词（shared/turn-rules.ts 的 REPLY_STYLE_RULES）要 Agent 把代码位置集中写在这个标题下；
 * Markdown 里写不了 <details>（原始 HTML 会被转义），所以在渲染好的 HTML 上按标题认出这一节再包起来。
 * 默认展开与否是设置 → 组件 →「涉及的代码」的微调（component-style 的 refSection.open）。
 */
import { t } from '@shared/i18n'

/** 认这一节的标题：中文是提示词里的原话，英文回复时模型可能写的几种译法 */
export const REF_SECTION_TITLES = [
  '涉及的代码',
  '相关代码',
  '代码位置',
  'Code references',
  'Referenced code',
  'Related code',
]

const norm = (s: string) =>
  s
    .replace(/<[^>]+>/g, '')
    .replace(/[：:（(].*$/, '')
    .trim()
    .toLowerCase()
const TITLES = new Set(REF_SECTION_TITLES.map((x) => x.toLowerCase()))

// 标题：<h2–h4>…</hN>，或者单独一段加粗的「**涉及的代码**」
const HEAD = /<h([2-4])>([\s\S]*?)<\/h\1>|<p><strong>([^<]*)<\/strong>[：:]?<\/p>/g

/** 渲染好的 HTML 里找到「涉及的代码」那一节，包成 details.md-refs；没有就原样返回 */
export function refSections(html: string, open: boolean) {
  if (!html.includes('</h') && !html.includes('<strong>')) return html
  for (const m of html.matchAll(HEAD)) {
    const title = m[2] ?? m[3] ?? ''
    if (!TITLES.has(norm(title))) continue
    const level = m[1] ? Number(m[1]) : 4
    const start = m.index
    const bodyFrom = start + m[0].length
    // 这一节到下一个同级或更高的标题为止（加粗段落当成四级）
    const next = new RegExp(`<h[1-${level}]>`, 'g')
    next.lastIndex = bodyFrom
    const end = next.exec(html)?.index ?? html.length
    const body = html.slice(bodyFrom, end)
    if (!body.trim()) continue
    const n = (body.match(/data-file-ref/g) ?? []).length
    const label = title
      .replace(/<[^>]+>/g, '')
      .replace(/[：:]\s*$/, '')
      .trim()
    const summary = n ? `${label}<small>${t('{n} 处', { n })}</small>` : label
    return (
      html.slice(0, start) +
      `<details class="md-refs"${open ? ' open' : ''}><summary>${summary}</summary><div class="md-refs-body">${body}</div></details>` +
      html.slice(end)
    )
  }
  return html
}

/** 这一块开头就是这一节的标题：返回它是几级（加粗段落当成四级），不是就返回 0 */
function sectionLevel(html: string) {
  const m = new RegExp(HEAD.source).exec(html)
  return m?.index === 0 && TITLES.has(norm(m[2] ?? m[3] ?? '')) ? Number(m[1] ?? 4) : 0
}

/**
 * 正在写的回复按块画（live-blocks.ts）时用：这一节的标题和它下面的几块合成一块再包，前后的块原样返回。
 * 只认单独成块的标题
 */
export function refSectionBlocks(blocks: string[], open: boolean) {
  for (let i = 0; i < blocks.length; i++) {
    const level = sectionLevel(blocks[i])
    if (!level) continue
    const next = blocks.findIndex((b, k) => k > i && new RegExp(`^<h[1-${level}]>`).test(b))
    const end = next < 0 ? blocks.length : next
    const section = blocks.slice(i, end).join('')
    const wrapped = refSections(section, open)
    if (wrapped !== section) return [...blocks.slice(0, i), wrapped, ...blocks.slice(end)]
  }
  return blocks
}
