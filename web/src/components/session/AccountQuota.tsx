import { getCli } from '@shared/clis'
import { hhmm } from '@shared/datetime'
import type { Agent, CliLimits, Task } from '@shared/schema'
import type { ApiConfig } from '@shared/accounts'
import { apiBalanceUrl } from '@shared/cli/api-vendors'
import { defaultSettings, runCliSettings } from '@shared/settings'
import type { Settings } from '@shared/schema'
import { t } from '@shared/i18n'
import { useData } from '@/lib/data'
import { pickOf, runOfPick } from '@/lib/models/chat-run'
import { cn } from '@/lib/utils'
import { Progress } from '@/components/ui/progress'
import { hasLimits, resetText, useCliLimits, windowName } from '@/components/settings/CliLimits'
import { BalanceAmounts, useBalance } from '@/components/settings/model/ProviderBalance'

/** 按模型分的每周窗口：设置 → 组件微调「账号额度」能收起，只留 5 小时和每周总额度 */
const isModelWindow = (id: string) => id.startsWith('model:') || id === 'seven_day_opus' || id === 'seven_day_sonnet'

/** 重置时间的短写法（一行放得下）：一天内「x 小时后」，再远「12/15 10:00」；完整说法放在悬停提示里 */
function resetShort(at?: number) {
  if (!at) return ''
  const min = Math.round((at - Date.now()) / 60_000)
  if (min <= 0) return t('已重置')
  if (min < 60) return t('{n} 分钟后', { n: min })
  if (min < 24 * 60) return t('{n} 小时后', { n: Math.round(min / 60) })
  const d = new Date(at)
  return `${d.getMonth() + 1}/${d.getDate()} ${hhmm(d)}`
}

/**
 * 额度的紧凑行（Token 用量卡片里用）：一个窗口一行「名字 · 细进度条 · 百分比 · 多久后重置」。
 * 进度条、重置时间、按模型的每周窗口都能在设置 → 组件微调「账号额度」里关掉（--c-quotaMeter-*）
 */
export function QuotaRows({ data }: { data: CliLimits }) {
  return (
    <dl className="flex flex-col gap-1.5 text-xs">
      {data.windows.map((w) => {
        const pct = Math.max(0, Math.min(100, w.usedPercent))
        const tone = pct >= 90 ? 'danger' : pct >= 70 ? 'warning' : 'accent'
        const name = windowName(w.id, w.minutes, w.label)
        return (
          <div
            key={w.id}
            className={cn(
              'grid-cols-[minmax(4.5rem,auto)_1fr_auto_auto] items-center gap-2',
              isModelWindow(w.id) ? '[display:var(--c-quotaMeter-models)]' : 'grid',
            )}
            title={[name, t('已用 {n}%', { n: Math.round(pct) }), resetText(w.resetsAt)].filter(Boolean).join(' · ')}
            data-quota-window={w.id}
          >
            <dt className="truncate text-subtle">{name}</dt>
            <Progress
              value={pct}
              tone={tone}
              size="xs"
              label={name}
              className="min-w-8 [display:var(--c-quotaMeter-bar)]"
            />
            <dd
              className={cn(
                'text-right font-mono tabular-nums',
                pct >= 90 ? 'text-danger' : pct >= 70 ? 'text-warning' : 'text-muted',
              )}
            >
              {Math.round(pct)}%
            </dd>
            <dd className="min-w-[4.5rem] text-right text-subtle [display:var(--c-quotaMeter-reset)]">
              {resetShort(w.resetsAt)}
            </dd>
          </div>
        )
      })}
    </dl>
  )
}

/**
 * 这个对话的用量记在谁头上：角色和派去的子 Agent 各按实际用谁跑算（convRun，供应商、三档、临时改道都算进去）。
 * 用账号的看 5 小时 / 每周额度（CLI 设置里「显示额度」开着才列），用供应商的看那家的余额
 */
export function quotaOwners(task: Task, agents: Agent[], s: Settings): { clis: string[]; apis: string[] } {
  const pick = pickOf(task)
  const roles = [task.agentId, ...Object.keys(task.usage.agents)]
    .map((id) => agents.find((x) => x.id === id))
    .filter((a) => !!a)
  const runs = roles.map((a) => runOfPick(pick, a, s))
  if (task.mode !== 'workflow' && !task.agentId) runs.unshift(runOfPick(pick, undefined, s))
  const clis = new Set<string>()
  const apis = new Set<string>()
  for (const run of runs) {
    // 选的供应商删了：没有额度可看，别当成用账号的
    if (run.problem) continue
    if (run.api) apis.add(run.api)
    else if (hasLimits(run.cli) && runCliSettings(s, run).showLimits) clis.add(run.cli)
  }
  return { clis: [...clis], apis: [...apis] }
}

/**
 * Token 用量卡片底部的「账号额度」（用户 2026-12-11）：账号登录的 CLI 在这里看 5 小时和每周额度用了多少，
 * 用供应商的看账户余额。读不到（CLI 不提供、厂家没有余额接口、还没读到）就整块不显示，不占位置
 */
export function AccountQuota({ task }: { task: Task }) {
  const { agents, settings } = useData()
  const { clis, apis } = quotaOwners(task, agents, settings ?? defaultSettings())
  const named = clis.length + apis.length > 1
  return (
    <>
      {clis.map((c) => (
        <QuotaGroup key={c} cli={c} named={named} />
      ))}
      {(settings?.apis ?? [])
        .filter((a) => apis.includes(a.id) && apiBalanceUrl(a) && a.apiKey)
        .map((a) => (
          <BalanceGroup key={a.id} a={a} />
        ))}
    </>
  )
}

/** 供应商的账户余额：一行，查得到才显示 */
function BalanceGroup({ a }: { a: ApiConfig }) {
  const balance = useBalance(a)
  if (!balance.state.data) return null
  return (
    <div className="flex items-baseline gap-2 border-t pt-2 text-xs" data-provider-balance={a.id}>
      <span className="font-medium text-fg">{t('账户余额')}</span>
      <span className="min-w-0 truncate text-subtle">{a.name}</span>
      <BalanceAmounts data={balance.state.data} className="ml-auto" />
    </div>
  )
}

function QuotaGroup({ cli, named }: { cli: string; named: boolean }) {
  const { data } = useCliLimits(cli, true)
  if (!data?.windows.length) return null
  return (
    <div className="flex flex-col gap-1.5 border-t pt-2" data-account-quota={cli}>
      <div className="flex items-baseline gap-2 text-xs">
        <span className="font-medium text-fg">{t('账号额度')}</span>
        {named && <span className="text-subtle">{getCli(cli)?.name}</span>}
        {data.plan && <span className="ml-auto text-caption text-subtle uppercase">{data.plan}</span>}
      </div>
      <QuotaRows data={data} />
      {data.limited && <p className="text-xs text-danger">{t('额度已经用完，等重置后才能继续用')}</p>}
    </div>
  )
}
