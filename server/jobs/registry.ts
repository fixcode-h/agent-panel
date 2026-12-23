/**
 * 后台作业注册表（ADR 0075）：面板和插件里能跑一阵子的事都在这登记，侧栏底部一处看全、看日志、取消。
 * 以前每类各管各的（UE 编译和安装挂在 globalThis 上防插件热升级丢表、模型下载各页轮询、文件索引自己推），
 * 用户不知道后台在跑什么，也没法统一取消。表放在面板进程里：插件升级重新加载也不丢。
 *
 * 状态有变化就推一次整份（停手 200 毫秒合并），页面不轮询。日志在内存里留最近 MAX_LINES 行，按行号增量取
 */
import { t } from '../../shared/i18n.ts'
import type { BgJob, BgJobLog } from '../../shared/jobs/types.ts'
import { log } from '../log.ts'
import { signalPages } from '../page-events.ts'

const MAX_LINES = 4000
/** 结束了的留这么多条，再多丢最早的 */
const KEEP_DONE = 30
const PUSH_MS = 200
/** 面板要重启、用户又不想等：叫停以后最多等作业收尾这么久 */
const STOP_MS = 8000

export interface JobStart {
  /** panel 或插件 id */
  source: string
  projectId?: string
  /** 哪个小工具起的：从「后台任务」能点过去看 */
  tool?: string
  kind: string
  title: string
  /** 给了就能取消：取消时调它（停子进程、断下载），作业由调用方照常 end */
  cancel?: () => void | Promise<void>
  /**
   * 面板马上要重启（用户不等它做完就更新）时怎么停；不给就按取消来。
   * 重启后自己会接着做、或者下了一半的留着能续的给这个，免得当成用户不要了
   */
  beforeRestart?: () => void | Promise<void>
}

export interface JobHandle {
  id: string
  /** 追加日志（多行按换行拆） */
  log(text: string): void
  /** 更新进度和当前步骤 */
  progress(p: { phase?: string; done?: number; total?: number }): void
  /** 做到一半能不能取消变了：不给 cancel 就是停不下来，why 写原因（代替「取消」显示） */
  cancelable(cancel?: JobStart['cancel'], why?: string): void
  /** 结束：ok 为 false 时 info 是原因。从「后台任务」取消的会记成 canceled；在自己页面上取消的传 'canceled' */
  end(ok: boolean | 'canceled', info?: string): void
  /** 用户点了取消 */
  readonly canceled: boolean
}

interface Entry {
  job: BgJob
  lines: string[]
  /** 被丢掉的行数（行号从 0 一直往上数） */
  base: number
  cancel?: JobStart['cancel']
  beforeRestart?: JobStart['beforeRestart']
  canceled?: boolean
  /** 等它结束的（重启前叫停要等收尾） */
  onEnd: (() => void)[]
}

const jobs = new Map<string, Entry>() // 模块状态：运行时，面板重启后跑着的作业也没了
const listeners = new Set<(list: BgJob[]) => void>() // 模块状态：会话，订阅方自己撤
let pushTimer: ReturnType<typeof setTimeout> | undefined // 模块状态：运行时，合并推送的定时器
let seq = 0 // 模块状态：运行时，作业编号计数，重启从 0 数（编号带时间前缀不会撞）

/** 还在跑的：更新、重启面板前列给用户 */
export const runningJobs = () => listJobs().filter((j) => j.status === 'running')

export const listJobs = (f: { projectId?: string; source?: string } = {}) =>
  [...jobs.values()]
    .map((e) => e.job)
    .filter((j) => (!f.projectId || j.projectId === f.projectId) && (!f.source || j.source === f.source))

function changed() {
  if (pushTimer) return
  pushTimer = setTimeout(() => {
    pushTimer = undefined
    const list = listJobs()
    signalPages({ type: 'bg-jobs', jobs: list })
    for (const l of listeners) l(list)
  }, PUSH_MS)
  pushTimer.unref?.()
}

/** 订阅整份变化（插件自己的页面要跟着显示时用）；返回撤掉的函数 */
export function onJobs(fn: (list: BgJob[]) => void) {
  listeners.add(fn)
  return () => void listeners.delete(fn)
}

function trimDone() {
  const done = [...jobs.values()].filter((e) => e.job.status !== 'running')
  for (const e of done.slice(0, Math.max(0, done.length - KEEP_DONE))) jobs.delete(e.job.id)
}

