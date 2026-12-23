import { useEffect, useState } from 'react'
import { appContract } from '@shared/api-contract/app'
import type { DataChoice } from '@shared/version'
import { t } from '@shared/i18n'
import { call } from '@/lib/api/call'
import { useResource } from '@/lib/api/use-resource'
import { rollbackRelease } from '@/lib/app-update'
import { useBgJobs } from '@/lib/live/bg-jobs'
import { toast } from '@/lib/toast'
import { ConfirmDialog } from '@/components/ui/dialog'
import { DataGapNotice, pickedChoice } from './DataGapNotice'
import { RunningJobs } from './RunningJobs'

/**
 * 「回到上一个版本」的确认框：打开时先问服务端那个版本读不读得全现在的数据，
 * 读不全就写明会看不到什么、让用户选要不要连数据一起换回去（server/update/data-choice.ts）
 */
export function RollbackDialog({
  open,
  version,
  onOpenChange,
}: {
  open: boolean
  version: string
  onOpenChange: (open: boolean) => void
}) {
  const [bgJobs] = useBgJobs()
  const [picked, setPicked] = useState<DataChoice | ''>('')
  // 问不到时不拦：点确认后服务端还会再核对一遍，没选过会报错说明
  const info = useResource(() => call(appContract.rollbackInfo), {
    enabled: open,
    onError: (e) => toast.error(e.message),
  })
  useEffect(() => {
    if (open) setPicked('')
  }, [open])
  const gap = info.data?.data
  const choice = pickedChoice(gap, picked)
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('回到 v{version}？', { version })}
      description={
        gap
          ? t('会换回更新前的程序文件，然后自动重启。之后还可以再换回当前版本。')
          : t('会换回更新前的程序文件，然后自动重启，数据会保留。之后还可以再换回当前版本。')
      }
      extra={
        <div className="flex flex-col gap-3">
          {gap && <DataGapNotice gap={gap} version={version} picked={picked} onPick={setPicked} />}
          <RunningJobs stopping>{t('会先停掉这些正在跑的后台任务，想让它们做完就等会儿再换：')}</RunningJobs>
        </div>
      }
      confirmText={t('回到上一个版本')}
      confirmDisabled={info.loading || (!!gap && !choice)}
      onConfirm={() => {
        onOpenChange(false)
        // 上面列出来了还点，就是同意停掉
        rollbackRelease({ force: bgJobs.some((j) => j.status === 'running'), data: choice }).catch((e) =>
          toast.error((e as Error).message),
        )
      }}
    />
  )
}
