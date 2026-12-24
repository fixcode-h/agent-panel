/**
 * 换程序文件、重启面板之前，等手上的事做完：正在执行的任务，和正在跑的后台作业（下载、部署、编译……，ADR 0075）。
 * 重启会让它们断在半路，所以默认都等；用户点了「强制更新」才停掉它们马上换
 */
import type { AppUpdateJob } from '../../shared/version.ts'
import { t } from '../../shared/i18n.ts'
import { externalBusy } from '../external/jobs.ts'
import { recordInterrupted, type InterruptedEntry } from '../interrupted.ts'
import { runningJobs, stopJobsForRestart } from '../jobs/registry.ts'
import { log } from '../log.ts'

/** force：用户点了「强制更新」，停掉正在执行的任务和后台作业后不再等 */
export type UpdateJob = AppUpdateJob & { force?: boolean }

export interface WaitDeps {
  /** 正在执行的任务数 */
  running: () => number
  /** 停掉所有正在执行的 CLI：用户点「强制更新」时用 */
  stopAll: () => Promise<void>
  /** 正在执行的任务和它正在做的节点：强制更新打断它们之前记下来 */
  interrupted: () => InterruptedEntry[] | Promise<InterruptedEntry[]>
}

/**
 * 强制更新：先记下被打断的任务再停 CLI，新版本启动后据此问用户要不要继续。
 * 记录失败也照常停：最多丢一次「接着跑」的提示，不能因为写文件失败就不更新
 */
export async function stopForUpdate(job: { phase: string }, deps: Omit<WaitDeps, 'running'>) {
  if (runningJobs().length) {
    job.phase = t('正在停下后台任务…')
    // 要在停 CLI 之前：stopAll 会把面板起的进程全杀掉，作业来不及断开服务器、存下进度，会被记成失败
    await stopJobsForRestart()
  }
  job.phase = t('正在停止正在执行的任务…')
  // 名单可能要从任务文件里读（见 tasksApi 的 interruptedTasks）：读不出来也照常停 CLI
  const list = await Promise.resolve(deps.interrupted()).catch(() => [] as InterruptedEntry[])
  await recordInterrupted(list).catch((e) => log.warn('update', '记录被打断的任务失败', e))
  await deps.stopAll()
}

/** 在等什么：只有任务时沿用原来的说法，有后台作业时分开写，用户看得出要去哪里看 */
function waitingText(tasks: number, jobs: number) {
  if (!jobs) return t('等待任务结束（还有 {n} 个）', { n: tasks })
  if (!tasks) return t('等待后台任务结束（还有 {n} 个）', { n: jobs })
  return t('等待任务结束（还有 {n} 个），后台任务还有 {m} 个', { n: tasks, m: jobs })
}

/** 等任务和后台作业都结束；用户点了「强制更新」就停掉它们。onWait 在要等的时候调一次 */
export async function waitIdle(job: UpdateJob, deps: WaitDeps, onWait?: () => void) {
  // 面板外的 Agent 正在跑的调用也算：重启会把它断在半路，那边只能回「做没做完不确定」
  const left = () => ({ tasks: deps.running(), jobs: runningJobs().length + externalBusy() })
  let now = left()
  if (!now.tasks && !now.jobs) return
  onWait?.()
  job.waiting = true
  while (now.tasks || now.jobs) {
    if (job.force) {
      await stopForUpdate(job, deps)
      break
    }
    job.phase = waitingText(now.tasks, now.jobs)
    // 等着也算有进展：任务数在变、用户还在看着，这段时间不能算卡住
    job.updatedAt = new Date().toISOString()
    await new Promise((r) => setTimeout(r, 1000))
    now = left()
  }
  job.waiting = false
}

/** 正在跑的后台作业叫什么：几句话里要点名，太多了只写前三个 */
export function jobNames() {
  const all = runningJobs().map((j) => j.title)
  const names = all.slice(0, 3).join(t('、'))
  return all.length > 3 ? t('{names} 等 {n} 个', { names, n: all.length }) : names
}

/** 留时间让页面拿到「完成」再重启。换文件的几秒里又开始的后台作业也停好，不硬断 */
export function restartSoon(restart: () => unknown) {
  setTimeout(() => void stopJobsForRestart().then(restart), 800)
}
