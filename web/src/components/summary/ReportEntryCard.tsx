/**
 * 工作总结的一条需求 / 问题卡（ADR 0101）：报告页和提炼页共用这一张，外面只往 lead（勾选框）、actions（悬停按钮）、
 * footer（单子链接、合并来源）几个口子里放东西。
 * 需求：思路（淡底一块，先看整体怎么想的）→ 做法 → 按天进展 → 验证、影响 → 关键代码；
 * 问题：现象 → 原因 → 修复 → 验证、影响 → 关键代码（没修好的不带修复、验证、代码）。
 * 条目怎么画按 KIND_VIEW 注册表走，以后加一类只改注册表
 */
import { useState, type ReactNode } from 'react'
import { Bug, Sparkle } from 'lucide-react'
import type { SummaryEntry, SummaryKind } from '@shared/summary'
import { splitPoints, type SummaryCode } from '@shared/summary/code'
import type { SummaryLayout } from '@shared/summary/layout'
import { entryCode } from '@shared/summary/render'
import { t } from '@shared/i18n'
import { cn } from '@/lib/utils'
import { FoldBar } from '@/components/ui/fold-bar'
import { Markdown } from '@/components/tasks/Markdown'
import { ProgressLine } from './ProgressLine'

/** 两类分项的展示：组标题、图标、颜色；以后加一类只改这里 */
export const KIND_VIEW: Record<SummaryKind, { label: () => string; icon: typeof Bug; tone: string; soft: string }> = {
  need: { label: () => t('需求'), icon: Sparkle, tone: 'text-accent-text', soft: 'bg-accent-soft' },
  bug: { label: () => t('问题'), icon: Bug, tone: 'text-danger', soft: 'bg-danger/10' },
}

const NO_TEAM = new Set<string>()

/** 需求还在做 / 问题没修好：卡片标题旁标出来，报告里也按这个排在后面 */
export const isUnfinished = (x: SummaryEntry) => (x.kind === 'need' ? x.status === 'doing' : !x.fix.trim())

/** 一组分点：按序号一行一点；只有一点时不编号（老报告的分项是一段话，就是一点） */
function Points({ text }: { text: string }) {
  const list = splitPoints(text)
  if (!list.length) return null
  if (list.length === 1) return <p className="text-muted">{list[0]}</p>
  return (
    <ol className="list-decimal space-y-0.5 pl-5 text-muted marker:text-subtle">
      {list.map((x, i) => (
        <li key={i}>{x}</li>
      ))}
    </ol>
  )
}

/**
 * 一段关键代码：用对话里同一个代码块（高亮、复制按钮）；超过 fold 行先折起来，折叠条整行可点展开（0 = 不折）
 */
export function SummaryCodeBlock({ code, fold }: { code: SummaryCode; fold: number }) {
  const lines = code.text.split('\n')
  const long = fold > 0 && lines.length > fold
  const [open, setOpen] = useState(false)
  const text = long && !open ? lines.slice(0, fold).join('\n') : code.text
  const fence = text.includes('```') ? '````' : '```'
  return (
    <figure className="flex min-w-0 flex-col gap-1" data-summary-code>
      {code.file && <figcaption className="truncate font-mono text-xs text-subtle">{code.file}</figcaption>}
      <Markdown text={`${fence}${code.lang}\n${text}\n${fence}`} teamNames={NO_TEAM} className="chat-md-report" />
      {long && (
        <FoldBar open={open} onToggle={() => setOpen((v) => !v)}>
          <span className="text-xs text-muted">
            {open ? t('共 {n} 行', { n: lines.length }) : t('还有 {n} 行', { n: lines.length - fold })}
          </span>
        </FoldBar>
      )}
    </figure>
  )
}

/** 说明里的一行：标签 + 内容；内容为空的行不画 */
type BodyRow = { label: string; node: ReactNode }
const pointsRow = (label: string, text: string): BodyRow[] =>
  splitPoints(text).length ? [{ label, node: <Points text={text} /> }] : []

