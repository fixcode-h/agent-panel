/**
 * 额度用完、被限流、供应商连不上后自动接上（Agent 模式扩展 1、设计稿 4 期；判定在 shared/quota-resume.ts）。
 *
 * 一轮失败收尾后（run-settle.ts）调 afterFail：按设置先换备用顺序里的下一个马上接着做，
 * 换完了再看能不能「等额度恢复」到点继续。每一步都在对话里写一行（换成了什么、等到几点、为什么没接），
 * 用户事先在设置里打开才会做，默认都关。
 *
 * 换备用只记一条改道（Task.quotaResume.swaps），不动对话自己选的模型、角色和全局三档：下次启动时 convRun / agentRunWith
 * 自己按它换，工作流的节点、派出去的子任务也靠它；用户自己换了模型或点了「换回去」就清掉。
 * 接着做走和「继续执行」按钮同一个接口（/:id/resume）：连带拉起子对话、父计划里恢复等它、工作流从失败的节点接着跑，都不另写一遍。
 * 等的时刻存在对话上（Task.quotaResume.until），面板重启后 arm 时重新排上
 */
import { randomUUID } from 'node:crypto'
import { t } from '../../shared/i18n.ts'
import { flowOver } from '../../shared/flow/index.ts'
import { agentRunWith, convRun } from '../../shared/providers/redirect.ts'
import { defaultAgent, type Agent, type AlertKind, type Settings, type Task } from '../../shared/schema.ts'
import { runKeyOf } from '../../shared/settings.ts'
import { taskDeleted } from '../../shared/task.ts'
import {
  lastInputId,
  switchFailure,
  untilText,
  type QuotaPlan,
  type QuotaResumeState,
  type SwitchFailure,
} from '../../shared/quota-resume.ts'
import { getLimits } from '../cli/extras.ts'
import { detectClis } from '../detect.ts'
import { lastRunAt } from '../exec/run-key.ts'
import { getSettings } from '../settings.ts'
import { taskLog } from './log.ts'
import { log } from '../log.ts'
import {
  brokeText,
  keyText,
  oneLine,
  pickNext,
  spendCapped,
  switched,
  type Broken,
  type SwitchFacts,
} from './quota-switch.ts'
import type { TasksScope } from './scope.ts'

/** 面板写在对话里的一行；warn 是没能接着做、要用户处理的那几句 */
const note = (text: string, warn?: AlertKind): Task['messages'][number] => ({
  id: randomUUID(),
  role: 'system',
  agentId: '',
  step: '',
  text,
  tools: [],
  ...(warn && { alert: { kind: warn, level: 'warn' as const, detail: text } }),
  at: new Date().toISOString(),
})

/** 停在失败上的节点（工作流运行）；对话是 undefined，只看对话自己的报错 */
const failedSteps = (task: Task) =>
  task.mode === 'workflow' ? new Set(task.steps.filter((x) => x.status === 'failed').map((x) => x.id)) : undefined

/** 失败那一刻的样子：哪条要求、哪个节点、用户选的谁、已经临时换到了谁。等的时候变了，就是用户接手了 */
const asOf = (task: Task, fail: SwitchFailure) =>
  JSON.stringify([
    lastInputId(task.messages),
    fail.step,
    task.agentId,
    task.cli,
    task.model,
    task.quotaResume?.swaps ?? [],
  ])

/** 没有接着做的原因 */
function whyStopped(what: string, plan: Extract<QuotaPlan, { type: 'none' }>, skipped: string[]): string {
  if (plan.why === 'max')
    return t('{what}：这条要求之后已经自动接了 {n} 次，不再自动接，请你处理', { what, n: plan.state?.n ?? 0 })
  if (plan.why === 'far') return t('{what}：恢复时间太远，没有自动继续', { what })
  if (plan.why === 'unknown') return t('{what}：不知道什么时候恢复（可能要充值），没有自动继续', { what })
  return skipped.length
    ? t('{what}：备用顺序里没有能接着用的，没有自动继续', { what })
    : t('{what}：备用顺序里的都用过了，没有自动继续', { what })
}

