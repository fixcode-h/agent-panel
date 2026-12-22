import { useState } from 'react'
import { AppWindow, House, Link2, Plus, SquareTerminal, Waypoints } from 'lucide-react'
import { t } from '@shared/i18n'
import type { AppProxyItem, AppProxyOverview } from '@shared/tools/app-proxy/schema'
import { formatBytes } from '@shared/memory'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { PaneEmpty } from '@/components/ui/empty-panel'
import { IconButton } from '@/components/ui/icon-button'
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@/components/ui/menu'
import { SplitPanes } from '@/components/ui/split-pane'
import { StatusPill } from '@/components/ui/status-pill'
import { Switch } from '@/components/ui/switch'
import { ToolFrame } from '../frame/ToolFrame'
import { AddProgram } from './AddProgram'
import { SideRow, SideTitle } from './bits'
import { FirstRun } from './FirstRun'
import { ProgramDetail } from './ProgramDetail'
import { StaticForm, SubForm } from './ProxyForms'
import { CaptureRow, SetupNotices } from './Setup'
import { StaticDetail } from './StaticDetail'
import { SubDetail } from './SubDetail'
import { useAppIcons } from './use-apps'
import { pageActions, useAppProxy, type AppProxyPage } from './use-app-proxy'
import { headline, ms, programOf, proxyLook, STATE, statusOf, type Selected } from './view'

/**
 * 小工具「程序走代理」：名单里的程序只能从指定的代理出去，代理不通、开关关掉都断网；没加进来的照常上网。
 * 设计见 ADR 0111。左边是程序和代理两份名单，右边是选中那一项的详情
 */
export function AppProxyTool() {
  const page = useAppProxy()
  const { data } = page
  // 三步都做完才进正式页面；之后把程序删光也不退回来，那时左边的代理还要能管
  const [entered, setEntered] = useState(false)
  if (!data)
    return (
      <ToolFrame>
        <p className={cn('px-4 py-6 text-body md:px-5', page.error ? 'text-warning' : 'text-subtle')}>
          {page.error ? t('读取失败：{error}', { error: page.error.message }) : t('读取中…')}
        </p>
      </ToolFrame>
    )
  if (!entered && !data.config.programs.length) return <FirstRun page={page} o={data} onDone={() => setEntered(true)} />
  return <Main page={page} o={data} />
}

function Main({ page, o }: { page: AppProxyPage; o: AppProxyOverview }) {
  const act = pageActions(page)
  const [sel, setSel] = useState<Selected>()
  const [adding, setAdding] = useState<'program' | 'sub' | 'static'>()
  const { programs, proxies } = o.config
  const first: Selected | undefined = programs[0]
    ? { kind: 'program', id: programs[0].id }
    : proxies[0] && { kind: 'proxy', id: proxies[0].id }
  const there = sel && (sel.kind === 'program' ? programs : proxies).some((x) => x.id === sel.id)
  const cur = there ? sel : first
  const program = cur?.kind === 'program' ? programs.find((a) => a.id === cur.id) : undefined
  const proxy = cur?.kind === 'proxy' ? proxies.find((p) => p.id === cur.id) : undefined
  const head = headline(o)
  const done = (kind: Selected['kind']) => (id?: string) => {
    setAdding(undefined)
    if (id) setSel({ kind, id })
  }
  return (
    <ToolFrame
      status={<StatusPill tone={head.tone}>{head.text}</StatusPill>}
      actions={
        <>
          <Button size="sm" variant="secondary" onClick={() => setAdding('program')}>
            <Plus className="h-3.5 w-3.5" />
            {t('添加程序')}
          </Button>
          <label
            className="flex h-8 cursor-pointer items-center gap-2 pl-1 text-body text-muted"
            title={t('关掉后，名单里的程序都不能联网')}
          >
            {t('总开关')}
            <Switch checked={o.config.on} onCheckedChange={(v) => void act.main(v)} aria-label={t('总开关')} />
          </label>
        </>
      }
    >
      <SetupNotices page={page} o={o} />
      <SplitPanes
        id="tools-app-proxy"
        side="left"
        at="md"
        size="288px"
        min={240}
        mainMin={480}
        pane={<Lists page={page} o={o} cur={cur} go={setSel} onAdd={setAdding} />}
      >
        {program ? (
          <ProgramDetail key={program.id} page={page} o={o} p={program} go={setSel} />
        ) : proxy?.kind === 'sub' ? (
          <SubDetail key={proxy.id} page={page} o={o} p={proxy} go={setSel} />
        ) : proxy ? (
          <StaticDetail key={proxy.id} page={page} o={o} p={proxy} go={setSel} />
        ) : (
          <PaneEmpty icon={Waypoints} title={t('还没有程序和代理')}>
            {t('先加一个订阅或静态 IP，再选要走它的程序。没加进来的程序照常上网。')}
          </PaneEmpty>
        )}
      </SplitPanes>
      {adding === 'program' && <AddProgram page={page} o={o} onClose={done('program')} />}
      {adding === 'sub' && <SubForm page={page} onClose={done('proxy')} />}
      {adding === 'static' && <StaticForm page={page} o={o} onClose={done('proxy')} />}
    </ToolFrame>
  )
}

