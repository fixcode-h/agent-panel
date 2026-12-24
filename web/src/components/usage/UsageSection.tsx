import { useEffect, useMemo, useRef, useState } from 'react'
import { RefreshCw, RotateCcw } from 'lucide-react'
import { t } from '@shared/i18n'
import {
  USAGE_GRAINS,
  USAGE_GROUPS,
  USAGE_LOOKBACK_DAYS,
  USAGE_RANGES,
  DIRECT_CLI,
  JOB_KEY,
  dayKey,
  isCurrentPeriod,
  periodLabel,
  periodStart,
  shiftPeriod,
  sumBuckets,
  usagePeriod,
  type UsageBucket,
  type UsageGrain,
  type UsageGroup,
  type UsageReport,
  type UsageTotal,
} from '@shared/usage'
import { getCli } from '@shared/clis'
import { DEFAULT_PRICING_MODEL, PRICING_MODELS, formatMoney, pricingModel, type PricingModel } from '@shared/pricing'
import type { Settings } from '@shared/schema'
import { providerName } from '@shared/providers/problem'
import { bucketCost, costNotes } from '@shared/spend/bucket'
import { api } from '@/lib/api'
import { useData } from '@/lib/data'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/input'
import { Segmented } from '@/components/ui/segmented'
import { Card } from '@/components/ui/card'
import { Kbd } from '@/components/ui/kbd'
import { Group, Row } from '@/components/settings/parts'
import { PeriodPicker } from './PeriodPicker'
import { SpendCapGroup, SpendNow, useSpendSettings } from './SpendCap'
import { UsageSummary } from './UsageSummary'
import { UsageTable, type RowCost } from './UsageTable'

/** 还没拿到分组的报表时占位用的全 0 合计：汇总卡片和合计行都读它 */
const EMPTY_TOTAL = sumBuckets([])

const WEEKDAY = [t('周日'), t('周一'), t('周二'), t('周三'), t('周四'), t('周五'), t('周六')]

/** 分组视图里被汇总的是什么：说明文字和表格第一列的表头用 */
const GROUP_NOUN: Record<Exclude<UsageGroup, 'time'>, string> = {
  project: t('项目'),
  task: t('对话'),
  role: t('角色'),
  cli: 'CLI',
  provider: t('供应商'),
  model: t('模型'),
}

/** 表格里的日期：10月23日 周五；窄屏只留日期，免得把轮数列挤出去 */
function Day({ day }: { day: Date }) {
  return (
    <>
      {t('{m}月{d}日', { m: day.getMonth() + 1, d: day.getDate() })}
      <span className="ml-1 hidden text-muted sm:inline">{WEEKDAY[day.getDay()]}</span>
    </>
  )
}

/**
 * 设置里的「用量统计」：按天 / 按周 / 按月只展示当前一个区间，用工具条上的选择器切区间。
 *
 * 聚合仍在服务端做（`GET /usage`），一次取近一年的按天数据；周、月的合计由按天相加，
 * 所以切粒度不用重新请求。切粒度总是落在新粒度的当前区间（今天 / 本周 / 本月），
 * 翻区间、选日期后区间不在当前时工具条上多一个「重置」回到当前。
 * 当前区间还没有用量时退到最近一个有数据的区间并在界面上写清显示的是哪一段
 * （用户手动选过的区间不会被自动改掉）。
 *
 * 顶上一条是全局上限用到哪了，下面「全局上限」一组改它（./SpendCap.tsx）。
 * 费用用当时记下来的（shared/spend/price.ts 定按哪份单价），按设置的币种合计；4 期以前没记模型的老记录
 * 按最下面选的那个模型估，写明「含估算」。没有单价的写「没有单价，算不出来」，不显示成 0 元。
 *
 * 分组（按时间 / 项目 / 对话 / 角色 / CLI / 供应商 / 模型）只换桶的归属：用同一个窗口和同一份样本，
 * token、费用、轮数的合计跟按时间视图一致；后几种不看时间粒度，汇总近 60 天或近一年（默认近一年）。
 */
