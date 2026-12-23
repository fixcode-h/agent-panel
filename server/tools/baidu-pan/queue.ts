/**
 * 「百度网盘下载」的队列：普通账号一次只下一个（BaiduPCS-Go 的说明里写明普通账号多开会被限到几乎为 0），
 * 超级会员同时两个。「夜里下」的只在时段里开新任务，已经在下的不掐断。任务存盘，重启面板后接着排。
 */
import { randomUUID } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { t } from '../../../shared/i18n.ts'
import { untilNight } from '../../../shared/tools/baidu-pan/night.ts'
import { PanCliError } from '../../../shared/tools/baidu-pan/output.ts'
import type { PanJob } from '../../../shared/tools/baidu-pan/schema.ts'
import { startJob } from '../../jobs/registry.ts'
import { log } from '../../log.ts'
import { runJob, stageDir } from './download.ts'
import { checkAccount, currentAccount, push, setAccount } from './state.ts'
import { panState, savePanState } from './store.ts'

/** 结束了的记录最多留几条 */
const KEEP = 100
/** 百度说「还有别的转存在跑」时隔多久再试（官方文档写约 5 分钟） */
const BUSY_MS = 5 * 60_000
/** 面板要重启时整队先停这么久：不在正要关掉的时候又开起来；没重启成的话，过了这阵接着排 */
const HOLD_MS = 60_000
/** 定时器最长隔这么久醒一次：电脑睡眠、改系统时间后，一次睡到底会错过时段 */
const MAX_NAP_MS = 10 * 60_000

const running = new Map<string, AbortController>() // 模块状态：会话，正在跑的任务的取消开关
let timer: NodeJS.Timeout | undefined // 模块状态：会话，等夜里或等百度空出来的定时器
let holdUntil = 0 // 模块状态：会话，面板要重启，这之前不开新的

const active = (j: PanJob) => j.status === 'saving' || j.status === 'downloading'

export async function findJob(id: string) {
  return (await panState()).jobs.find((j) => j.id === id)
}

async function changed() {
  push()
  await savePanState()
}

/** 看看能不能开下一个；没有能开的就定个时间再看 */
export async function kick() {
  if (timer) clearTimeout(timer)
  timer = undefined
  const { jobs, settings } = await panState()
  const now = new Date()
  const waiting = jobs.filter((j) => j.status === 'waiting' && !running.has(j.id))
  if (!waiting.length) return
  if (now.getTime() < holdUntil) return nap(holdUntil - now.getTime())
  const acc = currentAccount()
  // 没登录时整队停着，登录后会再叫一次；只是没连上百度的，过一会儿自己再查
  if (acc.state !== 'in') {
    if (acc.state === 'error') nap(BUSY_MS, true)
    return
  }
  const limit = acc.vip === 'svip' ? 2 : 1
  const waitOf = (j: PanJob) =>
    Math.max(j.when === 'night' ? untilNight(now, settings.night) : 0, (j.notBefore ?? 0) - now.getTime())
  for (const j of waiting.sort((a, b) => a.createdAt - b.createdAt)) {
    if (running.size >= limit) return // 有任务结束时会再叫一次
    if (waitOf(j) <= 0) void run(j)
  }
  const rest = waiting.filter((j) => !running.has(j.id)).map(waitOf)
  if (rest.length) nap(Math.min(...rest))
}

function nap(ms: number, recheck = false) {
  if (timer) clearTimeout(timer)
  timer = setTimeout(
    () => void (recheck ? checkAccount(true) : Promise.resolve()).then(kick),
    Math.max(1_000, Math.min(ms, MAX_NAP_MS)),
  )
  timer.unref?.()
}

