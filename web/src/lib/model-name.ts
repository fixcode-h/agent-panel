import { cliApi } from '@shared/accounts'
import { getCli } from '@shared/clis'
import { shownModelName } from '@shared/models/catalog'
import { providerName } from '@shared/providers/problem'
import { accountProvider, parseModelRef } from '@shared/providers/ref'
import type { Settings } from '@shared/schema'
import type { RunProblem } from '@shared/providers/route'
import { useData } from './data'
import { problemShort } from './models/issue'

/**
 * 界面上显示的模型名：模型在 API 设置里配了映射就显示映射到的模型，不显示真实的模型名
 * （只有 API 配置页看真实模型名，那里不用这个）。
 * api 给了就按那家供应商查（agentRun 算出来的，空串是用账号，没有映射）；只给 cli 按这个 Agent 自己用的 API 查；
 * 都没给（例如只知道模型的用量记录）时在所有 API 里找配了映射的那个
 */
export function modelNameIn(settings: Settings | undefined, model: string, cli?: string, api?: string) {
  if (!model || !settings) return model
  if (api !== undefined)
    return shownModelName(
      model,
      settings.apis.find((a) => a.id === api),
    )
  if (cli) {
    const cs = settings.clis?.[cli]
    if (cs?.authMode !== 'api') return model
    const api = cliApi(
      getCli(cli)?.auth,
      settings.apis.find((a) => a.id === cs.apiId),
      cs.apiProtocol,
    )
    return shownModelName(model, api)
  }
  for (const api of settings.apis) {
    const shown = shownModelName(model, api)
    if (shown !== model) return shown
  }
  return model
}

/** 组件里用：返回 (model, cli?, api?) => 显示名 */
export function useModelName() {
  const { settings } = useData()
  return (model: string, cli?: string, api?: string) => modelNameIn(settings ?? undefined, model, cli, api)
}

type LabelRun = { cli: string; model: string; api?: string; problem?: RunProblem }

/**
 * 「是谁家的哪个模型」：DeepSeek · deepseek-v4-pro、Codex 账号 · gpt-6-sol。
 * api 是 agentRun 给的供应商 id（空串 = 账号）；老记录没有它，只写 Agent 名，不猜是哪家。
 * model 也认「供应商::模型」的写法；没有模型时只写是谁家；选不了的（供应商删了……）写是什么问题
 */
export function runLabelIn(settings: Settings | undefined, run: LabelRun) {
  const ref = parseModelRef(run.model)
  const id = ref.kind === 'provider' ? ref.provider : run.api
  const raw = ref.kind === 'provider' ? ref.model : run.model
  const api = id ? settings?.apis.find((a) => a.id === id) : undefined
  // Command Code、Pi 的模型名带着写进它们配置里的 provider 前缀（deepseek/…），前面已经写了是哪家，去掉
  const bare = api && !api.models.includes(raw) ? (api.models.find((m) => raw.endsWith(`/${m}`)) ?? raw) : raw
  const who = run.problem
    ? problemShort(run.problem)
    : id === undefined
      ? (getCli(run.cli)?.name ?? run.cli)
      : providerName(id || accountProvider(run.cli), settings ?? { apis: [] })
  return [who, shownModelName(bare, api)].filter(Boolean).join(' · ')
}

/** 组件里用：返回 ({ cli, model, api? }) => 「DeepSeek · deepseek-v4-pro」 */
export function useRunLabel() {
  const { settings } = useData()
  return (run: LabelRun) => runLabelIn(settings ?? undefined, run)
}
