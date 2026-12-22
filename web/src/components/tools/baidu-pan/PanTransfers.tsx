import { useState } from 'react'
import { Clock, ExternalLink, FolderOpen, Play, RotateCw, Square, Trash2, X } from 'lucide-react'
import { t } from '@shared/i18n'
import { toolsContract as C } from '@shared/api-contract/tools'
import { formatBytes } from '@shared/memory'
import { showRemote } from '@shared/tools/baidu-pan/output'
import type { PanJob, PanOverview } from '@shared/tools/baidu-pan/schema'
import { isBundle } from '@shared/tools/baidu-pan/view'
import { call } from '@/lib/api/call'
import { Button } from '@/components/ui/button'
import { DownloadRow, type DownloadRowState } from '@/components/ui/download-row'
import { FileTypeIcon } from '@/components/ui/file-type-icon'
import { IconButton } from '@/components/ui/icon-button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/menu'
import { Segmented } from '@/components/ui/segmented'
import { useSpeeds } from '../use-speeds'
import { PanEmpty } from './PanEmpty'
import { isLive, isOpen } from './PanNav'
import { PanSaveTo } from './PanSaveTo'
import type { PanPage } from './use-baidu-pan'

const STATE: Record<PanJob['status'], DownloadRowState> = {
  waiting: 'waiting',
  saving: 'running',
  downloading: 'running',
  done: 'done',
  failed: 'failed',
  cancelled: 'cancelled',
}

/** 状态胶囊上写什么：在等什么要说得出来 */
function labelOf(j: PanJob, o: PanOverview) {
  if (j.status === 'saving') return t('转存到网盘')
  if (j.status === 'done' && j.via === 'client') return t('已存到网盘')
  if (j.status !== 'waiting') return undefined
  if (o.account.state !== 'in') return t('等重新授权')
  if (j.notBefore) return t('等百度空出来')
  return j.when === 'night' && !o.nightNow ? t('等到 {time}', { time: o.settings.night.from }) : undefined
}

/** 传输列表：进行中的（正在下的在前，排队的在后）和结束了的分两页 */
export function PanTransfers({ page, dir, onDir }: { page: PanPage; dir: string; onDir: (v: string) => void }) {
  const { data, busy, run } = page
  const jobs = data?.jobs ?? NONE
  const speeds = useSpeeds(jobs)
  const open = jobs.filter(isOpen).sort((a, b) => Number(isLive(b)) - Number(isLive(a)))
  const ended = jobs.filter((j) => !isOpen(j))
  // 没点过页签时跟着内容走：有在下的看在下的，都下完了看结果
  const [tab, setTab] = useState<'open' | 'ended' | null>(null)
  const now = tab ?? (open.length || !ended.length ? 'open' : 'ended')
  if (!data) return null
  const list = now === 'open' ? open : ended
  const total = open.reduce((n, j) => n + (j.status === 'downloading' && !j.blind ? (speeds[j.id] ?? 0) : 0), 0)
  return (
    <div className="@container flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b px-4 py-3">
        <Segmented<'open' | 'ended'>
          label={t('传输列表')}
          value={now}
          onChange={setTab}
          options={[
            { id: 'open', label: open.length ? t('进行中 {n}', { n: open.length }) : t('进行中') },
            { id: 'ended', label: ended.length ? t('已结束 {n}', { n: ended.length }) : t('已结束') },
          ]}
        />
        {total > 0 && (
          <span className="text-body text-muted tabular-nums">{t('{speed}/秒', { speed: formatBytes(total) })}</span>
        )}
        <div className="ml-auto flex min-w-0 items-center gap-1">
          <PanSaveTo page={page} dir={dir} onDir={onDir} />
          <NightTime page={page} />
          {now === 'ended' && ended.length > 0 && (
            <Button
              variant="ghost"
              size="sm"
              disabled={!!busy}
              title={t('只清记录，不删下好的文件')}
              onClick={() => void run('clear', () => call(C.panClear, { body: {} }))}
            >
              <Trash2 className="h-4 w-4" />
              {t('清空记录')}
            </Button>
          )}
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col p-2 md:overflow-y-auto" data-pan-queue>
        {!list.length ? (
          <PanEmpty title={now === 'open' ? t('没有正在传的文件') : t('还没有下完的')}>
            {t('在「我的网盘」或「分享链接」里勾好文件点下载，就排到这里。关掉页面也会接着下。')}
          </PanEmpty>
        ) : (
          list.map((j) => <JobRow key={j.id} j={j} page={page} data={data} speed={speeds[j.id]} />)
        )}
      </div>
    </div>
  )
}

