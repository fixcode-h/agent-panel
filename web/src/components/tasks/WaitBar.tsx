/**
 * 对话在等别的对话（ADR 0099，message_parent 的 wait）：浮在输入框上方的一行（对话页 FloatAbove 里），
 * 写在等谁、等到什么、已经等了多久；展开看为什么等和逐条打勾。按钮：打开对方、已经好了继续、不等了继续、取消等待。
 * 子对话栏那一行用 compact（只有一行、按钮少）。设置 → 组件里有样张
 */
import { useState } from 'react'
import { ChevronDown, ChevronUp, Hourglass, Loader2 } from 'lucide-react'
import { activeWait, type ConvWait } from '@shared/conv-watch'
import { condLabel, waitTitle, waitedFor } from '@shared/conv-watch/text'
import { t } from '@shared/i18n'
import type { Task } from '@shared/schema'
import { api } from '@/lib/api'
import { useNav } from '@/lib/data'
import { toast } from '@/lib/toast'
import { useNow } from '@/lib/useNow'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { ConditionChecklist } from '@/components/ui/condition-checklist'

type How = 'force' | 'skip' | 'cancel'
type WaitTask = Pick<Task, 'id' | 'projectId' | 'watch'>

/** 逐条打勾：「「接口改名」合回」+ 对方此刻的状态 */
export function waitItems(w: ConvWait) {
  const title = (id: string) => w.targets.find((x) => x.id === id)?.title || id
  const marks = w.marks.length
    ? w.marks
    : w.targets.flatMap((x) => w.until.map((c) => ({ target: x.id, cond: c, ok: false, actual: '' })))
  return marks.map((m) => ({ ok: m.ok, label: `「${title(m.target)}」${condLabel(m.cond, w.step)}`, actual: m.actual }))
}

const progress = (w: ConvWait) => {
  const items = waitItems(w)
  return items.length > 1 ? `${items.filter((x) => x.ok).length}/${items.length}` : ''
}

function useSettleWait(task: WaitTask, w: ConvWait | undefined, onChanged: (t: Task) => void) {
  const [busy, setBusy] = useState<How | ''>('')
  const settle = async (how: How) => {
    if (!w) return
    setBusy(how)
    try {
      onChanged(await api.settleWait(task.id, w.id, how))
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy('')
    }
  }
  return { busy, settle }
}

export function WaitBar({
  task,
  onChanged,
  compact,
  className,
}: {
  task: WaitTask
  onChanged: (t: Task) => void
  /** 子对话栏里的一行：不展开，只留「不等了」 */
  compact?: boolean
  className?: string
}) {
  const w = activeWait(task)
  // 「已等 26 分钟」跟着走（共用的走表）
  const now = useNow(!!w)
  const [open, setOpen] = useState(false)
  const { go } = useNav()
  const { busy, settle } = useSettleWait(task, w, onChanged)
  if (!w) return null
  const one = w.targets.length === 1 ? w.targets[0] : undefined
  const spin = (how: How) => busy === how && <Loader2 className="h-3 w-3 animate-spin" />
  const btn = 'h-6 shrink-0 px-2 text-xs'
  const line = (
    <div className="flex min-w-0 items-center gap-2 text-body">
      <Hourglass className="h-3.5 w-3.5 shrink-0 text-subtle" />
      <span className="min-w-0 flex-1 truncate" title={waitTitle(w)}>
        {waitTitle(w)}
      </span>
      {progress(w) && <span className="shrink-0 text-caption text-subtle tabular-nums">{progress(w)}</span>}
      <span className="shrink-0 text-caption text-subtle tabular-nums">
        {t('已等 {took}', { took: waitedFor(w.since, now) })}
      </span>
      {!compact && one && (
        <Button
          size="sm"
          variant="ghost"
          className={btn}
          title={t('打开「{title}」看它现在的样子', { title: one.title })}
          onClick={() => go({ page: 'projects', id: task.projectId, sub: one.id })}
        >
          {t('打开对方')}
        </Button>
      )}
      {!compact && (
        <Button
          size="sm"
          variant="secondary"
          className={btn}
          disabled={!!busy}
          title={t('你确认它等的已经好了：叫醒它直接接着做')}
          onClick={() => void settle('force')}
        >
          {spin('force')}
          {t('已经好了，继续')}
        </Button>
      )}
      <Button
        size="sm"
        variant="ghost"
        className={btn}
        disabled={!!busy}
        title={t('不等了：叫醒它按现在的情况接着做')}
        onClick={() => void settle('skip')}
      >
        {spin('skip')}
        {t('不等了')}
      </Button>
      {!compact && (
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-label={open ? t('收起') : t('展开')}
          title={open ? t('收起') : t('展开')}
          className="grid h-6 w-6 shrink-0 cursor-pointer place-items-center rounded-md text-subtle hover:bg-sel hover:text-fg"
        >
          {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronUp className="h-3.5 w-3.5" />}
        </button>
      )}
    </div>
  )
  if (compact)
    return (
      <div className={cn('min-w-0', className)} data-wait-bar="compact">
        {line}
      </div>
    )
  return (
    <div
      data-wait-bar
      role="status"
      aria-label={t('在等别的对话')}
      className={cn(
        'relative mx-auto mb-2 flex w-full max-w-(--content-w) flex-col gap-1.5 rounded-(--c-card-radius) border border-line bg-(--c-card-bg) px-3 py-1.5 shadow-pop',
        className,
      )}
    >
      {line}
      {open && (
        <div className="flex flex-col gap-1.5 pb-1">
          {w.reason && <p className="text-footnote break-words whitespace-pre-wrap text-muted">{w.reason}</p>}
          <ConditionChecklist items={waitItems(w)} />
          <div className="flex min-w-0 items-center gap-2">
            <p className="min-w-0 flex-1 text-caption text-subtle">
              {w.timeoutAt
                ? t('到了自动叫醒它；{n} 分钟后还没到也会叫醒它', {
                    n: Math.max(0, Math.round((new Date(w.timeoutAt).getTime() - Date.now()) / 60_000)),
                  })
                : t('到了自动叫醒它，不用你点')}
            </p>
            <Button
              size="sm"
              variant="ghost"
              className={btn}
              disabled={!!busy}
              title={t('撤掉这条等待，不叫醒它')}
              onClick={() => void settle('cancel')}
            >
              {spin('cancel')}
              {t('取消等待')}
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}