export function startJob(o: JobStart): JobHandle {
  const id = `${Date.now().toString(36)}-${(++seq).toString(36)}`
  const e: Entry = {
    job: {
      id,
      source: o.source,
      ...(o.projectId ? { projectId: o.projectId } : {}),
      ...(o.tool ? { tool: o.tool } : {}),
      kind: o.kind,
      title: o.title,
      status: 'running',
      startedAt: Date.now(),
      cancelable: !!o.cancel,
      lines: 0,
    },
    lines: [],
    base: 0,
    cancel: o.cancel,
    beforeRestart: o.beforeRestart,
    onEnd: [],
  }
  jobs.set(id, e)
  trimDone()
  changed()
  return {
    id,
    log(text) {
      for (const line of text.split(/\r?\n/)) if (line.trim()) e.lines.push(line)
      if (e.lines.length > MAX_LINES) {
        const drop = e.lines.length - MAX_LINES
        e.lines.splice(0, drop)
        e.base += drop
      }
      // 行数变了不推：日志一秒几百行，页面看日志时自己按行号取
      e.job.lines = e.base + e.lines.length
    },
    progress(p) {
      Object.assign(e.job, p)
      changed()
    },
    cancelable(cancel, why) {
      e.cancel = cancel
      e.job.cancelable = !!cancel && !e.canceled
      e.job.noCancel = cancel ? undefined : why
      changed()
    },
    end(ok, info) {
      if (e.job.status !== 'running') return
      e.job.status = e.canceled || ok === 'canceled' ? 'canceled' : ok ? 'done' : 'failed'
      e.job.endedAt = Date.now()
      e.job.cancelable = false
      e.job.noCancel = undefined
      if (info) e.job.info = info
      changed()
      for (const fn of e.onEnd) fn()
    },
    get canceled() {
      return !!e.canceled
    },
  }
}

export function jobLog(id: string, from = 0): BgJobLog | undefined {
  const e = jobs.get(id)
  if (!e) return undefined
  const start = Math.max(0, from - e.base)
  return {
    lines: e.lines.slice(start),
    next: e.base + e.lines.length,
    ...(from < e.base ? { dropped: true } : {}),
  }
}

/** 取消。不行时 info 是给用户看的一句中文（会原样弹出来，插件也直接用）：没停下来的可以再点一次 */
export async function cancelJob(id: string): Promise<{ ok: boolean; info: string }> {
  const e = jobs.get(id)
  if (!e) return { ok: false, info: t('没有这条作业（可能面板重启过）') }
  if (e.job.status !== 'running') return { ok: false, info: t('这条作业已经结束了') }
  if (!e.cancel)
    return {
      ok: false,
      info: e.job.noCancel ? t('现在不能取消：{why}', { why: e.job.noCancel }) : t('这条作业不能取消'),
    }
  e.canceled = true
  e.job.cancelable = false
  changed()
  try {
    await e.cancel()
  } catch (err) {
    // 停的时候出错（结束不了进程、连不上服务器）：它还在跑，不能记成已取消，「取消」也要还给用户
    if (e.job.status === 'running') {
      e.canceled = false
      e.job.cancelable = !!e.cancel
      changed()
    }
    log.warn('jobs', '取消后台任务失败', { id, title: e.job.title, error: (err as Error).message })
    return { ok: false, info: t('没能取消，可以再试一次：{why}', { why: (err as Error).message }) }
  }
  return { ok: true, info: '' }
}

/**
 * 面板马上要重启、用户不等了：能停的都叫停，等它们收尾（断开服务器、存下进度）再返回。
 * 停不下来的（没给取消办法的）不等，跟着面板一起断；收尾太久的也不等
 */
export async function stopJobsForRestart(waitMs = STOP_MS) {
  const stops = [...jobs.values()]
    .filter((e) => e.job.status === 'running')
    .map(async (e) => {
      const stop = e.beforeRestart ?? e.cancel
      if (!stop) return
      const ended = new Promise<void>((r) => e.onEnd.push(r))
      if (!e.beforeRestart) e.canceled = true
      e.job.cancelable = false
      await stop()
      await ended
    })
  if (!stops.length) return
  changed()
  let timer: NodeJS.Timeout | undefined
  await Promise.race([Promise.allSettled(stops), new Promise((r) => (timer = setTimeout(r, waitMs)))])
  clearTimeout(timer)
}

/** 清掉已经结束的（侧栏列表「清除已结束」） */
export function clearEnded() {
  for (const [id, e] of jobs) if (e.job.status !== 'running') jobs.delete(id)
  changed()
}

/**
 * 已经有自己状态对象的作业（模型下载、本机生图安装……）登记进来：不改它们原来的状态和接口，
 * 每秒按 read() 同步一次阶段和进度（变了才推），阶段换了顺手记一行日志；work 结束时收尾（失败把原因放 info）
 */
export function followJob(
  o: JobStart,
  work: Promise<unknown>,
  read: () => { phase?: string; done?: number; total?: number },
): JobHandle {
  const h = startJob(o)
  let last = ''
  let phase = ''
  const sync = () => {
    const p = read()
    if (p.phase && p.phase !== phase) h.log((phase = p.phase))
    const key = JSON.stringify(p)
    if (key === last) return
    last = key
    h.progress(p)
  }
  sync()
  const timer = setInterval(sync, 1000)
  timer.unref?.()
  work.then(
    () => {
      clearInterval(timer)
      sync()
      h.end(true)
    },
    (e: unknown) => {
      clearInterval(timer)
      sync()
      const msg = e instanceof Error ? e.message : String(e)
      h.log(msg)
      h.end(false, msg)
    },
  )
  return h
}
