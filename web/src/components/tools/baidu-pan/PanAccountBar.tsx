import { useState } from 'react'
import { LogOut, RotateCw } from 'lucide-react'
import { t } from '@shared/i18n'
import { toolsContract as C } from '@shared/api-contract/tools'
import { formatBytes } from '@shared/memory'
import type { PanVip } from '@shared/tools/baidu-pan/schema'
import { call } from '@/lib/api/call'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { ConfirmDialog } from '@/components/ui/dialog'
import { IconButton } from '@/components/ui/icon-button'
import { Progress } from '@/components/ui/progress'
import { StatusPill } from '@/components/ui/status-pill'
import type { PanPage } from './use-baidu-pan'

const VIP: Record<PanVip, () => string> = {
  normal: () => t('普通账号'),
  vip: () => t('会员'),
  svip: () => t('超级会员'),
  unknown: () => t('会员类型未知'),
}

/** 登录着哪个账号、什么会员、网盘还剩多少：转存会占网盘空间，快满时要看得到 */
export function PanAccountBar({ page }: { page: PanPage }) {
  const { data, busy, run } = page
  const [leaving, setLeaving] = useState(false)
  if (!data) return null
  const { account } = data
  const q = account.quota
  const full = !!q && q.used / q.total > 0.95
  return (
    <Card padding="md" className="flex flex-wrap items-center gap-x-5 gap-y-3" data-pan-account>
      <div className="flex min-w-0 items-center gap-2">
        <span className="truncate text-body font-medium">{account.name || t('已授权')}</span>
        <StatusPill tone={account.vip === 'vip' || account.vip === 'svip' ? 'ok' : 'idle'}>
          {VIP[account.vip]()}
        </StatusPill>
      </div>
      {q && (
        <div className="flex min-w-[220px] flex-1 items-center gap-3">
          <Progress
            className="max-w-[220px]"
            label={t('网盘已用空间')}
            value={q.used}
            max={q.total}
            tone={full ? 'warning' : 'accent'}
          />
          <span className={full ? 'text-caption text-warning' : 'text-caption text-muted'}>
            {t('网盘已用 {used} / {total}', { used: formatBytes(q.used), total: formatBytes(q.total) })}
          </span>
        </div>
      )}
      <div className="ml-auto flex items-center gap-1">
        <IconButton
          icon={RotateCw}
          size="sm"
          label={t('重新查账号和容量')}
          disabled={!!busy}
          onClick={() => void run('refresh', () => call(C.panRefresh, { body: {} }))}
        />
        <Button variant="ghost" size="sm" disabled={!!busy} onClick={() => setLeaving(true)}>
          <LogOut className="h-3.5 w-3.5" />
          {t('退出登录')}
        </Button>
      </div>
      <ConfirmDialog
        open={leaving}
        onOpenChange={setLeaving}
        title={t('退出百度网盘？')}
        description={t('会清掉这台电脑上的百度授权，排队的任务停在那里，重新授权后接着下。已经下好的文件不受影响。')}
        confirmText={t('退出登录')}
        onConfirm={() => void run('logout', () => call(C.panLogout, { body: {} }))}
      />
    </Card>
  )
}
