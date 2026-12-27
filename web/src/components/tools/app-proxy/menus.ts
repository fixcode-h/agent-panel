import {
  Check,
  Copy,
  Eraser,
  FileCog,
  FolderOpen,
  Gauge,
  House,
  Link2,
  Pencil,
  Plus,
  Power,
  RefreshCw,
  Repeat,
  Route,
  Trash2,
  Unplug,
  Users,
} from 'lucide-react'
import type { MouseEvent } from 'react'
import { t } from '@shared/i18n'
import { isNotice } from '@shared/tools/app-proxy/areas'
import type {
  AppProxyItem,
  AppProxyNode,
  AppProxyOverview,
  AppProxyProgram,
  StaticProxy,
  SubProxy,
} from '@shared/tools/app-proxy/schema'
import { copyText, openMenu, pageMenu, type MenuItem } from '@/components/ui/item-menu'
import { pageActions, type AppProxyPage } from './use-app-proxy'
import { ms, programOf, statusOf, viaOptions, type Selected } from './view'

/** 要开的弹窗：列表、详情、右键菜单都能开同一个，所以放在页面最外层（Dialogs.tsx），谁开都行 */
export type Ask =
  | { do: 'program' }
  | { do: 'sub'; edit?: SubProxy }
  /** forProgram：从这个程序的线路上点的「加静态 IP」 */
  | { do: 'static'; edit?: StaticProxy; forProgram?: AppProxyProgram }
  | { do: 'rename'; of: Selected; name: string }
  | { do: 'exe'; program: AppProxyProgram }
  | { do: 'remove'; of: Selected }

/** 页面里各处共用的一份：数据、去看哪一项、开哪个弹窗 */
export interface Ctx {
  page: AppProxyPage
  o: AppProxyOverview
  go: (s: Selected) => void
  ask: (a: Ask) => void
}
type Items = (MenuItem | false | '' | undefined | null)[]

/** 加程序、加代理：标题条的按钮、左边列表底下、空白处的右键都用这一份 */
export const addProxyItems = ({ ask }: Pick<Ctx, 'ask'>): Items => [
  { label: t('静态 IP'), icon: House, hint: t('一行或好几行'), onClick: () => ask({ do: 'static' }) },
  { label: t('机场订阅'), icon: Link2, hint: t('订阅地址'), onClick: () => ask({ do: 'sub' }) },
]

export function blankMenu(x: Ctx): Items {
  const { on } = x.o.config
  return [
    { label: t('添加程序'), icon: Plus, onClick: () => x.ask({ do: 'program' }) },
    { label: t('添加静态 IP'), icon: House, onClick: () => x.ask({ do: 'static' }) },
    { label: t('添加订阅'), icon: Link2, onClick: () => x.ask({ do: 'sub' }) },
    'sep',
    {
      label: on ? t('关掉总开关') : t('打开总开关'),
      icon: Power,
      hint: on ? t('全部暂停联网') : '',
      onClick: () => void pageActions(x.page).main(!on),
    },
  ]
}

/** 换线路：统一出口、每个代理各一项，最后是当场加一个静态 IP */
const viaMenu = (x: Ctx, a: AppProxyProgram): MenuItem => ({
  label: t('换线路'),
  icon: Route,
  sub: [
    ...viaOptions(x.o).map((v) => ({
      label: v.label,
      checked: a.via === v.value,
      onClick: () => void pageActions(x.page).patchProgram(a.id, { via: v.value }),
    })),
    'sep',
    { label: t('添加静态 IP…'), icon: Plus, onClick: () => x.ask({ do: 'static', forProgram: a }) },
  ],
})

export function programMenu(x: Ctx, a: AppProxyProgram): Items {
  const act = pageActions(x.page)
  const st = programOf(x.o, a.id)
  const of: Selected = { kind: 'program', id: a.id }
  return [
    { title: a.name },
    {
      label: a.enabled ? t('关掉开关') : t('打开开关'),
      icon: Power,
      hint: a.enabled ? t('暂停联网') : t('接着走代理'),
      onClick: () => void act.program(a.id, !a.enabled),
    },
    viaMenu(x, a),
    {
      label: t('带上它启动的程序'),
      checked: a.children,
      onClick: () => void act.patchProgram(a.id, { children: !a.children }),
    },
    'sep',
    { label: t('重新检测线路'), icon: RefreshCw, disabled: !st.proxy, onClick: () => void act.check(st.proxy) },
    {
      label: t('断开现有连接'),
      icon: Unplug,
      hint: t('程序会自己重连'),
      onClick: () => void act.cut(a.id),
    },
    'sep',
    { label: t('改名'), icon: Pencil, onClick: () => x.ask({ do: 'rename', of, name: a.name }) },
    { label: t('换程序文件'), icon: FileCog, onClick: () => x.ask({ do: 'exe', program: a }) },
    { label: t('打开所在文件夹'), icon: FolderOpen, onClick: () => void act.reveal(a.id) },
    { label: t('复制路径'), icon: Copy, onClick: () => copyText(a.exe) },
    'sep',
    {
      label: t('从名单移除'),
      icon: Trash2,
      danger: true,
      hint: t('恢复直接上网'),
      onClick: () => x.ask({ do: 'remove', of }),
    },
  ]
}

const pickNode = (x: Ctx, p: SubProxy, node: string) =>
  void pageActions(x.page).patchProxy(p.id, node ? { mode: 'pick', node } : { mode: 'auto' })

