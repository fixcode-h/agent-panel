/**
 * 提炼出的条目（ADR 0101）：需求和问题分两组，每条前面一个勾选框（提炼完默认全选，设置里可关），不要的取消勾选。
 * 卡片和报告页是同一张（ReportEntryCard）；悬停出现「编辑」「合并到…」「拆开」：就地改字、手动合并同一件事、还原自动合并。
 * 只是挑选和整理，不在这里生成报告：确认按钮在页面底部的确认栏（ConfirmBar），报告只包含勾上的条目。
 */
import { useState } from 'react'
import { Check, Combine, Link2, ListChecks, Pencil, Split, X } from 'lucide-react'
import type { SummaryEntry, SummaryKind } from '@shared/summary'
import type { SummaryLayout } from '@shared/summary/layout'
import { t } from '@shared/i18n'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { IconButton } from '@/components/ui/icon-button'
import { Input } from '@/components/ui/input'
import { openMenuAt } from '@/components/ui/item-menu'
import { EntryEditor } from './EntryEditor'
import { KIND_VIEW, ReportEntryCard } from './ReportEntryCard'

/** 单子链接是网址时可以点开看；单号（BUG-123）照原样显示 */
const isUrl = (s: string) => /^https?:\/\//i.test(s.trim())

/**
 * 分项附的单子（Bug 单 / 需求单的网址或单号，ADR 0043）：没填时是一个「附加单子」的小按钮，点开就地填；
 * 填过的显示链接，可以改或去掉。回车、失焦都算填完；Esc 放弃这次修改
 */