/** 还没取到数据时的空列表：每次渲染用同一个，速度钩子不会白算 */
const NONE: PanJob[] = []

function JobRow({ j, page, data, speed }: { j: PanJob; page: PanPage; data: PanOverview; speed?: number }) {
  const { busy, run } = page
  const at = { params: { id: j.id }, body: {} }
  const live = isLive(j)
  const first = j.files[0]
  const remote = j.remoteDir ? showRemote(`/apps/bdpan/${j.remoteDir}`) : ''
  return (
    <DownloadRow
      wide
      icon={<FileTypeIcon name={first?.name ?? j.title} isDir={isBundle(j)} className="h-9 w-9" />}
      name={j.title}
      detail={j.outputs[0] ?? (j.via === 'client' ? remote : j.dir)}
      state={STATE[j.status]}
      label={labelOf(j, data)}
      received={j.blind ? 0 : j.received}
      total={j.blind || j.status === 'saving' ? undefined : j.total}
      speed={j.status === 'downloading' && !j.blind ? speed : undefined}
      note={
        j.blind && live
          ? t('百度命令行没报进度，下完才知道')
          : j.status === 'waiting'
            ? j.error
            : j.outputs.length > 1
              ? t('共 {n} 项', { n: j.outputs.length })
              : undefined
      }
      error={j.status === 'failed' ? j.error : undefined}
      actions={
        <>
          {j.status === 'done' && j.via === 'client' && j.openUrl && (
            <Button variant="secondary" size="sm" onClick={() => window.open(j.openUrl, '_blank', 'noopener')}>
              <ExternalLink className="h-3.5 w-3.5" />
              {t('去百度网盘下')}
            </Button>
          )}
          {j.status === 'waiting' && (j.when === 'night' || j.notBefore) && (
            <IconButton
              icon={Play}
              size="sm"
              label={t('现在就下')}
              disabled={!!busy}
              onClick={() => void run('now', () => call(C.panNow, at))}
            />
          )}
          {(live || j.status === 'waiting') && (
            <IconButton
              icon={Square}
              size="sm"
              label={t('取消')}
              disabled={!!busy}
              onClick={() => void run('cancel', () => call(C.panCancel, at))}
            />
          )}
          {j.outputs.length > 0 && !live && (
            <IconButton
              icon={FolderOpen}
              size="sm"
              label={t('在文件夹中显示')}
              onClick={() => void run('reveal', () => call(C.panReveal, at))}
            />
          )}
          {(j.status === 'failed' || j.status === 'cancelled') && (
            <IconButton
              icon={RotateCw}
              size="sm"
              label={t('重试')}
              disabled={!!busy}
              onClick={() => void run('retry', () => call(C.panRetry, at))}
            />
          )}
          {!live && j.status !== 'waiting' && (
            <IconButton
              icon={X}
              size="sm"
              label={t('从记录里移除')}
              disabled={!!busy}
              onClick={() => void run('remove', () => call(C.panRemove, { params: { id: j.id } }))}
            />
          )}
        </>
      }
    />
  )
}

/** 「夜里下」的时段 */
function NightTime({ page }: { page: PanPage }) {
  const { data, run } = page
  const [night, setNight] = useState(data?.settings.night ?? { from: '00:00', to: '08:00' })
  if (!data) return null
  const save = (v: typeof night) => {
    setNight(v)
    // 时间框清空时是空串，等填完整了再存
    if (v.from && v.to) void run('', () => call(C.panSettings, { body: { ...data.settings, night: v } }))
  }
  const box = (k: 'from' | 'to', label: string) => (
    <Input
      type="time"
      size="sm"
      className="w-28"
      value={night[k]}
      aria-label={label}
      onChange={(e) => save({ ...night, [k]: e.target.value })}
    />
  )
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="sm" title={t('「夜里下」的时段')}>
          <Clock className="h-4 w-4" />
          <span className="tabular-nums">
            {t('夜里 {from}–{to}', { from: data.settings.night.from, to: data.settings.night.to })}
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="flex w-80 flex-col gap-3 p-4">
        <span className="text-body font-medium">{t('「夜里下」的时段')}</span>
        <div className="flex items-center gap-2 text-body text-muted">
          {box('from', t('夜里从几点开始'))}
          {t('到')}
          {box('to', t('夜里到几点为止'))}
        </div>
        <p className="text-caption text-subtle">{t('这段时间里自动开始，电脑和面板要开着；到点没下完的会下完')}</p>
      </PopoverContent>
    </Popover>
  )
}
