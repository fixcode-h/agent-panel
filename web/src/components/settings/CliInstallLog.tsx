import { useEffect, useRef, useState } from 'react'
import { CircleAlert, CircleCheck, CircleSlash, Loader2, X } from 'lucide-react'
import { t } from '@shared/i18n'
import type { CliInstallJob } from '@shared/schema'
import { formatBytes } from '@shared/memory'
import { fmtDuration } from '@shared/duration'
import { cancelInstall } from '@/lib/cli-install'
import { cn } from '@/lib/utils'
import { useNow } from '@/lib/useNow'
import { AiFixButton } from '@/components/ui/ai-fix'
import { IconButton } from '@/components/ui/icon-button'
import { StopButton } from '@/components/ui/stop-button'
import { Progress } from '@/components/ui/progress'
import { CopyText } from './parts'

/**
 * 设置里 CLI 的安装 / 更新 / 卸载记录：状态、进度条和实时输出放在一起（进行中默认展开），
 * 进行中可以取消，失败时给原因、AI 处理和可以复制去终端跑的命令
 */
export function InstallLog({
  job,
  name,
  onClose,
  onDetect,
}: {
  job: CliInstallJob
  name: string
  onClose: () => void
  onDetect: () => void
}) {
  // 进行中也默认展开：进度条和实时输出一起看，卡在哪一步一眼看得到（用户 2026-12-01）
  const [open, setOpen] = useState(job.status !== 'done')
  const pre = useRef<HTMLPreElement>(null)
  useEffect(() => {
    if (job.status === 'failed') setOpen(true)
  }, [job.status])
  useEffect(() => {
    if (pre.current) pre.current.scrollTop = pre.current.scrollHeight
  }, [job.log, open])
  const kind = job.action === 'uninstall' ? 'uninstall' : job.update ? 'update' : 'install'
  const statusText = {
    running: { install: t('正在安装…'), update: t('正在更新…'), uninstall: t('正在卸载…') },
    done: { install: t('安装完成'), update: t('更新完成'), uninstall: t('卸载完成') },
    failed: { install: t('安装没有成功'), update: t('更新没有成功'), uninstall: t('卸载没有成功') },
    canceled: { install: t('已取消安装'), update: t('已取消更新'), uninstall: t('已取消卸载') },
  }[job.status === 'running' ? 'running' : job.status === 'done' ? 'done' : job.canceled ? 'canceled' : 'failed'][kind]
  // 用户自己取消的不按失败显示：不标红、不给「AI 处理」
  const failed = job.status === 'failed' && !job.canceled
  return (
    <div
      className={cn(
        'mt-3 overflow-hidden rounded-xl border',
        failed ? 'border-danger/40 bg-danger/5' : job.status === 'done' ? 'border-success/30' : '',
      )}
    >
      <div className="flex items-center gap-2 px-3.5 py-2.5 text-body">
        {job.status === 'running' ? (
          <Loader2 className="h-4 w-4 shrink-0 animate-spin text-accent-text" />
        ) : job.status === 'done' ? (
          <CircleCheck className="h-4 w-4 shrink-0 text-success" />
        ) : job.canceled ? (
          <CircleSlash className="h-4 w-4 shrink-0 text-subtle" />
        ) : (
          <CircleAlert className="h-4 w-4 shrink-0 text-danger" />
        )}
        <span className="min-w-0 flex-1">{statusText}</span>
        {failed && (
          <AiFixButton
            variant="ghost"
            className="h-7 px-2 text-xs"
            issue={() => ({
              title: `${name}：${statusText}`,
              error: [job.error, job.note].filter(Boolean).join('\n'),
              command: job.command,
              output: job.log.slice(-12_000),
              topic: `cli:${job.cli}`,
              onDone: onDetect,
            })}
          />
        )}
        <button
          onClick={() => setOpen((o) => !o)}
          className="cursor-pointer rounded-md px-1.5 py-0.5 text-xs text-muted hover:bg-sel hover:text-fg"
        >
          {open ? t('收起输出') : t('查看输出')}
        </button>
        {job.status === 'running' && (
          <StopButton
            withText
            label={kind === 'uninstall' ? t('取消卸载') : kind === 'update' ? t('取消更新') : t('取消安装')}
            tip={t('停掉下载和正在运行的命令')}
            onStop={() => cancelInstall(job.cli)}
          />
        )}
        {job.status !== 'running' && <IconButton icon={X} label={t('关闭')} onClick={onClose} />}
      </div>
      {job.status === 'running' && <InstallProgress job={job} />}
      {job.error && !job.canceled && <p className="px-3.5 pb-2 text-body leading-relaxed text-danger">{job.error}</p>}
      {job.note && <p className="px-3.5 pb-2 text-body leading-relaxed text-muted">{job.note}</p>}
      {job.status === 'failed' && (
        <p className="flex flex-wrap items-center gap-2 px-3.5 pb-2.5 text-xs text-muted">
          {t('在终端里运行')} <CopyText text={job.command} />
        </p>
      )}
      {open && (
        <pre
          ref={pre}
          className="max-h-56 overflow-auto border-t bg-field/60 px-3.5 py-2.5 font-mono text-caption leading-relaxed whitespace-pre-wrap text-muted"
        >
          <span className="text-subtle">$ {job.command}</span>
          {'\n'}
          {job.log || (job.status === 'running' ? t('等待输出…') : t('没有输出'))}
        </pre>
      )}
    </div>
  )
}

