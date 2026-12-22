import { AppWindow, House, Link2, Plus, SquareTerminal, Trash2, type LucideIcon } from 'lucide-react'
import { t } from '@shared/i18n'
import { formatBytes } from '@shared/memory'
import type { AppProxyItem, AppProxyOverview, AppProxyProgram } from '@shared/tools/app-proxy/schema'
import type { StatusTone } from '@/components/ui/status-pill'
import { IconButton } from '@/components/ui/icon-button'
import { openMenu } from '@/components/ui/item-menu'
import { Switch } from '@/components/ui/switch'
import { SideRow, SideTitle } from './bits'
import { programMenu, proxyMenu, type Ctx } from './menus'
import { CaptureRow } from './Setup'
import { useAppIcons } from './use-apps'
import { pageActions } from './use-app-proxy'
import { ms, programOf, proxyLook, STATE, statusOf, type Selected } from './view'

/**
 * 左栏：程序和代理两份名单。加、删都直接看得到：每份名单底下就是「添加」，鼠标移到一行上出现移除按钮；
 * 全部操作在右键菜单里（用户 2026-12-22：加静态 IP 藏在小加号里、移除藏在「…」里，都没找到）
 */
export function Lists({ x, cur }: { x: Ctx; cur?: Selected }) {
  const { page, o, go, ask } = x
  const act = pageActions(page)
  const { programs, proxies } = o.config
  const iconOf = useAppIcons(programs.map((a) => a.exe))
  return (
    <>
      <div className="flex flex-col gap-0.5 p-2" data-app-proxy-programs="">
        <SideTitle count={programs.length}>{t('程序')}</SideTitle>
        {programs.map((a) => {
          const look = programLook(o, a)
          const icon = iconOf(a.exe)
          const Icon = a.cli ? SquareTerminal : AppWindow
          return (
            <SideRow
              key={a.id}
              data-row={a.name}
              icon={icon ? <img src={icon} alt="" className="h-5 w-5 object-contain" /> : <Icon className="h-4 w-4" />}
              title={a.name}
              tone={look.tone}
              sub={look.text}
              on={cur?.kind === 'program' && cur.id === a.id}
              onClick={() => go({ kind: 'program', id: a.id })}
              onContextMenu={(e) => openMenu(e, programMenu(x, a))}
              tools={
                <IconButton
                  icon={Trash2}
                  tone="danger"
                  label={t('把「{name}」从名单移除', { name: a.name })}
                  onClick={() => ask({ do: 'remove', of: { kind: 'program', id: a.id } })}
                />
              }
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
        <AddRow icon={Plus} label={t('添加程序')} onClick={() => ask({ do: 'program' })} />
      </div>
      <div className="flex flex-col gap-0.5 border-t p-2" data-app-proxy-proxies="">
        <SideTitle count={proxies.length}>{t('代理')}</SideTitle>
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
              onContextMenu={(e) => openMenu(e, proxyMenu(x, p))}
              tools={
                <IconButton
                  icon={Trash2}
                  tone="danger"
                  label={t('删掉代理「{name}」', { name: p.name })}
                  onClick={() => ask({ do: 'remove', of: { kind: 'proxy', id: p.id } })}
                />
              }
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
        <AddRow icon={House} label={t('添加静态 IP')} onClick={() => ask({ do: 'static' })} />
        <AddRow icon={Link2} label={t('添加订阅')} onClick={() => ask({ do: 'sub' })} />
      </div>
      <CaptureRow page={page} o={o} />
    </>
  )
}

/** 名单底下的「添加…」一行，和上面的行对齐 */
const AddRow = ({ icon: Icon, label, onClick }: { icon: LucideIcon; label: string; onClick: () => void }) => (
  <button
    type="button"
    onClick={onClick}
    className="flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-left text-body text-muted hover:bg-hover hover:text-fg"
  >
    <span className="grid w-8 shrink-0 place-items-center">
      <Icon className="h-4 w-4" />
    </span>
    {label}
  </button>
)

/** 程序第二行写什么：正常时写走哪个代理；文件不在了、有同名的没管到时先说这个 */
function programLook(o: AppProxyOverview, a: AppProxyProgram): { tone: StatusTone; text: string } {
  const st = programOf(o, a.id)
  const f = o.files[a.id]
  if (f?.missing) return { tone: 'err', text: t('找不到程序文件') }
  if (st.state !== 'on') return { tone: STATE[st.state].tone, text: STATE[st.state].label() }
  if (f?.strays.length) return { tone: 'wait', text: t('还有 {n} 个同名的没走代理', { n: f.strays.length }) }
  return { tone: 'ok', text: o.config.proxies.find((p) => p.id === st.proxy)?.name ?? '' }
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
