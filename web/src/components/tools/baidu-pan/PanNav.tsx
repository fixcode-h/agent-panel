import { useState } from 'react'
import { ArrowUpDown, Cloud, Link2, LogOut, MoreHorizontal, RotateCw, type LucideIcon } from 'lucide-react'
import { t } from '@shared/i18n'
import { toolsContract as C } from '@shared/api-contract/tools'
import { formatBytes } from '@shared/memory'
import type { PanJob, PanVip } from '@shared/tools/baidu-pan/schema'
import { call } from '@/lib/api/call'
import { ConfirmDialog } from '@/components/ui/dialog'
import { IconButton } from '@/components/ui/icon-button'
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '@/components/ui/menu'
import { Progress } from '@/components/ui/progress'
import { ResizeHandle, usePaneWidth } from '@/components/ui/resize'
import { SidePanelRow } from '@/components/ui/section-rail'
import { StatusPill } from '@/components/ui/status-pill'
import { TabBar, TabItem } from '@/components/ui/tab-bar'
import { useSpeeds } from '../use-speeds'
import type { PanPage } from './use-baidu-pan'

export type PanView = 'drive' | 'share' | 'transfers'

const VIP: Record<PanVip, () => string> = {
  normal: () => t('普通账号'),
  vip: () => t('会员'),
  svip: () => t('超级会员'),
  unknown: () => t('会员类型未知'),
}

const views = (): { id: PanView; label: string; icon: LucideIcon }[] => [
  { id: 'drive', label: t('我的网盘'), icon: Cloud },
  { id: 'share', label: t('分享链接'), icon: Link2 },
  { id: 'transfers', label: t('传输列表'), icon: ArrowUpDown },
]

export const isLive = (j: PanJob) => j.status === 'saving' || j.status === 'downloading'
export const isOpen = (j: PanJob) => isLive(j) || j.status === 'waiting'

/** 网盘的导航：宽的时候是左栏（可拖宽），窄的时候收成上面一条页签 */
export function PanNav({ page, view, onView }: { page: PanPage; view: PanView; onView: (v: PanView) => void }) {
  const pane = usePaneWidth('tools:baidu-pan:nav', 216, 180, 340)
  const [leaving, setLeaving] = useState(false)
  const jobs = page.data?.jobs ?? []
  const open = jobs.filter(isOpen).length
  return (
    <>
      <aside
        style={{ width: pane.width }}
        className="relative hidden shrink-0 flex-col gap-4 border-r bg-panel p-3 @3xl:flex"
        data-pan-nav
      >
        <nav className="flex flex-col gap-0.5" aria-label={t('网盘导航')}>
          {views().map((v) => (
            <SidePanelRow
              key={v.id}
              size="md"
              icon={v.icon}
              label={v.label}
              on={view === v.id}
              onClick={() => onView(v.id)}
              meta={v.id === 'transfers' && open ? open : undefined}
            />
          ))}
        </nav>
        <RunningNow jobs={jobs} onClick={() => onView('transfers')} />
        <span className="flex-1" />
        <AccountCard page={page} onLeave={() => setLeaving(true)} />
        <ResizeHandle pane={pane} side="right" />
      </aside>
      <TabBar
        label={t('网盘导航')}
        variant="underline"
        className="px-3 @3xl:hidden"
        trailing={
          page.data?.account.state === 'in' && (
            <Menu>
              <MenuTrigger asChild>
                <IconButton icon={MoreHorizontal} size="sm" label={t('账号操作')} />
              </MenuTrigger>
              <MenuContent>
                <AccountMenuItems page={page} onLeave={() => setLeaving(true)} />
              </MenuContent>
            </Menu>
          )
        }
      >
        {views().map((v) => (
          <TabItem
            key={v.id}
            active={view === v.id}
            onSelect={() => onView(v.id)}
            icon={<v.icon className="h-4 w-4" />}
            tag={v.id === 'transfers' && open ? open : undefined}
          >
            {v.label}
          </TabItem>
        ))}
      </TabBar>
      <ConfirmDialog
        open={leaving}
        onOpenChange={setLeaving}
        title={t('退出百度网盘？')}
        description={t('会清掉这台电脑上的百度授权，排队的任务停在那里，重新授权后接着下。已经下好的文件不受影响。')}
        confirmText={t('退出登录')}
        onConfirm={() => {
          setLeaving(false)
          void page.run('logout', () => call(C.panLogout, { body: {} }))
        }}
      />
    </>
  )
}

