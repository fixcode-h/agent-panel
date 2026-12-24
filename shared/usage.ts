import { t } from './i18n.ts'
import { pad2, ymd } from './datetime.ts'
import type { Task } from './schema.ts'
import { ONESHOT_JOBS, isOneshotJob } from './oneshot/jobs.ts'
import { LOOKUP_JOB, OUTSIDE_JOB, type LedgerDays } from './spend/ledger.ts'
import { addMoney, type Money } from './spend/money.ts'
import type { SpendLine } from './spend/line.ts'
import { accountProvider } from './providers/ref.ts'
import { programName } from './shell/parse.ts'

/**
 * 用量统计：把每个任务各轮执行（`Task.turns`）的 token 按本地时间归到天 / 周 / 月，聚合成表格。
 *
 * 为什么从 turns 聚合：`Task.usage` 只有累计值、没有时间，`Task.turns` 是唯一带时间戳的用量明细。
 * 归桶规则（`shared/usage.test.ts` 覆盖了这几条）：
 * - 一轮归到它**开始时间**（`startedAt`）所在的桶：23:50 开始、第二天 0:20 结束的一轮算在开始那天。
 * - 周从周一起算，月按自然月；时区一律用本机本地时间（和任务列表按天分组一致）。
 * - 费用和缓存写入没有逐轮记录，按各轮 token 占比从任务累计里分摊，最后一份取余数，
 *   加起来正好等于任务累计。4 期起每轮记了 `spend`（哪家的哪个模型花了多少），有它的轮次金额和缓存写入按它算，见 `spent`；
 *   没有的（老记录）归进 `old`，界面按设置里的计价模型估。
 * - 一次性小活（起标题这些）没有对话，流程节点、预热、压缩不在轮次里：从全局账本里取（`jobSamples`）。
 * - 任务没有 turns、或者轮次里一个 token 都没有时，对不上时间就不计入（不凭空摊到某一天）。
 */

/** 统计粒度；count 是这个粒度下默认看多少个桶（天看近两周，周和月看近一年） */
export const USAGE_GRAINS = [
  { id: 'day', label: t('按天'), count: 14 },
  { id: 'week', label: t('按周'), count: 12 },
  { id: 'month', label: t('按月'), count: 12 },
] as const
export type UsageGrain = (typeof USAGE_GRAINS)[number]['id']

/**
 * 分组方式：按时间（天 / 周 / 月）/ 按项目 / 按对话 / 按角色 / 按 CLI / 按供应商 / 按模型。
 * 几种分组用同一个时间窗口和同一份样本，token 与费用的合计一致；只有桶的 key 不同。
 * 「按时间」里再按粒度切；其余几种不看粒度，按整段窗口汇总（页面上选近 60 天或近一年，见 USAGE_RANGES）。
 */
export const USAGE_GROUPS = [
  { id: 'time', label: t('按时间') },
  { id: 'project', label: t('按项目') },
  { id: 'task', label: t('按对话') },
  { id: 'role', label: t('按角色') },
  { id: 'cli', label: t('按 CLI') },
  { id: 'provider', label: t('按供应商') },
  { id: 'model', label: t('按模型') },
] as const
export type UsageGroup = (typeof USAGE_GROUPS)[number]['id']

/** 一个粒度的默认桶数 */
export function usageCount(grain: UsageGrain) {
  return USAGE_GRAINS.find((g) => g.id === grain)?.count ?? 14
}

/**
 * 用量页一次取近一年的按天数据（366 天，含闰年），周和月在它的范围里翻。
 * 三个视图都用这一份按天数据：切粒度不用重新请求，合计按天相加（口径和接口给的合计一致）。
 */
export const USAGE_LOOKBACK_DAYS = 366

/** 分组视图能选的时间范围（天）。默认近一年；近 60 天看的是「最近还在不在用」某个 CLI、某个角色 */
export const USAGE_RANGES = [
  { days: 60, label: t('近 60 天') },
  { days: USAGE_LOOKBACK_DAYS, label: t('近一年') },
] as const

/** 一次查询：哪个粒度、看多少个桶（含当前这个桶，往前数）、按什么分组；参数来自 URL，认不出来时用默认值 */
export const UsageQuery = {
  grain: (g: unknown): UsageGrain => (USAGE_GRAINS.some((x) => x.id === g) ? (g as UsageGrain) : 'day'),
  group: (g: unknown): UsageGroup => (USAGE_GROUPS.some((x) => x.id === g) ? (g as UsageGroup) : 'time'),
  count: (n: unknown, grain: UsageGrain): number => {
    const v = Math.floor(Number(n))
    return Number.isFinite(v) && v > 0 ? Math.min(v, 366) : usageCount(grain)
  },
}

