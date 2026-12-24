/**
 * 一轮失败后换哪个备用、写给用户的那一行怎么写（规则在 shared/quota-resume.ts，执行在 quota-resume.ts）。
 * 对话这一轮、工作流的节点、派出去的子任务都用这一份：同一件事不会三处三个说法，也不会一处认得出没装、另一处照样换过去
 */
import { alertInfo } from '../../shared/alerts.ts'
import { t } from '../../shared/i18n.ts'
import { losesAsk } from '../../shared/providers/consent.ts'
import { cliMissingText, problemText, providerName } from '../../shared/providers/problem.ts'
import { bareModel, keyProvider } from '../../shared/providers/ref.ts'
import {
  addSwap,
  planQuotaResume,
  type QuotaFallback,
  type QuotaPlan,
  type QuotaResumeState,
  type SwitchFailure,
} from '../../shared/quota-resume.ts'
import { refText } from '../../shared/providers/view.ts'
import type { CliLimits, CliStatus, Settings } from '../../shared/schema.ts'
import { agentRun, runKeyOf } from '../../shared/settings.ts'
import { apiNotReady } from '../exec/api-ready.ts'
import type { RunAt } from '../exec/run-key.ts'
import { spendBlocked } from '../usage/cap.ts'

/** 出问题的那次运行：谁家的哪个模型、用哪个 CLI 跑的、角色自己定的权限档 */
export type Broken = Pick<RunAt, 'key' | 'cli' | 'api'> & { permission?: string }

/** 「Kimi · kimi-k3」：哪家的哪个模型，从运行的键算。老写法（只有 CLI 和模型名）也写得出是哪家 */
export function keyText(key: string, settings: Settings): string {
  const model = bareModel(key)
  const who = providerName(keyProvider(key), settings)
  const name = model === '*' ? t('默认模型') : model
  return who ? `${who} · ${name}` : name
}

/** 出了什么事：故障说哪一家（整家都不通），额度、限流说到模型（同一家别的模型可能还能用） */
export function brokeText(fail: SwitchFailure, key: string, settings: Settings): string {
  const who = keyText(key, settings)
  if (fail.kind === 'quota') return t('{who} 额度用完', { who })
  if (fail.kind === 'rate_limit') return t('{who} 被限流', { who })
  const code = fail.alert === 'gateway' || fail.alert === 'cli_exit' ? /\b5\d\d\b/.exec(fail.detail)?.[0] : ''
  return t('{who} 连不上（{why}）', {
    who: providerName(keyProvider(key), settings) || who,
    why: code || alertInfo(fail.alert).title,
  })
}

export interface SwitchFacts {
  settings: Settings
  /** 这台机器上各 CLI 装没装 */
  clis: CliStatus[]
  /** 到了全局花费上限：走供应商的备用一个都不能用，值是说给用户的原因 */
  capped: string
  limits: CliLimits | null
}

/** 这一轮的问题是不是到了全局花费上限：是的话换一家照样花钱，不换（用账号跑的不受它管，capped 只用来排除备用） */
export async function spendCapped(run: Pick<Broken, 'api'>): Promise<{ stop: boolean; capped: string }> {
  // 问的是「现在走供应商还让不让跑」，和是哪一家没关系；用账号跑的也要问，备用里可能有走供应商的
  const capped = await spendBlocked(run.api || '*')
  return { stop: !!run.api && !!capped, capped }
}

/** 这一项备用现在为什么不能用；能用是空串 */
function whyNot(f: QuotaFallback, x: SwitchFacts): string {
  const run = agentRun(f, x.settings)
  if (run.problem) return problemText(run.problem, x.settings)
  if (run.api && x.capped) return x.capped
  // 密钥没填、解不开的换过去也是停在报错上，而且对话已经改道，再也轮不到排在后面能用的那几个
  const keyless = apiNotReady(run, x.settings)
  if (keyless) return keyless
  const ready = x.clis.filter((c) => c.installed && c.enabled).map((c) => c.id)
  const st = x.clis.find((c) => c.id === run.cli)
  if (st?.installed && st.enabled) return ''
  return cliMissingText(run.route, x.settings, st?.installed ? 'off' : 'missing', ready)
}

/**
 * 按备用顺序定下一步。skipped 是排在前面、但现在用不了的几项：不说明白的话，用户只看到面板跳过了他排在第一的那个
 */
export function pickNext(
  x: SwitchFacts,
  o: { run: Broken; fail: SwitchFailure; input: string; state?: QuotaResumeState; now: number },
): { plan: QuotaPlan; skipped: string[] } {
  const { settings } = x
  const keyOf = (f: QuotaFallback) => runKeyOf(agentRun(f, settings), settings)
  const skipped: string[] = []
  const plan = planQuotaResume({
    settings: settings.quotaResume,
    kind: o.fail.kind,
    detail: o.fail.detail,
    current: { cli: o.run.cli, model: bareModel(o.run.key) },
    keys: { current: o.run.key, of: keyOf },
    input: o.input,
    state: o.state,
    limits: x.limits,
    now: o.now,
    usable: (f) => {
      const why = whyNot(f, x)
      // 供应商删了的，运行的键已经落到默认 CLI 上，按原来的写法叫它
      if (why)
        skipped.push(
          t('跳过了 {name}：{why}', { name: refText(f.model, settings) || keyText(keyOf(f), settings), why }),
        )
      return !why
    },
  })
  return { plan, skipped }
}

/** 换过去的那个叫什么、换了以后还问不问用户；state 里已经记上了这条改道，下次启动按它换 */
export function switched(
  x: SwitchFacts,
  plan: Extract<QuotaPlan, { type: 'switch' }>,
  o: { run: Broken; fail: SwitchFailure; now: number },
) {
  const { settings } = x
  const { permission } = o.run
  const at = new Date(o.now).toISOString()
  return {
    to: keyText(runKeyOf(agentRun(plan.to, settings), settings), settings),
    // 只有原来会问、换过去不问的才说：选的是模型，用户不一定知道连确认也一起换掉了
    ask: losesAsk({ cli: o.run.cli, model: '', permission }, { ...plan.to, permission }, settings)
      ? t('换过去之后执行命令前不会问你')
      : '',
    state: {
      ...plan.state,
      swaps: addSwap(plan.state.swaps, { kind: o.fail.kind, key: o.run.key, to: plan.to, at }),
    } satisfies QuotaResumeState,
  }
}

/** 几句话拼成一行 */
export const oneLine = (parts: string[]) => parts.filter(Boolean).join(t('。'))