/** detect：测试里换成假的（真的会把每个 CLI 都跑一遍 --version） */
export function createQuotaResume(s: TasksScope, detect: typeof detectClis = detectClis) {
  const timers = new Map<string, ReturnType<typeof setTimeout>>()

  /**
   * 还停在失败上、没人接手的那份：读设置、查用量要等，等的时候用户可能已经自己接着做了（发消息、重试、换模型）
   * 或者删了、点了「解决」不要它了。每次要写之前都再看一次
   */
  const stillFailed = (task: Task | null | undefined): task is Task =>
    !!task &&
    !s.shuttingDown &&
    !s.live.has(task.id) &&
    task.status === 'failed' &&
    !taskDeleted(task) &&
    !task.resolved &&
    !task.imported &&
    !(task.mode === 'workflow' && flowOver(task))

  /** 记下接到哪一步、写一行。对话在这之前被用户接手了就不写，返回 false */
  async function write(
    id: string,
    same: (task: Task) => boolean,
    state: QuotaResumeState | undefined,
    line: string,
    warn?: AlertKind,
  ) {
    const saved = await s.store.edit(id, (task) =>
      stillFailed(task) && same(task)
        ? { ...(state && { quotaResume: state }), messages: [...task.messages, note(line, warn)] }
        : null,
    )
    return !!saved
  }

  /**
   * 走「继续执行」同一个接口，写明是面板自己接的（auto）：不替用户解除「先问用户」这类停点。
   * 没拉起来时把原因写进对话（错误一律显示给用户），返回 false
   */
  async function resume(id: string): Promise<boolean> {
    const res = await s.routes.request(`/${id}/resume`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ auto: true }),
    })
    if (res.ok) return true
    const why = ((await res.json().catch(() => ({}))) as { error?: string }).error ?? String(res.status)
    taskLog(id, '自动继续没能拉起', { error: why })
    // 已经有人把它拉起来了（用户同时点了继续）：不是没接上，不用写
    if (s.live.has(id)) return true
    await write(id, () => true, undefined, t('自动继续没能开始：{error}', { error: why }), 'panel')
    return false
  }

  function schedule(id: string, until: string) {
    clearTimeout(timers.get(id))
    const ms = Math.max(0, Date.parse(until) - Date.now())
    timers.set(
      id,
      setTimeout(
        () => void fire(id, until).catch((e) => log.warn('task', '到点自动继续出错', { task: id, error: e })),
        ms,
      ),
    )
  }

  /** 从对话里起的工作流运行：等的时候没给父对话写失败信（以为到点会接着跑），最后没接上就补上，不然它一直以为还在跑 */
  async function giveUp(id: string) {
    const task = await s.store.get(id)
    if (task?.flowRun && stillFailed(task)) await s.flowRuns.afterTurn(task)
  }

  async function fire(id: string, until: string) {
    timers.delete(id)
    const { waitReset } = (await getSettings()).quotaResume
    const task = await s.store.get(id)
    // 用户已经自己接着做了（重试、发了消息、换了模型）或者删了：这次等待作废
    if (!stillFailed(task) || task.quotaResume?.until !== until) return
    const line = waitReset
      ? t('到了预计恢复的时间，自动继续')
      : t('到了预计恢复的时间，但「到点自动继续」已经关了，没有自动继续')
    const state = { ...task.quotaResume, until: undefined }
    if (!(await write(id, (x) => x.quotaResume?.until === until, state, line))) return
    if (waitReset) taskLog(id, '额度恢复，自动继续')
    if (!waitReset || !(await resume(id))) await giveUp(id)
  }

  /** 这一轮（或失败的那个节点）用的是谁家的哪个模型、什么权限 */
  async function brokenOf(task: Task, step: string, settings: Settings): Promise<Broken | undefined> {
    const agents = await s.deps.agents.list()
    const role = (id: string): Agent | undefined =>
      id ? agents.find((a) => a.id === id) : { ...defaultAgent(), id: '' }
    const agent = role(step ? (task.steps.find((x) => x.id === step)?.agentId ?? '') : task.agentId)
    const ran = lastRunAt(task.id, step)
    if (ran) return { ...ran, permission: agent?.permission }
    // 没登记过（没走到定供应商那一步就失败了）：对话按它自己的选择算，节点算不准就不替它换
    if (step || !agent) return undefined
    const run = convRun(agent, task, settings)
    return { key: runKeyOf(run, settings), cli: run.cli, api: run.api, permission: agent.permission }
  }

  /** 换备用、排等待要看的东西一次取齐；只在额度、限流时查用量：连不上的时候去查，要等到超时 */
  async function gather(run: Broken, fail: SwitchFailure, settings: Settings, capped: string): Promise<SwitchFacts> {
    const [clis, limits] = await Promise.all([
      settings.quotaResume.fallback ? detect() : [],
      fail.kind === 'outage' || run.api ? null : getLimits(run.cli).catch(() => null),
    ])
    return { settings, clis, capped, limits }
  }

  /**
   * 对话、工作流运行这一轮失败收尾后调用。返回有没有接手（换了备用接着跑了，或者排上了到点继续）；
   * 不是这几类失败、设置没开、没得换都是 false，由调用方照常当失败处理
   */
  async function afterFail(id: string): Promise<boolean> {
    const before = await s.store.get(id)
    const fail = stillFailed(before) ? switchFailure(before.messages, failedSteps(before)) : undefined
    if (!before || !fail) return false
    // before 是内存里那一份，等的时候会跟着变：失败那一刻的样子现在就记下来
    const failedAs = asOf(before, fail)
    const same = (x: Task) => {
      const now = switchFailure(x.messages, failedSteps(x))
      return !!now && asOf(x, now) === failedAs
    }
    const settings = await getSettings()
    const { waitReset, fallback, order } = settings.quotaResume
    if (!waitReset && !(fallback && order.length)) return false
    const run = await brokenOf(before, fail.step, settings)
    if (!run) return false
    // 到了全局花费上限：上限那一句自己已经说了怎么办，换一家照样花钱
    const { stop, capped } = await spendCapped(run)
    if (stop) return false
    const x = await gather(run, fail, settings, capped)
    // 查用量要联网、检测 CLI 要起进程：回来时再看一次，用户已经接手的不再替他决定
    const task = await s.store.get(id)
    if (!stillFailed(task) || !same(task)) return false
    const now = Date.now()
    const { plan, skipped } = pickNext(x, {
      run,
      fail,
      input: lastInputId(task.messages),
      state: task.quotaResume,
      now,
    })
    const what = brokeText(fail, run.key, settings)
    if (plan.type === 'none') {
      if (plan.why === 'off') return false
      await write(id, same, plan.state, oneLine([whyStopped(what, plan, skipped), ...skipped]), fail.alert)
      taskLog(id, '失败后没有自动接', { why: plan.why, key: run.key })
      return false
    }
    if (plan.type === 'switch') {
      const { to, ask, state } = switched(x, plan, { run, fail, now })
      const line = oneLine([t('{what}，按备用顺序换成 {to} 接着做', { what, to }), ask, ...skipped])
      if (!(await write(id, same, state, line))) return false
      taskLog(id, '按备用顺序换供应商', { from: run.key, to, why: fail.alert, step: fail.step || undefined })
      return resume(id)
    }
    const time = untilText(plan.until, now)
    const line = plan.known
      ? t('{what}：预计 {time} 恢复，到点自动继续', { what, time })
      : t('{what}：不知道什么时候恢复，{time} 自动再试一次', { what, time })
    if (!(await write(id, same, plan.state, oneLine([line, ...skipped])))) return false
    taskLog(id, '额度用完，等到点继续', { until: plan.state.until })
    schedule(id, plan.state.until!)
    return true
  }

  /**
   * 派出去的子任务失败时：只记改道、写一行，不替它重跑——结果照旧交回派它的 Agent，由它决定重派还是自己做，
   * 之后这个对话里要用那一家的都会换过去。返回附在失败原因后面、给派它的 Agent 看的一句（发给模型的，不翻译），没换是空串
   */
  async function helperFail(id: string, step: string): Promise<string> {
    const before = await s.store.get(id)
    const fail =
      before &&
      switchFailure(
        before.messages.filter((m) => m.step === step),
        new Set([step]),
      )
    const settings = await getSettings()
    const { fallback, order } = settings.quotaResume
    if (!fail || !fallback || !order.length) return ''
    const run = await brokenOf(before, step, settings)
    if (!run) return ''
    const { stop, capped } = await spendCapped(run)
    if (stop) return ''
    const x: SwitchFacts = { settings, clis: await detect(), capped, limits: null }
    let to = ''
    await s.store.edit(id, (task) => {
      // 同时派出去的几个断在同一家上：第一个已经记下改道，后面的不用再记、也不再写一行
      const swaps = task.quotaResume?.swaps
      const moved = agentRunWith({ cli: '', model: run.key }, settings, swaps)
      if (moved.swapped) {
        to = keyText(runKeyOf(moved, settings), settings)
        return null
      }
      const now = Date.now()
      const input = lastInputId(task.messages)
      const { plan } = pickNext(x, { run, fail, input, state: task.quotaResume, now })
      if (plan.type !== 'switch') return null
      const next = switched(x, plan, { run, fail, now })
      to = next.to
      const title = task.steps.find((k) => k.id === step)?.title ?? ''
      const what = brokeText(fail, run.key, settings)
      const line = t('子任务「{title}」：{what}，之后按备用顺序改用 {to}', { title, what, to })
      // 没有替它重跑，不算进「自动接了几次」
      const state = { ...next.state, n: plan.state.n - 1 }
      return { quotaResume: state, messages: [...task.messages, note(oneLine([line, next.ask]))] }
    })
    const entry = s.live.get(id)
    if (to && entry) entry.rev++
    return to && `面板已把 ${keyText(run.key, settings)} 临时换成 ${to}，重派这个子任务会用它。`
  }

  return {
    quotaAfterFail: (id: string): Promise<boolean> =>
      afterFail(id).catch((e) => {
        log.warn('task', '失败后自动接上出错', { task: id, error: (e as Error).message })
        return false
      }),
    quotaHelperFail: (id: string, step: string): Promise<string> =>
      helperFail(id, step).catch((e) => {
        log.warn('task', '子任务失败后换备用出错', { task: id, step, error: (e as Error).message })
        return ''
      }),
    /** 启动后把还在等的对话重新排上（面板重启前排的计时器没了） */
    async armQuota() {
      for (const tk of await s.store.list())
        if (tk.quotaResume?.until && tk.status === 'failed' && !taskDeleted(tk)) schedule(tk.id, tk.quotaResume.until)
    },
    disarmQuota() {
      for (const x of timers.values()) clearTimeout(x)
      timers.clear()
    },
  }
}
