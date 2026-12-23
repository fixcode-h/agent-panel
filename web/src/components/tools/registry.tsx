import { lazy, type ComponentType, type LazyExoticComponent } from 'react'
import { CloudDownload, Download, MonitorUp, Route, type LucideIcon } from 'lucide-react'
import { t } from '@shared/i18n'
import type { StatusTone } from '@/components/ui/status-pill'
import { useAppProxyBadge } from './app-proxy/use-app-proxy'
import { usePanBadge } from './baidu-pan/use-baidu-pan'
import { useFrpBadge } from './frp/use-frp-badge'
import { useGhBadge } from './gh-download/use-gh-downloads'

/** 左边列表里工具名下面的一句现状：颜色点 + 文字 */
export interface ToolBadge {
  tone: StatusTone
  text: string
}

/** 「小工具」页里的一个工具：列表里一行，右边整块是它自己的界面（外框用 frame/ToolFrame，分栏铺满） */
export interface ToolDef {
  /** 地址里用的 id（#/tools/<id>），发布后不改，收藏的链接要能打开 */
  id: string
  label: () => string
  desc: () => string
  icon: LucideIcon
  /**
   * 这个工具正在进行的事（几个在下、远程桌面通着），列表里代替说明那一行；没事时返回 null。
   * 是个钩子：数据跟着服务端推送走，不轮询
   */
  useBadge?: () => ToolBadge | null
  /** 按需加载：工具多了也不拖慢首屏 */
  Component: LazyExoticComponent<ComponentType>
}

/**
 * 小工具注册表：加一个工具就在这里加一项（界面放 web/src/components/tools/<工具>/ 目录），页面和导航不用改；
 * 服务端那一半（接口、启动、推给页面的事件）在 server/tools/registry.ts 登记，契约写进 shared/api-contract/tools.ts
 */
export const TOOLS: ToolDef[] = [
  {
    id: 'gh-download',
    label: () => t('GitHub 加速下载'),
    desc: () => t('贴地址，经代理或镜像下到本机'),
    icon: Download,
    useBadge: useGhBadge,
    Component: lazy(() => import('./gh-download/GhDownloadTool').then((m) => ({ default: m.GhDownloadTool }))),
  },
  {
    id: 'baidu-pan',
    label: () => t('百度网盘下载'),
    desc: () => t('打开分享和自己的网盘，挑文件下到本机'),
    icon: CloudDownload,
    useBadge: usePanBadge,
    Component: lazy(() => import('./baidu-pan/BaiduPanTool').then((m) => ({ default: m.BaiduPanTool }))),
  },
  {
    id: 'frp',
    label: () => t('远程桌面（frp）'),
    desc: () => t('经云服务器，从别的电脑连进这台'),
    icon: MonitorUp,
    useBadge: useFrpBadge,
    Component: lazy(() => import('./frp/FrpTool').then((m) => ({ default: m.FrpTool }))),
  },
  {
    id: 'app-proxy',
    label: () => t('程序走代理'),
    desc: () => t('选中的程序只从指定代理出去，不通或关掉就断网'),
    icon: Route,
    useBadge: useAppProxyBadge,
    Component: lazy(() => import('./app-proxy/AppProxyTool').then((m) => ({ default: m.AppProxyTool }))),
  },
]
