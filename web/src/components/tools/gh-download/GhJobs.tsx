import { useState } from 'react'
import { Download, FolderOpen, RotateCw, Square, X } from 'lucide-react'
import { t } from '@shared/i18n'
import { toolsContract as C } from '@shared/api-contract/tools'
import type { GhDownloadJob } from '@shared/tools/gh-download'
import { call } from '@/lib/api/call'
import { toast } from '@/lib/toast'
import { Button } from '@/components/ui/button'
import { DownloadRow } from '@/components/ui/download-row'
import { PaneEmpty } from '@/components/ui/empty-panel'
import { FileTypeIcon } from '@/components/ui/file-type-icon'
import { IconButton } from '@/components/ui/icon-button'
import { TabBar, TabItem } from '@/components/ui/tab-bar'

type Filter = 'all' | 'running' | 'done' | 'failed'
const MATCH: Record<Filter, (j: GhDownloadJob) => boolean> = {
  all: () => true,
  running: (j) => j.status === 'running',
  done: (j) => j.status === 'done',
  // 失败和自己取消的放一起：都是没下成、可以重来的
  failed: (j) => j.status === 'failed' || j.status === 'cancelled',
}

const act = (p: Promise<unknown>) => void p.catch((e) => toast.error((e as Error).message))

/** 下载记录：按状态分页签，下完的能打开所在文件夹，没下成的能重来 */
export function GhJobs({
  jobs,
  speeds,
  busy,
  onRetry,
}: {
  jobs?: GhDownloadJob[]
  speeds: Record<string, number | undefined>
  busy: boolean
  onRetry: (j: GhDownloadJob) => void
}) {
  const [filter, setFilter] = useState<Filter>('all')
  if (!jobs) return <p className="px-4 py-6 text-body text-subtle md:px-5">{t('读取中…')}</p>
  if (!jobs.length)
    return (
      <PaneEmpty icon={Download} title={t('还没有下载过')}>
        {t('在上面贴一个 GitHub 地址，点「下载」就排到这里。记录只保留到面板重启，文件留在磁盘上。')}
      </PaneEmpty>
    )
  const tabs: { id: Filter; label: string }[] = [
    { id: 'all', label: t('全部') },
    { id: 'running', label: t('下载中') },
    { id: 'done', label: t('已完成') },
    { id: 'failed', label: t('没下成') },
  ]
  const shown = jobs.filter(MATCH[filter])
  const ended = jobs.filter((j) => j.status !== 'running')
  // 移除一条后服务端会把新的整份推回来，这里不用自己改列表
  const remove = (list: GhDownloadJob[]) =>
    act(Promise.all(list.map((j) => call(C.ghDownloadRemove, { params: { id: j.id } }))))
  return (
    <>
      <TabBar
        label={t('下载记录')}
        variant="underline"
        className="frost sticky top-0 z-10 px-2 md:px-3"
        trailing={
          ended.length > 0 && (
            <Button variant="ghost" size="sm" onClick={() => remove(ended)} title={t('只清记录，下好的文件不动')}>
              {t('清空已结束的')}
            </Button>
          )
        }
      >
        {tabs.map((x) => (
          <TabItem
            key={x.id}
            active={filter === x.id}
            onSelect={() => setFilter(x.id)}
            tag={jobs.filter(MATCH[x.id]).length || undefined}
          >
            {x.label}
          </TabItem>
        ))}
      </TabBar>
      {!shown.length ? (
        <p className="px-4 py-10 text-center text-body text-subtle">{t('这一类里没有记录')}</p>
      ) : (
        <div className="flex flex-col gap-0.5 p-2 md:p-3" data-gh-jobs>
          {shown.map((j) => (
            <DownloadRow
              key={j.id}
              wide
              icon={<FileTypeIcon name={j.name} className="h-8 w-8" />}
              name={j.name}
              detail={j.path}
              state={j.status}
              received={j.received}
              total={j.total}
              speed={speeds[j.id]}
              source={j.source}
              attempts={j.attempts}
              error={j.error}
              actions={
                <>
                  {j.status === 'running' && (
                    <IconButton
                      icon={Square}
                      size="sm"
                      label={t('取消')}
                      onClick={() => act(call(C.ghDownloadCancel, { params: { id: j.id }, body: {} }))}
                    />
                  )}
                  {j.status === 'done' && (
                    <IconButton
                      icon={FolderOpen}
                      size="sm"
                      label={t('在文件夹中显示')}
                      onClick={() => act(call(C.ghDownloadReveal, { params: { id: j.id }, body: {} }))}
                    />
                  )}
                  {(j.status === 'failed' || j.status === 'cancelled') && (
                    <IconButton
                      icon={RotateCw}
                      size="sm"
                      label={t('重新下载')}
                      disabled={busy}
                      onClick={() => onRetry(j)}
                    />
                  )}
                  {j.status !== 'running' && (
                    <IconButton icon={X} size="sm" label={t('从记录里移除')} onClick={() => remove([j])} />
                  )}
                </>
              }
            />
          ))}
        </div>
      )}
    </>
  )
}
