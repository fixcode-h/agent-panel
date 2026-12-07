/**
 * 右边打开的一份报告（ADR 0101）：头部写范围、来源和规模；正文默认按条目画成卡片，「全部 / 需求 / 问题」页签切着看，
 * 复制跟着当前页签走（纯文本 / Markdown、带不带关键代码在复制菜单里改，记进设置）；
 * 「更多」里是再次生成、编辑原文（Markdown，自动保存）、复制 Markdown、提炼教训（右侧抽屉）、删除。
 * 改版前没存条目的报告、或者用户在看原文时，照旧显示 Markdown。
 * 再次生成（ADR 0043）把条目放回待确认，确认后生成一份新报告，这一份原样留着。
 */
import { useState } from 'react'
import { Check, ChevronDown, Copy, FileCode2, FileText, Layers, Lightbulb, MoreHorizontal, Pencil } from 'lucide-react'
import { RefreshCw, Trash2 } from 'lucide-react'
import {
  formatDuration,
  reportChars,
  reportCounts,
  reportGrain,
  reportName,
  reportPlainText,
  reportSpan,
  windowLabel,
  type SummaryEntry,
  type SummaryKind,
  type SummaryRecord,
} from '@shared/summary'
import { overview, orderedEntries, renderEntries, stripCode } from '@shared/summary/render'
import { t, uiLocale } from '@shared/i18n'
import { api } from '@/lib/api'
import { useAutosave } from '@/lib/useAutosave'
import type { ReportMode } from '@/lib/summary-page'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Textarea } from '@/components/ui/input'
import { Segmented } from '@/components/ui/segmented'
import { IconButton } from '@/components/ui/icon-button'
import { openMenuAt } from '@/components/ui/item-menu'
import { Sheet } from '@/components/ui/sheet'
import { DetailHeader } from '@/components/layout/Detail'
import { Markdown } from '@/components/tasks/Markdown'
import { LessonDrafts } from './LessonDrafts'
import { KIND_VIEW, ReportEntryCard, isUnfinished } from './ReportEntryCard'
import { useSummaryLayout } from './use-summary-layout'

const NO_TEAM = new Set<string>()

type Tab = 'all' | SummaryKind

/** 原文被手改过：保存时间比生成时间晚（生成后只有改原文会存），卡片照条目画，复制全部用原文 */
const handEdited = (r: SummaryRecord) => Date.parse(r.updatedAt) - Date.parse(r.createdAt) > 1000

