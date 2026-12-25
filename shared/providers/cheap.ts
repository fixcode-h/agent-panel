/**
 * 不用好模型的小活（起标题、从以前的对话里找教训）用谁：跟着用户现在用的那家，挑它便宜的那个。
 *
 * 以前只在启用了全局三档、或者 CLI 配了弱档时才便宜得下来：对话走供应商、又没配三档的（面板最常见的用法），
 * 小活用的是和对话一模一样的模型，起个标题也按最贵的算
 */
import type { ModelCatalogEntry } from '../models/catalog.ts'
import { apiModelInfo } from '../models/catalog.ts'
import { getCli } from '../clis.ts'
import type { Settings } from '../schema.ts'
import { agentRun, runCliSettings, runModelName, type AgentRun } from '../settings.ts'
import { modelRef } from './ref.ts'
import { REF_TIERS, suggestTiers, tiersOn } from './tiers.ts'

/** 名字里带这些的不是聊天模型（翻译、语音、认字、出图、向量），目录会把它们认成同名的聊天模型 */
const NOT_CHAT =
  /(?:^|[-_/.])(?:mt|asr|tts|ocr|image|audio|embedding|rerank|realtime|livetranslate|translation)(?:[-_.]|$)/i

/**
 * 这家供应商里便宜的那个。只在用户正用的那个厂商里挑：聚合平台一家有几个厂商的模型，
 * 悄悄换到另一个厂商，用户不知道、这个账号也未必用得了。认不出来（自己部署的、目录里没有弱档的）时为空，照用当前的
 */
function cheapOf(run: AgentRun, settings: Settings, entries?: ModelCatalogEntry[]): string {
  const { api } = runCliSettings(settings, run)
  if (!api) return ''
  const now = runModelName(run, settings)
  const mine = apiModelInfo(now, api, entries).entry
  if (!mine || mine.tier === 'low') return ''
  // 用户给这个 CLI 配了弱档的照用。看设置里原来写的：没配时 runCliSettings 会拿默认模型补上，那不是用户配的
  if (run.tier?.id === 'low' && settings.clis[run.cli]?.tiers?.low?.model) return ''
  const models = api.models.filter(
    (m) => !NOT_CHAT.test(m) && apiModelInfo(m, api, entries).entry?.vendor === mine.vendor,
  )
  const own = getCli(run.cli)?.tiers
  const low = suggestTiers(
    { ...api, models },
    { entries, own: own && Object.fromEntries(REF_TIERS.map((k) => [k, own[k].model])) },
  ).low
  return low === now ? '' : low
}

/**
 * 启用了全局三档就用弱档。没启用的跟着 started（对话这一轮、或项目默认角色用的谁）：
 * 它点名了一家供应商的就用那家，其余用那个 CLI（停用了就用默认的）的低档；落到供应商上而模型不是便宜的，换成那家便宜的
 */
export function cheapRun(settings: Settings, started?: AgentRun, entries?: ModelCatalogEntry[]): AgentRun {
  const low = (cli: string) => agentRun({ cli, model: '@low' }, settings)
  if (tiersOn(settings.tiers)) return low('')
  const usable = !!started && !!getCli(started.cli) && runCliSettings(settings, started).enabled
  const base = started?.route.api ? started : low(usable ? started.cli : '')
  const cheap = base.problem ? '' : cheapOf(base, settings, entries)
  return cheap ? agentRun({ cli: base.cli, model: modelRef(base.api, cheap), autoCli: true }, settings) : base
}