/** 一条按时间归桶的用量：一轮执行分摊后的数字 */
export type UsageSample = {
  taskId: string
  /** 对话所属项目（按项目分组用）；空串表示不属于项目 */
  projectId?: string
  /** 对话标题（按对话分组时做标签） */
  title?: string
  /** 这一轮用的角色（按角色分组用）；轮次没记时取对话的角色，都没有是空串（直接选 Agent 的聊天） */
  agentId?: string
  /** 这一轮用的 CLI（按 CLI 分组用）；查不出来是空串 */
  cli?: string
  /** 这一条是流程节点或子任务，不是一轮对话：只在按 CLI 分组时给，数次数用，token 都是 0（见 stepSamples） */
  step?: boolean
  /** 这一轮按「哪家的哪个模型」拆开的明细（TaskTurn.spend）；老记录没有 */
  spend?: readonly SpendLine[]
  /** 一次性小活（shared/oneshot/jobs.ts 的 id）：不属于任何对话，taskId 是空串 */
  job?: string
  /** 合并过的几次（账本里一天一行）；没有就是 1 */
  runs?: number
  /** 是同一轮拆出来的几条之一（见 bySpend）：同一个桶里只算一次 */
  part?: string
  /** 这一轮的开始时间（ISO），按它的本地日期归桶 */
  at: string
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  costUsd: number
}

/**
 * 四项 token：输入含缓存命中和缓存写入（和 Task.usage 的口径一致）。
 * 单独成一个类型，是因为分时段计价要把同一批数字按峰 / 谷拆成两份。
 */
export type TokenTotals = {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
}

/**
 * 分时段定价的时段定义：`ranges` 里算高峰，其余时段（含周末、法定节假日）算空闲 / 优惠。
 * 判定用 `timeZone` 的当地钟点，不用本机时区：本机可能不是用户付费所在时区，按本机算会把峰谷算反。
 * 详情和价格来源见 `shared/pricing.ts` 的注释。
 */
export type PeakWindow = {
  /** IANA 时区，按它的当地钟点判定 */
  timeZone: string
  /** 高峰时段的钟点范围（当地时间的 HH:MM，左闭右开），上午、下午各一段时可以给多段 */
  ranges: ReadonlyArray<{ start: string; end: string }>
  /** 只有这几天算高峰（0 = 周日 … 6 = 周六）；不填表示每天都一样 */
  weekdays?: ReadonlyArray<number>
  /** 全天算空闲的当地日期（YYYY-MM-DD）：法定节假日 */
  holidays?: ReadonlyArray<string>
}

/**
 * DeepSeek 官方的时段规则：北京时间周一至周五 9:00-12:00、14:00-18:00 是高峰，其余是空闲。
 * 官方定价页（2026-10-23 抓取）原文：「空闲时段价格为高峰时段价格的一半。北京时间周一至周五
 * （不含中国法定节假日）9:00 - 12:00、14:00 - 18:00 为高峰时段；其余时段，包括周末及中国
 * 法定节假日全天均为空闲时段。」来源 URL 见 `shared/pricing.ts`。
 *
 * 法定节假日没有内置表（每年国务院公布一次，写死会过期）：节假日按高峰算，价格更高，不会低估费用。
 */
export const DEEPSEEK_PEAK_WINDOW: PeakWindow = {
  timeZone: 'Asia/Shanghai',
  ranges: [
    { start: '09:00', end: '12:00' },
    { start: '14:00', end: '18:00' },
  ],
  weekdays: [1, 2, 3, 4, 5],
}

/** 一个桶（一天 / 一周 / 一个月；分组时是一个项目 / 一条对话） */
export type UsageBucket = TokenTotals & {
  /** 桶的标识：时间和周是桶第一天的日期 2026-10-20，月是 2026-10；分组时是项目 id / 对话 id / 角色 id / CLI id */
  key: string
  /** 桶的第一天（本地时间的零点，ISO）；前端用它格式化标签。分组时为空串（没有时间含义） */
  start: string
  /** 分组时显示的名字（对话标题）；时间分组没有 */
  label?: string
  costUsd: number
  /** 这一桶里有几轮执行 */
  turns: number
  /** 这一桶里有几轮不同的任务 */
  tasks: number
  /** 这一桶里跑了几个流程节点和子任务；只有按 CLI 分组时有 */
  steps?: number
  /** 落在高峰时段的那部分，已经包含在上面四项里，不另外相加 */
  peak: TokenTotals
  /** 落在空闲（优惠）时段的那部分，已经包含在上面四项里，不另外相加 */
  offPeak: TokenTotals
  /** 记下来的花费，按原币种：合计时用 shared/spend/money.ts 的 moneyIn 折算 */
  spent: Money
  /** spent 里按面板带的官方价算的部分：经中转跑的，中转的账单可能不一样，界面要说明 */
  official: Money
  /** 记了用的是谁、但没有单价的 token（输入 + 输出）：没算进 spent，界面要说明 */
  unpriced: number
  /** 没记用的是哪个模型的那部分（4 期以前的老记录）：金额按设置里的计价模型估，按峰谷拆开 */
  old: { peak: TokenTotals; offPeak: TokenTotals }
}