const nodesMenu = (x: Ctx, p: SubProxy): MenuItem => ({
  label: t('换节点'),
  icon: Repeat,
  search: t('搜节点'),
  sub: [
    { label: t('自动挑最快'), checked: p.mode === 'auto', onClick: () => pickNode(x, p, '') },
    'sep',
    ...(x.o.nodes[p.id] ?? [])
      .filter((n) => !isNotice(n.name))
      .map((n) => ({
        label: n.name,
        hint: n.ms === null ? t('连不上') : n.ms === undefined ? '' : ms(n.ms),
        checked: p.mode === 'pick' && p.node === n.name,
        onClick: () => pickNode(x, p, n.name),
      })),
  ],
})

/** 谁走它：点一下单独指定走它，再点一下改回统一出口 */
const usersMenu = (x: Ctx, p: AppProxyItem): MenuItem => ({
  label: t('让程序走它'),
  icon: Users,
  disabled: !x.o.config.programs.length,
  sub: usersItems(x, p),
})
export const usersItems = (x: Ctx, p: AppProxyItem) =>
  x.o.config.programs.map((a) => ({
    label: a.name,
    checked: a.via === p.id,
    hint: !a.via && x.o.config.exit === p.id ? t('跟着统一出口') : '',
    onClick: () => void pageActions(x.page).patchProgram(a.id, { via: a.via === p.id ? '' : p.id }),
  }))

export function proxyMenu(x: Ctx, p: AppProxyItem): Items {
  const act = pageActions(x.page)
  const of: Selected = { kind: 'proxy', id: p.id }
  const exit = x.o.config.exit === p.id
  const busy = x.o.busy.includes(p.id)
  const ip = statusOf(x.o, p.id).exit?.ip
  return [
    { title: p.name },
    {
      label: p.enabled ? t('关掉') : t('打开'),
      icon: Power,
      hint: p.enabled ? t('走它的程序暂停联网') : '',
      onClick: () => void act.proxy(p.id, !p.enabled),
    },
    {
      label: exit ? t('就是统一出口') : t('设成统一出口'),
      icon: Check,
      disabled: exit,
      onClick: () => void act.exit(p.id),
    },
    usersMenu(x, p),
    'sep',
    p.kind === 'sub' && nodesMenu(x, p),
    {
      label: p.kind === 'sub' ? t('全部测速') : t('重新检测'),
      icon: p.kind === 'sub' ? Gauge : RefreshCw,
      disabled: busy || !p.enabled,
      onClick: () => void act.check(p.id),
    },
    p.kind === 'sub' && {
      label: t('更新订阅'),
      icon: RefreshCw,
      disabled: x.page.busy.includes(`refresh-${p.id}`),
      onClick: () => void act.refresh(p.id),
    },
    'sep',
    { label: t('改名'), icon: Pencil, onClick: () => x.ask({ do: 'rename', of, name: p.name }) },
    p.kind === 'sub'
      ? { label: t('换订阅地址'), icon: Link2, onClick: () => x.ask({ do: 'sub', edit: p }) }
      : { label: t('改地址和密码'), icon: FileCog, onClick: () => x.ask({ do: 'static', edit: p }) },
    p.kind === 'static' && {
      label: t('复制地址'),
      icon: Copy,
      hint: `${p.host}:${p.port}`,
      onClick: () => copyText(`${p.host}:${p.port}`),
    },
    !!ip && { label: t('复制网站看到的 IP'), icon: Copy, hint: ip, onClick: () => copyText(ip) },
    'sep',
    { label: t('删除'), icon: Trash2, danger: true, onClick: () => x.ask({ do: 'remove', of }) },
  ]
}

export function nodeMenu(x: Ctx, p: SubProxy, n: AppProxyNode): Items {
  const mine = p.mode === 'pick' && p.node === n.name
  return [
    { label: t('固定用它'), icon: Check, disabled: mine, onClick: () => pickNode(x, p, n.name) },
    p.mode === 'pick' && { label: t('改回自动挑最快'), icon: Repeat, onClick: () => pickNode(x, p, '') },
    {
      label: t('测这个节点'),
      icon: Gauge,
      disabled: !p.enabled || x.o.busy.includes(p.id),
      onClick: () => void pageActions(x.page).check(p.id, n.name),
    },
    'sep',
    { label: t('复制名字'), icon: Copy, onClick: () => copyText(n.name) },
  ]
}

/** 连接表里一行：host 带端口；id 是正在连的那一条，断开过的没有 */
export function connMenu(
  x: Pick<Ctx, 'page'>,
  program: string,
  host: string,
  tab: 'live' | 'closed' | 'blocked',
  id = '',
): Items {
  const act = pageActions(x.page)
  return [
    { label: t('复制网址'), icon: Copy, hint: host, onClick: () => copyText(host.replace(/:(80|443)$/, '')) },
    'sep',
    !!id && { label: t('断开这一条'), icon: Unplug, onClick: () => void act.cut(program, id) },
    tab === 'live'
      ? { label: t('全部断开'), icon: Unplug, hint: t('程序会自己重连'), onClick: () => void act.cut(program) }
      : { label: t('清空这张表'), icon: Eraser, onClick: () => void act.clear(program, tab) },
  ]
}

/**
 * 整页兜底的右键：选中了文字给「复制」，输入框里留浏览器自己的，其余空白处给「添加…」。
 * 弹窗画在页面外面，事件却会冒到这里：弹窗里的空白处不弹页面的菜单
 */
export function rootMenu(e: MouseEvent<HTMLElement>, x: Ctx) {
  const el = e.target as HTMLElement
  const typing = !!el.closest('input, textarea, [contenteditable="true"]')
  if (typing || window.getSelection()?.toString().trim() || !e.currentTarget.contains(el)) return pageMenu(e)
  openMenu(e, blankMenu(x))
}
