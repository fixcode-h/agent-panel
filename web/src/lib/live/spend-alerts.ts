import { useEffect, useRef } from 'react'
import { usageContract } from '@shared/api-contract/usage'
import { t } from '@shared/i18n'
import type { ChangedSignal } from '@shared/live/changed'
import { spendOverText, spendWarnText } from '@shared/spend/cap'
import { SpendSettings } from '@shared/spend/settings'
import { call } from '@/lib/api/call'
import { useData, useNav } from '@/lib/data'
import { toast, toastError } from '@/lib/toast'
import { subscribePage } from './page-stream'

/**
 * 走供应商花的钱过了全局上限的 80%、到了上限时弹一条（server/usage/cap.ts，一期各说一次）。
 * 只弹带级别的通知：不带的是调高了上限、换了一期、断线重连后的补取，那时看一眼是不是已经不在上限了，是就把还挂着的那条收掉。
 * 到上限的那条不自动消失：正在跑的对话已经停了，人不在时也要看得到
 */
export function useSpendAlerts() {
  const { settings } = useData()
  const { openSettings } = useNav()
  const now = useRef({ settings, openSettings })
  now.current = { settings, openSettings }
  useEffect(
    () =>
      subscribePage<ChangedSignal>('changed', ({ what, keys }) => {
        if (what !== 'spend') return
        call(usageContract.spend)
          .then(({ spent, level }) => {
            if (!keys?.length) {
              if (level !== 'over') toast.dismiss('spend-cap')
              return
            }
            const spend = SpendSettings.parse(now.current.settings?.spend)
            const over = keys.includes('over')
            const show = over ? toast.error : toast.warning
            show(over ? t('到全局花费上限了') : t('快到全局花费上限了'), {
              id: 'spend-cap',
              duration: over ? Infinity : 15_000,
              description: (over ? spendOverText : spendWarnText)(spend, spent),
              action: { label: t('去看看'), onClick: () => now.current.openSettings('usage') },
            })
          })
          .catch(toastError)
      }),
    [],
  )
}