export function UsageSection({
  pricingModel: pricingId,
  onPricingModel,
}: {
  /** 老记录按哪个模型估（设置里存的标识） */
  pricingModel: string
  onPricingModel: (id: string) => void
}) {
  const { projects, agents, settings } = useData()
  const spend = useSpendSettings()
  /** 分组方式，见 USAGE_GROUPS；时间可以再切天 / 周 / 月 */
  const [group, setGroup] = useState<UsageGroup>('time')
  /** 分组视图汇总最近多少天 */
  const [range, setRange] = useState<number>(USAGE_LOOKBACK_DAYS)
  const [grain, setGrain] = useState<UsageGrain>('day')
  /** 当前区间的第一天；按天是那天，按周是周一，按月是一号 */
  const [anchor, setAnchor] = useState<Date>(() => new Date())
  /** 用户主动选过区间（翻区间、选日期、点重置）：不再自动退到最近有数据的那一段 */
  const [picked, setPicked] = useState(false)
  /** 默认定位时因为今天 / 本周 / 本月没有用量后退了：只在这一次说清显示了哪一段 */
  const [fallback, setFallback] = useState(false)
  const [report, setReport] = useState<UsageReport>()
  /** 按项目 / 对话分组的报表：和按时间的是两次请求，切回去不用重新取 */
  const [grouped, setGrouped] = useState<UsageReport>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [tick, setTick] = useState(0)
  const tabRefs = useRef<Partial<Record<UsageGrain, HTMLButtonElement | null>>>({})

  useEffect(() => {
    let dead = false
    setLoading(true)
    setError('')
    api
      .tokenUsage(
        group === 'time'
          ? { grain: 'day', count: USAGE_LOOKBACK_DAYS }
          : { grain: 'day', count: range, groupBy: group },
      )
      .then((r) => {
        if (dead) return
        // 按时间的那份是三个粒度共用的底表，切粒度不重新请求；分组的那份只对应自己的 group
        if (group === 'time') setReport(r)
        else setGrouped(r)
      })
      .catch((e) => !dead && setError((e as Error).message))
      .finally(() => !dead && setLoading(false))
    return () => {
      dead = true
    }
  }, [tick, group, range])

  /** 当前分组对应的报表：分组切换后在途请求回来前先当作加载中，不拿上一个分组的数据顶替 */
  const groupReport = grouped?.groupBy === group ? grouped : undefined

  const byDay = useMemo(() => new Map((report?.buckets ?? []).map((b) => [b.key, b])), [report])
  const marked = useMemo(() => new Set((report?.buckets ?? []).filter((b) => b.turns > 0).map((b) => b.key)), [report])
  const selected = useMemo(() => usagePeriod(grain, anchor), [grain, anchor])
  const rows = useMemo(
    () =>
      selected.days
        .map((d) => byDay.get(dayKey(d)))
        .filter((b): b is UsageBucket => !!b && b.turns > 0)
        .reverse(),
    [selected, byDay],
  )
  const timeTotal = useMemo(() => sumBuckets(rows), [rows])
  /** 当前展示的合计：时间视图是选中区间的合计，分组视图是整段窗口的合计 */
  const total: UsageTotal = group === 'time' ? timeTotal : (groupReport?.total ?? EMPTY_TOTAL)

  // 设置弹窗打开时焦点落在粒度选择器上，打开就能用方向键切换
  useEffect(() => {
    const id = requestAnimationFrame(() => tabRefs.current.day?.focus())
    return () => cancelAnimationFrame(id)
  }, [])

  // 默认落在今天 / 本周 / 本月；一段都没用量时退到最近有数据的那一段（用户选过就不再动）
  useEffect(() => {
    if (!report || picked) return
    const period = usagePeriod(grain, new Date())
    const used = period.days.some((d) => (byDay.get(dayKey(d))?.turns ?? 0) > 0)
    if (used) {
      setFallback(false)
      return
    }
    const latest = report.buckets.find((b) => b.turns > 0)
    if (!latest) return
    setAnchor(periodStart(grain, new Date(latest.start)))
    setFallback(true)
  }, [report, grain, picked, byDay])

  const today0 = new Date()
  const todayStart = periodStart('day', today0)
  const min = report?.buckets.length ? new Date(report.buckets[report.buckets.length - 1].start) : todayStart
  // 数据只有过去一年，但日历要能前后翻月：往后也留一年，翻到未来显示「这段时间暂无用量」
  const max = periodStart('day', new Date(today0.getFullYear() + 1, today0.getMonth(), today0.getDate()))

  const model = pricingModel(pricingId)
  const costOf = (b: UsageTotal): RowCost => {
    const cost = bucketCost(b, spend, model)
    return { cost, notes: costNotes(cost, b.spent, spend.usdCny, model) }
  }
  /** 有没有要估的老记录：没有就不出「老记录」那一组。看近一年的底表，不跟着选中的区间变 */
  const oldBucket = report?.total.old
  const hasOld = !!oldBucket && oldBucket.peak.inputTokens + oldBucket.offPeak.inputTokens > 0
  /** 分组视图的范围：取分组报表自己的 from / to */
  const groupRange = groupReport
    ? t('{from} 至 {to}', {
        from: dayKey(new Date(groupReport.from)),
        to: dayKey(new Date(Date.parse(groupReport.to) - 1)),
      })
    : ''
  const shown = group === 'time' ? periodLabel(selected) : groupRange
  const groupRows = groupReport?.buckets ?? []
  const groupName = (b: UsageBucket) => bucketName(b, group, { projects, agents, apis: settings?.apis ?? [] })
  /** 汇总卡片里的任务数：分组视图的表格里写的是「对话」，这里跟着写 */
  const taskStatLabel = group === 'time' ? t('任务') : t('对话')
  // 已经在当前区间（今天 / 本周 / 本月）时没什么可重置的，按钮不显示
  const onCurrent = isCurrentPeriod(grain, selected.start, today0)
  const fellBack = fallback && !picked && !onCurrent && rows.length > 0

  const select = (day: Date) => {
    setAnchor(periodStart(grain, day))
    setPicked(true)
    setFallback(false)
  }
  const step = (n: number) => {
    setAnchor(shiftPeriod(grain, selected.start, n))
    setPicked(true)
    setFallback(false)
  }
  /** 重置 / T 键：回到这个粒度对应的今天、本周、本月（和截图里「回到今天」同一个语义） */
  const resetToCurrent = () => {
    setAnchor(periodStart(grain, new Date()))
    setPicked(true)
    setFallback(false)
  }
  const changeGrain = (g: UsageGrain) => {
    // 换粒度就落到新粒度的当前区间（今天 / 本周 / 本月），不停在旧区间
    setGrain(g)
    setAnchor(periodStart(g, new Date()))
    setPicked(false)
    setFallback(false)
  }
  /**
   * 换分组：按时间以外的几种不看时间粒度，汇总选中的近 60 天 / 近一年；切回按时间时回到当前区间。
   * 先置 loading：新的分组报表还没回来时不能拿上一个分组的数据顶上。
   */
  const changeGroup = (g: UsageGroup) => {
    if (g === group) return
    setGroup(g)
    setLoading(true)
    if (g === 'time') {
      setAnchor(periodStart(grain, new Date()))
      setPicked(false)
      setFallback(false)
    }
  }

  const onTabKey = (e: React.KeyboardEvent, i: number) => {
    const ids = USAGE_GRAINS.map((g) => g.id)
    let next = -1
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (i + 1) % ids.length
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = (i - 1 + ids.length) % ids.length
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = ids.length - 1
    if (next < 0) return
    e.preventDefault()
    e.stopPropagation()
    changeGrain(ids[next])
    tabRefs.current[ids[next]]?.focus()
  }

  /** 区块内的快捷键：输入框、下拉框、日历弹层、计价模型下拉里不拦截 */
  const onKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return
    const el = e.target as HTMLElement
    if (el.closest('input, textarea, select, [contenteditable="true"], [data-radix-popper-content-wrapper]')) return
    const key = e.key.toLowerCase()
    // 分组视图没有时间区间：[ ] T 不适用；R 刷新照常
    if (group !== 'time' && (key === '[' || key === ']' || key === 't')) return
    if (key === '[') {
      e.preventDefault()
      step(-1)
    } else if (key === ']') {
      e.preventDefault()
      step(1)
    } else if (key === 't') {
      e.preventDefault()
      resetToCurrent()
    } else if (key === 'r') {
      e.preventDefault()
      setTick((n) => n + 1)
    }
  }

  const fallbackText =
    grain === 'day'
      ? t('今天还没有用量，显示最近有数据的一天：{shown}', { shown })
      : grain === 'week'
        ? t('本周还没有用量，显示最近有数据的一周：{shown}', { shown })
        : t('本月还没有用量，显示最近有数据的一个月：{shown}', { shown })
  const resetTitle = grain === 'day' ? t('重置到今天') : grain === 'week' ? t('重置到本周') : t('重置到本月')

  const listEmpty = !loading && (group === 'time' ? !rows.length : !groupRows.length)

  return (
    <section className="flex flex-col gap-3" onKeyDown={onKeyDown} aria-label={t('用量统计')}>
      <SpendNow tick={tick} />
      {/* 统一工具条：分组、粒度、时间范围、刷新排成一行，窄窗口换行不溢出 */}
      <div className="flex flex-wrap items-center gap-2">
        <Segmented
          label={t('分组')}
          value={group}
          onChange={changeGroup}
          options={USAGE_GROUPS.map((g) => ({ id: g.id, label: g.label }))}
        />
        {group === 'time' && (
          <>
            {/* 外观同 Segmented（seg-track / seg-thumb），但保留页签语义和左右方向键切换，所以没直接用部件 */}
            <div className="seg-track inline-flex rounded-lg p-0.5" role="tablist" aria-label={t('统计粒度')}>
              {USAGE_GRAINS.map((g, i) => (
                <button
                  key={g.id}
                  ref={(el) => {
                    tabRefs.current[g.id] = el
                  }}
                  type="button"
                  role="tab"
                  aria-selected={grain === g.id}
                  tabIndex={grain === g.id ? 0 : -1}
                  onClick={() => changeGrain(g.id)}
                  onKeyDown={(e) => onTabKey(e, i)}
                  className={cn(
                    'h-7 cursor-pointer rounded-md px-2.5 text-footnote transition-colors',
                    grain === g.id ? 'seg-thumb font-medium' : 'text-muted hover:text-fg',
                  )}
                >
                  {g.label}
                </button>
              ))}
            </div>
            <PeriodPicker
              grain={grain}
              start={anchor}
              marked={marked}
              min={min}
              max={max}
              onChange={select}
              label={shown}
            />
            {/* 手动了区间才出现：已经在今天 / 本周 / 本月时按钮不占位置 */}
            {!onCurrent && (
              <Button variant="ghost" size="sm" title={resetTitle} onClick={resetToCurrent}>
                <RotateCcw className="h-3.5 w-3.5" />
                {t('重置')}
              </Button>
            )}
          </>
        )}
        {group !== 'time' && (
          <Segmented
            label={t('时间范围')}
            value={String(range)}
            onChange={(v) => setRange(Number(v))}
            options={USAGE_RANGES.map((r) => ({ id: String(r.days), label: r.label }))}
          />
        )}
        <div className="ml-auto flex items-center gap-1.5">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t('刷新用量（R）')}
            title={t('刷新用量（R）')}
            disabled={loading}
            onClick={() => setTick((n) => n + 1)}
          >
            <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
          </Button>
        </div>
      </div>

      {/* 统计口径和快捷键一次说清，按钮上的 title 也带着 */}
      <p className="text-body leading-relaxed text-subtle">
        {group === 'time'
          ? t(
              '按本机本地时间统计每轮执行的 token，一轮算在它开始的那一天（周从周一起算）。输入含缓存命中和缓存写入的部分。',
            )
          : t(
              '按{group}汇总{range}的用量：token、费用和轮数的口径与按时间视图一致，都按同一段窗口统计。输入含缓存命中和缓存写入的部分。',
              {
                group: GROUP_NOUN[group],
                range: groupRange,
              },
            )}
        <span className="block">{t('起标题这类小活、流程节点、预热和压缩也算在里面，一次调用算一轮。')}</span>
        {group === 'cli' && (
          <span className="block">
            {t(
              '子任务和流程节点另外数次数；子任务的 token 算在派出它们的那一轮里。以前中途换过 CLI 的对话，各轮都按最后用的那个算。',
            )}
          </span>
        )}
      </p>
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-subtle">
        {group === 'time' && (
          <>
            <span>
              <Kbd>[</Kbd> <Kbd>]</Kbd> {t('切换区间')}
            </span>
            <span>
              <Kbd>T</Kbd> {t('回到今天')}
            </span>
          </>
        )}
        <span>
          <Kbd>R</Kbd> {t('刷新')}
        </span>
        <span>
          <Kbd>Esc</Kbd> {t('关闭设置')}
        </span>
      </p>
      {error && <p className="text-xs text-danger">{error}</p>}
      {fellBack && <p className="text-footnote text-muted">{fallbackText}</p>}

      <UsageSummary total={total} money={costOf(total)} model={model} usdCny={spend.usdCny} taskLabel={taskStatLabel} />

      {/* 明细：区间里有数据的天，从新到旧；表尾合计和上面汇总一致 */}
      <Card
        tabIndex={0}
        role="region"
        aria-label={t('用量明细（{range}）', { range: shown })}
        title={t('用量明细（{range}）', { range: shown })}
        className="max-h-[min(46vh,420px)] overflow-y-auto outline-none focus-visible:ring-[3px] focus-visible:ring-focus-soft"
      >
        {listEmpty ? (
          <div className="px-3.5 py-8 text-center text-body text-subtle">{loading ? '…' : t('这段时间暂无用量')}</div>
        ) : (
          <UsageTable
            head={group === 'time' ? t('时间') : GROUP_NOUN[group]}
            rows={
              group === 'time'
                ? rows.map((b) => ({ b, name: <Day day={new Date(b.start)} /> }))
                : groupRows.map((b) => ({ b, name: groupName(b), title: groupName(b) }))
            }
            total={total}
            costOf={costOf}
            tasks={group === 'time' ? t('任务') : group === 'task' ? undefined : t('对话')}
            steps={group === 'cli'}
          />
        )}
      </Card>

      <div>
        <SpendCapGroup />
        {hasOld && (
          <Group title={t('老记录')}>
            <Row
              title={t('老记录按哪个模型估')}
              desc={t('升级前的记录没记是哪个模型，按这个模型的官方价估')}
              hint={model && <PriceNote model={model} />}
            >
              <Select
                aria-label={t('老记录按哪个模型估')}
                value={pricingId || DEFAULT_PRICING_MODEL}
                options={PRICING_MODELS.map((m) => ({ value: m.id, label: m.label }))}
                onChange={(e) => onPricingModel(e.target.value)}
              />
            </Row>
          </Group>
        )}
      </div>
    </section>
  )
}

