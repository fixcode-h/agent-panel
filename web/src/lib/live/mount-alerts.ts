import { useEffect } from 'react'
import { t } from '@shared/i18n'
import type { MountAlert } from '@shared/live/mount-problem'
import type { MountProblemCode } from '@shared/mounts/schema'
import { toast } from '@/lib/toast'
import { subscribePage } from './page-stream'

/** 一句话说清出了什么事；细节和怎么办在挂载页上 */
const WHY: Record<MountProblemCode, () => string> = {
  overridden: () => t('全局说明被另一个文件顶替，约定读不到'),
  changed: () => t('面板写的内容被改过'),
  missing: () => t('面板写的内容少了一处'),
  target: () => t('指过去的文件不在了'),
  unreadable: () => t('配置文件读不通'),
  extra: () => t('有面板没记过的内容'),
  untrusted: () => t('自动保护还没点信任'),
}

/** 启动检查发现挂着的 Agent 有问题时弹一条（server/mounts/check.ts，同一个问题只来一次） */
export function useMountAlerts(openSettings: (section: string) => void) {
  useEffect(
    () =>
      subscribePage<{ alerts: MountAlert[] }>('mount-alert', ({ alerts }) => {
        for (const a of alerts)
          toast.error(t('挂载到 {name} 的内容要检查', { name: a.name }), {
            id: `mount-alert ${a.cli}`,
            duration: 15_000,
            description: a.codes.map((c) => WHY[c]()).join(t('；')),
            action: { label: t('去看看'), onClick: () => openSettings('mounts') },
          })
      }),
    [openSettings],
  )
}
