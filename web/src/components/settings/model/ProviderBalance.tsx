import { useEffect, useState } from 'react'
import { CircleAlert, Loader2, RefreshCw } from 'lucide-react'
import type { ApiConfig } from '@shared/accounts'
import type { ApiBalance } from '@shared/cli/api-balance'
import { apiBalanceUrl, findVendor } from '@shared/cli/api-vendors'
import { t } from '@shared/i18n'
import { api } from '@/lib/api'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'

interface BalanceState {
  loading: boolean
  /** 查的时候用的密钥：密钥改过了就不显示旧结果 */
  forKey?: string
  data?: ApiBalance
  error?: string
}

/** 刚查过的记着：设置里来回切页不重复查 */
const cache = new Map<string, { at: number; state: BalanceState }>() // 模块状态：缓存，丢了重查
const FRESH_MS = 5 * 60_000

/**
 * 账户余额：厂家定义里写了余额接口才查得到（现在只有 DeepSeek，见 shared/cli/api-vendors.ts）。
 * 打开「模型」页时查一次，之后点刷新才重查：失败不自动重试，免得一直刷屏请求
 */
export function useBalance(a: ApiConfig) {
  const url = apiBalanceUrl(a)
  const apiKey = a.apiKey.trim()
  const [state, setState] = useState<BalanceState>(() => cache.get(a.id)?.state ?? { loading: false })
  // 点一次刷新加一次，effect 跟着重查
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (!url || !apiKey) return setState({ loading: false })
    const hit = cache.get(a.id)
    if (!tick && hit?.state.forKey === apiKey && Date.now() - hit.at < FRESH_MS) return setState(hit.state)
    let alive = true
    const done = (s: BalanceState) => {
      if (!alive) return
      cache.set(a.id, { at: Date.now(), state: s })
      setState(s)
    }
    setState({ loading: true, forKey: apiKey })
    api
      .apiBalance(a)
      .then((data) => done({ loading: false, forKey: apiKey, data }))
      .catch((e: Error) => done({ loading: false, forKey: apiKey, error: e.message }))
    return () => {
      alive = false
    }
    // 只在挂载、余额接口变化或点了刷新（tick）时查一次；密钥不在依赖里，边打字边请求会刷屏
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [url, tick])
  return { url, state, stale: !!apiKey && state.forKey !== apiKey, refresh: () => setTick((n) => n + 1) }
}

/** 金额原样照接口给的写（它们自己决定留几位小数），只把认识的币种换成符号 */
const SIGN: Record<string, string> = { CNY: '¥', USD: '$' }
const money = (currency: string, total: string) =>
  !total ? '—' : SIGN[currency] ? `${SIGN[currency]}${total}` : `${currency} ${total}`
const amounts = (data: ApiBalance) => data.rows.map((r) => money(r.currency, r.total)).join(' · ')

/** 金额那几个字，余额不足时标红 */
export function BalanceAmounts({ data, className }: { data: ApiBalance; className?: string }) {
  return (
    <span
      title={data.available ? t('账户余额') : t('余额不足，接口会拒绝请求')}
      className={cn('shrink-0 tabular-nums', data.available ? 'text-muted' : 'text-danger', className)}
    >
      {amounts(data)}
    </span>
  )
}

/** 收起的卡片上那几个字：查得到才写，查不到、没查完不占地方 */
export function BalanceTag({ balance }: { balance: ReturnType<typeof useBalance> }) {
  const { state, stale } = balance
  if (!state.data || stale) return null
  return (
    <span className="shrink-0 text-footnote">
      <span className="text-subtle">{t('余额')}</span> <BalanceAmounts data={state.data} />
    </span>
  )
}

/** 展开后的一行：查不了、没填密钥、查询失败都写明原因，不留空白 */
export function BalanceRow({ a, balance }: { a: ApiConfig; balance: ReturnType<typeof useBalance> }) {
  const { url, state, stale, refresh } = balance
  // 自定义的没有厂家，也就没有余额接口可查：不显示这一行
  if (!findVendor(a.name)) return null
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-footnote">
      <span className="shrink-0 text-subtle">{t('账户余额')}</span>
      {!url ? (
        <span className="text-subtle">{t('这个厂家不支持查询账户余额')}</span>
      ) : !a.apiKey.trim() ? (
        <span className="text-subtle">{t('填上密钥后可以查看余额')}</span>
      ) : stale ? (
        <span className="text-subtle">{t('点刷新按钮查看余额')}</span>
      ) : state.loading ? (
        <span className="flex items-center gap-1.5 text-subtle">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          {t('正在查询余额…')}
        </span>
      ) : state.error ? (
        <span className="flex min-w-0 items-center gap-1.5 text-danger">
          <CircleAlert className="h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 break-words">{state.error}</span>
        </span>
      ) : state.data ? (
        <>
          {state.data.rows.map((r, i) => (
            <span
              key={`${r.currency}-${i}`}
              className="font-mono"
              title={[
                r.granted && t('赠送余额：{amount}', { amount: r.granted }),
                r.toppedUp && t('充值余额：{amount}', { amount: r.toppedUp }),
              ]
                .filter(Boolean)
                .join('\n')}
            >
              {money(r.currency, r.total)}
            </span>
          ))}
          {!state.data.available && <span className="text-danger">{t('余额不足，接口会拒绝请求')}</span>}
        </>
      ) : null}
      {url && a.apiKey.trim() && (
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={t('刷新余额')}
          title={t('刷新余额')}
          disabled={state.loading}
          onClick={refresh}
        >
          <RefreshCw className={cn('h-3.5 w-3.5', state.loading && 'animate-spin')} />
        </Button>
      )}
    </div>
  )
}
