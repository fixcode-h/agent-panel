import { useState } from 'react'
import { BookOpen, Check, Pencil, RotateCcw, Wrench, type LucideIcon } from 'lucide-react'
import { t } from '@shared/i18n'
import type { HistoryEdit, HistoryItem, HistoryQuote } from '@shared/knowledge/history/types'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { FoldBar } from '@/components/ui/fold-bar'
import { dayText, foldedOf, whenText } from './history-text'

/** 每一行要用的：打开那次对话、改一条、正在改哪一条 */
export interface ItemActs {
  openQuote: (q: HistoryQuote) => void
  edit: (id: string, e: HistoryEdit) => Promise<boolean>
  openEditor: (i: HistoryItem) => void
  /** 把面板的毛病带到面板项目的新对话里；没有面板项目时不给 */
  toPanel?: (i: HistoryItem) => void
  busy: boolean
}

/** 分组标题：是什么、有几处、要用户做什么 */
export function Group({ title, note, children }: { title: string; note: string; children: React.ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <h2 className="flex flex-wrap items-baseline gap-x-2 px-0.5">
        <span className="text-body font-semibold">{title}</span>
        <span className="text-footnote text-subtle">{note}</span>
      </h2>
      {children}
    </section>
  )
}

/** 一句原话，点了跳到那次对话的那条消息；dated 时前面写日期和对话标题（列出每一次时用） */
function Quote({ q, acts, dated }: { q: HistoryQuote; acts: ItemActs; dated?: boolean }) {
  return (
    <button
      type="button"
      title={q.title ? t('在「{title}」里说的，点开看那次对话', { title: q.title }) : t('点开看那次对话')}
      onClick={() => acts.openQuote(q)}
      className="w-fit max-w-full cursor-pointer border-l-2 border-line-strong pl-3 text-left text-footnote leading-relaxed text-muted [overflow-wrap:anywhere] transition-colors hover:text-fg"
    >
      {dated && <span className="mr-2 text-subtle">{dayText(q.at)}</span>}「{q.text}」
    </button>
  )
}

/** 说过几次就列几次，旧的在前 */
const Quotes = ({ list, acts }: { list: HistoryQuote[]; acts: ItemActs }) => (
  <div className="flex min-w-0 flex-col gap-1.5">
    {list.map((q) => (
      <Quote key={`${q.task}/${q.msg}/${q.text}`} q={q} acts={acts} dated />
    ))}
  </div>
)

