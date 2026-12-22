import { CirclePause, FileX2, MoreHorizontal, Plus, Power, RefreshCw, Trash2, TriangleAlert } from 'lucide-react'
import { t } from '@shared/i18n'
import { toolsContract as C } from '@shared/api-contract/tools'
import type { AppProxyProgram } from '@shared/tools/app-proxy/schema'
import { closedBy } from '@shared/tools/app-proxy/status'
import { formatDuration } from '@shared/summary'
import { call } from '@/lib/api/call'
import { useNow } from '@/lib/useNow'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { Select } from '@/components/ui/input'
import { openMenu, openMenuAt } from '@/components/ui/item-menu'
import { SplitPanes } from '@/components/ui/split-pane'
import { StatusPill } from '@/components/ui/status-pill'
import { Switch } from '@/components/ui/switch'
import { PaneSection } from '../frame/ToolFrame'
import { EventsSection, Notice, Rule } from './bits'
import { Connections } from './Connections'
import { programMenu, type Ctx } from './menus'
import { ProgramChain } from './ProgramChain'
import { pageActions, useAppProxyLive } from './use-app-proxy'
import { fileName, programOf, STATE, viaOptions } from './view'

interface Props extends Ctx {
  p: AppProxyProgram
}

/** 一个程序：现在能不能联网、从哪条线路出去、在连哪些网站 */
export function ProgramDetail({ p, ...x }: Props) {
  const { page, o, ask } = x
  const act = pageActions(page)
  const table = useAppProxyLive()
  const st = programOf(o, p.id)
  // 文件不在了就谈不上走没走代理：不能还绿着写「走代理中」
  const lost = !!o.files[p.id]?.missing
  const look = lost ? { tone: 'err' as const, label: () => t('找不到程序文件') } : STATE[st.state]
  const remove = () => ask({ do: 'remove', of: { kind: 'program', id: p.id } })
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-app-proxy-program={p.id} data-state={st.state}>
      <header
        className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b px-4 py-3 md:px-5"
        onContextMenu={(e) => openMenu(e, programMenu(x, p))}
      >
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
          <Button size="sm" variant="secondary" onClick={remove}>
            <Trash2 className="h-3.5 w-3.5" />
            {t('移除')}
          </Button>
          <IconButton
            icon={MoreHorizontal}
            size="sm"
            label={t('更多')}
            aria-haspopup="menu"
            onClick={(e) => openMenuAt(e.currentTarget, programMenu(x, p))}
          />
        </div>
      </header>
      <FileNotice x={x} p={p} onRemove={remove} />
      <StateNotice {...x} p={p} onRemove={remove} />
      <ProgramChain x={x} p={p} conns={table.live?.conns.filter((c) => c.program === p.id).length ?? 0} />
      <SplitPanes
        id="tools-app-proxy-detail"
        at="md"
        size="320px"
        min={260}
        mainMin={420}
        pane={<Side page={page} o={o} p={p} />}
      >
        <Connections page={page} program={p.id} state={st.state} table={table} />
      </SplitPanes>
    </div>
  )
}

/** 名单按路径认程序：文件不在了、同名的另一份在外面跑，都等于没管到，要说出来 */
function FileNotice({ x, p, onRemove }: { x: Ctx; p: AppProxyProgram; onRemove: () => void }) {
  const f = x.o.files[p.id]
  const adding = x.page.busy.includes('add')
  if (!f) return null
  if (f.missing)
    return (
      <Notice
        tone="err"
        icon={FileX2}
        data-app-proxy-notice="missing"
        title={t('找不到这个程序文件了')}
        actions={
          <>
            <Button size="sm" variant="primary" onClick={() => x.ask({ do: 'exe', program: p })}>
              {t('换程序文件')}
            </Button>
            <Button size="sm" variant="secondary" onClick={onRemove}>
              {t('从名单移除')}
            </Button>
          </>
        }
      >
        {t('可能卸载了，或者装到了别的位置。名单按路径认程序，新装的那一份现在直接上网，要在这里换成它。')}
      </Notice>
    )
  const exes = f.strays.map((s) => s.exe)
  const add = () =>
    x.page.run('add', () =>
      call(C.appProxyAddPrograms, { body: { items: f.strays.map((s) => ({ ...s, cli: '' })), via: p.via } }),
    )
  return (
    <Notice
      tone="wait"
      icon={TriangleAlert}
      data-app-proxy-notice="strays"
      title={t('还有 {n} 个 {file} 正在运行，不在名单里，没走代理', { n: exes.length, file: fileName(p.exe) })}
      actions={
        <>
          <Button size="sm" variant="primary" disabled={adding} onClick={() => void add()}>
            <Plus className="h-3.5 w-3.5" />
            {t('也加进名单')}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={x.page.busy.includes('ignore')}
            onClick={() => void pageActions(x.page).ignore(exes)}
          >
            {t('不用管')}
          </Button>
        </>
      }
    >
      {exes.map((e) => (
        <span key={e} className="block truncate font-mono" title={e}>
          {e}
        </span>
      ))}
    </Notice>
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

function Side({ page, o, p }: Pick<Props, 'page' | 'o' | 'p'>) {
  const patch = (body: { via?: string; children?: boolean }) => pageActions(page).patchProgram(p.id, body)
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
      <EventsSection page={page} o={o} of={p.id} />
    </>
  )
}
