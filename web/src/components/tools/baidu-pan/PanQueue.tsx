import { ExternalLink, FolderOpen, Play, RotateCw, Square, X } from 'lucide-react'
import { t } from '@shared/i18n'
import { toolsContract as C } from '@shared/api-contract/tools'
import { showRemote } from '@shared/tools/baidu-pan/output'
import type { PanJob, PanOverview } from '@shared/tools/baidu-pan/schema'
import { call } from '@/lib/api/call'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { DownloadRow, type DownloadRowState } from '@/components/ui/download-row'
import { EmptyPanel } from '@/components/ui/empty-panel'
import { IconButton } from '@/components/ui/icon-button'
import { useSpeeds } from '../use-speeds'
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

/** 正在下的放最前，接着是排队的，都没有了才轮到结束的；同一类里照服务端的顺序（最新的在前） */
const RANK: Record<PanJob['status'], number> = {
  saving: 0,
  downloading: 0,
  waiting: 1,
  done: 2,
  failed: 2,
  cancelled: 2,
}

/** 下载队列：正在下的、排队的、夜里的、下完的，都在一张卡里 */
export function PanQueue({ page }: { page: PanPage }) {
  const { data, busy, run } = page
  const jobs = data?.jobs
  const speeds = useSpeeds(jobs ?? NONE)
  if (!data || !jobs) return null
  return (
    <section className="flex flex-col gap-2" data-pan-queue>
      <h3 className="text-heading font-semibold">{t('下载队列')}</h3>
      {!jobs.length ? (
        <EmptyPanel size="md">{t('还没有任务。选好文件点下载，就排到这里。')}</EmptyPanel>
      ) : (
        <Card padding="xs" className="flex flex-col">
          {[...jobs]
            .sort((a, b) => RANK[a.status] - RANK[b.status])
            .map((j) => {
              const at = { params: { id: j.id }, body: {} }
              const live = j.status === 'saving' || j.status === 'downloading'
              const remote = j.remoteDir ? showRemote(`/apps/bdpan/${j.remoteDir}`) : ''
              return (
                <DownloadRow
                  key={j.id}
                  name={j.title}
                  detail={j.outputs[0] ?? (j.via === 'client' ? remote : j.dir)}
                  state={STATE[j.status]}
                  label={labelOf(j, data)}
                  received={j.blind ? 0 : j.received}
                  total={j.blind || j.status === 'saving' ? undefined : j.total}
                  speed={j.status === 'downloading' && !j.blind ? speeds[j.id] : undefined}
                  note={
                    j.blind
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
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => window.open(j.openUrl, '_blank', 'noopener')}
                        >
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
            })}
        </Card>
      )}
    </section>
  )
}

/** 还没取到数据时的空列表：每次渲染用同一个，速度钩子不会白算 */
const NONE: PanJob[] = []
