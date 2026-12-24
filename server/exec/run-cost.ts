/**
 * 一次用量记多少钱、记到哪（设计稿 4 期，三套价格合成一套）。
 *
 * 按哪份单价只在 shared/spend/price.ts 定。这里管两件事：
 * - total_cost_usd 是「会话」累计，续接会话的新进程里第一次报就带着上次的累计，按进程从 0 做差会重复记一遍：
 *   按会话 id 记住上次的累计（task.usage.sessionCost），新进程接着做差。也有不带过来、从 0 重新数的，按「比记下的还少」认；
 * - 每一笔记两份、互不回写：这一轮的明细（TaskTurn.spend，用量页按供应商、模型分组用）和全局账本（server/usage/ledger.ts，
 *   全局上限用）。对话以后删了，账本里的还在。
 */
import { apiModelPrefix, type ApiConfig } from '../../shared/accounts.ts'
import type { CliDefinition } from '../../shared/clis.ts'
import { apiMappedModel, apiModelInfo, type ModelCatalogEntry } from '../../shared/models/catalog.ts'
import { bareModel } from '../../shared/providers/ref.ts'
import type { Task } from '../../shared/schema.ts'
import { OUTSIDE_JOB } from '../../shared/spend/ledger.ts'
import { addSpend, SpendLine, spendKey } from '../../shared/spend/line.ts'
import { convert } from '../../shared/spend/money.ts'
import { priceUsage } from '../../shared/spend/price.ts'
import { noteSpend } from '../usage/ledger.ts'
import type { CliEvent } from './parsers.ts'

type UsageEvent = Extract<CliEvent, { type: 'usage' }>

/** 这一轮用的是谁：CLI、供应商（用账号时没有）、模型目录 */
export interface SpendBy {
  def: Pick<CliDefinition, 'id' | 'cost' | 'auth'>
  api?: ApiConfig
  /** 交给 CLI 的模型：CLI 没报模型名、报的是供应商内部的名字时按它记 */
  model: string
  entries: ModelCatalogEntry[]
  /** 设置里的汇率：Task.usage.costUsd 一直是美元，别的币折成美元再加进去 */
  usdCny: number
}

/** 记住的会话个数上限：只为续接时做差，老会话丢了也只是下次续接按进程做差 */
const KEEP_SESSIONS = 50
/** 算不出费用的模型最多记几个：只拿来在提醒里点名 */
const KEEP_UNPRICED = 5

/**
 * 一次调用建一个：每来一次用量记一笔，返回折成美元的金额（加进 Task.usage.costUsd：对话、项目、工作流的费用上限按美元比）
 */
export function createSpend(task: Task, by: SpendBy) {
  /** 不在轮次里的（一个节点、一次压缩）整次调用算一次，不按模型请求数 */
  let counted = false
  const sinceLast = sessionMeter(task)
  return (ev: UsageEvent, reported: string, at = new Date()): number => {
    const { cost, line } = priceEvent(task, ev, sinceLast(ev) ?? ev.addCost, usedModel(reported, by), by, at)
    if (!line) return 0
    // 轮次的 token 只算到它结束：不在轮次里的（流程节点、预热、压缩）放进去会比这一轮还多，只记账本
    const turn = task.turns?.at(-1)
    const open = turn?.status === 'running' ? turn : undefined
    const again = open ? open.spend?.some((x) => spendKey(x) === spendKey(line)) : counted
    if (open) open.spend = addSpend(open.spend, line)
    else counted = true
    const row = { ...line, job: open ? '' : OUTSIDE_JOB, project: task.projectId ?? '', runs: again ? 0 : 1 }
    void noteSpend(row, at)
    return cost
  }
}

/**
 * 这一笔按谁的单价、多少钱；只报了模型名、上下文的事件没花什么，不给 line。
 * reportedUsd 每一轮都要算（记累计），哪怕这一轮不按它算钱：换到别家再换回来，那一轮报的累计里带着前面几轮（教训 usage#3）
 */