export type UsageTotal = Omit<UsageBucket, 'key' | 'start'>

export type UsageReport = {
  grain: UsageGrain
  /** 按什么分组，见 USAGE_GROUPS */
  groupBy: UsageGroup
  /** 统计范围的第一天（含）和最后一天的次日（不含），本地时间 */
  from: string
  to: string
  /** 从新到旧（时间分组）；分组时按 token 总量从多到少 */
  buckets: UsageBucket[]
  /** 所有桶的和（逐桶累加得到，一定等于各桶之和） */
  total: UsageTotal
}

const num = (n: number) => (Number.isFinite(n) && n > 0 ? n : 0)

const noTokens = (): TokenTotals => ({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 })

const addTokens = (to: TokenTotals, x: TokenTotals) => {
  to.inputTokens += num(x.inputTokens)
  to.outputTokens += num(x.outputTokens)
  to.cacheReadTokens += num(x.cacheReadTokens)
  to.cacheWriteTokens += num(x.cacheWriteTokens)
}

/** 一份明细的四项 token 合计 */
function tokensOf(lines: readonly SpendLine[] = []): TokenTotals {
  const sum = noTokens()
  for (const x of lines) addTokens(sum, x)
  return sum
}

/** 一条样本加进桶：四项 token、按峰谷再各记一份、金额（记过的按原币种加，没记过的归到 old 里等着估） */
function addSample(b: UsageBucket, s: UsageSample, at: Date, window: PeakWindow) {
  addTokens(b, s)
  b.costUsd += num(s.costUsd)
  // 峰谷按「这一轮开始的时间」判定，再各记一份，两份加起来等于上面的总量
  const tier = inPeak(at, window) ? 'peak' : 'offPeak'
  addTokens(b[tier], s)
  if (!s.spend) return s.step ? undefined : addTokens(b.old[tier], s)
  for (const line of s.spend) {
    b.spent = addMoney(b.spent, line.cost, line.currency)
    if (line.price === 'builtin') b.official = addMoney(b.official, line.cost, line.currency)
    if (!line.price) b.unpriced += line.inputTokens + line.outputTokens
  }
}

/** 本地时间的零点 */
const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate())

/** 这一周的周一（本地时间零点）：周日是一周的最后一天 */
const weekStart = (d: Date) => {
  const x = midnight(d)
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7))
  return x
}

/** 桶的第一天：天是今天，周是本周周一，月是本月一号 */
export function periodStart(grain: UsageGrain, d: Date) {
  return grain === 'day' ? midnight(d) : grain === 'week' ? weekStart(d) : new Date(d.getFullYear(), d.getMonth(), 1)
}

/**
 * 这一段是不是「当前」：按天是今天、按周是本周、按月是本月。
 * 传区间里任意一天都行（先归一化到区间第一天再比），工具条用它决定要不要出「重置」按钮：
 * 已经在当前区间时没东西可重置。
 */
export function isCurrentPeriod(grain: UsageGrain, day: Date, now: Date = new Date()) {
  return periodStart(grain, day).getTime() === periodStart(grain, now).getTime()
}

/** 从某个桶往前数 n 个桶 */
export function shiftPeriod(grain: UsageGrain, start: Date, n: number) {
  if (grain === 'day') return new Date(start.getFullYear(), start.getMonth(), start.getDate() + n)
  if (grain === 'week') return new Date(start.getFullYear(), start.getMonth(), start.getDate() + n * 7)
  return new Date(start.getFullYear(), start.getMonth() + n, 1)
}

/** 本地日期标识：2026-10-23（和桶的 key 同格式，按天视图直接比） */
export const dayKey = ymd

/**
 * ISO 周号：周一开头，含 1 月 4 日的那一周是第 1 周。
 * 先挪到本周的周四，再用它所在的年和那一年的第一个周四算，跨年时也按 ISO 的归属走。
 */
