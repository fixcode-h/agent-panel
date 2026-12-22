import { useState } from 'react'
import {
  CirclePause,
  Globe,
  House,
  MapPin,
  MoreHorizontal,
  Power,
  RefreshCw,
  Repeat,
  SquareTerminal,
  TriangleAlert,
  Waypoints,
} from 'lucide-react'
import { t } from '@shared/i18n'
import { toolsContract as C } from '@shared/api-contract/tools'
import type { AppProxyOverview, AppProxyProgram, SubProxy } from '@shared/tools/app-proxy/schema'
import { closedBy, online } from '@shared/tools/app-proxy/status'
import { formatDuration } from '@shared/summary'
import { call } from '@/lib/api/call'
import { useNow } from '@/lib/useNow'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/dialog'
import { IconButton } from '@/components/ui/icon-button'
import { Select } from '@/components/ui/input'
import { ChainLink, ChainNode, LinkChain } from '@/components/ui/link-chain'
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '@/components/ui/menu'
import { SplitPanes } from '@/components/ui/split-pane'
import { StatusPill, type StatusTone } from '@/components/ui/status-pill'
import { Switch } from '@/components/ui/switch'
import { PaneSection } from '../frame/ToolFrame'
import { EventList, Notice, Rule } from './bits'
import { Connections } from './Connections'
import { pageActions, useAppProxyLive, type AppProxyPage } from './use-app-proxy'
import { ago, fileName, ms, place, programOf, STATE, statusOf, viaOptions, type Selected } from './view'

interface Props {
  page: AppProxyPage
  o: AppProxyOverview
  p: AppProxyProgram
  go: (s: Selected) => void
}

/** 一个程序：现在能不能联网、从哪条线路出去、在连哪些网站 */
export function ProgramDetail({ page, o, p, go }: Props) {
  const act = pageActions(page)
  const table = useAppProxyLive()
  const [removing, setRemoving] = useState(false)
  const st = programOf(o, p.id)
  const look = STATE[st.state]
  const remove = () => page.run('remove', () => call(C.appProxyRemoveProgram, { params: { id: p.id } }))
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-app-proxy-program={p.id} data-state={st.state}>
      <header className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b px-4 py-3 md:px-5">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h3 className="truncate text-heading font-semibold">{p.name}</h3>
            <StatusPill tone={look.tone} spin={st.state === 'checking'}>
              {look.label()}
            </StatusPill>
          </div>
          <p className="mt-0.5 truncate font-mono text-footnote text-subtle" title={p.exe}>
            {p.exe}
          </p>
        </div>
        <div className="ml-auto flex items-center gap-2">
          <label className="flex h-8 cursor-pointer items-center gap-2 text-body text-muted">
            {p.enabled ? t('走代理') : t('打开后走代理')}
            <Switch
              checked={p.enabled}
              onCheckedChange={(v) => void act.program(p.id, v)}
              aria-label={t('{name} 走代理', { name: p.name })}
            />
          </label>
          <Menu>
            <MenuTrigger asChild>
              <IconButton icon={MoreHorizontal} size="sm" label={t('更多')} />
            </MenuTrigger>
            <MenuContent>
              <MenuItem disabled={!st.proxy} onSelect={() => void act.check(st.proxy)}>
                {t('重新检测线路')}
              </MenuItem>
              <MenuSeparator />
              <MenuItem danger onSelect={() => setRemoving(true)}>
                {t('从名单移除')}
              </MenuItem>
            </MenuContent>
          </Menu>
        </div>
      </header>
      <StateNotice page={page} o={o} p={p} go={go} onRemove={() => setRemoving(true)} />
      <Chain page={page} o={o} p={p} go={go} conns={table.live?.conns.filter((c) => c.program === p.id).length ?? 0} />
      <SplitPanes
        id="tools-app-proxy-detail"
        at="md"
        size="320px"
        min={260}
        mainMin={420}
        pane={<Side page={page} o={o} p={p} />}
      >
        <Connections program={p.id} state={st.state} table={table} />
      </SplitPanes>
      <ConfirmDialog
        open={removing}
        title={t('把「{name}」从名单移除？', { name: p.name })}
        description={t('移除后它直接上网，不再走代理，也不再拦它。换名单时名单里别的程序会断一下网，几秒就好。')}
        confirmText={t('移除')}
        onOpenChange={setRemoving}
        onConfirm={async () => {
          await remove()
          setRemoving(false)
        }}
      />
    </div>
  )
}

