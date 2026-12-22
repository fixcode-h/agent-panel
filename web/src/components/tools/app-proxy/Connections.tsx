import { useState } from 'react'
import { Eraser, Unplug, X } from 'lucide-react'
import { t } from '@shared/i18n'
import type { PastConn } from '@shared/tools/app-proxy/schema'
import { online } from '@shared/tools/app-proxy/status'
import type { ProgramState } from '@shared/tools/app-proxy/schema'
import { useNow } from '@/lib/useNow'
import { cn } from '@/lib/utils'
import { fmtDuration } from '@shared/duration'
import { IconButton } from '@/components/ui/icon-button'
import { openMenu } from '@/components/ui/item-menu'
import { SearchBox } from '@/components/ui/search-box'
import { TabBar, TabItem } from '@/components/ui/tab-bar'
import { Dot } from './bits'
import { connMenu } from './menus'
import { pageActions, type AppProxyPage, type useAppProxyLive } from './use-app-proxy'
import { clock, rate, size } from './view'

const TH = 'h-8 px-2 text-left font-normal whitespace-nowrap first:pl-4 last:pr-4 md:first:pl-5 md:last:pr-5'
const TD = 'h-9 px-2 whitespace-nowrap first:pl-4 last:pr-4 md:first:pl-5 md:last:pr-5'
const NUM = 'text-right text-footnote tabular-nums'

type Tab = 'live' | 'closed' | 'blocked'