function priceEvent(task: Task, ev: UsageEvent, reportedUsd: number | undefined, model: string, by: SpendBy, at: Date) {
  const { api, def } = by
  const tokens = {
    inputTokens: ev.addInput ?? 0,
    outputTokens: ev.addOutput ?? 0,
    cacheReadTokens: ev.addCacheRead ?? 0,
    cacheWriteTokens: ev.addCacheWrite ?? 0,
  }
  const entry = apiModelInfo(model, api, by.entries).entry
  const p = priceUsage(tokens, { entry, viaApi: !!api, reports: !!def.cost, reportedUsd, at })
  noteUnpriced(task, model, !p.price)
  if (!p.cost && !Object.values(tokens).some((n) => n > 0)) return { cost: 0 }
  const line = SpendLine.parse({
    ...tokens,
    ...p,
    api: api?.id,
    apiName: api?.name,
    cli: def.id,
    model: lineModel(model, by),
  })
  return { cost: convert(p.cost, p.currency, 'USD', by.usdCny), line }
}

/** 供应商那边叫什么：配了映射用映射到的，再去掉供应商写法和 CLI 自己加的 provider 前缀，换个 CLI 跑还是同一行 */
const lineModel = (model: string, by: Pick<SpendBy, 'def' | 'api'>) =>
  apiMappedModel(model, by.api) || nativeName(model, by)

/**
 * 按哪个模型记。CLI 报的一般就是选的，或者它自己派的小模型；但中转常报一个内部名字（选的是 deepseek-flash，报的是
 * deepseek-v4-flash）：目录里认成同一个、或这家的模型列表里没有的，按选的记，不拆成两行，也不会因为认不出来当成没有单价。
 * 账号登录的照报的记：选的可能是 opus 这种别名，报的才是具体哪一代
 */
export function usedModel(reported: string, by: Pick<SpendBy, 'def' | 'api' | 'model' | 'entries'>) {
  const { api, model, entries } = by
  if (!reported || !api || !model) return reported || model
  const [got, picked] = [lineModel(reported, by), lineModel(model, by)]
  if (got.toLowerCase() === picked.toLowerCase()) return model
  const entry = apiModelInfo(reported, api, entries).entry
  const same = !!entry && entry === apiModelInfo(model, api, entries).entry
  const listed = !api.models.length || api.models.some((m) => lineModel(m, by) === got)
  return same || !listed ? model : reported
}

function nativeName(model: string, { api, def }: Pick<SpendBy, 'def' | 'api'>) {
  const name = bareModel(model)
  const prefix = api ? apiModelPrefix(def.auth, api) : ''
  return prefix && name.startsWith(prefix) ? name.slice(prefix.length) : name
}

/**
 * 这一轮用的模型算不出费用：记在用量里，设了费用上限的对话据此说一次「费用上限不生效」（server/tasks/budget.ts）。
 * 填了单价再跑就去掉
 */
function noteUnpriced(task: Task, model: string, unpriced: boolean) {
  if (!model) return
  const rest = (task.usage.unpriced ?? []).filter((m) => m !== model)
  const next = unpriced ? [...rest, model].slice(-KEEP_UNPRICED) : rest
  if (next.length) task.usage.unpriced = next
  else delete task.usage.unpriced
}

/**
 * 会话累计比上次记下的多了多少，并记住这次的累计；CLI 不报累计、这次报的全是这个进程自己花的时是 undefined（按进程做差）。
 * 一个进程一个：新进程第一次报的要和记下的比一比，才知道它带没带上次的累计
 */
function sessionMeter(task: Task) {
  // 升级前的对话没记过累计：续接时第一次报的带着以前全部的钱，按已经记的总花费减，不把老账在这个月的上限里再算一遍
  const old = task.usage.sessionCost
    ? undefined
    : { sessions: Object.values(task.sessions ?? {}), usd: task.usage.costUsd }
  const met = new Set<string>()
  return (ev: UsageEvent): number | undefined => {
    const { costTotal: now, costSession: id } = ev
    // 0 是还没花钱就报错的那种结果，不是累计真的归零
    if (!now || !id) return undefined
    const seen = (task.usage.sessionCost ??= {})
    const first = !met.has(id)
    met.add(id)
    const before = seen[id] ?? (first && old?.sessions.includes(id) ? old.usd : undefined)
    // 比记下的还少：CLI 只留着这个目录里最后一个会话的累计，中间跑过别的对话就从 0 重新数。照旧减的话，追上以前之前花的都漏了
    const restarted = first && before !== undefined && now < before
    delete seen[id]
    seen[id] = restarted ? now : Math.max(before ?? 0, now)
    for (const k of Object.keys(seen).slice(0, -KEEP_SESSIONS)) delete seen[k]
    return before === undefined || restarted ? undefined : Math.max(0, now - before)
  }
}