/** 不能联网时说清楚为什么、怎么恢复；能联网时不占地方 */
function StateNotice({ page, o, p, go, onRemove }: Props & { onRemove: () => void }) {
  const act = pageActions(page)
  const st = programOf(o, p.id)
  const now = useNow(st.state === 'down')
  const proxy = o.config.proxies.find((x) => x.id === st.proxy)
  const see = proxy && (
    <Button size="sm" variant="secondary" onClick={() => go({ kind: 'proxy', id: proxy.id })}>
      {t('看「{name}」', { name: proxy.name })}
    </Button>
  )
  if (st.state === 'down')
    return (
      <Notice
        tone="err"
        icon={TriangleAlert}
        data-app-proxy-notice="down"
        title={t('{why}，这个程序已断网 {time}', {
          why: st.why,
          time: formatDuration(now - st.since) || t('不到 1 秒'),
        })}
        actions={
          <>
            <Button
              size="sm"
              variant="secondary"
              disabled={o.busy.includes(st.proxy)}
              onClick={() => void act.check(st.proxy)}
            >
              <RefreshCw className={cn('h-3.5 w-3.5', o.busy.includes(st.proxy) && 'animate-spin')} />
              {t('现在重试')}
            </Button>
            {see}
          </>
        }
      >
        {t('没有从别的线路出去。每 10 秒自动重试一次，通了就接着用，不用重启程序。')}
      </Notice>
    )
  if (st.state === 'off')
    return (
      <Notice
        tone="idle"
        icon={CirclePause}
        data-app-proxy-notice="off"
        title={t('开关已关，这个程序不能联网')}
        actions={
          <>
            <Button size="sm" variant="primary" onClick={() => void act.program(p.id, true)}>
              <Power className="h-3.5 w-3.5" />
              {t('打开')}
            </Button>
            <Button size="sm" variant="secondary" onClick={onRemove}>
              {t('从名单移除')}
            </Button>
          </>
        }
      >
        {t('想让它恢复直接上网，要从名单里移除。')}
      </Notice>
    )
  if (st.state === 'poff') {
    const by = closedBy(o.config, st.proxy)
    return (
      <Notice
        tone="wait"
        icon={CirclePause}
        data-app-proxy-notice="poff"
        title={t('{why}，这个程序不能联网', { why: st.why })}
        actions={
          <>
            {by && (
              <Button size="sm" variant="primary" onClick={() => void act.proxy(by.id, true)}>
                <Power className="h-3.5 w-3.5" />
                {t('打开「{name}」', { name: by.name })}
              </Button>
            )}
            {see}
          </>
        }
      >
        {t('它不会改成直接上网，也不会自己换别的线路。')}
      </Notice>
    )
  }
  if (st.state === 'none')
    return (
      <Notice tone="wait" icon={CirclePause} data-app-proxy-notice="none" title={t('没有能走的代理，这个程序不能联网')}>
        {t('加一个代理，或者在下面「怎么走」里换一条线路。')}
      </Notice>
    )
  if (st.state === 'core' && !o.job)
    return (
      <Notice
        tone="err"
        icon={TriangleAlert}
        data-app-proxy-notice="core"
        title={t('{why}，这个程序已断网', { why: st.why })}
      />
    )
  return null
}

