/**
 * 一条回复的 HTML：正文按 Markdown 画（workflow-doc.ts），总结卡画成卡片，文件路径换成文件标记，
 * 「涉及的代码」包成折叠卡片。写完的整段画一次（replyHtml），正在写的按块增量画（LiveReply）。
 * 都是纯字符串，放到页面上由 paint.ts 管
 */
import { t } from '@shared/i18n'
import { splitSummaryCards, unfenceSummaries, type SummaryCard } from '@shared/summary/card'
import { linkPaths } from '@/lib/file-path'
import { renderDoc, renderLiveBlocks } from '@/lib/workflow-doc'
import { htmlCardSlots } from './html-cards'
import { LiveBlocks } from './live-blocks'
import { refSectionBlocks, refSections } from './ref-section'

export interface ReplyOpts {
  teamNames: Set<string>
  /** 总结要不要画成卡片（子对话不画，见 Markdown.tsx 的 SummaryCardsCtx） */
  cards: boolean
  /** 卡片「要你处理」旁边放「处理」按钮 */
  act: boolean
  /** 卡片标题能点开子对话 */
  jump: boolean
  /** 像文件路径的行内代码换成能点的文件标记（在任务页里才有） */
  link: boolean
  /** 「涉及的代码」默认展开 */
  refsOpen: boolean
}

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

/**
 * 总结卡（shared/summary/card.ts）：类型标签 + 一句话结论在顶上，字段名一列对齐、内容一列，
 * 一眼扫下来就是「原因 / 修复 / 验证」。字段内容仍按 Markdown 渲染（行内代码、路径、链接照常可点）
 */
export function cardHtml(card: SummaryCard, teamNames: Set<string>, live?: boolean, act?: boolean, jump?: boolean) {
  const rows = card.fields
    .map((f) => {
      const empty = /^(无|没有|none|n\/a)[。.]?$/i.test(f.text.trim())
      // 「要你处理」：可以一键交给当前对话的 Agent；流式输出还没写完时不放，免得发出去半截
      const handle =
        act && !live && !empty && f.key === 'needs'
          ? `<button type="button" class="md-card-act" data-needs="${escape(f.text)}" data-card="${escape(card.title)}" title="${escape(t('交给当前对话的 Agent 处理'))}">${escape(t('处理'))}</button>`
          : ''
      return `<div class="md-card-row"${f.key ? ` data-key="${f.key}"` : ''}${empty ? ' data-empty' : ''}><dt>${escape(f.label)}${handle}</dt><dd>${renderDoc(f.text, teamNames, live)}</dd></div>`
    })
    .join('')
  const title = renderDoc(card.title, teamNames, live)
  // 父对话写子对话的结果：标题点了在右栏打开那个子对话、滚到它的详细总结。不在父对话页里（导出、预览）就只是文字
  const head =
    card.child && jump
      ? `<button type="button" class="md-card-title md-card-link" data-child-summary="${escape(card.child)}" title="${escape(t('打开子对话，看详细总结'))}">${title}<span class="md-card-go" aria-hidden="true">›</span></button>`
      : `<span class="md-card-title">${title}</span>`
  return `<section class="md-card" data-kind="${card.kind}"${rows ? '' : ' data-bare'}><header class="md-card-head"><span class="md-card-kind">${escape(card.label)}</span>${head}</header>${rows ? `<dl class="md-card-rows">${rows}</dl>` : ''}</section>`
}

/** 回复里有总结卡时分段渲染：卡片画成卡片，其余照常 */
function withCards(text: string, o: ReplyOpts) {
  const segs = splitSummaryCards(text)
  if (segs.length === 1 && 'md' in segs[0]) return renderDoc(text, o.teamNames)
  return segs
    .map((s) => ('md' in s ? renderDoc(s.md, o.teamNames) : cardHtml(s.card, o.teamNames, false, o.act, o.jump)))
    .join('')
}

/** 写完的回复。htmlCards：HTML 文件后面放卡片的占位，卡片由 html-card-layer.tsx 挂上 */
export function replyHtml(text: string, o: ReplyOpts, htmlCards: boolean) {
  const h = o.cards ? withCards(text, o) : renderDoc(unfenceSummaries(text), o.teamNames)
  if (!o.link) return refSections(h, o.refsOpen)
  const linked = refSections(linkPaths(h), o.refsOpen)
  return htmlCards ? htmlCardSlots(linked) : linked
}

const sameOpts = (a: ReplyOpts, b: ReplyOpts) => (Object.keys(a) as (keyof ReplyOpts)[]).every((k) => a[k] === b[k])

/**
 * 正在写的回复：每次给它到目前为止的全文，返回一块一块的 HTML，写完了的块不重算（live-blocks.ts）。
 * 代码高亮、公式、图、HTML 卡片都等写完那一次（replyHtml）；同名文件补上级目录要看整条回复，也在那时补
 */
export class LiveReply {
  /** 总结卡把正文隔成几段，一段一个 */
  private segs: LiveBlocks[] = []
  private opts?: ReplyOpts

  update(text: string, o: ReplyOpts): string[] {
    if (!this.opts || !sameOpts(this.opts, o)) this.segs = []
    this.opts = o
    const link = (html: string) => (o.link ? linkPaths(html) : html)
    const segs = o.cards ? splitSummaryCards(text) : [{ md: unfenceSummaries(text) }]
    const blocks = segs.flatMap((s, i) =>
      'md' in s
        ? (this.segs[i] ??= new LiveBlocks()).update(s.md, (x) => link(renderLiveBlocks(x, o.teamNames)))
        : link(cardHtml(s.card, o.teamNames, true, o.act, o.jump)),
    )
    return refSectionBlocks(blocks, o.refsOpen)
  }
}