export function isoWeek(d: Date) {
  const target = midnight(d)
  target.setDate(target.getDate() - ((target.getDay() + 6) % 7) + 3)
  const year = target.getFullYear()
  const first = new Date(year, 0, 4)
  first.setDate(first.getDate() - ((first.getDay() + 6) % 7) + 3)
  return { year, week: 1 + Math.round((target.getTime() - first.getTime()) / (7 * 86_400_000)) }
}

/** 一个视图的时间范围：天是 1 天，周是周一到周日，月是整个自然月 */
export type UsagePeriod = {
  grain: UsageGrain
  /** 区间第一天（本地零点） */
  start: Date
  /** 区间最后一天（本地零点，含这一天） */
  end: Date
  /** 区间里的每一天，从 start 排到 end */
  days: Date[]
}

/** 某一天落在哪个区间里；周从周一起算 */
export function usagePeriod(grain: UsageGrain, day: Date): UsagePeriod {
  const start = periodStart(grain, day)
  const end = grain === 'day' ? start : shiftPeriod(grain, start, 1)
  if (grain !== 'day') end.setDate(end.getDate() - 1)
  const days: Date[] = []
  for (let d = midnight(start); d <= end; d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)) days.push(d)
  return { grain, start, end, days }
}

/**
 * 区间的标签：10月23日 / 第 43 周 · 10月19日 - 10月25日 / 2026年10月。
 * 周带上第几周，按月切换、跟人说话时都对得上号。
 */
export function periodLabel(period: UsagePeriod) {
  const { grain, start, end } = period
  if (grain === 'month') return usageLabel({ start: start.toISOString() }, 'month')
  const head = usageLabel({ start: start.toISOString() }, 'day')
  if (grain === 'day') return head
  const tail = usageLabel({ start: end.toISOString() }, 'day')
  return t('第 {n} 周 · {from} - {to}', { n: isoWeek(start).week, from: head, to: tail })
}

/**
 * token 的短格式：727366264 → 727.37M、3328101 → 3.33M、0 → 0。
 * 表格和合计都用它，精确原值放在 title 里；两位小数去掉多余的 0（1.00M 显示 1M）。
 */
export function formatTokens(n: number) {
  const v = Number.isFinite(n) && n > 0 ? n : 0
  if (v < 1000) return String(Math.round(v))
  const [num, unit] = v < 1_000_000 ? [v / 1000, 'K'] : [v / 1_000_000, 'M']
  return `${+num.toFixed(2)}${unit}`
}

function keyOf(grain: UsageGrain, start: Date) {
  const y = start.getFullYear()
  const m = pad2(start.getMonth() + 1)
  return grain === 'month' ? `${y}-${m}` : `${y}-${m}-${pad2(start.getDate())}`
}

/** 桶的标签：10月20日 / 10月20日这一周 / 2026年10月 */
export function usageLabel(bucket: Pick<UsageBucket, 'start'>, grain: UsageGrain) {
  const d = new Date(bucket.start)
  const y = d.getFullYear()
  const m = d.getMonth() + 1
  const day = d.getDate()
  if (grain === 'month') return t('{y}年{m}月', { y, m })
  if (grain === 'week') return t('{m}月{d}日这一周', { m, d: day })
  return t('{m}月{d}日', { m, d: day })
}

/**
 * 一个任务拆成按时间归桶的样本：每轮一条。
 * 旧任务没有 turns 时返回空（对不上时间，整条不计入）；轮次里 token 为 0 的照样算一轮。
 * projectId / title / cli 只有分组时才用，取不到时按空值处理（旧数据、测试里的精简任务）。
 */
