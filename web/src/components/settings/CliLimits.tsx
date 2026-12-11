import { useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { getCli } from '@shared/clis'
import { hhmm } from '@shared/datetime'
import type { CliLimits } from '@shared/schema'
import { api } from '@/lib/api'
import { cn } from '@/lib/utils'
import { t } from '@shared/i18n'
import { Progress } from '@/components/ui/progress'

/** 有账号额度可看的 CLI（定义里 limits 不是 none）：Codex、Claude Code 能主动查，Command Code 不提供 */
export const hasLimits = (cli: string) => (getCli(cli)?.limits ?? 'none') !== 'none'

/**
 * 上次读到的额度：先显示它，读到最新的再换掉，不用每次打开都等「读取中」。
 * 存在浏览器里，刷新页面后也能马上显示；读不到存储时只在这次打开期间记着
 */
const KEY = 'agent-panel:cli-limits'
const lastLimits = new Map<string, CliLimits>(
  (() => {
    try {
      return Object.entries(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, CliLimits>)
    } catch {
      return []
    }
  })(),
)
function remember(cli: string, d: CliLimits) {
  lastLimits.set(cli, d)
  try {
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(lastLimits)))
  } catch {}
}

/** 额度：打开时查一次，之后每分钟刷新（执行中 CLI 推送的新数据也会在这时带上）；查到之前先显示上次的 */
export function useCliLimits(cli: string, enabled: boolean) {
  const [data, setData] = useState<CliLimits | null>(() => lastLimits.get(cli) ?? null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const load = () => {
    setLoading(true)
    api
      .cliLimits(cli)
      .then((d) => {
        // 这次没读到（例如 Claude Code 还没执行过）就留着上次的
        if (d?.windows.length || !lastLimits.has(cli)) setData(d)
        if (d?.windows.length) remember(cli, d)
        setError('')
      })
      .catch((e) => setError((e as Error).message))
      .finally(() => setLoading(false))
  }
  useEffect(() => {
    setData(lastLimits.get(cli) ?? null)
    setError('')
    if (!enabled || !hasLimits(cli)) return
    load()
    const timer = setInterval(load, 60_000)
    return () => clearInterval(timer)
    // load 每次渲染都是新的函数，只在 CLI 或开关变化时重新开始
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [cli, enabled])
  return { data, error, loading, reload: load }
}

/** 窗口名：服务端给了名字（按模型的每周额度）就用它 */
export const windowName = (id: string, minutes?: number, label?: string) =>
  (label ? t('每周 · {name}', { name: label }) : undefined) ??
  {
    five_hour: t('5 小时'),
    seven_day: t('每周'),
    seven_day_opus: t('每周 · Opus'),
    seven_day_sonnet: t('每周 · Sonnet'),
    seven_day_overage_included: t('每周（含超额）'),
  }[id] ??
  (minutes ? t('{n} 分钟', { n: minutes }) : id)

/** 重置时间：一天内写「x 小时后」，再远写日期 */
export function resetText(at?: number) {
  if (!at) return ''
  const ms = at - Date.now()
  if (ms <= 0) return t('已重置')
  const min = Math.round(ms / 60_000)
  if (min < 60) return t('{n} 分钟后重置', { n: min })
  if (min < 24 * 60) return t('{n} 小时后重置', { n: Math.round(min / 60) })
  const d = new Date(at)
  return t('{date} 重置', {
    date: `${d.getMonth() + 1}/${d.getDate()} ${hhmm(d)}`,
  })
}

/** 额度的几个窗口，每个一条进度条 */
export function LimitBars({ data, compact }: { data: CliLimits; compact?: boolean }) {
  return (
    <div className={cn('flex flex-col', compact ? 'gap-2' : 'gap-3')}>
      {data.windows.map((w) => {
        const pct = Math.max(0, Math.min(100, w.usedPercent))
        const tone = pct >= 90 ? 'danger' : pct >= 70 ? 'warning' : 'accent'
        return (
          <div key={w.id} className="flex flex-col gap-1">
            <div className="flex items-baseline gap-2 text-footnote">
              <span className="text-fg">{windowName(w.id, w.minutes, w.label)}</span>
              <span className="font-mono text-muted">{t('已用 {n}%', { n: Math.round(pct) })}</span>
              <span className="ml-auto text-subtle">{resetText(w.resetsAt)}</span>
            </div>
            <Progress value={pct} tone={tone} label={windowName(w.id, w.minutes, w.label)} />
          </div>
        )
      })}
      {data.limited && <p className="text-footnote text-danger">{t('额度已经用完，等重置后才能继续用')}</p>}
    </div>
  )
}

/** 设置页里的额度：没有数据时说明原因 */
export function CliLimitsPanel({ cli }: { cli: string }) {
  const { data, error, loading, reload } = useCliLimits(cli, true)
  return (
    <div className="flex flex-col gap-2">
      {data?.windows.length ? (
        <LimitBars data={data} />
      ) : (
        <p className="text-footnote text-subtle">
          {error
            ? t('读取失败：{error}', { error })
            : loading
              ? t('读取中…')
              : getCli(cli)?.limits === 'push'
                ? t('{cli} 在执行时才报告额度，跑过一次任务后这里会显示', { cli: getCli(cli)?.name ?? cli })
                : t('没有读到额度（用 API Key 登录时没有额度限制）')}
        </p>
      )}
      <div className="flex items-center gap-2 text-caption text-subtle">
        {data?.plan && <span>{t('套餐：{plan}', { plan: data.plan })}</span>}
        <button
          onClick={reload}
          className="ml-auto inline-flex cursor-pointer items-center gap-1 text-accent-text"
          disabled={loading}
        >
          <RefreshCw className={cn('h-3 w-3', loading && 'animate-spin')} />
          {t('刷新')}
        </button>
      </div>
    </div>
  )
}