/** 卡片的正文：两类各自的几行，没写的那一块不占位；关键代码按设置决定带不带（和报告正文同一个判断 entryCode） */
export function EntryBody({ entry, layout }: { entry: SummaryEntry; layout: SummaryLayout }) {
  const fixed = entry.kind === 'bug' && !!entry.fix.trim()
  const code = entryCode(entry, layout)
  const approach = entry.kind === 'need' && layout.approach ? entry.approach.trim() : ''
  const progress = layout.progress ? entry.progress : []
  const rows: BodyRow[] = [
    ...(entry.kind === 'need'
      ? pointsRow(t('做法'), entry.content)
      : [
          ...pointsRow(t('现象'), entry.symptom),
          ...pointsRow(t('原因'), entry.cause),
          ...pointsRow(t('修复'), entry.fix),
        ]),
    ...(progress.length ? [{ label: t('进展'), node: <ProgressLine items={progress} /> }] : []),
    // 没修好的问题谈不上验证
    ...(entry.kind === 'need' || fixed ? pointsRow(t('验证'), entry.verify) : []),
    ...pointsRow(t('影响'), entry.impact),
    ...pointsRow(t('遗留'), entry.remaining),
    ...pointsRow(t('要协助'), entry.help),
  ]
  if (!approach && !rows.length && !code.length) return null
  return (
    <div className="mt-2 flex min-w-0 flex-col gap-2 text-body leading-relaxed">
      {approach && (
        <p className="rounded-lg bg-accent-soft/60 px-3 py-2 text-fg" data-summary-approach>
          <span className="mr-2 text-xs font-medium text-accent-text">{t('思路')}</span>
          {approach}
        </p>
      )}
      {rows.length > 0 && (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2.5 gap-y-1.5">
          {rows.map((r) => (
            <div key={r.label} className="contents">
              <dt className="text-subtle">{r.label}</dt>
              <dd className="min-w-0">{r.node}</dd>
            </div>
          ))}
        </dl>
      )}
      {code.map((c, i) => (
        <SummaryCodeBlock key={i} code={c} fold={layout.codeFold} />
      ))}
    </div>
  )
}

/** 合并过的条目：标题旁的小标，悬停看来源日期（合并规则在 shared/summary/merge.ts） */
function MergedTag({ entry }: { entry: SummaryEntry }) {
  if (!entry.mergedFrom.length) return null
  const days = [...new Set(entry.progress.map((p) => p.day).filter(Boolean))]
  return (
    <span
      className="shrink-0 rounded-md bg-panel px-1.5 py-0.5 text-xs text-subtle"
      title={days.length ? t('合并自：{days}', { days: days.join('、') }) : undefined}
      data-summary-merged
    >
      {t('合并 {n} 条', { n: entry.mergedFrom.length })}
    </span>
  )
}

/**
 * 一张卡：左边 lead（提炼页的勾选框），标题行写状态、单子、合并几条，右上角 actions 悬停才出现。
 * selected：提炼页勾上的卡描边变强调色；dim：没勾的卡淡一点
 */
export function ReportEntryCard({
  entry,
  layout,
  lead,
  actions,
  footer,
  title,
  selected,
  dim,
  editor,
  as: Tag = 'li',
}: {
  entry: SummaryEntry
  layout: SummaryLayout
  lead?: ReactNode
  actions?: ReactNode
  footer?: ReactNode
  /** 换掉标题（提炼页就地改名用） */
  title?: ReactNode
  selected?: boolean
  dim?: boolean
  /** 就地编辑时换掉正文（提炼页的 EntryEditor） */
  editor?: ReactNode
  as?: 'li' | 'div'
}) {
  const view = KIND_VIEW[entry.kind]
  const Icon = view.icon
  const open = isUnfinished(entry)
  return (
    <Tag
      data-summary-entry
      data-kind={entry.kind}
      data-adopted={selected ? '' : undefined}
      className={cn(
        'group/entry relative flex items-start gap-3 rounded-xl border px-4 py-3 transition-colors',
        selected ? 'border-accent/45 bg-card' : 'border-line bg-card hover:border-line-strong',
        dim && 'opacity-60',
      )}
    >
      {lead}
      <span className={cn('mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-lg', view.soft, view.tone)}>
        <Icon className="h-3.5 w-3.5" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 pr-14">
          {title ?? <p className="min-w-0 text-prose leading-snug font-medium">{entry.title}</p>}
          {open && (
            <span className="shrink-0 rounded-md bg-warning/10 px-1.5 py-0.5 text-xs text-warning">
              {entry.kind === 'bug' ? t('未解决') : t('进行中')}
            </span>
          )}
          {entry.link.trim() && !footer && (
            <span className="min-w-0 truncate text-xs text-subtle">{entry.link.trim()}</span>
          )}
          <MergedTag entry={entry} />
        </div>
        {editor ?? <EntryBody entry={entry} layout={layout} />}
        {!editor && footer}
      </div>
      {actions && !editor && (
        // 悬停、键盘聚焦到卡片里时才出现，平时不占眼
        <div className="absolute top-2 right-2 flex items-center gap-0.5 opacity-0 transition-opacity group-focus-within/entry:opacity-100 group-hover/entry:opacity-100">
          {actions}
        </div>
      )}
    </Tag>
  )
}