export function usageSamples(
  task: Pick<Task, 'id' | 'turns' | 'usage'> &
    Partial<Pick<Task, 'projectId' | 'title' | 'agentId' | 'cli' | 'sessionCli' | 'createdAt'>>,
): UsageSample[] {
  const turns = (task.turns ?? [])
    .filter((x) => x.startedAt && !Number.isNaN(Date.parse(x.startedAt)))
    // 分叉出来的对话带着原对话的轮次（shared/restore/rewind.ts 的 forkedTask）：那些钱原对话已经算过，再算就是两遍
    .filter((x) => !task.createdAt || x.startedAt >= task.createdAt)
    // 还在跑的轮次结束时才写合计，先按已经记下的明细算，不然界面上有钱没 token
    .map((x) => (x.status === 'running' && x.spend ? { ...x, ...tokensOf(x.spend) } : x))
  if (!turns.length) return []
  const weights = turns.map((x) => num(x.inputTokens) + num(x.outputTokens))
  const whole = weights.reduce((n, w) => n + w, 0)
  // 轮次里一个 token 都没有：费用和缓存写入对不上时间，不摊（不凭空造数）
  const parts = whole > 0 ? weights.map((w) => w / whole) : weights.map(() => 0)
  // 记了明细的轮次，缓存写入按明细；剩下的才摊给没记的老轮次
  const oldWhole = weights.reduce((n, w, i) => (turns[i].spend ? n : n + w), 0)
  const oldWrite = Math.max(
    0,
    num(task.usage?.cacheWriteTokens) - turns.reduce((n, x) => n + tokensOf(x.spend).cacheWriteTokens, 0),
  )
  const lastOld = turns.map((x) => !x.spend).lastIndexOf(true)
  let spentCost = 0
  let spentWrite = 0
  // 以前的轮次没记 CLI：按对话实际用过的那个算，再没有才看对话上选的
  const cli = task.sessionCli || task.cli || ''
  return turns.map((x, i) => {
    const last = i === turns.length - 1
    // 最后一份取余数：分摊下来加起来正好是任务累计，不会多出或漏掉零头
    const write = x.spend
      ? tokensOf(x.spend).cacheWriteTokens
      : oldWhole > 0
        ? i === lastOld
          ? Math.max(0, oldWrite - spentWrite)
          : Math.floor((oldWrite * weights[i]) / oldWhole)
        : 0
    const cost = whole > 0 ? (last ? num(task.usage?.costUsd) - spentCost : num(task.usage?.costUsd) * parts[i]) : 0
    if (!x.spend) spentWrite += write
    spentCost += cost
    return {
      taskId: task.id,
      // 分组用：项目 id（可能为空，聊天模式的对话不属于项目）和标题
      projectId: task.projectId ?? '',
      title: task.title?.trim() || '',
      agentId: x.agentId || task.agentId || '',
      cli: x.cli || cli,
      at: x.startedAt,
      inputTokens: num(x.inputTokens),
      outputTokens: num(x.outputTokens),
      cacheReadTokens: num(x.cacheReadTokens),
      cacheWriteTokens: write,
      costUsd: cost,
      ...(x.spend && { spend: x.spend }),
    }
  })
}

/** 账本里不在对话轮次里的：一次性小活（起标题、提炼经验）、流程节点、预热、压缩。轮次的部分已经从 turns 里算了，不再取 */
export function jobSamples(days: LedgerDays): UsageSample[] {
  return Object.entries(days).flatMap(([day, rows]) =>
    rows
      .filter((r) => r.job)
      .map((r) => ({
        taskId: '',
        projectId: r.project,
        cli: r.cli,
        job: r.job,
        runs: r.runs,
        // 账本只记到天：放在当地中午，换粒度、换时区都还落在这一天
        at: new Date(`${day}T12:00:00`).toISOString(),
        inputTokens: r.inputTokens,
        outputTokens: r.outputTokens,
        cacheReadTokens: r.cacheReadTokens,
        cacheWriteTokens: r.cacheWriteTokens,
        costUsd: 0,
        spend: [r],
      })),
  )
}

/** 有哪些 CLI、各自的可执行文件名：由服务端传进来，这个模块不引 CLI 定义（引它的脚本不经打包直接跑，读不了那边的 JSON） */
export type UsageCli = { id: string; command: string }

/**
 * 流程节点和子任务，一个一条，只用来数「按 CLI」的次数：角色可以单独指定 CLI，
 * 只数对话的轮次会漏掉「对话用 Claude Code、派出去的子任务用 Pi」这种用法。
 * token 记 0：派出它的那一轮已经把它们算进去了，再加就重复。没真的启动过的不算。
 * 节点没单独记 CLI，从启动命令认：可执行文件在设置里改成了别的名字时认不出来，归到「没有记录」
 */
export function stepSamples(task: Pick<Task, 'id' | 'steps'>, clis: readonly UsageCli[]): UsageSample[] {
  return (task.steps ?? [])
    .filter((s) => s.command?.length && !Number.isNaN(Date.parse(s.startedAt)))
    .map((s) => ({
      taskId: task.id,
      cli: clis.find((c) => c.command === programName(s.command[0]))?.id ?? '',
      step: true,
      at: s.startedAt,
      ...noTokens(),
      costUsd: 0,
    }))
}

const emptyBucket = (grain: UsageGrain, start: Date): UsageBucket => ({
  key: keyOf(grain, start),
  start: start.toISOString(),
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  costUsd: 0,
  turns: 0,
  tasks: 0,
  peak: noTokens(),
  offPeak: noTokens(),
  spent: {},
  official: {},
  unpriced: 0,
  old: { peak: noTokens(), offPeak: noTokens() },
})