export function ReportView({
  report,
  mode,
  onMode,
  onCopy,
  onSaved,
  onDelete,
  onRedo,
  basedOn,
  onOpenReport,
}: {
  report: SummaryRecord
  /** 卡片 / 原文由页面记着：切页面回来后还是之前那个 */
  mode: ReportMode
  onMode: (mode: ReportMode) => void
  onCopy: (text: string) => void
  /** 保存成功后把新正文交回去：树里的快照跟着变，不然再点回这份会拿旧内容 */
  onSaved: (md: string) => void
  onDelete: () => void
  /** 再次生成：分项放回待确认列表（改版前没存分项的报告不能用） */
  onRedo: () => void
  /** 这份是从哪份报告再次生成的（还在的话） */
  basedOn?: SummaryRecord
  onOpenReport: (id: string) => void
}) {
  const [md, setMd] = useState(report.md)
  const [tab, setTab] = useState<Tab>('all')
  const [lessons, setLessons] = useState(false)
  const { layout, save: saveLayout } = useSummaryLayout()
  // 组件按报告 id 重挂（调用方给 key），切走时补存的也是这份
  const save = useAutosave(
    md,
    async (v) => {
      const r = await api.saveSummary(report.id, v)
      onSaved(v)
      return r
    },
    true,
  )
  const grain = reportGrain(report)
  const span = reportSpan(report)
  const counts = reportCounts(report)
  const items = report.items
  const cards = items.length > 0 && mode !== 'edit'
  const edited = items.length > 0 && (handEdited(report) || md !== report.md)
  const duration = formatDuration(report.durationMs)
  const subtitle = [
    report.source === 'reports'
      ? t('从 {n} 份报告汇总', { n: report.reportCount })
      : [report.projectNames.join('、'), report.taskCount ? t('{n} 个对话', { n: report.taskCount }) : '']
          .filter(Boolean)
          .join(' · '),
    t('{n} 字', { n: reportChars(md) }),
    duration && t('提炼耗时 {time}', { time: duration }),
    new Date(report.createdAt).toLocaleString(uiLocale()),
  ]
    .filter(Boolean)
    .join(' · ')

  // ---- 复制：全部用原文（手改过的也保留），只复制一类、单条按条目重拼；纯文本 / Markdown、带不带代码按设置 ----
  const heading = /^#\s+(.+)$/m.exec(md)?.[1] ?? ''
  const textOf = (kind?: SummaryKind) =>
    kind ? renderEntries({ heading, items, kind, layout, code: layout.copyCode }) : layout.copyCode ? md : stripCode(md)
  const copyAs = (text: string, format = layout.copyFormat) => onCopy(format === 'md' ? text : reportPlainText(text))
  const copyTab = () => copyAs(textOf(tab === 'all' ? undefined : tab))
  const copyOne = (x: SummaryEntry) =>
    copyAs(renderEntries({ items: [x], layout, code: layout.copyCode }).replace(/^## .+\n/, ''))
  const copyMenu = (el: HTMLElement) =>
    openMenuAt(el, [
      { label: t('复制全部（纯文本）'), icon: Copy, onClick: () => copyAs(textOf(), 'text') },
      counts && {
        label: t('只复制需求'),
        icon: KIND_VIEW.need.icon,
        disabled: !counts.need,
        onClick: () => copyAs(textOf('need')),
      },
      counts && {
        label: t('只复制问题'),
        icon: KIND_VIEW.bug.icon,
        disabled: !counts.bug,
        onClick: () => copyAs(textOf('bug')),
      },
      'sep',
      { label: t('复制 Markdown'), icon: FileCode2, onClick: () => copyAs(textOf(), 'md') },
      {
        label: t('带关键代码'),
        checked: layout.copyCode,
        onClick: () => void saveLayout({ copyCode: !layout.copyCode }),
      },
    ])
  const moreMenu = (el: HTMLElement) =>
    openMenuAt(el, [
      {
        label: t('再次生成'),
        icon: RefreshCw,
        disabled: !items.length,
        hint: items.length ? undefined : t('改版前的报告没有条目'),
        onClick: onRedo,
      },
      mode === 'edit'
        ? { label: items.length ? t('看卡片') : t('看预览'), icon: Layers, onClick: () => onMode('preview') }
        : { label: t('编辑原文'), icon: Pencil, onClick: () => onMode('edit') },
      { label: t('从这份报告提炼教训'), icon: Lightbulb, onClick: () => setLessons(true) },
      'sep',
      { label: t('删除这份报告'), icon: Trash2, danger: true, onClick: onDelete },
    ])

  const shown = tab === 'all' ? items : items.filter((x) => x.kind === tab)
  const tabLabel = tab === 'all' ? t('全部') : KIND_VIEW[tab].label()

  return (
    // relative 让滚动区自己当绝对定位子元素（读屏用的 sr-only 文字）的包含块：否则它按视口定位、不被这里的
    // overflow 裁掉，把整页撑高；拖选到报告底部时浏览器接着滚整页，顶栏和标题被一起推出视口（看起来像被拉回去）
    <main className="relative flex min-w-0 flex-1 flex-col md:h-full md:overflow-y-auto" aria-label={t('报告')}>
      <DetailHeader
        leading={
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-accent-soft text-accent-text">
            {report.source === 'reports' ? <Layers className="h-5 w-5" /> : <FileText className="h-5 w-5" />}
          </span>
        }
        title={windowLabel(grain, span.from)}
        meta={
          <>
            <Badge tone="accent">{grain === 'week' ? t('周报') : t('日报')}</Badge>
            <Badge>{report.source === 'reports' ? t('来自报告') : t('来自对话')}</Badge>
            {counts && <Badge>{t('需求 {need} · 问题 {bug}', { need: counts.need, bug: counts.bug })}</Badge>}
            {edited && (
              <span title={t('原文改过：卡片按条目显示，「复制全部」用改过的原文')}>
                <Badge tone="warning">{t('原文已手改')}</Badge>
              </span>
            )}
          </>
        }
        subtitle={subtitle || reportName(report)}
        save={save}
        actions={
          <>
            {/* 默认复制纯文本：日报多半贴进企业微信、飞书、邮件，这些地方不渲染 Markdown（ADR 0065）；跟着当前页签走 */}
            <div className="flex items-center">
              <Button
                variant="secondary"
                size="sm"
                className="rounded-r-none"
                onClick={copyTab}
                data-summary-copy
                title={
                  layout.copyFormat === 'md'
                    ? t('复制「{tab}」为 Markdown', { tab: tabLabel })
                    : t('复制「{tab}」为纯文本，可以直接贴进聊天工具和邮件', { tab: tabLabel })
                }
              >
                <Copy className="h-3.5 w-3.5" />
                {tab === 'all' ? t('复制') : t('复制{kind}', { kind: tabLabel })}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                className="-ml-px rounded-l-none px-1.5"
                aria-label={t('复制选项')}
                data-summary-copy-menu
                onClick={(e) => copyMenu(e.currentTarget)}
              >
                <ChevronDown className="h-3.5 w-3.5" />
              </Button>
            </div>
            <IconButton
              icon={MoreHorizontal}
              label={t('更多')}
              data-summary-more
              onClick={(e) => moreMenu(e.currentTarget)}
            />
          </>
        }
      />
      <div className="flex w-full max-w-[920px] flex-col gap-4 px-4 pt-5 pb-10 md:px-8">
        {report.basedOn && (
          <p className="text-xs text-subtle" data-summary-based-on>
            {basedOn ? (
              <>
                {t('由这份报告再次生成：')}
                <Button variant="link" className="text-xs" onClick={() => onOpenReport(basedOn.id)}>
                  {new Date(basedOn.createdAt).toLocaleString(uiLocale())}
                </Button>
              </>
            ) : (
              t('由另一份报告再次生成（原报告已删除）')
            )}
          </p>
        )}
        {cards ? (
          <>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <Segmented
                label={t('看哪一类')}
                size="sm"
                value={tab}
                onChange={setTab}
                options={[
                  { id: 'all', label: t('全部 {n}', { n: items.length }) },
                  { id: 'need', label: t('需求 {n}', { n: counts?.need ?? 0 }) },
                  { id: 'bug', label: t('问题 {n}', { n: counts?.bug ?? 0 }) },
                ]}
              />
              <Overview items={items} week={grain === 'week'} />
            </div>
            <ul className="flex flex-col gap-2.5" aria-label={tabLabel} data-summary-cards>
              {(['need', 'bug'] as const).flatMap((k) =>
                tab === 'all' || tab === k
                  ? orderedEntries(shown, k).map((x) => (
                      <ReportEntryCard
                        key={x.id}
                        entry={x}
                        layout={layout}
                        actions={<IconButton icon={Copy} size="sm" label={t('复制这条')} onClick={() => copyOne(x)} />}
                      />
                    ))
                  : [],
              )}
              {!shown.length && <li className="py-6 text-center text-body text-subtle">{t('这一类没有条目')}</li>}
            </ul>
            {tab === 'all' && <Followups items={items} />}
          </>
        ) : (
          <Card as="section" aria-label={t('报告内容')}>
            {mode === 'edit' && (
              <div className="flex items-center gap-2 border-b px-4 py-2">
                <span className="text-body font-medium">{t('编辑原文')}</span>
                <span className="text-xs text-subtle">
                  {items.length ? t('编辑后自动保存；卡片照条目显示，不跟着变') : t('编辑后自动保存')}
                </span>
                <Button variant="secondary" size="sm" className="ml-auto" onClick={() => onMode('preview')}>
                  <Check className="h-3.5 w-3.5" />
                  {items.length ? t('看卡片') : t('看预览')}
                </Button>
              </div>
            )}
            {mode === 'edit' ? (
              <Textarea
                aria-label={t('报告正文')}
                value={md}
                onChange={(e) => setMd(e.target.value)}
                className="min-h-[480px] rounded-none border-0 bg-transparent px-5 py-4 font-mono text-body leading-relaxed focus:ring-0"
              />
            ) : (
              // 改版前没存条目的报告：照旧看 Markdown 预览；正文限宽，一行太长不好读
              <div className="max-w-[76ch] px-5 py-4">
                <Markdown text={md} teamNames={NO_TEAM} className="chat-md-report" />
              </div>
            )}
          </Card>
        )}
      </div>
      <Sheet open={lessons} onOpenChange={setLessons} title={t('从这份报告提炼教训')} width="min(520px, 100%)">
        <LessonDrafts reportId={report.id} day={span.to} defaultOpen />
      </Sheet>
    </main>
  )
}

/** 页签旁的一行数字：和报告开头的概要同一句（按条目直接数），后面几个小标 */
function Overview({ items, week }: { items: SummaryEntry[]; week: boolean }) {
  const needs = items.filter((x) => x.kind === 'need')
  const bugs = items.filter((x) => x.kind === 'bug')
  const doing = needs.filter(isUnfinished).length
  const open = bugs.filter(isUnfinished).length
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-subtle" data-summary-overview>
      <span className="mr-1">{overview(items, week)}</span>
      {needs.length - doing > 0 && <Badge tone="success">{t('完成 {n}', { n: needs.length - doing })}</Badge>}
      {doing > 0 && <Badge tone="warning">{t('进行中 {n}', { n: doing })}</Badge>}
      {bugs.length - open > 0 && <Badge tone="success">{t('修好 {n}', { n: bugs.length - open })}</Badge>}
      {open > 0 && <Badge tone="danger">{t('未解决 {n}', { n: open })}</Badge>}
    </div>
  )
}

/** 「全部」最下面的紧凑块：各条的遗留与风险、需要协助（和报告正文的两节一样，按条目汇总） */
function Followups({ items }: { items: SummaryEntry[] }) {
  const groups = [
    { label: t('遗留与风险'), list: items.filter((x) => x.remaining.trim()).map((x) => [x.title, x.remaining]) },
    { label: t('需要协助'), list: items.filter((x) => x.help.trim()).map((x) => [x.title, x.help]) },
  ].filter((g) => g.list.length)
  if (!groups.length) return null
  return (
    <Card as="section" className="flex flex-col gap-2 px-4 py-3" data-summary-followups>
      {groups.map((g) => (
        <div key={g.label} className="flex flex-col gap-1">
          <h3 className="text-xs font-medium text-subtle">{g.label}</h3>
          <ul className="flex flex-col gap-0.5 text-body leading-relaxed">
            {g.list.map(([title, text], i) => (
              <li key={i} className="min-w-0">
                <span className="font-medium">{title}</span>
                <span className="text-muted">：{text.replace(/\n+/g, '；')}</span>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </Card>
  )
}