/** 安装进度：阶段、进度条（有总大小时按字节，否则不确定进度）、已下 / 总大小、速度和已用时间；每秒走一次时间 */
function InstallProgress({ job }: { job: CliInstallJob }) {
  const now = useNow(true)
  const last = useRef<{ phase: string; at: number; done: number; speed?: number; movedAt: number }>(undefined)
  const p = job.progress
  const done = p?.done ?? 0
  // 速度按两次进度之间的差算，只在正在下载（有字节数、这一阶段还在动）时显示：
  // 换了阶段（校验、运行安装、npm）就清掉，不再挂着上一阶段的速度（用户 2026-12-01）
  const phase = p?.phase ?? ''
  if (p?.done === undefined) last.current = undefined
  else {
    const prev = last.current?.phase === phase ? last.current : undefined
    const at = Date.now()
    if (!prev || done < prev.done) last.current = { phase, at, done, movedAt: at }
    else if (done > prev.done && at - prev.at >= 900)
      last.current = { phase, at, done, movedAt: at, speed: ((done - prev.done) / (at - prev.at)) * 1000 }
  }
  const moving = !!last.current && now - last.current.movedAt < 3000 && (!p?.total || done < p.total)
  const speed = moving ? last.current?.speed : undefined
  // 还没开始下载（查版本、读清单，done 为 0）时是空进度条；只有 npm、运行安装这类不知道进度的才显示不确定进度
  const pct = p?.total ? Math.min(100, Math.floor((done / p.total) * 100)) : p?.done === 0 ? 0 : undefined
  const parts = [
    p?.total ? `${formatBytes(done)} / ${formatBytes(p.total)}` : p?.done ? formatBytes(done) : '',
    pct !== undefined ? `${pct}%` : '',
    speed ? `${formatBytes(speed)}/s` : '',
    job.startedAt ? t('已用 {time}', { time: fmtDuration(now - job.startedAt) }) : '',
  ].filter(Boolean)
  return (
    <div data-install-progress className="flex flex-col gap-1.5 px-3.5 pb-2.5">
      <div className="flex min-w-0 items-center gap-2 text-xs text-muted">
        <span className="min-w-0 flex-1 truncate">{p?.phase ?? job.command}</span>
        <span className="shrink-0 tabular-nums">{parts.join(' · ')}</span>
      </div>
      <Progress value={pct ?? 0} indeterminate={pct === undefined} label={t('安装进度')} />
    </div>
  )
}