async function run(job: PanJob) {
  const ac = new AbortController()
  let restarting = false
  running.set(job.id, ac)
  job.error = undefined
  job.notBefore = undefined
  job.startedAt ??= Date.now()
  // 侧栏底部的后台任务里也能看到、能取消（ADR 0075）
  const bg = startJob({
    source: 'panel',
    tool: 'baidu-pan',
    kind: 'download',
    title: job.title,
    cancel: () => ac.abort(),
    // 任务是存盘的，重启后会接着排：当成取消的话就再也不下了
    beforeRestart: () => {
      restarting = true
      holdUntil = Date.now() + HOLD_MS
      ac.abort()
    },
  })
  const phase = () => (job.status === 'saving' ? t('转存到网盘') : t('下载中'))
  try {
    await runJob(job, {
      signal: ac.signal,
      changed,
      progress: () => {
        push(false)
        bg.progress({ phase: phase(), ...(job.total && !job.blind ? { done: job.received, total: job.total } : {}) })
      },
    })
    job.status = 'done'
    job.endedAt = Date.now()
    bg.end(true)
  } catch (e) {
    const msg = (e as Error).message || String(e)
    if (restarting) job.status = 'waiting'
    else if (ac.signal.aborted) {
      job.status = 'cancelled'
      job.endedAt = Date.now()
    } else if (e instanceof PanCliError && e.kind === 'auth') {
      job.status = 'waiting'
      job.error = t('百度的授权失效了，重新授权后会接着下')
      setAccount({ state: e.authUrl ? 'pending' : 'out', authUrl: e.authUrl, message: e.message })
    } else if (e instanceof PanCliError && e.kind === 'busy') {
      job.status = 'waiting'
      job.notBefore = Date.now() + BUSY_MS
      job.error = t('{reason}，5 分钟后自动再试', { reason: e.message })
    } else {
      job.status = 'failed'
      job.error = msg
      job.endedAt = Date.now()
      log.warn('baidu-pan', '下载失败', { job: job.id, error: msg })
    }
    bg.end(ac.signal.aborted ? 'canceled' : false, job.error)
  } finally {
    running.delete(job.id)
    await changed()
    void kick()
  }
}

export async function addJob(j: Omit<PanJob, 'id' | 'status' | 'received' | 'finished' | 'outputs' | 'createdAt'>) {
  const s = await panState()
  const job: PanJob = {
    ...j,
    id: randomUUID(),
    status: 'waiting',
    received: 0,
    finished: [],
    outputs: [],
    createdAt: Date.now(),
  }
  s.jobs.push(job)
  // 超过上限时从最早结束的开始丢
  const ended = s.jobs.filter((x) => x.endedAt).sort((a, b) => a.endedAt! - b.endedAt!)
  for (const x of ended.slice(0, Math.max(0, ended.length - KEEP))) s.jobs.splice(s.jobs.indexOf(x), 1)
  await changed()
  void kick()
  return job
}

/** 重试：转存过的、下好的都不重来 */
export async function retryJob(job: PanJob) {
  if (active(job) || job.status === 'waiting') return
  job.status = 'waiting'
  job.when = 'now'
  job.error = undefined
  job.endedAt = undefined
  job.received = 0
  await changed()
  void kick()
}

/** 不等夜里了，现在就下 */
export async function startNow(job: PanJob) {
  if (job.status !== 'waiting') return
  job.when = 'now'
  job.notBefore = undefined
  await changed()
  void kick()
}

export async function cancelJob(job: PanJob) {
  const ac = running.get(job.id)
  if (ac) return ac.abort() // 收尾在 run 里，状态也由它改
  if (job.status !== 'waiting') return
  job.status = 'cancelled'
  job.error = undefined
  job.endedAt = Date.now()
  await changed()
}

/** 从记录里移掉，不删文件；正在跑的先取消 */
export async function removeJob(job: PanJob) {
  const s = await panState()
  running.get(job.id)?.abort()
  s.jobs = s.jobs.filter((x) => x.id !== job.id)
  await changed()
}

/** 清空结束了的记录，不删文件 */
export async function clearEnded() {
  const s = await panState()
  s.jobs = s.jobs.filter((x) => !x.endedAt)
  await changed()
}

/** 面板启动时：上次没跑完的重新排队；没有等着的任务就什么都不做，不起 bdpan */
export async function resumeBaiduPan() {
  const { jobs } = await panState()
  const cut = jobs.filter(active)
  for (const j of cut) {
    j.status = 'waiting'
    j.error = undefined
    await rm(stageDir(j), { recursive: true, force: true }).catch((e: Error) =>
      log.warn('baidu-pan', '清理上次的临时目录失败', { error: e.message }),
    )
  }
  if (cut.length) await savePanState()
  if (!jobs.some((j) => j.status === 'waiting')) return
  await checkAccount(true)
  await kick()
}
