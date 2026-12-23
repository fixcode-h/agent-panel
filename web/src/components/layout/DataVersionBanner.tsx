import { useState } from 'react'
import { DatabaseZap } from 'lucide-react'
import { dataContract as D } from '@shared/api-contract/data'
import { t } from '@shared/i18n'
import { call } from '@/lib/api/call'
import { useResource } from '@/lib/api/use-resource'
import { useNav } from '@/lib/data'
import { toast } from '@/lib/toast'
import { backupTime, LostList } from '@/components/settings/DataGapNotice'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/dialog'

/**
 * 数据比正在跑的面板新（退回了旧版本、数据没跟着退，或者两个版本共用一个数据目录）时的顶部提示。
 * 以前只在启动日志里写一行，用户只看到对话少了、按钮不对，不知道是版本的事
 */
export function DataVersionBanner() {
  const { openSettings } = useNav()
  const [asking, setAsking] = useState(false)
  // 问不到只是少一条提示，刷新页面会再问
  const state = useResource(() => call(D.version))
  const gap = state.data?.newer
  if (!gap) return null
  const back = gap.backup
  const restore = async () => {
    if (!back) return
    try {
      await call(D.restore, { body: { id: back.id } })
      toast.success(t('已经还原，正在刷新'))
      setTimeout(() => location.reload(), 600)
    } catch (e) {
      toast.error((e as Error).message, { duration: Infinity })
    } finally {
      setAsking(false)
    }
  }
  return (
    <div
      role="alert"
      data-data-version="newer"
      className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b bg-warning/10 px-4 py-2 text-body text-fg"
    >
      <DatabaseZap className="h-4 w-4 shrink-0 text-warning" strokeWidth={2.2} />
      <span className="min-w-0 flex-1">
        <b className="font-medium">{t('这份数据是更新版本的面板写的')}</b>
        <span className="text-subtle">
          {gap.app
            ? t('：现在的版本读不全，有些对话和设置可能看不到。更新回 v{version} 或更新的版本就都在。', {
                version: gap.app,
              })
            : t('：现在的版本读不全，有些对话和设置可能看不到。更新回新版本就都在。')}
        </span>
      </span>
      <Button variant="link" onClick={() => openSettings('update')}>
        {t('去更新')}
      </Button>
      <Button variant="link" onClick={() => setAsking(true)}>
        {back ? t('还原备份…') : t('看看缺什么')}
      </Button>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={back ? t('还原升级前的备份？') : t('现在的版本读不全这份数据')}
        description={t('现在这个版本看不到、或者要重来的：')}
        blocked={gap.noBackup}
        extra={
          <div className="flex flex-col gap-2.5 text-body">
            <LostList items={gap.lost} />
            {back && (
              <p className="leading-relaxed text-subtle">
                {t(
                  '还原后，设置、项目和对话回到 {time} 数据升级之前的样子，那之后的新对话和改动就看不到了。现在这份会先另存，以后更新回新版，在「设置 → 数据」里能换回来。附件、对话的工作目录和插件数据不动。',
                  { time: backupTime(back.at) },
                )}
              </p>
            )}
          </div>
        }
        confirmText={t('还原备份')}
        onConfirm={restore}
      />
    </div>
  )
}
