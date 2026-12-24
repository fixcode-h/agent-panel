import type { CliDefinition } from '@shared/clis'
import { t } from '@shared/i18n'
import { convRun } from '@shared/providers/redirect'
import { accountProvider, isProviderRef, modelRef, parseModelRef } from '@shared/providers/ref'
import { canRun, modelProtocols } from '@shared/providers/route'
import { tiersOn } from '@shared/providers/tiers'
import type { ProviderSwap } from '@shared/quota-resume'
import type { CliStatus, Settings, Task } from '@shared/schema'
import { agentCli, runModelName } from '@shared/settings'
import { effectiveFast, fastAvailable } from '@shared/tasks/fast'
import { modelEfforts } from '@/lib/cli-style'

/**
 * 对话里选的 Agent、模型和思考强度，空值 = 不指定（跟随角色、全局三档或默认 Agent）。
 * at 是这个对话现在的情况，算「下一轮实际用谁跑」要它；存回去时不带
 */
export type ChatRun = { cli: string; model: string; effort: string; at?: RunAt }
export interface RunAt {
  /** 会话开在哪个 Agent 里：没点名时接着用它 */
  sessionCli?: string
  /** 供应商出过问题时的临时改道 */
  swaps?: ProviderSwap[]
}

/** 对话用的角色里决定 CLI、模型和强度的那几项（角色本身或它的副本） */
export type RunRole = { cli: string; model: string; effort: string; name: string; permission?: string }

export const NO_PICK: ChatRun = { cli: '', model: '', effort: '' }

/** 对话现在选的和它的情况，交给选择器和「还没输出时的署名」 */
export const pickOf = (task: Pick<Task, 'cli' | 'model' | 'effort' | 'sessionCli' | 'quotaResume'>): ChatRun => ({
  cli: task.cli,
  model: task.model,
  effort: task.effort,
  at: { sessionCli: task.sessionCli, swaps: task.quotaResume?.swaps },
})

/** 两次选的是不是一回事（逐条回复 memo 用） */
export const samePick = (a?: ChatRun, b?: ChatRun) =>
  a === b ||
  (!!a &&
    !!b &&
    a.cli === b.cli &&
    a.model === b.model &&
    a.effort === b.effort &&
    a.at?.sessionCli === b.at?.sessionCli &&
    // 每次推送都是新对象，按内容比；多数对话没有改道，两边都是空
    JSON.stringify(a.at?.swaps) === JSON.stringify(b.at?.swaps))

/** 这样选，下一轮实际用谁跑：和服务端启动时同一个算法（convRun） */
export function runOfPick(
  pick: ChatRun,
  role: Pick<RunRole, 'cli' | 'model' | 'effort'> | undefined,
  settings: Settings,
) {
  // 角色只看有没有：withTaskModel 要按 id 认「不用角色」
  const id = role ? 'role' : ''
  return convRun(
    { id, cli: role?.cli ?? '', model: role?.model ?? '', effort: role?.effort ?? '' },
    {
      mode: 'chat',
      agentId: id,
      cli: pick.cli,
      model: pick.model,
      effort: pick.effort,
      sessionCli: pick.at?.sessionCli,
      quotaResume: { swaps: pick.at?.swaps },
    },
    settings,
  )
}

export type ChatAgentRun = ReturnType<typeof runOfPick>

/** 能用的 Agent 里默认的那个；默认的没装、停用了就第一个能用的 */
export const fallbackCli = (usable: CliStatus[]) => (usable.find((c) => c.isDefault) ?? usable[0])?.id ?? ''

/**
 * 没点名 Agent 时存什么：角色的对话、选了供应商、启用了全局三档的都留空，由模型决定用谁跑；
 * 只有「不用角色、也没设三档」的照旧记下现在这个，对话开始后不跟着默认 Agent 变
 */
export const unpinned = (model: string, cli: string, hasRole: boolean, settings: Settings) =>
  hasRole || isProviderRef(model) || tiersOn(settings.tiers) ? '' : cli

/**
 * 换成列表里的一项。'' 是回到默认；档位、「哪家的哪个模型」都不点名 Agent。
 * 思考强度一律回到新模型的默认：旧的它不一定支持，CLI 会直接报错退出
 */
export function pickModel(ref: string, now: { cli: string; hasRole: boolean }, settings: Settings): ChatRun {
  return { cli: unpinned(ref, now.cli, now.hasRole, settings), model: ref, effort: '' }
}

/** 换用哪个 Agent 跑：它跑得了现在选的那家就只换 Agent，跑不了的模型回到它自己的默认 */
export function pickCli(cli: string, pick: ChatRun, settings: Settings): ChatRun {
  const ref = parseModelRef(pick.model)
  const api = ref.kind === 'provider' ? settings.apis.find((a) => a.id === ref.provider) : undefined
  const keep = !cli || (ref.kind === 'provider' && !!api && canRun(cli, modelProtocols(api, ref.model)))
  return { cli, model: keep ? pick.model : '', effort: keep ? pick.effort : '' }
}

/**
 * 正在用的那个在列表里是哪一项：老对话存的是 Agent + 裸模型名，换成「哪家的哪个模型」才对得上。
 * model 是实际会用的模型（点名了 Agent、没选模型时是它自己的默认）
 */
export function shownRef(pick: ChatRun, run: ChatAgentRun, model: string, settings: Settings): string {
  const kind = parseModelRef(pick.model).kind
  if (kind === 'provider' || kind === 'tier') return pick.model
  if (kind === 'default' && !pick.cli) return ''
  return modelRef(run.api || accountProvider(run.cli), runModelName({ ...run, model }, settings))
}

/** 模型的默认思考强度：CLI 设置里的、模型自己标的，都没有时取中间那档（只看这个模型支持的） */
export function effortDefault(def: CliDefinition, model: string, configured: string) {
  const ids = modelEfforts(def, model).map((e) => e.id)
  if (!ids.length) return ''
  const own = def.models.find((m) => m.id === model)?.defaultEffort
  for (const e of [configured, own, 'medium']) if (e && ids.includes(e)) return e
  return ids[Math.floor(ids.length / 2)]
}

/**
 * 快速模式开不开得了、现在开没开（和服务端 launch-options.ts 的 runFast 同一套规则）：
 * CLI 定义里没有、API 方式、模型列表读到了却没标支持，都开不了，reason 写给悬停提示
 */
export function fastState(def: CliDefinition | undefined, model: string, setting: unknown) {
  const defines = !!def?.options?.some((o) => o.id === 'fast')
  const hit = def?.models.find((m) => m.id === model)
  const available = fastAvailable({
    defines,
    auth: def?.apiMode ? 'api' : undefined,
    model: { known: !!def?.modelsRead && !!hit, fast: hit?.fast },
  })
  const reason = !defines
    ? t('{cli} 没有快速模式', { cli: def?.name ?? '' })
    : def?.apiMode
      ? t('用 API 方式时没有快速通道，账号登录才能开')
      : t('这个模型不支持快速模式')
  return {
    on: effectiveFast(setting, available),
    available,
    reason,
    note: hit?.fast?.note,
  }
}

/** 没点名、也没有别的依据时用哪个 Agent（老界面有几处直接拿默认 Agent，换成这个：启用全局三档以后默认 Agent 不一定是实际用的） */
export const plainCli = (settings: Settings) => agentCli({ cli: '', model: '' }, settings)