/** 能勾的一行：规则、原话、什么时候提醒；说法打架的写清楚另一边说的是什么 */
function PickRow({
  i,
  picked,
  onPick,
  acts,
}: {
  i: HistoryItem
  picked: boolean
  onPick: (on: boolean) => void
  acts: ItemActs
}) {
  const [all, setAll] = useState(false)
  const last = i.quotes.at(-1)!
  return (
    <li
      className="flex min-w-0 flex-wrap items-start gap-x-3 gap-y-1 px-4 py-3 md:flex-nowrap"
      data-history-item={i.id}
    >
      <Checkbox checked={picked} onChange={onPick} ariaLabel={i.title} className="mt-0.5" />
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <button
          type="button"
          onClick={() => onPick(!picked)}
          className="w-fit max-w-full cursor-pointer text-left text-body font-medium [overflow-wrap:anywhere]"
        >
          {i.title}
        </button>
        {i.rule && <p className="text-footnote leading-relaxed text-muted [overflow-wrap:anywhere]">{i.rule}</p>}
        {all ? <Quotes list={i.quotes} acts={acts} /> : <Quote q={last} acts={acts} />}
        <p className="flex flex-wrap items-center gap-x-1.5 text-footnote text-subtle">
          <span>{dayText(last.at)}</span>
          {i.quotes.length > 1 && (
            <>
              <span>·</span>
              <Button variant="link" tone="muted" onClick={() => setAll(!all)}>
                {all ? t('只看最近一次') : t('你说过 {n} 次', { n: i.quotes.length })}
              </Button>
            </>
          )}
          <span>·</span>
          <span className="min-w-0 [overflow-wrap:anywhere]">{whenText(i)}</span>
        </p>
        {i.gone && (
          <p className="text-footnote leading-relaxed text-warning">
            {t('这些文件已经不在项目里了，默认不选；要记先点「改」，换成现在的文件')}
          </p>
        )}
        {!!i.lost?.length && (
          <p className="text-footnote leading-relaxed text-warning [overflow-wrap:anywhere]">
            {t('模型说它只管 {list}，可那次对话里没出现过，默认不选；要记先点「改」写对改哪些文件时提醒', {
              list: i.lost.join('、'),
            })}
          </p>
        )}
        {i.opposite && (
          <p className="text-footnote leading-relaxed text-warning [overflow-wrap:anywhere]">
            {t('你 {day} 又说「{text}」，两句相反，默认不选', { day: dayText(i.opposite.at), text: i.opposite.text })}
          </p>
        )}
        {i.against && (
          <p className="text-footnote leading-relaxed text-warning [overflow-wrap:anywhere]">
            {t('{where}里写的正好相反，默认不选；要记的话把那边一起改掉：「{text}」', {
              where: i.against.label,
              text: i.against.text,
            })}
          </p>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1 max-md:w-full max-md:justify-end">
        <Button size="sm" variant="ghost" disabled={acts.busy} onClick={() => acts.openEditor(i)}>
          <Pencil className="h-3.5 w-3.5" />
          {t('改')}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={acts.busy}
          title={t('不是这个意思，或者不想记：从这里拿掉，下次再找到也不列出来')}
          onClick={() => void acts.edit(i.id, { state: 'dropped' })}
        >
          {t('记错了')}
        </Button>
      </div>
    </li>
  )
}

/** 能勾的一组 */
export function PickList({
  items,
  isPicked,
  onPick,
  all,
  onAll,
  acts,
}: {
  items: HistoryItem[]
  isPicked: (i: HistoryItem) => boolean
  onPick: (id: string, on: boolean) => void
  /** 全部列出来了没有 */
  all: boolean
  onAll: () => void
  acts: ItemActs
}) {
  const folded = foldedOf(items, all)
  const shown = items.slice(0, items.length - folded.length)
  const on = folded.filter(isPicked).length
  return (
    <>
      <Card as="ul" className="flex flex-col divide-y">
        {shown.map((i) => (
          <PickRow key={i.id} i={i} picked={isPicked(i)} onPick={(on) => onPick(i.id, on)} acts={acts} />
        ))}
      </Card>
      {folded.length > 0 && (
        <Button variant="link" tone="muted" className="px-0.5 text-footnote" onClick={onAll}>
          {on
            ? t('还有 {n} 处，其中 {m} 处已勾上', { n: folded.length, m: on })
            : t('还有 {n} 处', { n: folded.length })}
        </Button>
      )}
    </>
  )
}

const ICON: Partial<Record<HistoryItem['kind'], LucideIcon>> = { known: BookOpen, panel: Wrench }

/** 不用记的一行（已经写着的、面板的毛病、只管一次的）：展开看原话，也可以还是记下来 */
function SideRow({ i, acts }: { i: HistoryItem; acts: ItemActs }) {
  const [open, setOpen] = useState(false)
  const Icon = ICON[i.kind]
  const last = i.quotes.at(-1)!
  const sub = [
    i.kind === 'known' && i.known?.label,
    i.kind === 'panel' && i.who && t('来自{who}', { who: i.who }),
    i.quotes.length > 1 ? t('你说过 {n} 次', { n: i.quotes.length }) : dayText(last.at),
  ].filter(Boolean)
  return (
    <li className="flex min-w-0 flex-col gap-2.5 px-4 py-3" data-history-item={i.id}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 md:flex-nowrap">
        {Icon && (
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-hover text-muted">
            <Icon className="h-4 w-4" />
          </span>
        )}
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-body font-medium [overflow-wrap:anywhere]">{i.title}</span>
          <span className="text-footnote text-subtle">{sub.join(' · ')}</span>
        </div>
        <div className="flex shrink-0 items-center gap-2 max-md:w-full max-md:justify-end">
          <Button size="sm" variant="ghost" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? t('收起') : i.quotes.length > 1 ? t('看是哪几次') : t('看原话')}
          </Button>
          {i.kind === 'panel' && acts.toPanel && (
            <Button size="sm" variant="secondary" onClick={() => acts.toPanel?.(i)}>
              {t('去改面板')}
            </Button>
          )}
        </div>
      </div>
      {open && (
        <div className="flex min-w-0 flex-col items-start gap-2.5">
          <Quotes list={i.quotes} acts={acts} />
          {i.known && (
            <p className="text-footnote leading-relaxed text-subtle [overflow-wrap:anywhere]">
              {t('{where}里写的是：{text}', { where: i.known.label, text: i.known.text })}
            </p>
          )}
          <Button
            size="sm"
            variant="secondary"
            disabled={acts.busy}
            title={t('挪到上面「可以记成教训」里')}
            onClick={() => void acts.edit(i.id, { kind: 'rule' })}
          >
            {t('还是记成教训')}
          </Button>
        </div>
      )}
    </li>
  )
}

export const SideList = ({ items, acts }: { items: HistoryItem[]; acts: ItemActs }) => (
  <Card as="ul" className="flex flex-col divide-y">
    {items.map((i) => (
      <SideRow key={i.id} i={i} acts={acts} />
    ))}
  </Card>
)

/** 平时折着的一组：只管那一次的、记错了的、已经记下的 */
export function Folded({ title, children }: { title: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <FoldBar
        bare
        hint={false}
        open={open}
        onToggle={() => setOpen(!open)}
        className="text-footnote text-subtle hover:text-fg"
      >
        {title}
      </FoldBar>
      {open && children}
    </section>
  )
}

/** 记错了的、已经记下的：一行一条，记错了的能恢复 */
export const DoneList = ({ items, acts }: { items: HistoryItem[]; acts: ItemActs }) => (
  <Card as="ul" className="flex flex-col divide-y">
    {items.map((i) => (
      <li key={i.id} className="flex min-w-0 items-center gap-3 px-4 py-2.5" data-history-item={i.id}>
        {i.state === 'recorded' && <Check className="h-4 w-4 shrink-0 text-success" />}
        <span className="min-w-0 flex-1 text-body text-muted [overflow-wrap:anywhere]">{i.title}</span>
        {i.state === 'recorded' ? (
          <span className="shrink-0 text-footnote text-subtle">
            {i.as?.kind === 'experience' ? t('经验') : t('教训')}
          </span>
        ) : (
          <Button size="sm" variant="ghost" disabled={acts.busy} onClick={() => void acts.edit(i.id, { state: 'new' })}>
            <RotateCcw className="h-3.5 w-3.5" />
            {t('恢复')}
          </Button>
        )}
      </li>
    ))}
  </Card>
)
