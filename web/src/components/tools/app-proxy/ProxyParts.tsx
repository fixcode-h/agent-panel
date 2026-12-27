import type { ReactNode } from 'react'
import { CirclePause, MoreHorizontal, Plus, Power, RefreshCw, Trash2, TriangleAlert } from 'lucide-react'
import { t } from '@shared/i18n'
import { formatDuration } from '@shared/summary'
import type { AppProxyItem } from '@shared/tools/app-proxy/schema'
import { closedBy, online, usersOf } from '@shared/tools/app-proxy/status'
import { useNow } from '@/lib/useNow'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { openMenu, openMenuAt } from '@/components/ui/item-menu'
import { StatusPill } from '@/components/ui/status-pill'
import { Switch } from '@/components/ui/switch'
import { PaneSection } from '../frame/ToolFrame'
import { AppIcon, Dot, Notice, Rule } from './bits'
import { programMenu, proxyMenu, usersItems, type Ctx } from './menus'
import { useAppIcons } from './use-apps'
import { pageActions } from './use-app-proxy'
import { programOf, proxyLook, STATE, statusOf } from './view'

export interface ProxyProps<T extends AppProxyItem> extends Ctx {
  p: T
}

/** 订阅和静态 IP 共用的页头：名字、状态、开关、删除，其余的在「更多」和右键菜单里 */
export function ProxyHead({
  p,
  sub,
  children,
  ...x
}: ProxyProps<AppProxyItem> & {
  sub: ReactNode
  children?: ReactNode
}) {
  const { page, o } = x
  const act = pageActions(page)
  const look = proxyLook(o, p)
  return (
    <header
      className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b px-4 py-3 md:px-5"
      onContextMenu={(e) => openMenu(e, proxyMenu(x, p))}
    >
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <h3 className="truncate text-heading font-semibold">{p.name}</h3>
          <StatusPill tone={look.tone} spin={look.tone === 'run'}>
            {look.label}
          </StatusPill>
          {o.config.exit === p.id && <Badge tone="accent">{t('统一出口')}</Badge>}
        </div>
        <p className="mt-0.5 truncate text-footnote text-subtle">{sub}</p>
      </div>
      <div className="ml-auto flex items-center gap-2">
        <label className="flex h-8 cursor-pointer items-center gap-2 text-body text-muted">
          {t('启用')}
          <Switch
            checked={p.enabled}
            onCheckedChange={(v) => void act.proxy(p.id, v)}
            aria-label={t('启用「{name}」', { name: p.name })}
          />
        </label>
        {children}
        <Button size="sm" variant="secondary" onClick={() => x.ask({ do: 'remove', of: { kind: 'proxy', id: p.id } })}>
          <Trash2 className="h-3.5 w-3.5" />
          {t('删除')}
        </Button>
        <IconButton
          icon={MoreHorizontal}
          size="sm"
          label={t('更多')}
          aria-haspopup="menu"
          onClick={(e) => openMenuAt(e.currentTarget, proxyMenu(x, p))}
        />
      </div>
    </header>
  )
}

/** 代理关着、断了时的一条：影响哪些程序、怎么恢复 */
export function ProxyNotice({ page, o, p }: Pick<ProxyProps<AppProxyItem>, 'page' | 'o' | 'p'>) {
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
        {names && t('{list} 走它，先暂停联网，打开后接着走。不会改成直接上网，也不会自己换别的线路。', { list: names })}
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
        ? t('{list} 走它，在等它恢复。每 10 秒自动重试一次，通了就接着走。', { list: names })
        : t('每 10 秒自动重试一次，通了就恢复。')}
    </Notice>
  )
}

/** 哪些程序走它：关掉它会断谁的网，在这里一眼看到；右上角能让别的程序也走它 */
export function UsersSection({ p, ...x }: ProxyProps<AppProxyItem>) {
  const { o, go } = x
  const users = usersOf(o.config, p.id)
  const iconOf = useAppIcons(users.map((a) => a.exe))
  return (
    <PaneSection
      title={t('走它的程序')}
      hint={t('这些程序的流量都从它出去')}
      actions={
        o.config.programs.length > 0 && (
          <IconButton
            icon={Plus}
            size="sm"
            label={t('让程序走它')}
            aria-haspopup="menu"
            onClick={(e) => openMenuAt(e.currentTarget, [{ title: t('让程序走它') }, ...usersItems(x, p)])}
          />
        )
      }
    >
      {!users.length && <p className="text-footnote text-subtle">{t('现在没有程序走它')}</p>}
      <ul className="-mx-2 flex flex-col" data-app-proxy-users="">
        {users.map((a) => {
          const st = programOf(o, a.id)
          return (
            <li key={a.id}>
              <button
                type="button"
                onClick={() => go({ kind: 'program', id: a.id })}
                onContextMenu={(e) => openMenu(e, programMenu(x, a))}
                className="flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-body hover:bg-hover"
              >
                <AppIcon icon={iconOf(a.exe)} agent={!!a.cli} />
                <span className="min-w-0 flex-1 truncate">{a.name}</span>
                <span className="flex shrink-0 items-center gap-1.5 text-footnote text-muted">
                  <Dot tone={STATE[st.state].tone} />
                  {st.state === 'bare' ? t('没接管') : online(st.state) ? t('走代理中') : t('没在走')}
                </span>
              </button>
            </li>
          )
        })}
      </ul>
    </PaneSection>
  )
}

/** 这条线路转不转 UDP：检测时顺便试出来的，不转的话走它的程序只用 TCP */
export function UdpRule({ p }: Pick<ProxyProps<AppProxyItem>, 'p'>) {
  const text = { yes: t('能转'), no: t('不转'), '': t('还没测') }[p.udp]
  return (
    <Rule title="UDP" note={t('语音、游戏、网页的 QUIC 用它。不转的话，走它的程序只用 TCP')}>
      <span className="text-body text-muted" data-app-proxy-udp={p.udp || 'none'}>
        {text}
      </span>
    </Rule>
  )
}

/** 设成统一出口。已经是的话只说明，不给关：关了就没有出口，要换就去别的代理里点 */
export function ExitRule({ page, o, p }: Pick<ProxyProps<AppProxyItem>, 'page' | 'o' | 'p'>) {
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