/** 正在下的那一个：在哪个视图都看得到进度，点了去传输列表 */
function RunningNow({ jobs, onClick }: { jobs: PanJob[]; onClick: () => void }) {
  const speeds = useSpeeds(jobs)
  const j = jobs.find(isLive)
  if (!j) return null
  const known = j.status === 'downloading' && !j.blind && !!j.total
  const speed = known ? speeds[j.id] : undefined
  return (
    <button
      type="button"
      onClick={onClick}
      title={t('去传输列表看')}
      className="flex cursor-pointer flex-col gap-1.5 rounded-lg bg-hover px-3 py-2.5 text-left hover:bg-active"
      data-pan-running
    >
      <span className="truncate text-footnote font-medium">{j.title}</span>
      <Progress
        size="xs"
        tone="run"
        label={t('下载进度')}
        value={j.received}
        max={j.total || 1}
        indeterminate={!known}
      />
      <span className="flex justify-between gap-2 text-caption text-muted tabular-nums">
        <span>
          {known
            ? `${Math.floor((j.received / j.total!) * 100)}%`
            : j.status === 'saving'
              ? t('转存到网盘')
              : t('下载中')}
        </span>
        {speed !== undefined && <span>{t('{speed}/秒', { speed: formatBytes(speed) })}</span>}
      </span>
    </button>
  )
}

function AccountMenuItems({ page, onLeave }: { page: PanPage; onLeave: () => void }) {
  if (page.data?.account.state !== 'in') return null
  return (
    <>
      <MenuItem onSelect={() => void page.run('refresh', () => call(C.panRefresh, { body: {} }))}>
        <RotateCw className="h-4 w-4" />
        {t('重新查账号和容量')}
      </MenuItem>
      <MenuSeparator />
      <MenuItem danger onSelect={onLeave}>
        <LogOut className="h-4 w-4" />
        {t('退出登录')}
      </MenuItem>
    </>
  )
}

/** 左下角：登录着谁、什么会员、网盘还剩多少。转存会占网盘空间，快满时要看得到 */
function AccountCard({ page, onLeave }: { page: PanPage; onLeave: () => void }) {
  const account = page.data?.account
  if (!account) return null
  if (account.state !== 'in')
    return (
      <div className="flex items-center gap-2.5 border-t px-1 pt-3 text-caption text-subtle">
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-sel">
          <Cloud className="h-4 w-4" />
        </span>
        {account.state === 'checking' ? t('正在连百度网盘') : t('还没连上百度网盘')}
      </div>
    )
  const q = account.quota
  const full = !!q && q.used / q.total > 0.95
  const name = account.name || t('已授权')
  return (
    <div className="flex flex-col gap-3 border-t px-1 pt-3" data-pan-account>
      {q && (
        <div className="flex flex-col gap-1.5">
          <Progress label={t('网盘已用空间')} value={q.used} max={q.total} tone={full ? 'warning' : 'accent'} />
          <span className={full ? 'text-caption text-warning' : 'text-caption text-muted'}>
            {t('已用 {used} / {total}', { used: formatBytes(q.used), total: formatBytes(q.total) })}
          </span>
        </div>
      )}
      <div className="flex min-w-0 items-center gap-2.5">
        <span
          aria-hidden
          className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-accent-soft text-body font-medium text-accent-text"
        >
          {[...name][0]}
        </span>
        <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
          <span className="w-full truncate text-body font-medium" title={name}>
            {name}
          </span>
          <StatusPill tone={account.vip === 'vip' || account.vip === 'svip' ? 'ok' : 'idle'}>
            {VIP[account.vip]()}
          </StatusPill>
        </span>
        <Menu>
          <MenuTrigger asChild>
            <IconButton icon={MoreHorizontal} size="sm" label={t('账号操作')} disabled={!!page.busy} />
          </MenuTrigger>
          <MenuContent>
            <AccountMenuItems page={page} onLeave={onLeave} />
          </MenuContent>
        </Menu>
      </div>
    </div>
  )
}