function EntryLink({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(value)
  const done = () => {
    setEditing(false)
    if (draft.trim() !== value) onChange(draft.trim())
  }
  if (editing)
    return (
      <Input
        autoFocus
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={done}
        onKeyDown={(e) => {
          if (e.key === 'Enter') done()
          if (e.key === 'Escape') {
            setDraft(value)
            setEditing(false)
          }
        }}
        maxLength={300}
        aria-label={t('单子链接')}
        placeholder={t('Bug 单或需求单的链接、单号')}
        className="mt-2 h-8 text-body"
      />
    )
  if (!value)
    return (
      <Button
        variant="link"
        tone="muted"
        className="mt-1.5 text-xs"
        onClick={() => {
          setDraft('')
          setEditing(true)
        }}
      >
        <Link2 className="h-3.5 w-3.5" />
        {t('附加单子')}
      </Button>
    )
  return (
    <div className="mt-1.5 flex min-w-0 items-center gap-1.5 text-xs text-muted" data-summary-link>
      <Link2 className="h-3.5 w-3.5 shrink-0 text-subtle" />
      {isUrl(value) ? (
        <a href={value} target="_blank" rel="noreferrer" className="min-w-0 truncate text-accent-text hover:underline">
          {value}
        </a>
      ) : (
        <span className="min-w-0 truncate">{value}</span>
      )}
      <IconButton
        icon={Pencil}
        size="2xs"
        label={t('改单子链接')}
        onClick={() => {
          setDraft(value)
          setEditing(true)
        }}
      />
      <IconButton icon={X} size="2xs" label={t('去掉单子链接')} onClick={() => onChange('')} />
    </div>
  )
}

/** 条目上的操作：都交回页面（SummaryPage），页面改待确认的条目并存进本机 */
export interface EntryOps {
  onToggle: (id: string) => void
  onAdoptAll: (ids: string[], on: boolean) => void
  /** 待确认时附的单子链接（分项 id → 链接） */
  links: Record<string, string>
  onLink: (id: string, v: string) => void
  /** 把第二条合进第一条 */
  onMerge: (targetId: string, srcId: string) => void
  onSplit: (id: string) => void
  onEdit: (id: string, patch: Partial<SummaryEntry>) => void
}

/** 一条：左边勾选框，悬停出编辑 / 合并 / 拆开；编辑时正文换成表单 */
function PickCard({
  entry,
  peers,
  adopted,
  layout,
  ops,
}: {
  entry: SummaryEntry
  /** 同一类的其他条目：「合并到…」菜单里列它们 */
  peers: SummaryEntry[]
  adopted: boolean
  layout: SummaryLayout
  ops: EntryOps
}) {
  const [editing, setEditing] = useState(false)
  return (
    <ReportEntryCard
      entry={entry}
      layout={layout}
      selected={adopted}
      dim={!adopted}
      lead={
        <Checkbox
          checked={adopted}
          onChange={() => ops.onToggle(entry.id)}
          ariaLabel={
            adopted
              ? t('不写进报告：「{title}」', { title: entry.title })
              : t('写进报告：「{title}」', { title: entry.title })
          }
          className="mt-1"
        />
      }
      actions={
        <>
          <IconButton icon={Pencil} size="sm" label={t('编辑')} onClick={() => setEditing(true)} />
          {peers.length > 0 && (
            <IconButton
              icon={Combine}
              size="sm"
              label={t('合并到…')}
              onClick={(e) =>
                openMenuAt(e.currentTarget, [
                  { title: t('把这条合并到') },
                  ...peers.map((p) => ({ label: p.title, onClick: () => ops.onMerge(p.id, entry.id) })),
                ])
              }
            />
          )}
          {entry.mergedFrom.length > 0 && (
            <IconButton
              icon={Split}
              size="sm"
              label={t('拆开，还原成 {n} 条', { n: entry.mergedFrom.length })}
              onClick={() => ops.onSplit(entry.id)}
            />
          )}
        </>
      }
      editor={
        editing ? (
          <EntryEditor
            entry={entry}
            onCancel={() => setEditing(false)}
            onSave={(p) => {
              ops.onEdit(entry.id, p)
              setEditing(false)
            }}
          />
        ) : undefined
      }
      footer={<EntryLink value={ops.links[entry.id] ?? entry.link} onChange={(v) => ops.onLink(entry.id, v)} />}
    />
  )
}

/** 一类条目（需求 / 问题）：组头写勾了几条，右边一键全选 / 全不选这一组 */
function EntryGroup({
  kind,
  entries,
  adopted,
  layout,
  ops,
}: {
  kind: SummaryKind
  entries: SummaryEntry[]
  adopted: Set<string>
  layout: SummaryLayout
  ops: EntryOps
}) {
  const view = KIND_VIEW[kind]
  const Icon = view.icon
  const picked = entries.filter((x) => adopted.has(x.id)).length
  const all = picked === entries.length
  return (
    <section aria-label={view.label()} className="flex flex-col gap-2" data-summary-group={kind}>
      <div className="flex items-center gap-2 px-1">
        <span className={cn('grid h-6 w-6 place-items-center rounded-lg', view.soft, view.tone)}>
          <Icon className="h-3.5 w-3.5" />
        </span>
        <h3 className="text-body font-medium">{view.label()}</h3>
        <span className="text-xs text-subtle tabular-nums">
          {t('已选 {n}/{total}', { n: picked, total: entries.length })}
        </span>
        <Button
          variant="link"
          tone="muted"
          className="ml-auto text-xs"
          onClick={() =>
            ops.onAdoptAll(
              entries.map((x) => x.id),
              !all,
            )
          }
        >
          {all ? t('全不选') : t('全选')}
        </Button>
      </div>
      <ul className="flex flex-col gap-2">
        {entries.map((x) => (
          <PickCard
            key={x.id}
            entry={x}
            peers={entries.filter((p) => p.id !== x.id)}
            adopted={adopted.has(x.id)}
            layout={layout}
            ops={ops}
          />
        ))}
      </ul>
    </section>
  )
}

/** 全部条目：需求在前、问题在后（和报告里的顺序一致）；一类都没有时不画那一组 */
export function EntryList({
  entries,
  adopted,
  layout,
  ops,
}: {
  entries: SummaryEntry[]
  adopted: Set<string>
  layout: SummaryLayout
  ops: EntryOps
}) {
  return (
    <div className="flex flex-col gap-5">
      {(['need', 'bug'] as const).map((kind) => {
        const list = entries.filter((x) => x.kind === kind)
        return list.length ? (
          <EntryGroup key={kind} kind={kind} entries={list} adopted={adopted} layout={layout} ops={ops} />
        ) : null
      })}
    </div>
  )
}

/** 底部确认栏：将写入几条（需求 / 问题各几条），点保存才生成报告；一条没选时按钮不可点 */
export function ConfirmBar({
  entries,
  adopted,
  busy,
  onConfirm,
}: {
  entries: SummaryEntry[]
  adopted: Set<string>
  busy: boolean
  onConfirm: () => void
}) {
  const picked = entries.filter((x) => adopted.has(x.id))
  const need = picked.filter((x) => x.kind === 'need').length
  const bug = picked.length - need
  return (
    <div
      className="sticky bottom-4 z-10 -mx-1 flex flex-wrap items-center gap-3 rounded-xl border border-line frost-card px-4 py-2.5 shadow-card"
      data-summary-confirm
    >
      <ListChecks className="h-4 w-4 text-accent-text" />
      <span className="text-body">
        {picked.length ? t('将写入 需求 {need} · 问题 {bug}', { need, bug }) : t('还没有选要写进报告的条目')}
      </span>
      <Button size="sm" className="ml-auto" disabled={!picked.length || busy} onClick={onConfirm}>
        <Check className="h-3.5 w-3.5" />
        {t('保存报告')}
      </Button>
    </div>
  )
}
