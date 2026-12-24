import { createContext, useContext, useEffect, useMemo, useState } from 'react'
import { getCli, MODEL_TIERS } from '@shared/clis'
import { t } from '@shared/i18n'
import { shownModelName } from '@shared/models/catalog'
import { noAskText } from '@shared/providers/consent'
import { isProviderRef, type RefTier } from '@shared/providers/ref'
import { canRun, modelProtocols } from '@shared/providers/route'
import { tiersOn } from '@shared/providers/tiers'
import { providerChoices, refText, tierRows } from '@shared/providers/view'
import type { CliStatus, Settings } from '@shared/schema'
import { agentRun } from '@shared/settings'
import { api } from '@/lib/api'
import { useAccountModels } from '@/lib/cli-models'
import { useData } from '@/lib/data'
import { modelNameIn } from '@/lib/model-name'
import { runIssue, usableCli } from './issue'
import type { SelectOption } from '@/components/ui/select-search'

/**
 * 模型选择器要列的东西：配好的供应商 + 登录着账号的 Agent（shared/providers/view.ts 的 providerChoices），
 * 以及「选了它会怎样」的说明。登录状态读一次全站共用，打开选择器时顺手在后台核对一次，不定时查
 */
let logged: string[] | undefined // 模块状态：缓存，丢了重读
let loading: Promise<void> | undefined // 模块状态：正在读的那一次
let readAt = 0 // 模块状态：上次读的时刻
const listeners = new Set<() => void>()
/** 刚读过就不再读：同一页上几个选择器会一起打开 */
const FRESH_MS = 20_000

function loadLogged() {
  if (loading || Date.now() - readAt < FRESH_MS) return
  loading = api
    .accounts()
    .then((list) => {
      logged = list.filter((a) => a.live.loggedIn).map((a) => a.cli)
      readAt = Date.now()
      listeners.forEach((f) => f())
    })
    // 读不到就先只列供应商，下次打开再读
    .catch(() => {})
    .finally(() => (loading = undefined))
}

/** 登录着账号、装了而且启用的 Agent；还没读到时为 undefined。active 为假时不读 */
export function useLoggedIn(active = true): string[] | undefined {
  const { clis } = useData()
  const [, tick] = useState(0)
  useEffect(() => {
    const f = () => tick((n) => n + 1)
    listeners.add(f)
    return () => void listeners.delete(f)
  }, [])
  useEffect(() => {
    if (active) loadLogged()
  }, [active])
  return useMemo(
    () => logged?.filter((id) => usableCli(clis, id) === 'ok'),
    // logged 是模块变量，变了靠 tick 重新渲染，这里要它当依赖
    // oxlint-disable-next-line react-hooks/exhaustive-deps
    [clis, logged],
  )
}

/** 设置页里还没存下的草稿（刚加的供应商、刚改的三档）：选择器在那里按它算，不用等保存回来 */
export const SettingsPreview = createContext<Settings | undefined>(undefined)
export function useShownSettings(): Settings | undefined {
  const draft = useContext(SettingsPreview)
  const { settings } = useData()
  return draft ?? settings ?? undefined
}

/** 选择器列什么，见 useModelOptions */
export interface ModelOptionsQuery {
  /** 现在的值：列表里没有它（老写法的模型名、供应商删了）时也要列出来，不然看不出选着什么 */
  value: string
  /** 列三档；没启用全局三档时是默认 Agent（或 cli 给的那个）自己的三档 */
  tiers?: boolean
  /** 空值那一项的写法（「跟随角色」）；不给就没有空值可选 */
  allowEmpty?: string
  /** 列登录着账号的 Agent 的模型，默认列 */
  accounts?: boolean
  /** 只列这个 Agent 跑得了的：角色固定了 Agent 时用 */
  cli?: string
  /** 这个 Agent 的账号不管认没认出登录着都列：对话正在用它 */
  keep?: string
  /** 真要显示列表时才去读账号的模型（要跑一次 CLI），没打开的选择器不读 */
  active?: boolean
}

