/**
 * 小工具里分几步做的事（frp 部署 / 同步 / 下载、程序走代理的装 / 卸）：每个工具一份，同一时间只跑一个。
 * 登记进面板的后台作业（ADR 0075），侧栏「后台任务」里看得到、能取消、能点到工具页；工具页自己照步骤显示。
 *
 * 取消靠 signal：work 里等的每一件事都要接住它（传下去，或用 abortable 包一层），取消后马上结束，作业才放得开。
 * 有的步骤交出去就停不下来（已经在装驱动），在步骤上写 noCancel：走到这一步起不给取消，页面显示原因。
 */
import type { StepJob, ToolStep } from '../../shared/tools/step-job.ts'
import { startJob, type JobHandle } from '../jobs/registry.ts'
import { log } from '../log.ts'

export interface StepDef extends Pick<ToolStep, 'id' | 'title'> {
  /** 走到这一步就停不下来的原因 */
  noCancel?: string
}

export type StepPatch = (id: string, patch: Partial<ToolStep>, now?: boolean) => void

export function stepJobs<K extends string>(o: {
  /** 小工具的 id（#/tools/<id>），也是日志里写的来源 */
  tool: string
  /** 「后台任务」里显示的标题 */
  title: (kind: K) => string
  /** 已经有一个在跑时的报错 */
  busy: () => string
  /** 状态变了推给页面；now 为 false 是进度这类高频的 */
  push: (now?: boolean) => void
  /** 做成了就收起来：页面上有别的地方显示结果时用 */
  dropDone?: boolean
}) {
  let job: StepJob<K> | null = null
  let running: {
    stop: AbortController
    done: Promise<void>
    bg: JobHandle
    locks: Map<string, string | undefined>
  } | null = null

  /** 正在跑的那一步写进后台作业 */
  function mirror(s: ToolStep) {
    const known = s.percent !== undefined && s.percent >= 0
    running?.bg.progress({ phase: s.title, done: known ? s.percent : undefined, total: known ? 100 : undefined })
  }

  /** 改一步的状态；进入 run 时把前面还在 run 的标成 ok */
  const step: StepPatch = (id, patch, now = true) => {
    const s = job?.steps.find((x) => x.id === id)
    if (!job || !s) return
    const entered = patch.state === 'run' && s.state !== 'run'
    if (patch.state === 'run') for (const x of job.steps) if (x !== s && x.state === 'run') x.state = 'ok'
    if (patch.detail && patch.detail !== s.detail) running?.bg.log(`${s.title}：${patch.detail}`)
    else if (entered) running?.bg.log(s.title)
    Object.assign(s, patch)
    if (entered && running) {
      const why = running.locks.get(id) ?? ''
      if (why !== job.noCancel) running.bg.cancelable(why ? undefined : cancel, why)
      job.noCancel = why
    }
    if (s.state === 'run') mirror(s)
    o.push(now)
  }

  function end(kind: K, error = '') {
    if (!job || !running) return
    const { stop, bg } = running
    running = null
    job.running = false
    job.noCancel = ''
    job.error = error
    job.endedAt = Date.now()
    for (const s of job.steps) {
      if (s.state === 'run') s.state = error ? 'fail' : 'ok'
      if (error && s.state === 'wait') s.state = 'skip'
    }
    if (error) {
      bg.log(error)
      if (stop.signal.aborted) log.info(o.tool, '作业已取消', { kind })
      else log.warn(o.tool, '作业没有完成', { kind, error })
    }
    bg.end(!error || (stop.signal.aborted ? 'canceled' : false), error || undefined)
    if (!error && o.dropDone) job = null
    o.push()
  }

  /** 跑一个：已经有在跑的就报错。马上返回，出错写在作业上（页面显示），不抛给调用方 */
  function run(kind: K, steps: StepDef[], work: (signal: AbortSignal) => Promise<void>) {
    if (job?.running) throw new Error(o.busy())
    job = {
      kind,
      steps: steps.map(({ id, title }) => ({ id, title, state: 'wait', detail: '' })),
      running: true,
      noCancel: '',
      error: '',
      startedAt: Date.now(),
    }
    const stop = new AbortController()
    const bg = startJob({ source: 'panel', tool: o.tool, kind, title: o.title(kind), cancel })
    // 先记上再开始：work 一上来就会改步骤
    running = { stop, done: Promise.resolve(), bg, locks: new Map(steps.map((s) => [s.id, s.noCancel])) }
    o.push()
    running.done = work(stop.signal).then(
      () => end(kind),
      (e: Error) => end(kind, e.message || String(e)),
    )
  }

  /** 取消正在跑的，等它收完尾；没有在跑的什么都不做，停不下来的报原因 */
  async function cancel() {
    const r = running
    if (!r) return
    if (job?.noCancel) throw new Error(job.noCancel)
    r.stop.abort()
    await r.done
  }

  /** 收起结束了的 */
  function clear() {
    if (job?.running) return
    job = null
    o.push()
  }

  return { current: () => job, run, step, cancel, clear }
}
