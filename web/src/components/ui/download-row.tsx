import type { ReactNode } from 'react'
import { FileDown } from 'lucide-react'
import { t } from '@shared/i18n'
import { fmtDuration } from '@shared/duration'
import { formatBytes } from '@shared/memory'
import { cn } from '@/lib/utils'
import { Progress } from './progress'
import { StatusPill, type StatusTone } from './status-pill'

export type DownloadRowState = 'waiting' | 'running' | 'done' | 'failed' | 'cancelled'

const TONE: Record<DownloadRowState, StatusTone> = {
  waiting: 'wait',
  running: 'run',
  done: 'ok',
  failed: 'err',
  cancelled: 'idle',
}

/** 照现在的速度还要多久；算不出来或不到 1 秒是空串 */
function etaText(left: number, speed?: number) {
  if (!speed || left <= 0) return ''
  const ms = (left / speed) * 1000
  // 去掉秒的小数：剩余时间是估的，跳小数没意义
  return ms < 1000 ? '' : t('约剩 {time}', { time: fmtDuration(Math.round(ms / 1000) * 1000) })
}

/**
 * 一条下载：文件名、状态、进度条、已下 / 总大小和速度、正在用的来源，失败时的原因和放弃过的来源。
 * 小工具「GitHub 加速下载」「百度网盘下载」的下载记录用它；以后别的下载列表（模型、插件包）也用这一个，
 * 样子在「设置 · 组件」里看得到。actions 放行尾的按钮（取消、打开文件夹、移除）
 */
export function DownloadRow({
  name,
  detail,
  state,
  label: ownLabel,
  note,
  received,
  total,
  speed,
  source,
  attempts,
  error,
  actions,
  icon,
  wide,
  className,
}: {
  name: string
  /** 文件名下面的一行小字：存在哪 */
  detail?: string
  state: DownloadRowState
  /** 状态胶囊上的字：比默认的更具体时给（「转存到网盘」「等到 00:00」） */
  label?: string
  /** 大小那一行后面的说明：在等什么、为什么看不到进度 */
  note?: string
  received: number
  total?: number
  /** 字节 / 秒；下载中才显示 */
  speed?: number
  /** 正在用（或最后用成）的来源 */
  source?: string
  /** 放弃过的来源和原因 */
  attempts?: { source: string; error: string }[]
  error?: string
  actions?: ReactNode
  /** 行首图标，不传用下载图标；网盘按文件类型给彩色的（FileTypeIcon） */
  icon?: ReactNode
  /** 占满整屏的传输列表用：进度和速度放到右边单独一列，容器窄时自动回到上下排 */
  wide?: boolean
  className?: string
}) {
  const label = {
    waiting: t('排队中'),
    running: t('下载中'),
    done: t('已完成'),
    failed: t('失败'),
    cancelled: t('已取消'),
  }[state]
  // 还没开始、或看不到进度时没有「已下多少」可写
  const size = total
    ? state === 'waiting' || !received
      ? formatBytes(total)
      : `${formatBytes(received)} / ${formatBytes(total)}`
    : received
      ? formatBytes(received)
      : ''
  const eta = state === 'running' && total ? etaText(total - received, speed) : ''
  // 图标多宽，下面几行就往里缩多少，和文件名对齐
  const inset = icon ? 'pl-11' : 'pl-7'
  const stats = (
    <>
      {size && <span className="tabular-nums">{size}</span>}
      {state === 'running' && speed !== undefined && (
        <span className="tabular-nums">{t('{speed}/秒', { speed: formatBytes(speed) })}</span>
      )}
      {eta && <span className="tabular-nums">{eta}</span>}
      {note && <span>{note}</span>}
      {source && <span className="truncate">{t('来源：{source}', { source })}</span>}
    </>
  )
  const bar = state === 'running' && (
    <Progress
      size={wide ? 'sm' : 'xs'}
      label={t('下载进度')}
      value={received}
      max={total || 1}
      indeterminate={!total}
      tone="run"
    />
  )
  return (
    <div
      data-download-row={state}
      className={cn(
        'flex flex-col gap-2 rounded-lg px-3 py-2.5 hover:bg-sel/40',
        wide && '@container gap-1.5 py-3',
        className,
      )}
    >
      <div
        className={cn(
          'flex min-w-0 items-center gap-3',
          wide && 'grid grid-cols-[auto_minmax(0,1fr)_auto] @2xl:grid-cols-[auto_minmax(0,1fr)_minmax(180px,30%)_auto]',
        )}
      >
        {icon ?? <FileDown className="h-4 w-4 shrink-0 text-subtle" />}
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 items-center gap-2">
            <span className="truncate text-body font-medium" title={name}>
              {name}
            </span>
            <StatusPill tone={TONE[state]} spin={state === 'running'}>
              {ownLabel ?? label}
            </StatusPill>
          </span>
          {detail && (
            <span className="truncate font-mono text-caption text-subtle" title={detail}>
              {detail}
            </span>
          )}
        </div>
        {wide && (
          <div className="order-last col-span-3 flex min-w-0 flex-col gap-1.5 empty:hidden @2xl:order-none @2xl:col-span-1">
            {bar}
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-caption text-muted">{stats}</div>
          </div>
        )}
        {actions && (
          // 宽版每行的按钮个数不一样，留够两个的位置，各行的进度那一列才对得齐
          <div className={cn('flex shrink-0 items-center justify-end gap-0.5', wide && 'min-w-16')}>{actions}</div>
        )}
      </div>
      {!wide && bar}
      {!wide && (
        <div className={cn('flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-caption text-muted', inset)}>
          {stats}
        </div>
      )}
      {error && <p className={cn('text-caption break-all text-danger', inset)}>{error}</p>}
      {!error && !!attempts?.length && (
        <ul className={cn('flex flex-col gap-0.5 text-caption text-subtle', inset)}>
          {attempts.map((a, i) => (
            <li key={i} className="truncate" title={a.error}>
              {t('已换掉 {source}：{error}', a)}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
