import { useState } from 'react'
import { ChevronDown, Plus, Waypoints } from 'lucide-react'
import { t } from '@shared/i18n'
import type { AppProxyOverview } from '@shared/tools/app-proxy/schema'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { PaneEmpty } from '@/components/ui/empty-panel'
import { openMenuAt } from '@/components/ui/item-menu'
import { SplitPanes } from '@/components/ui/split-pane'
import { StatusPill } from '@/components/ui/status-pill'
import { Switch } from '@/components/ui/switch'
import { ToolFrame } from '../frame/ToolFrame'
import { Dialogs } from './Dialogs'
import { FirstRun } from './FirstRun'
import { Lists } from './Lists'
import { addProxyItems, rootMenu, type Ask, type Ctx } from './menus'
import { ProgramDetail } from './ProgramDetail'
import { SetupNotices } from './Setup'
import { StaticDetail } from './StaticDetail'
import { SubDetail } from './SubDetail'
import { pageActions, useAppProxy, type AppProxyPage } from './use-app-proxy'
import { headline, type Selected } from './view'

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
  const [ask, setAsk] = useState<Ask>()
  const { programs, proxies } = o.config
  const first: Selected | undefined = programs[0]
    ? { kind: 'program', id: programs[0].id }
    : proxies[0] && { kind: 'proxy', id: proxies[0].id }
  const there = sel && (sel.kind === 'program' ? programs : proxies).some((x) => x.id === sel.id)
  const cur = there ? sel : first
  const program = cur?.kind === 'program' ? programs.find((a) => a.id === cur.id) : undefined
  const proxy = cur?.kind === 'proxy' ? proxies.find((p) => p.id === cur.id) : undefined
  const head = headline(o)
  const x: Ctx = { page, o, go: setSel, ask: setAsk }
  return (
    // 整页都用自己的右键菜单：行、线路、连接各有各的，其余空白处给「添加…」
    <div className="contents" onContextMenu={(e) => rootMenu(e, x)}>
      <ToolFrame
        notice={o.configNotice}
        status={<StatusPill tone={head.tone}>{head.text}</StatusPill>}
        actions={
          <>
            <Button size="sm" variant="secondary" onClick={() => setAsk({ do: 'program' })}>
              <Plus className="h-3.5 w-3.5" />
              {t('添加程序')}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              aria-haspopup="menu"
              onClick={(e) => openMenuAt(e.currentTarget, addProxyItems(x))}
            >
              <Plus className="h-3.5 w-3.5" />
              {t('添加代理')}
              <ChevronDown className="h-3.5 w-3.5 text-subtle" />
            </Button>
            <label
              className="flex h-8 cursor-pointer items-center gap-2 pl-1 text-body text-muted"
              title={t('关掉后名单里的程序暂停联网，打开接着走代理')}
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
          pane={<Lists x={x} cur={cur} />}
        >
          {program ? (
            <ProgramDetail key={program.id} {...x} p={program} />
          ) : proxy?.kind === 'sub' ? (
            <SubDetail key={proxy.id} {...x} p={proxy} />
          ) : proxy ? (
            <StaticDetail key={proxy.id} {...x} p={proxy} />
          ) : (
            <PaneEmpty icon={Waypoints} title={t('还没有程序和代理')}>
              {t('先加一个订阅或静态 IP，再选要走它的程序。没加进来的程序照常上网。')}
            </PaneEmpty>
          )}
        </SplitPanes>
        <Dialogs x={x} ask={ask} onClose={() => setAsk(undefined)} />
      </ToolFrame>
    </div>
  )
}
