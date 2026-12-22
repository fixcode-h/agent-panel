import { useState, type ReactNode } from 'react'
import { CirclePause, MoreHorizontal, Power, RefreshCw, TriangleAlert } from 'lucide-react'
import { t } from '@shared/i18n'
import { toolsContract as C } from '@shared/api-contract/tools'
import { formatDuration } from '@shared/summary'
import type { AppProxyItem, AppProxyOverview } from '@shared/tools/app-proxy/schema'
import { closedBy, online, usersOf } from '@shared/tools/app-proxy/status'
import { call } from '@/lib/api/call'
import { useNow } from '@/lib/useNow'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/dialog'
import { IconButton } from '@/components/ui/icon-button'
import { InlineRename } from '@/components/ui/inline-rename'
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '@/components/ui/menu'
import { StatusPill } from '@/components/ui/status-pill'
import { Switch } from '@/components/ui/switch'
import { AppIcon, Dot, Notice, Rule } from './bits'
import { useAppIcons } from './use-apps'
import { pageActions, type AppProxyPage } from './use-app-proxy'
import { programOf, proxyLook, STATE, statusOf, type Selected } from './view'

export interface ProxyProps<T extends AppProxyItem> {
  page: AppProxyPage
  o: AppProxyOverview
  p: T
  go: (s: Selected) => void
}

/** 订阅和静态 IP 共用的页头：名字（能改）、状态、开关、更多（改地址、删除） */
export function ProxyHead({
  page,
  o,
  p,
  sub,
  editLabel,
  onEdit,
  children,
}: Omit<ProxyProps<AppProxyItem>, 'go'> & {
  sub: ReactNode
  editLabel: string
  onEdit: () => void
  children?: ReactNode
}) {
  const act = pageActions(page)
  const [renaming, setRenaming] = useState(false)
  const [removing, setRemoving] = useState(false)
  const look = proxyLook(o, p)
  const users = usersOf(o.config, p.id)
  const rename = (name: string) => {
    setRenaming(false)
    if (!name.trim() || name === p.name) return
    void page.run('rename', () => call(C.appProxyPatchProxy, { params: { id: p.id }, body: { name } }))
  }
  return (
    <header className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b px-4 py-3 md:px-5">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          {renaming ? (
            <InlineRename
              value={p.name}
              label={t('代理的名字')}
              maxLength={60}
              onCommit={rename}
              onCancel={() => setRenaming(false)}
            />
          ) : (
            <h3 className="truncate text-heading font-semibold">{p.name}</h3>
          )}
          <StatusPill tone={look.tone} spin={look.tone === 'run'}>
            {look.label}
          </StatusPill>
          {o.config.exit === p.id && <Badge tone="accent">{t('统一出口')}</Badge>}
        </div>
        <p className="mt-0.5 truncate text-footnote text-subtle">{sub}</p>
      </div>
      <div className="ml-auto flex items-center gap-2">
        {children}
        <label className="flex h-8 cursor-pointer items-center gap-2 text-body text-muted">
          {t('启用')}
          <Switch
            checked={p.enabled}
            onCheckedChange={(v) => void act.proxy(p.id, v)}
            aria-label={t('启用「{name}」', { name: p.name })}
          />
        </label>
        <Menu>
          <MenuTrigger asChild>
            <IconButton icon={MoreHorizontal} size="sm" label={t('更多')} />
          </MenuTrigger>
          <MenuContent>
            <MenuItem onSelect={() => setRenaming(true)}>{t('改名')}</MenuItem>
            <MenuItem onSelect={onEdit}>{editLabel}</MenuItem>
            <MenuSeparator />
            <MenuItem danger onSelect={() => setRemoving(true)}>
              {t('删除')}
            </MenuItem>
          </MenuContent>
        </Menu>
      </div>
      <ConfirmDialog
        open={removing}
        title={t('删掉「{name}」？', { name: p.name })}
        description={
          users.length
            ? t('{list} 走它。删掉后它们不会改成直接上网，会一直断网，直到你给它们换一条线路。', {
                list: users.map((a) => a.name).join('、'),
              })
            : t('现在没有程序走它。地址和密码会一起删掉。')
        }
        onOpenChange={setRemoving}
        onConfirm={async () => {
          await page.run('remove', () => call(C.appProxyRemoveProxy, { params: { id: p.id } }))
          setRemoving(false)
        }}
      />
    </header>
  )
}

