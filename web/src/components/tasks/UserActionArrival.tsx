/**
 * 等你操作带了到达条件（until，ADR 0093）：卡片上逐条打勾（插件盯着条件实时推过来），
 * 全部成立时面板替用户点「完成了」；用户还能点「录一段给它」把走到这里的操作录成 GameTest 片段。
 * 从 UserActionPanel 拆出，那边只留调用
 */
import { useState } from 'react'
import { Check, Circle, CircleDot, Loader2, TriangleAlert } from 'lucide-react'
import type { Task } from '@shared/schema'
import { t } from '@shared/i18n'
import type { UserAction } from '@shared/user-action'
import { api } from '@/lib/api'
import { toast } from '@/lib/toast'
import { Button } from '@/components/ui/button'

/** 收起时一行里写的进度：「到家装预览界面 2/3」 */
export function arrivalProgress(a: UserAction): string {
  const items = a.arrival?.items ?? []
  if (!a.until || !items.length) return ''
  return `${items.filter((x) => x.ok).length}/${items.length}`
}

const label = (a: UserAction) => (typeof a.until?.label === 'string' && a.until.label) || t('到了的条件')

export function ArrivalChecks({ a, task, onChanged }: { a: UserAction; task: Task; onChanged: (t: Task) => void }) {
  const [busy, setBusy] = useState(false)
  if (!a.until) return null
  const r = a.arrival
  const items = r?.items ?? []
  const record = async () => {
    setBusy(true)
    try {
      const r = await api.recordUserAction(task.id, a.id)
      onChanged(r.task)
      toast.success(r.info)
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="flex flex-col gap-1 rounded-lg bg-card/60 px-2.5 py-2" data-arrival>
      <div className="flex min-w-0 items-center gap-2 text-footnote">
        <CircleDot className="h-3.5 w-3.5 shrink-0 text-warning" />
        <span className="min-w-0 flex-1 truncate font-medium">{label(a)}</span>
        <span className="shrink-0 text-caption text-subtle">
          {r?.error ? t('判断不了') : items.length ? t('自动判断中') : t('等插件开始判断…')}
        </span>
      </div>
      {items.length > 0 && (
        <ul className="flex flex-col gap-0.5 pl-0.5">
          {items.map((x, i) => (
            <li key={i} className="flex min-w-0 items-start gap-2 text-footnote">
              {x.ok ? (
                <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-success" aria-label={t('已成立')} />
              ) : (
                <Circle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-subtle" aria-label={t('还没成立')} />
              )}
              <span className="min-w-0 break-words">{x.label}</span>
              {x.actual && <span className="ml-auto shrink-0 text-caption text-subtle">{x.actual}</span>}
            </li>
          ))}
        </ul>
      )}
      {r?.error && (
        <p className="flex items-start gap-1.5 text-caption text-warning">
          <TriangleAlert className="mt-px h-3 w-3 shrink-0" />
          <span className="min-w-0 break-words">{t('{error}：到了手动点「完成了」', { error: r.error })}</span>
        </p>
      )}
      <div className="flex min-w-0 items-center gap-2">
        <p className="min-w-0 flex-1 text-caption text-subtle">
          {a.recording || t('全部成立时自动交给它，不用点完成')}
        </p>
        {!r?.error && !a.recording && (
          <Button
            variant="ghost"
            size="sm"
            className="h-6 shrink-0 px-2 text-xs"
            disabled={busy}
            title={t('把你走到这里的操作录成测试脚本片段，它照着写进脚本的「预备」段')}
            onClick={() => void record()}
          >
            {busy && <Loader2 className="h-3 w-3 animate-spin" />}
            {t('录一段给它')}
          </Button>
        )}
      </div>
    </div>
  )
}
