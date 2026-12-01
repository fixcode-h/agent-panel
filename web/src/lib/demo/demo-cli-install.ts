/**
 * 演示版的原生版安装（CliSpec.native.release，例如 Claude Code）：照正式版的步骤逐步出日志和下载进度，
 * 能取消，界面上的进度条、速度、已用时间和「取消安装」都看得到。不联网、不下载东西
 */
import type { CliInstallJob } from '@shared/schema'
import { formatBytes } from '@shared/memory'
import { demoMs } from './demo-speed'

const SIZE = 416_165_024
const VERSION = '2.1.333'
/** 进行中的演示安装：取消时停掉计时器 */
const timers = new Map<string, ReturnType<typeof setInterval>>()

export function simulateReleaseInstall(job: CliInstallJob, base: string, finish: () => void) {
  job.command = 'powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://claude.ai/install.ps1 | iex"'
  job.startedAt = Date.now()
  const log = (l: string) => (job.log += l + '\n')
  log('（在线演示：模拟下载原生版，不会真的下载）')
  log(`查询最新版本：${base}/latest`)
  log(`最新版本 ${VERSION}`)
  log(`下载 ${base}/${VERSION}/win32-x64/claude.exe（${formatBytes(SIZE)}）`)
  const phase = `下载 ${VERSION}`
  job.progress = { phase, done: 0, total: SIZE }
  let shown = 0
  const timer = setInterval(() => {
    const p = job.progress
    if (!p) return
    const done = Math.min(SIZE, (p.done ?? 0) + SIZE / 80)
    job.progress = { ...p, done }
    const step = Math.floor((done / SIZE) * 10)
    if (step > shown && step < 10) {
      shown = step
      log(`已下载 ${formatBytes(done)} / ${formatBytes(SIZE)}`)
    }
    if (done < SIZE) return
    clearInterval(timer)
    timers.delete(job.id)
    log('下载完成，校验 SHA256…')
    log('$ claude.exe install latest')
    log('Setting up Claude Code...')
    log('✔ Claude Code successfully installed!')
    job.progress = undefined
    finish()
  }, demoMs(400))
  timers.set(job.id, timer)
}

/** 取消：和正式版一样记成失败 + canceled */
export function cancelDemoInstall(job: CliInstallJob) {
  const timer = timers.get(job.id)
  if (!timer || job.status !== 'running') return
  clearInterval(timer)
  timers.delete(job.id)
  job.progress = undefined
  job.status = 'failed'
  job.canceled = true
  job.error = '已取消。'
}