/** 代理关着、断了时的一条：影响哪些程序、怎么恢复 */
export function ProxyNotice({ page, o, p }: Omit<ProxyProps<AppProxyItem>, 'go'>) {
  const act = pageActions(page)
  const s = statusOf(o, p.id)
  const now = useNow(s.state === 'down')
  const names = usersOf(o.config, p.id)
    .map((a) => a.name)
    .join('、')
  const by = closedBy(o.config, p.id)
  if (by)
    return (
      <Notice
        tone={by.id === p.id ? 'idle' : 'wait'}
        icon={CirclePause}
        data-app-proxy-notice="off"
        title={by.id === p.id ? t('这个代理关着') : t('它要先经过「{name}」，那边关着', { name: by.name })}
        actions={
          <Button size="sm" variant="primary" onClick={() => void act.proxy(by.id, true)}>
            <Power className="h-3.5 w-3.5" />
            {by.id === p.id ? t('打开') : t('打开「{name}」', { name: by.name })}
          </Button>
        }
      >
        {names && t('{list} 走它，现在不能联网。它们不会改成直接上网，也不会自己换别的线路。', { list: names })}
      </Notice>
    )
  if (s.state !== 'down') return null
  const busy = o.busy.includes(p.id)
  return (
    <Notice
      tone="err"
      icon={TriangleAlert}
      data-app-proxy-notice="down"
      title={t('{why}，已经断了 {time}', { why: s.why, time: formatDuration(now - s.since) || t('不到 1 秒') })}
      actions={
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => void act.check(p.id)}>
          <RefreshCw className={cn('h-3.5 w-3.5', busy && 'animate-spin')} />
          {t('现在重试')}
        </Button>
      }
    >
      {names
        ? t('{list} 走它，已经断网。每 10 秒自动重试一次，通了就恢复。', { list: names })
        : t('每 10 秒自动重试一次，通了就恢复。')}
    </Notice>
  )
}

/** 哪些程序走它：关掉它会断谁的网，在这里一眼看到 */
export function ProxyUsers({ o, p, go }: Omit<ProxyProps<AppProxyItem>, 'page'>) {
  const users = usersOf(o.config, p.id)
  const iconOf = useAppIcons(users.map((a) => a.exe))
  if (!users.length) return <p className="text-footnote text-subtle">{t('现在没有程序走它')}</p>
  return (
    <ul className="-mx-2 flex flex-col" data-app-proxy-users="">
      {users.map((a) => {
        const st = programOf(o, a.id)
        return (
          <li key={a.id}>
            <button
              type="button"
              onClick={() => go({ kind: 'program', id: a.id })}
              className="flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-body hover:bg-hover"
            >
              <AppIcon icon={iconOf(a.exe)} agent={!!a.cli} />
              <span className="min-w-0 flex-1 truncate">{a.name}</span>
              <span className="flex shrink-0 items-center gap-1.5 text-footnote text-muted">
                <Dot tone={STATE[st.state].tone} />
                {st.state === 'bare' ? t('没接管') : online(st.state) ? t('能联网') : t('不能联网')}
              </span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}

/** 设成统一出口。已经是的话只说明，不给关：关了就没有出口，要换就去别的代理里点 */
export function ExitRule({ page, o, p }: Omit<ProxyProps<AppProxyItem>, 'go'>) {
  const act = pageActions(page)
  const mine = o.config.exit === p.id
  return (
    <Rule
      title={t('统一出口')}
      note={
        mine
          ? t('没单独指定线路的程序都从这里出去。想换，在别的代理里点「设成统一出口」')
          : t('没单独指定线路的程序都改从这里出去')
      }
    >
      {mine ? (
        <span className="text-body text-muted">{t('就是它')}</span>
      ) : (
        <Button size="sm" variant="secondary" disabled={page.busy.includes('exit')} onClick={() => void act.exit(p.id)}>
          {t('设成统一出口')}
        </Button>
      )}
    </Rule>
  )
}
