import { useEffect } from 'react'
import { t } from '@shared/i18n'
import type { PanelFault } from '@shared/live/panel-fault'
import { api } from '@/lib/api'
import { toast, toastError } from '@/lib/toast'
import { subscribePage } from './page-stream'

function titleOf({ kind, what }: PanelFault) {
  if (kind === 'program') return what ? t('程序启动不了：{what}', { what }) : t('外部程序出错')
  if (kind === 'connect') return what ? t('网络错误：{what}', { what }) : t('网络错误')
  return what ? t('文件读写失败：{what}', { what }) : t('文件读写失败')
}

/**
 * 服务端有一处出错、但面板不用退出时弹一条（server/runtime/faults.ts，同一种错误已经在那边合并过）。
 * 固定 id：同一种错误换掉上一条，不堆一屏
 */
export function usePanelFaults() {
  useEffect(
    () =>
      subscribePage<{ fault: PanelFault }>('panel-fault', ({ fault }) => {
        const again = fault.count > 1 ? t('（已出现 {n} 次）', { n: fault.count }) : ''
        toast.error(titleOf(fault) + again, {
          id: `panel-fault ${fault.key}`,
          duration: 15_000,
          description: t('{error}。面板和其他对话照常运行，详情在运行日志里。', { error: fault.message }),
          action: { label: t('打开日志'), onClick: () => void api.revealLogs().catch(toastError) },
        })
      }),
    [],
  )
}