function Lists({
  page,
  o,
  cur,
  go,
  onAdd,
}: {
  page: AppProxyPage
  o: AppProxyOverview
  cur?: Selected
  go: (s: Selected) => void
  onAdd: (what: 'program' | 'sub' | 'static') => void
}) {
  const act = pageActions(page)
  const { programs, proxies } = o.config
  const iconOf = useAppIcons(programs.map((a) => a.exe))
  return (
    <>
      <div className="flex flex-col gap-0.5 p-2" data-app-proxy-programs="">
        <SideTitle
          count={programs.length}
          action={<IconButton icon={Plus} label={t('添加程序')} onClick={() => onAdd('program')} />}
        >
          {t('程序')}
        </SideTitle>
        {programs.map((a) => {
          const st = programOf(o, a.id)
          const look = STATE[st.state]
          const icon = iconOf(a.exe)
          const Icon = a.cli ? SquareTerminal : AppWindow
          return (
            <SideRow
              key={a.id}
              data-row={a.name}
              icon={icon ? <img src={icon} alt="" className="h-5 w-5 object-contain" /> : <Icon className="h-4 w-4" />}
              title={a.name}
              tone={look.tone}
              sub={st.state === 'on' ? (proxies.find((p) => p.id === st.proxy)?.name ?? '') : look.label()}
              on={cur?.kind === 'program' && cur.id === a.id}
              onClick={() => go({ kind: 'program', id: a.id })}
              right={
                <Switch
                  checked={a.enabled}
                  onCheckedChange={(v) => void act.program(a.id, v)}
                  aria-label={t('{name} 走代理', { name: a.name })}
                />
              }
            />
          )
        })}
        {!programs.length && (
          <p className="px-2.5 py-1.5 text-footnote text-subtle">{t('还没有程序，别的都照常上网')}</p>
        )}
      </div>
      <div className="flex flex-col gap-0.5 border-t p-2" data-app-proxy-proxies="">
        <SideTitle
          count={proxies.length}
          action={
            <Menu>
              <MenuTrigger asChild>
                <IconButton icon={Plus} label={t('添加代理')} />
              </MenuTrigger>
              <MenuContent>
                <MenuItem onSelect={() => onAdd('sub')}>
                  <Link2 className="h-4 w-4 text-muted" />
                  {t('订阅地址')}
                </MenuItem>
                <MenuItem onSelect={() => onAdd('static')}>
                  <House className="h-4 w-4 text-muted" />
                  {t('静态 IP')}
                </MenuItem>
              </MenuContent>
            </Menu>
          }
        >
          {t('代理')}
        </SideTitle>
        {proxies.map((p) => {
          const look = proxyLook(o, p)
          const Icon = p.kind === 'sub' ? Link2 : House
          return (
            <SideRow
              key={p.id}
              data-row={p.name}
              icon={<Icon className="h-4 w-4" />}
              title={p.name}
              tone={look.tone}
              sub={look.tone === 'ok' ? proxySub(o, p) : look.label}
              on={cur?.kind === 'proxy' && cur.id === p.id}
              onClick={() => go({ kind: 'proxy', id: p.id })}
              right={
                <Switch
                  checked={p.enabled}
                  onCheckedChange={(v) => void act.proxy(p.id, v)}
                  aria-label={t('启用「{name}」', { name: p.name })}
                />
              }
            />
          )
        })}
        {!proxies.length && (
          <p className="px-2.5 py-1.5 text-footnote text-subtle">{t('还没有代理，名单里的程序都断着网')}</p>
        )}
      </div>
      <CaptureRow page={page} o={o} />
    </>
  )
}

/** 代理正常时第二行写什么：是不是统一出口、延迟、订阅还剩多少流量 */
function proxySub(o: AppProxyOverview, p: AppProxyItem) {
  const s = statusOf(o, p.id)
  return [
    o.config.exit === p.id ? t('统一出口') : '',
    ms(s.ms),
    p.kind === 'sub' && p.usage ? t('剩 {n}', { n: formatBytes(Math.max(0, p.usage.total - p.usage.used)) }) : '',
  ]
    .filter(Boolean)
    .join(' · ')
}