/** 这个程序在连哪些网站：正在连的、最近断开的、被拦下的。不能联网时先看被拦下的 */
export function Connections({
  page,
  program,
  state,
  table,
}: {
  page: AppProxyPage
  program: string
  state: ProgramState
  table: ReturnType<typeof useAppProxyLive>
}) {
  const [picked, setPicked] = useState<Tab>()
  const [q, setQ] = useState('')
  const now = useNow(true)
  const act = pageActions(page)
  const { live, error } = table
  const hit = (host: string) => !q || host.toLowerCase().includes(q.toLowerCase())
  const of = <T extends { program: string; host: string }>(list: T[] | undefined) =>
    (list ?? []).filter((c) => c.program === program)
  const conns = of(live?.conns)
  const closed = of(live?.closed)
  const blocked = of(live?.blocked)
  const ok = online(state)
  const tab = picked ?? (ok ? 'live' : 'blocked')
  const total = { live: conns, closed, blocked }[tab].length
  const shown = { live: conns, closed, blocked }[tab].filter((c) => hit(c.host)).length
  const empty = q
    ? t('没有符合的网站')
    : { live: t('现在没有连接'), closed: t('还没有断开过的连接'), blocked: t('没有被拦下的连接') }[tab]
  return (
    <div className="@container flex min-h-0 flex-1 flex-col" data-app-proxy-conns={tab}>
      <TabBar
        label={t('连接')}
        variant="underline"
        className="px-3 md:px-4"
        trailing={
          <>
            {total > 0 &&
              (tab === 'live' ? (
                <IconButton
                  icon={Unplug}
                  size="sm"
                  label={t('全部断开，程序会自己重连')}
                  onClick={() => void act.cut(program)}
                />
              ) : (
                <IconButton
                  icon={Eraser}
                  size="sm"
                  label={t('清空这张表')}
                  onClick={() => void act.clear(program, tab)}
                />
              ))}
            <div className="hidden w-40 @md:block @2xl:w-52">
              <SearchBox live placeholder={t('搜网站')} onSearch={setQ} />
            </div>
          </>
        }
      >
        <TabItem active={tab === 'live'} onSelect={() => setPicked('live')} tag={<Count n={conns.length} />}>
          {t('正在连')}
        </TabItem>
        <TabItem active={tab === 'closed'} onSelect={() => setPicked('closed')} tag={<Count n={closed.length} />}>
          {t('最近断开')}
        </TabItem>
        <TabItem
          active={tab === 'blocked'}
          onSelect={() => setPicked('blocked')}
          tag={<Count n={blocked.length} err={!ok && blocked.length > 0} />}
        >
          {t('被拦下')}
        </TabItem>
      </TabBar>
      <div className="min-h-0 flex-1 overflow-auto">
        {!live || !shown ? (
          <p className="px-4 py-6 text-body text-subtle md:px-5">
            {live ? empty : error ? t('读取失败：{error}', { error }) : t('读取中…')}
          </p>
        ) : tab === 'live' ? (
          <table className="w-full text-body">
            <thead className="sticky top-0 z-1 bg-bg text-footnote text-subtle">
              <tr className="border-b">
                <th className={cn(TH, 'w-full')}>{t('网站')}</th>
                <th className={cn(TH, 'text-right')}>{t('速度')}</th>
                <th className={cn(TH, 'text-right')}>{t('已传')}</th>
                <th className={cn(TH, 'text-right')}>{t('时长')}</th>
                <th className="w-9" aria-label={t('操作')} />
              </tr>
            </thead>
            <tbody>
              {conns
                .filter((c) => hit(c.host))
                .map((c) => (
                  <tr
                    key={c.id}
                    className="group border-b border-line/60 hover:bg-hover"
                    onContextMenu={(e) => openMenu(e, connMenu({ page }, program, c.host, 'live', c.id))}
                  >
                    <Host host={c.host} tone="ok" />
                    <td className={cn(TD, NUM, !c.rate && 'text-subtle')}>{rate(c.rate)}</td>
                    <td className={cn(TD, NUM)}>{size(c.total)}</td>
                    <td className={cn(TD, NUM, 'text-muted')}>
                      {fmtDuration(Math.round((now - c.since) / 1000) * 1000)}
                    </td>
                    <td className="pr-3">
                      <IconButton
                        icon={X}
                        reveal="hover"
                        label={t('断开这一条')}
                        onClick={() => void act.cut(program, c.id)}
                      />
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        ) : (
          <Past page={page} tab={tab} rows={(tab === 'closed' ? closed : blocked).filter((c) => hit(c.host))} />
        )}
      </div>
    </div>
  )
}

function Past({ page, rows, tab }: { page: AppProxyPage; rows: PastConn[]; tab: 'closed' | 'blocked' }) {
  const why = tab === 'blocked'
  return (
    <table className="w-full text-body">
      <thead className="sticky top-0 z-1 bg-bg text-footnote text-subtle">
        <tr className="border-b">
          <th className={cn(TH, 'w-full')}>{t('网站')}</th>
          <th className={cn(TH, 'text-right')}>{t('次数')}</th>
          {why ? <th className={TH}>{t('原因')}</th> : <th className={cn(TH, 'text-right')}>{t('已传')}</th>}
          <th className={cn(TH, 'text-right')}>{t('最近一次')}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((c) => (
          <tr
            key={c.host}
            className="border-b border-line/60 hover:bg-hover"
            onContextMenu={(e) => openMenu(e, connMenu({ page }, c.program, c.host, tab))}
          >
            <Host host={c.host} tone={why ? 'err' : 'idle'} />
            <td className={cn(TD, NUM)}>{c.times}</td>
            {why ? (
              <td className={cn(TD, 'text-footnote text-muted')}>{c.why}</td>
            ) : (
              <td className={cn(TD, NUM)}>{size(c.total)}</td>
            )}
            <td className={cn(TD, NUM, 'text-muted')}>{clock(c.at)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

const Host = ({ host, tone }: { host: string; tone: 'ok' | 'err' | 'idle' }) => (
  <td className={cn(TD, 'max-w-0')}>
    <span className="flex items-center gap-2 font-mono text-footnote">
      <Dot tone={tone} />
      <span className="truncate" title={host}>
        {host}
      </span>
    </span>
  </td>
)

const Count = ({ n, err }: { n: number; err?: boolean }) => (
  <span className={cn('font-mono text-caption', err ? 'text-danger' : 'text-subtle')}>{n}</span>
)