/** HH:MM → 当天的分钟数 */
const toMinutes = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number)
  return (h || 0) * 60 + (m || 0)
}

/** 按指定时区取当地钟点的格式化器（每个时区建一次，表格每行都要判定） */
const clockFormats = new Map<string, Intl.DateTimeFormat>() // 模块状态：缓存，丢了重算
function clockFormat(timeZone: string) {
  let f = clockFormats.get(timeZone)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      weekday: 'short',
    })
    clockFormats.set(timeZone, f)
  }
  return f
}

const WEEKDAY_INDEX: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }

/**
 * 这一轮开始时间落在不在高峰时段：按 `window.timeZone` 的当地钟点算，和本机时区无关。
 * 时间认不出来时算高峰（价格更高，不会低估费用）；落在时段边界上按左闭右开处理（09:00 算高峰、12:00 算空闲）。
 */
export function inPeak(at: string | Date, window: PeakWindow = DEEPSEEK_PEAK_WINDOW): boolean {
  const d = at instanceof Date ? at : new Date(at)
  if (Number.isNaN(d.getTime())) return true
  const parts: Record<string, string> = {}
  for (const p of clockFormat(window.timeZone).formatToParts(d)) parts[p.type] = p.value
  if (window.holidays?.includes(`${parts.year}-${parts.month}-${parts.day}`)) return false
  if (window.weekdays && !window.weekdays.includes(WEEKDAY_INDEX[parts.weekday])) return false
  const minutes = Number(parts.hour) * 60 + Number(parts.minute)
  return window.ranges.some((r) => minutes >= toMinutes(r.start) && minutes < toMinutes(r.end))
}

/**
 * 把样本聚合成 `count` 个桶（含当前这个桶，往前数），从新到旧排。
 * 窗口外的样本丢掉；同一个桶里的任务数按去重后的 taskId 算。
 */
export function aggregateUsage(
  samples: UsageSample[],
  query: { grain: UsageGrain; count: number; groupBy?: UsageGroup; clis?: readonly UsageCli[] },
  now: Date = new Date(),
  /** 判定峰谷用的时段定义；接口固定用官方那一套 */
  peakWindow: PeakWindow = DEEPSEEK_PEAK_WINDOW,
): UsageReport {
  const grain = UsageQuery.grain(query.grain)
  const count = UsageQuery.count(query.count, grain)
  const groupBy = UsageQuery.group(query.groupBy)
  const latest = periodStart(grain, now)
  const from = shiftPeriod(grain, latest, -(count - 1))
  const to = shiftPeriod(grain, latest, 1)
  // 按项目 / 对话 / 角色 / CLI 分组：同样的窗口和样本，只换桶的归属；合计与按时间分组一致
  if (groupBy !== 'time') return aggregateGroups(samples, { grain, groupBy, from, to, clis: query.clis }, peakWindow)
  const buckets: UsageBucket[] = []
  const index = new Map<string, UsageBucket>()
  for (let i = 0; i < count; i++) {
    const b = emptyBucket(grain, shiftPeriod(grain, latest, -i))
    buckets.push(b)
    index.set(b.key, b)
  }
  const seen = new Map<UsageBucket, Set<string>>()
  for (const s of samples) {
    const at = new Date(s.at)
    if (Number.isNaN(at.getTime())) continue
    const b = index.get(keyOf(grain, periodStart(grain, at)))
    if (!b) continue
    addSample(b, s, at, peakWindow)
    b.turns += s.runs ?? 1
    noteTask(seen, b, s)
  }
  for (const [b, ids] of seen) b.tasks = ids.size
  return {
    grain,
    groupBy: 'time',
    from: from.toISOString(),
    to: to.toISOString(),
    buckets,
    total: sumBuckets(buckets),
  }
}

/** 桶里有哪几个对话；一次性小活不属于对话，不数 */
function noteTask(seen: Map<UsageBucket, Set<string>>, b: UsageBucket, s: UsageSample) {
  if (!s.taskId) return
  let ids = seen.get(b)
  if (!ids) seen.set(b, (ids = new Set()))
  ids.add(s.taskId)
}

/** 面板直连接口、没经过 CLI 的那些：按 CLI 分组时的 key */
export const DIRECT_CLI = 'direct'
/** 小活、流程节点按对话、按角色分组时的 key 前缀：它们没有对话，也不知道是哪个角色 */
export const JOB_KEY = 'job:'
/** 账本里「哪种活」的名字 */
const JOB_LABELS: Record<string, string> = {
  [OUTSIDE_JOB]: t('流程节点、预热和压缩'),
  [LOOKUP_JOB]: t('查模型信息'),
}
const jobLabel = (job: string) => (isOneshotJob(job) ? ONESHOT_JOBS[job].label : (JOB_LABELS[job] ?? job))