/** 估老记录用的单价和峰谷怎么分 */
function PriceNote({ model }: { model: PricingModel }) {
  return t(
    '{model} 官方单价（每百万 token，{date}）：输入 {input}、输出 {output}、缓存命中 {hit}、缓存写入 {write}。官方分高峰、空闲两档，空闲价是高峰价的一半；北京时间周一至周五 9:00-12:00、14:00-18:00 为高峰，其余时段（含周末、法定节假日）为空闲。每一轮按它开始的时间归档。缓存写入官方没有单列，按未命中输入价计。',
    {
      model: model.label,
      date: model.priceAt,
      input: formatMoney(model.prices.inputMiss, model.currency),
      output: formatMoney(model.prices.output, model.currency),
      hit: formatMoney(model.prices.cacheHit, model.currency),
      write: formatMoney(model.prices.cacheWrite, model.currency),
    },
  )
}

/** 分组桶的名字：被删掉的、没记录的都写清楚，不显示成一串 id */
function bucketName(
  b: UsageBucket,
  group: UsageGroup,
  { projects, agents, apis }: { projects: Named[]; agents: Named[]; apis: Settings['apis'] },
) {
  const { key } = b
  // 小活、流程节点不属于哪个对话、哪个角色，自己带着名字
  if (key.startsWith(JOB_KEY)) return b.label || key
  const nameIn = (list: Named[]) => list.find((x) => x.id === key)?.name
  switch (group) {
    case 'project':
      return key ? (nameIn(projects) ?? t('项目已删除')) : t('不属于项目')
    case 'role':
      return key ? (nameIn(agents) ?? t('角色已删除')) : t('没用角色')
    case 'cli':
      return key === DIRECT_CLI ? t('面板直接调用') : key ? (getCli(key)?.name ?? key) : t('没有记录')
    // 供应商删了还能认出来：用记的时候的名字
    case 'provider':
      return key ? providerName(key, { apis }) || b.label || key : t('没有记录')
    case 'model':
      return key || t('没有记录')
    default:
      return b.label?.trim() || t('未命名对话')
  }
}
type Named = { id: string; name: string }
