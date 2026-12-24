/**
 * 升级到全局三档（数据迁移 0028，server/migrations/0028-global-tiers.ts 调它）：把「默认 CLI 绑着的那家和它的三档」搬进 `settings.tiers`。
 *
 * 只搬默认 CLI 走 API 的用户：账号登录的老用户不动，没启用全局三档时一切照旧。搬完当场核对——没指定 CLI 的角色、
 * 对话在搬之前和之后算出来的 CLI、供应商、模型、强度、上下文必须一模一样，有一项不一样就不搬（返回 undefined），
 * 用户以后在设置页自己配。CLI 自己的设置原样留着：点名用这个 CLI 的角色还要用，退回旧版本时也靠它
 */
import { apiModelPrefix } from '../accounts.ts'
import { getCli } from '../clis.ts'
import type { Settings, TierSetting } from '../settings-schema.ts'
import { agentRun, cliSettings, defaultCli, runCliSettings } from '../settings.ts'
import { isProviderRef, modelRef } from './ref.ts'
import { autoCli, modelProtocols, type RunSource } from './route.ts'
import { REF_TIERS, tiersOn } from './tiers.ts'

export function liftTiers(settings: Settings): Settings | undefined {
  // 默认 CLI 是用户自己加的、迁移时还没读进来：defaultCli 会退到第一个内置的，照它搬就搬错了
  if (tiersOn(settings.tiers) || !getCli(settings.defaultCli)) return undefined
  const cli = defaultCli(settings)
  const cs = cliSettings(settings, cli)
  const api = settings.apis.find((a) => a.id === cs.api?.id)
  if (!api?.models.length || !cs.api) return undefined
  const prefix = apiModelPrefix(getCli(cli)?.auth, cs.api)
  const nameOf = (model: string) => {
    const m = agentRun({ cli, model }, settings).model
    return prefix && m.startsWith(prefix) ? m.slice(prefix.length) : m
  }
  const refOf = (model: string) => modelRef(api.id, nameOf(model))
  const own = settings.clis[cli]?.tiers
  const tier = (t: (typeof REF_TIERS)[number]): TierSetting => ({
    model: refOf(`@${t}`),
    effort: own?.[t]?.effort ?? '',
    context: own?.[t]?.context ?? 0,
    maxOutput: own?.[t]?.maxOutput ?? 0,
  })
  const tiers = {
    high: tier('high'),
    medium: tier('medium'),
    low: tier('low'),
    // 默认模型写的是档位就照抄；是具体模型、或者空着（API 方式下是列表第一个）就写成那家的那个
    defaultModel: /^@(high|medium|low)$/.test(cs.defaultModel) ? cs.defaultModel : refOf(''),
  }
  // 按协议自动配到的不是现在用的这个 CLI（例如用 Command Code 跑 DeepSeek）：在供应商上点名，免得升级后换了 CLI
  const named = REF_TIERS.every((t) => autoCli(modelProtocols(api, nameOf(`@${t}`)))?.cli === cli) ? {} : { cli }
  const next: Settings = {
    ...settings,
    tiers,
    apis: settings.apis.map((a) => (a.id === api.id ? { ...a, ...named } : a)),
  }
  const same = ['', '@high', '@medium', '@low'].every((model) => sameRun({ cli: '', model }, settings, next))
  return same ? next : undefined
}

/** 同一个来源在两份设置下跑起来是不是一回事 */
export function sameRun(a: RunSource & { effort?: string }, before: Settings, after: Settings) {
  const look = (s: Settings) => {
    const run = agentRun(a, s)
    const cs = runCliSettings(s, run)
    const t = run.tier && cs.tiers[run.tier.id]
    return JSON.stringify([
      run.cli,
      run.api,
      run.model,
      run.effort,
      run.problem,
      cs.api?.protocol,
      cs.api?.baseUrl,
      t?.context,
      t?.maxOutput,
    ])
  }
  return look(before) === look(after)
}

/**
 * 启用全局三档那一刻（迁移、或用户第一次在设置页填三档），已有对话要不要钉在原来的 CLI 上：
 * 会话开在别的 CLI 里的对话，启用后下一条消息会换到新的供应商、开新会话——用户没说要换这个对话。
 * 返回要写进 task.cli 的值，空串是不用动。source 传 withTaskModel 算出来的（带 autoCli）
 */
export function pinnedCli(source: RunSource & { effort?: string }, before: Settings, after: Settings): string {
  if (!source.autoCli || !source.cli || isProviderRef(source.model)) return ''
  return sameRun(source, before, after) ? '' : source.cli
}