/** 这一行是谁家的：供应商 id，用账号的是「account:<CLI>」 */
export const lineProvider = (x: Pick<SpendLine, 'api' | 'cli'>) => x.api || accountProvider(x.cli)

/** 一条样本归到哪个桶。角色和 CLI 按轮次算：同一个对话中途换过时，各轮落在各自的桶里 */
function groupKey(groupBy: Exclude<UsageGroup, 'time'>, s: UsageSample) {
  if (groupBy === 'project') return s.projectId ?? ''
  if (groupBy === 'role' && !s.job) return s.agentId ?? ''
  if (groupBy === 'cli') return s.job && !s.cli ? DIRECT_CLI : (s.cli ?? '')
  // 拆开之后一条样本只有一行（见 bySpend）；老记录没有，归到「没有记录」
  if (groupBy === 'provider') return s.spend?.[0] ? lineProvider(s.spend[0]) : ''
  if (groupBy === 'model') return s.spend?.[0]?.model ?? ''
  return s.job ? `${JOB_KEY}${s.job}` : s.taskId
}

/** 桶上显示的名字：对话标题、小活的名字、供应商当时叫什么；其余由界面按 key 查 */
function groupLabel(groupBy: Exclude<UsageGroup, 'time'>, s: UsageSample) {
  if (groupBy === 'provider') return s.spend?.[0]?.apiName ?? ''
  if (groupBy !== 'task' && groupBy !== 'role') return undefined
  if (s.job) return jobLabel(s.job)
  return groupBy === 'task' ? (s.title ?? '') : undefined
}

/**
 * 按供应商、按模型分组时把一轮按明细拆成几条：一轮里主对话用 A、派出去的子任务用 B，各归各的。
 * 明细加起来比这一轮记的 token 少的（中途升级的那一轮），差的部分留成一条没有记录的
 */
function bySpend(s: UsageSample): UsageSample[] {
  if (!s.spend?.length) return [{ ...s, spend: undefined }]
  // 小活在账本里已经按供应商、模型分好行，不用再认是不是同一轮
  const part = s.job ? undefined : `${s.taskId}\n${s.at}`
  const parts = s.spend.map((line) => ({
    ...s,
    part,
    inputTokens: line.inputTokens,
    outputTokens: line.outputTokens,
    cacheReadTokens: line.cacheReadTokens,
    cacheWriteTokens: line.cacheWriteTokens,
    costUsd: 0,
    spend: [line],
  }))
  const left = (k: keyof TokenTotals) => Math.max(0, num(s[k]) - s.spend!.reduce((n, x) => n + x[k], 0))
  const rest = { inputTokens: left('inputTokens'), outputTokens: left('outputTokens') }
  if (!rest.inputTokens && !rest.outputTokens) return parts
  return [
    ...parts,
    {
      ...s,
      ...rest,
      part,
      cacheReadTokens: left('cacheReadTokens'),
      cacheWriteTokens: 0,
      costUsd: 0,
      spend: undefined,
    },
  ]
}

/**
 * 按项目 / 对话 / 角色 / CLI / 供应商 / 模型汇总：桶的 key 是项目 id（空串表示不属于项目）、对话 id、角色 id（空串表示没用角色）、
 * CLI id、供应商 id 或模型名（后三种空串表示没记录），按 token 总量从多到少排。
 * 窗口和按时间分组用同一段（同一个 from / to），所以四项 token、费用、轮数的合计完全一致；
 * 按项目和对话分组时同一个对话只落在一个桶里，任务数等于去重后的对话数；按角色、按 CLI 分组时中途换过的对话会在几个桶里各算一次，
 * 合计里仍只算一条。
 */
