import { useEffect } from 'react'
import { dataContract as D } from '@shared/api-contract/data'
import { t } from '@shared/i18n'
import { call } from '@/lib/api/call'
import { toast } from '@/lib/toast'

/**
 * 上次导入、还原备份换到一半面板就退出了：启动时已经把原来的数据换回来（server/backup/import.ts），这里告诉用户一声，
 * 否则看着像「导入成功了但数据没变」。换不回来时每次打开都提示旧数据在哪，换回来为止。
 * 挂在应用根上，不管用户在哪一页都看得到
 */
export function ImportNotice() {
  useEffect(() => {
    const ids: (number | string | undefined)[] = []
    call(D.imports)
      .then(({ items }) => {
        const back = items.find((i) => i.state === 'recovered')
        if (back)
          ids.push(
            toast.warning(
              back.why === 'import'
                ? t('上次导入数据没做完面板就退出了，已经换回原来的数据。需要的话再导入一次')
                : t('上次还原数据没做完面板就退出了，已经换回原来的数据。需要的话再还原一次'),
              {
                duration: Infinity,
                onDismiss: () => void call(D.importsSeen, { body: {} }).catch(() => {}),
              },
            ),
          )
        for (const i of items)
          if (i.state === 'stuck')
            ids.push(
              toast.error(
                i.why === 'import'
                  ? t('上次导入数据没做完，原来的数据还没换回来，都在 {dir}。重启面板会再试一次：{error}', {
                      dir: i.dir,
                      error: i.error ?? '',
                    })
                  : t('上次还原数据没做完，原来的数据还没换回来，都在 {dir}。重启面板会再试一次：{error}', {
                      dir: i.dir,
                      error: i.error ?? '',
                    }),
                { duration: Infinity },
              ),
            )
      })
      // 问不到只是少一条提示，下次打开再问
      .catch(() => {})
    return () => ids.forEach((id) => id !== undefined && toast.dismiss(id))
  }, [])
  return null
}
