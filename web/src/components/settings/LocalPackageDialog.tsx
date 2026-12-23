import { useEffect, useState } from 'react'
import { compareVersions, type DataChoice, type LocalPackageInfo } from '@shared/version'
import { t } from '@shared/i18n'
import { discardLocalPackage, installLocalPackage } from '@/lib/app-update'
import { toast } from '@/lib/toast'
import { ConfirmDialog } from '@/components/ui/dialog'
import { DataGapNotice, pickedChoice } from './DataGapNotice'
import { JobsBeforeUpdate } from './RunningJobs'

const OS_NAME: Record<string, string> = { win: 'Windows', mac: 'macOS', linux: 'Linux' }

/**
 * 服务端已经收下、解压好的包，装之前确认一次。两种来源共用：用户选的本地安装包，
 * 和下载下来才发现读不全现在这份数据的旧版本（那次更新停在「等你确认」）
 */
export function LocalPackageDialog({
  pkg,
  current,
  onClose,
}: {
  /** name：文件名，在线下载的写版本标签 */
  pkg: (LocalPackageInfo & { name: string }) | null
  current: string
  onClose: () => void
}) {
  const [picked, setPicked] = useState<DataChoice | ''>('')
  useEffect(() => setPicked(''), [pkg?.id])
  const cmp = pkg ? compareVersions(pkg.version, current) : 0
  const version = pkg?.version ?? ''
  const newer = cmp > 0
  const older = cmp < 0
  const gap = pkg?.data
  const choice = pickedChoice(gap, picked)
  return (
    <ConfirmDialog
      open={!!pkg}
      onOpenChange={(o) => {
        if (o || !pkg) return
        void discardLocalPackage(pkg.id)
        onClose()
      }}
      title={
        newer
          ? t('更新到 v{version}？', { version })
          : older
            ? t('切换到较旧的 v{version}？', { version })
            : t('重新安装 v{version}？', { version })
      }
      description={
        <span className="flex flex-col gap-2">
          <span className="font-mono text-xs break-all text-subtle">
            {pkg?.name}
            {pkg?.os ? ` · ${OS_NAME[pkg.os] ?? pkg.os}` : ''}
          </span>
          <span>
            {gap
              ? t('会用这个包替换当前程序，然后自动重启。有任务在执行、后台任务在跑时，会等它们结束后再替换。')
              : t(
                  '会用这个包替换当前程序，然后自动重启，data 目录里的数据会保留。有任务在执行、后台任务在跑时，会等它们结束后再替换。',
                )}
          </span>
        </span>
      }
      extra={
        <div className="flex flex-col gap-3">
          {gap && <DataGapNotice gap={gap} version={version} picked={picked} onPick={setPicked} />}
          <JobsBeforeUpdate />
        </div>
      }
      confirmText={newer ? t('更新') : older ? t('切换') : t('重新安装')}
      confirmDisabled={!!gap && !choice}
      onConfirm={() => {
        if (!pkg) return
        onClose()
        installLocalPackage(pkg.id, choice).catch((e) => toast.error((e as Error).message))
      }}
    />
  )
}