/** 模型选择器的全部选项：空值、三档、各家供应商、登录着的账号；loading 是账号的模型还在读 */
export function useModelOptions(q: ModelOptionsQuery): { options: SelectOption[]; loading: boolean } {
  const { value, tiers, allowEmpty, accounts = true, cli = '', keep = '', active = true } = q
  const { clis } = useData()
  const settings = useShownSettings()
  const loggedIn = useLoggedIn(active && accounts)
  const own = keep && !loggedIn?.includes(keep) ? [keep, ...(loggedIn ?? [])] : loggedIn
  const models = useAccountModels(active && accounts ? (own ?? []) : [])
  // models 每次渲染都是新对象，按「谁、几个」比就够：同一个 Agent 重读后多半一样
  const sig = Object.entries(models)
    .map(([id, m]) => `${id}:${m.models.map((x) => x.id).join(',')}`)
    .join('|')
  const options = useMemo(() => {
    if (!settings) return []
    const out: SelectOption[] = allowEmpty === undefined ? [] : [{ value: '', label: allowEmpty }]
    if (tiers) out.push(...tierOptions(settings, clis, cli))
    const names = Object.fromEntries(
      Object.entries(models).map(([id, m]) => [id, m.models.map((x) => x.id).filter(Boolean)]),
    )
    const titles = new Map(
      Object.entries(models).flatMap(([id, m]) => m.models.map((x) => [`${id}/${x.id}`, x.label] as const)),
    )
    for (const g of providerChoices(settings, names)) {
      const api = settings.apis.find((a) => a.id === g.provider)
      for (const m of g.models) {
        if (cli && !(api ? canRun(cli, modelProtocols(api, m.model)) : m.cli === cli)) continue
        const title = titles.get(`${m.cli}/${m.model}`)
        const by = api ? (getCli(cli || m.cli)?.name ?? '') : title === m.model ? '' : (title ?? '')
        out.push({
          value: m.ref,
          label: shownModelName(m.model, api),
          group: g.name,
          ...sideNote(m.ref, cli, by, settings, clis),
        })
      }
    }
    if (value && !out.some((o) => o.value === value))
      out.splice(allowEmpty === undefined ? 0 : 1, 0, current(value, cli, settings, clis))
    return out
    // models 每次渲染都是新对象，按 sig 比
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [settings, clis, sig, cli, tiers, allowEmpty, value])
  return { options, loading: active && accounts && (!loggedIn || own!.some((id) => !models[id])) }
}

/** 三档：写清现在是哪家的哪个模型，缺的那一档写用谁补的 */
function tierOptions(settings: Settings, clis: CliStatus[], cli: string): SelectOption[] {
  const on = !cli && tiersOn(settings.tiers)
  return tierRows(settings).map((row) => {
    const run = agentRun({ cli, model: `@${row.tier}` }, settings)
    const model = modelNameIn(settings, run.model, run.cli, run.api) || t('自动')
    const by =
      row.filledFrom && on ? t('用{tier}档的', { tier: tierLabel(row.filledFrom) }) : cli ? '' : row.providerName
    return {
      value: `@${row.tier}`,
      label: t('{tier}档 · {model}', { tier: tierLabel(row.tier), model }),
      group: t('档位'),
      ...sideNote(`@${row.tier}`, cli, by, settings, clis),
    }
  })
}

export const tierLabel = (tier: RefTier) => MODEL_TIERS.find((x) => x.id === tier)?.label ?? tier

/** 列表里没有的现有值：老写法的模型名，或者供应商、模型已经删掉的 */
const current = (value: string, cli: string, settings: Settings, clis: CliStatus[]): SelectOption => ({
  value,
  label: refText(value, settings, (m) => m) || value,
  group: t('现在用的'),
  ...sideNote(
    value,
    cli,
    isProviderRef(value) ? '' : (getCli(agentRun({ cli, model: value }, settings).cli)?.name ?? ''),
    settings,
    clis,
  ),
})

/** 右边的小字：有问题先写问题；不会问用户的写出来；都没有写由谁跑 */
function sideNote(
  model: string,
  cli: string,
  by: string,
  settings: Settings,
  clis: CliStatus[],
): Pick<SelectOption, 'note' | 'tone' | 'title'> {
  const issue = runIssue({ cli, model }, settings, clis)
  if (issue) return { note: issue.short, tone: issue.tone, title: issue.text }
  const ask = noAskText({ cli, model }, settings)
  if (ask) return { note: [by, t('不会问你')].filter(Boolean).join(' · '), tone: 'warn', title: ask }
  return by ? { note: by } : {}
}