/** 程序 → 订阅节点 → 静态 IP → 网站看到的 IP：断在哪一段一眼看到 */
function Chain({ page, o, p, go, conns }: Props & { conns: number }) {
  const act = pageActions(page)
  const now = useNow(true, 30_000)
  const st = programOf(o, p.id)
  const proxy = o.config.proxies.find((x) => x.id === st.proxy)
  const s = statusOf(o, st.proxy)
  const ok = online(st.state)
  const subId = proxy?.kind === 'static' ? proxy.through : st.proxy
  const sub = o.config.proxies.find((x) => x.kind === 'sub' && x.id === subId) as SubProxy | undefined
  // 开关关着、组件没跑这些是「没在用」，不是线路坏了，线路上的端点按灰色画
  const idle = !ok && st.state !== 'down'
  const nodeTone: StatusTone = idle ? 'idle' : s.broken === 'node' ? 'err' : 'ok'
  const lastTone: StatusTone = idle ? 'idle' : st.state === 'down' ? 'err' : 'ok'
  const exitOk = ok && !!s.exit
  const own = proxy?.kind === 'static' && s.exit?.ip === proxy.host
  return (
    <LinkChain tight className="shrink-0 border-b px-4 py-4 md:px-5">
      <ChainNode
        icon={SquareTerminal}
        tone={STATE[st.state].tone}
        title={t('程序')}
        main={fileName(p.exe)}
        data-chain-node="program"
      >
        {!ok
          ? st.state === 'bare'
            ? t('没接管，它在直接上网')
            : t('新的连接都被拦下')
          : p.children
            ? t('{n} 条连接，带上它启动的程序', { n: conns })
            : t('{n} 条连接', { n: conns })}
      </ChainNode>
      <ChainLink tone={idle ? 'err' : 'ok'} title={idle ? t('出不去') : t('已接管')} />
      {(sub || !proxy) && (
        <ChainNode
          icon={Waypoints}
          tone={proxy ? nodeTone : 'idle'}
          title={t('订阅节点')}
          main={s.node || '—'}
          data-chain-node="node"
          tools={
            sub && (
              <IconButton
                icon={Repeat}
                size="sm"
                label={t('换节点')}
                onClick={() => go({ kind: 'proxy', id: sub.id })}
              />
            )
          }
        >
          {!proxy ? (
            t('还没有代理')
          ) : !sub?.enabled ? (
            t('订阅关着')
          ) : idle ? (
            t('没在用')
          ) : s.broken === 'node' ? (
            <span className="text-danger">{s.why}</span>
          ) : (
            [sub.mode === 'pick' ? t('固定一个') : t('自动挑最快'), s.nodeMs ? ms(s.nodeMs) : '']
              .filter(Boolean)
              .join(' · ')
          )}
        </ChainNode>
      )}
      {proxy?.kind === 'static' && (
        <>
          {sub && <ChainLink tone={lastTone} title={st.state === 'down' ? t('到静态 IP 断了') : t('到静态 IP')} />}
          <ChainNode
            icon={House}
            tone={lastTone}
            title={t('静态 IP')}
            main={proxy.host}
            data-chain-node="static"
            tools={
              <IconButton
                icon={RefreshCw}
                size="sm"
                label={t('重新检测')}
                disabled={o.busy.includes(proxy.id)}
                onClick={() => void act.check(proxy.id)}
              />
            }
          >
            {idle ? (
              t('没在用')
            ) : s.broken === 'static' ? (
              <span className="text-danger">{s.why}</span>
            ) : st.state === 'down' ? (
              t('前面的节点断了，到不了这里')
            ) : (
              [place(s.exit), s.ms ? ms(s.ms) : ''].filter(Boolean).join(' · ') || t('正在检测')
            )}
          </ChainNode>
        </>
      )}
      <ChainLink tone={ok ? 'ok' : 'idle'} title={t('到网站')} />
      <ChainNode
        icon={exitOk ? MapPin : Globe}
        tone={exitOk ? 'ok' : 'idle'}
        title={t('网站看到的 IP')}
        main={exitOk ? s.exit!.ip : '—'}
        data-chain-node="exit"
      >
        {!ok
          ? st.state === 'bare'
            ? t('你自己的 IP')
            : t('没有流量出去')
          : !s.exit
            ? t('正在核对')
            : own
              ? t('和静态 IP 一致 · {time}核对', { time: ago(s.exit.at, now) })
              : [place(s.exit), t('{time}核对', { time: ago(s.exit.at, now) })].filter(Boolean).join(' · ')}
      </ChainNode>
    </LinkChain>
  )
}

function Side({ page, o, p }: Omit<Props, 'go'>) {
  const patch = (body: { via?: string; children?: boolean }) =>
    page.run('patch', () => call(C.appProxyPatchProgram, { params: { id: p.id }, body }))
  const others = o.localProxies.join('、')
  return (
    <>
      <PaneSection title={t('怎么走')}>
        <Select
          size="sm"
          aria-label={t('线路')}
          value={p.via}
          onChange={(e) => void patch({ via: e.target.value })}
          options={viaOptions(o)}
          disabled={page.busy.includes('patch')}
        />
        <Rule title={t('带上它启动的程序')} note={t('git、node、npm 这些也走同一条线路')}>
          <Switch
            checked={p.children}
            disabled={page.busy.includes('patch')}
            onCheckedChange={(v) => void patch({ children: v })}
            aria-label={t('带上它启动的程序')}
          />
        </Rule>
        <Rule title="UDP" note={t('拦下，程序会改用 TCP，网页和 Agent 都照常用')}>
          <span className="text-body text-muted">{t('拦下')}</span>
        </Rule>
        <Rule title={t('本机和局域网')} note={t('127.0.0.1、192.168.x.x 照常直接连')}>
          <span className="text-body text-muted">{t('不走代理')}</span>
        </Rule>
        {(others || !o.config.blockOthers) && (
          <Rule
            title={t('拦住电脑上别的代理')}
            note={
              others
                ? t('{list} 开着。连上它就绕开了这里的线路，所以名单里的程序都不让连', { list: others })
                : t('电脑上开着别的代理软件时，不让名单里的程序连它')
            }
          >
            <Switch
              checked={o.config.blockOthers}
              onCheckedChange={(v) =>
                void page.flip(
                  (c) => ({ ...c, blockOthers: v }),
                  () => call(C.appProxyPatch, { body: { blockOthers: v } }),
                )
              }
              aria-label={t('拦住电脑上别的代理')}
            />
          </Rule>
        )}
      </PaneSection>
      <PaneSection title={t('最近发生的事')} grow>
        <EventList events={o.events} of={p.id} />
      </PaneSection>
    </>
  )
}
