import type { ReactNode } from 'react'
import { CircleAlert, KeyRound, TriangleAlert, X } from 'lucide-react'
import { t } from '@shared/i18n'
import { toolsContract as C } from '@shared/api-contract/tools'
import { call } from '@/lib/api/call'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { PaneSection } from '../frame/ToolFrame'
import { ToolSteps } from '../frame/ToolSteps'
import { FrpSyncDiff } from './FrpSyncDiff'
import { staleLabel } from './frps-view'
import type { FrpPage } from './use-frp'
import type { Frps } from './use-frps'

/** 链路下面整宽的几条：现在有什么不对、该怎么办，以及正在跑的部署 / 同步。都没有时不占地方 */
export function FrpNotices({ page, frps }: { page: FrpPage; frps: Frps }) {
  const { data, canSsh } = page
  if (!data) return null
  const { s } = frps
  const { job, frpc } = data
  // 服务器上确实查到没装时提醒一句：frpc 会一直重连，直到服务器那边装好
  const missing = !!s && !s.error && !s.installed
  const jobCall = (ep: typeof C.frpClearJob | typeof C.frpCancelJob) =>
    call(ep, { body: {} })
      .then(page.setData)
      .catch((e) => toast.error((e as Error).message))
  const jobName = job && { deploy: t('部署'), sync: t('同步参数'), download: t('下载程序包') }[job.kind]
  return (
    <>
      {frpc.state === 'error' && frpc.error && (
        <Notice tone="err" data-frp-error="">
          {frpc.error}
        </Notice>
      )}
      {s?.error && (
        <Notice tone="err" data-frps-error="">
          {s.error}
        </Notice>
      )}
      {missing && (
        <Notice tone="wait" data-frp-frps-missing="">
          {t('服务器上还没有 frps：本机 frpc 可以先启动，会一直重连，服务器部署好就能连上')}
        </Notice>
      )}
      {s && s.installed && s.stale.length > 0 && (
        <Notice
          tone="wait"
          data-frps-stale=""
          action={
            s.stale.includes('token') && (
              <Button
                variant="secondary"
                size="sm"
                disabled={!canSsh}
                title={t(
                  '令牌是本机生成、部署或同步时写到服务器的；本机的换过（换了数据目录、点过「换一个」）时，用服务器上的就不用动服务器',
                )}
                onClick={() => void frps.adoptToken()}
              >
                <KeyRound className="h-3.5 w-3.5" />
                {t('改用服务器上的令牌')}
              </Button>
            )
          }
        >
          {t(
            '服务器上的参数和本机不一样（{items}）：点「同步参数」把本机的写到服务器，不然本机 frpc 连不上或映射不生效',
            { items: s.stale.map(staleLabel).join('、') },
          )}
        </Notice>
      )}
      {frps.preview && !job?.running && <FrpSyncDiff page={page} onClose={() => frps.setPreview(false)} />}
      {job && (
        <PaneSection
          title={jobName}
          hint={
            !job.running && (
              <span className={job.error ? 'text-danger' : 'text-success'}>
                {job.error ? t('没有完成') : t('完成')}
              </span>
            )
          }
          actions={
            job.running ? (
              <Button variant="secondary" size="sm" data-frp-job-cancel="" onClick={() => void jobCall(C.frpCancelJob)}>
                {t('取消')}
              </Button>
            ) : (
              <IconButton icon={X} size="sm" label={t('收起')} onClick={() => void jobCall(C.frpClearJob)} />
            )
          }
          className="last:border-b"
          data-frp-job={job.kind}
        >
          <ToolSteps steps={job.steps} columns />
          {job.error && <p className="text-body whitespace-pre-line text-danger">{job.error}</p>}
        </PaneSection>
      )}
    </>
  )
}

/** 整宽的一条提醒：图标 + 说清怎么办，右边可以放一个按钮 */
function Notice({
  tone,
  action,
  children,
  ...data
}: {
  tone: 'err' | 'wait'
  action?: ReactNode
  children: ReactNode
  [k: `data-${string}`]: string | undefined
}) {
  const Icon = tone === 'err' ? CircleAlert : TriangleAlert
  return (
    <div
      {...data}
      className={cn(
        'flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b px-4 py-2.5 md:px-5',
        tone === 'err' ? 'bg-danger/8 text-danger' : 'bg-warning/8 text-warning',
      )}
    >
      <Icon className="h-4 w-4 shrink-0" />
      <p className="min-w-0 flex-1 basis-60 text-body whitespace-pre-line">{children}</p>
      {action}
    </div>
  )
}