function aggregateGroups(
  samples: UsageSample[],
  q: { grain: UsageGrain; groupBy: Exclude<UsageGroup, 'time'>; from: Date; to: Date; clis?: readonly UsageCli[] },
  peakWindow: PeakWindow,
): UsageReport {
  const fromMs = q.from.getTime()
  const toMs = q.to.getTime()
  const buckets: UsageBucket[] = []
  const index = new Map<string, UsageBucket>()
  const seen = new Map<UsageBucket, Set<string>>()
  const split = q.groupBy === 'provider' || q.groupBy === 'model'
  // 一轮拆成几条时，同一个桶里只算一轮；合计按整段去重
  const parts = new Map<UsageBucket | 'all', Set<string>>()
  const again = (at: UsageBucket | 'all', part: string) => {
    const set = parts.get(at) ?? new Set()
    parts.set(at, set)
    return set.size === set.add(part).size
  }
  let repeated = 0
  for (const s of split ? samples.flatMap(bySpend) : samples) {
    const at = new Date(s.at)
    if (Number.isNaN(at.getTime()) || at.getTime() < fromMs || at.getTime() >= toMs) continue
    const key = groupKey(q.groupBy, s)
    if (q.groupBy === 'task' && !key) continue
    let b = index.get(key)
    if (!b) {
      b = {
        ...emptyBucket(q.grain, q.from),
        key,
        // 分组桶没有时间含义：前端按分组渲染，不拿 start 格式化日期
        start: '',
        label: groupLabel(q.groupBy, s),
      }
      index.set(key, b)
      buckets.push(b)
    }
    addSample(b, s, at, peakWindow)
    if (s.step) b.steps = (b.steps ?? 0) + 1
    else if (!s.part || !again(b, s.part)) {
      b.turns += s.runs ?? 1
      if (s.part && again('all', s.part)) repeated += 1
    }
    noteTask(seen, b, s)
  }
  for (const [b, ids] of seen) b.tasks = ids.size
  // 没用过的 CLI 也列一行 0：看得出是真的没用，不是漏统计了
  if (q.groupBy === 'cli')
    for (const c of q.clis ?? [])
      if (!index.has(c.id)) buckets.push({ ...emptyBucket(q.grain, q.from), key: c.id, start: '', steps: 0 })
  // 用量多的在前；一样多时按次数、再按 key 排，两次请求的顺序稳定
  const runs = (b: UsageBucket) => b.turns + (b.steps ?? 0)
  buckets.sort(
    (a, b) =>
      b.inputTokens + b.outputTokens - (a.inputTokens + a.outputTokens) ||
      runs(b) - runs(a) ||
      a.key.localeCompare(b.key),
  )
  const total = sumBuckets(buckets)
  return {
    grain: q.grain,
    groupBy: q.groupBy,
    from: q.from.toISOString(),
    to: q.to.toISOString(),
    buckets,
    // 对话数按整段去重：中途换过角色、CLI 或派过别的 CLI 的子任务的对话在几个桶里都有，相加会比实际的多
    total: {
      ...total,
      turns: total.turns - repeated,
      tasks: new Set([...seen.values()].flatMap((ids) => [...ids])).size,
    },
  }
}

/**
 * 几个桶相加：只选了一个区间时（按天一天、按周一周、按月一月）用它算合计。
 * 任务数按各桶去重后再加（和接口给的按时间的合计同一个算法），跨桶的同一个任务会分别算进各自的桶。
 */
export function sumBuckets(buckets: UsageBucket[]): UsageTotal {
  const total: UsageTotal = {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0,
    turns: 0,
    tasks: 0,
    peak: noTokens(),
    offPeak: noTokens(),
    spent: {},
    official: {},
    unpriced: 0,
    old: { peak: noTokens(), offPeak: noTokens() },
  }
  for (const b of buckets) {
    addTokens(total, b)
    total.costUsd += b.costUsd
    total.turns += b.turns
    total.tasks += b.tasks
    if (b.steps !== undefined) total.steps = (total.steps ?? 0) + b.steps
    total.unpriced += b.unpriced
    for (const k of ['spent', 'official'] as const)
      for (const [c, n] of Object.entries(b[k])) total[k] = addMoney(total[k], n, c as SpendLine['currency'])
    for (const tier of ['peak', 'offPeak'] as const) {
      addTokens(total[tier], b[tier])
      addTokens(total.old[tier], b.old[tier])
    }
  }
  return total
}

/** 任务列表 → 样本 → 报表，服务端一次调用就够 */
export function usageReport(
  tasks: Task[],
  /** clis：按 CLI 分组时要，认节点用的是哪个、把没用过的也列出来 */
  query: { grain: UsageGrain; count: number; groupBy?: UsageGroup; clis?: readonly UsageCli[] },
  now: Date = new Date(),
  peakWindow: PeakWindow = DEEPSEEK_PEAK_WINDOW,
  /** 全局账本里的各天：一次性小活从这里取（server/usage/ledger.ts） */
  ledger: LedgerDays = {},
) {
  const samples = [...tasks.flatMap(usageSamples), ...jobSamples(ledger)]
  // 节点和子任务只在按 CLI 时数：别的分组只看轮次，混进来会让轮数对不上
  if (query.groupBy === 'cli') samples.push(...tasks.flatMap((x) => stepSamples(x, query.clis ?? [])))
  return aggregateUsage(samples, query, now, peakWindow)
}
