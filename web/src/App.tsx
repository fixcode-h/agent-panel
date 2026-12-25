import { PageEnter } from '@/components/ui/motion'
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { usePageSignals } from '@/lib/page-signal'
import { AppToaster } from '@/components/ui/toaster'
import { MenuHost } from '@/components/ui/item-menu'
import { DataProvider, NavCtx, useData, useNav, type Route, useTasks } from '@/lib/data'
import { useTaskNotifications } from '@/lib/notify'
import { useTaskDoneUnread } from '@/lib/task-unread'
import { OutsideCleanupNotice } from '@/components/library/agent-install/OutsideCleanupNotice'
import { ImportNotice } from '@/components/settings/ImportNotice'
import { useScheduleAlerts } from '@/lib/schedule-alerts'
import { useAppProxyAlerts } from '@/components/tools/app-proxy/alerts'
import { useMountAlerts } from '@/lib/live/mount-alerts'
import { usePanelFaults } from '@/lib/live/panel-faults'
import { useSpendAlerts } from '@/lib/live/spend-alerts'
import { ProjectsPage } from '@/pages/ProjectsPage'
import { HomePage } from '@/pages/HomePage'
import { ChatPage } from '@/pages/ChatPage'
import { NoCliBanner } from '@/components/layout/NoCliBanner'
import { ConnectionBanner } from '@/components/layout/ConnectionBanner'
import { DataVersionBanner } from '@/components/layout/DataVersionBanner'
import { CommandPalette, useShortcuts } from '@/components/layout/CommandPalette'
import { ShortcutsHelp } from '@/components/layout/ShortcutsHelp'
import { ElementPickHost } from '@/components/chat/ElementPicker'
import { ActivityBar } from '@/components/layout/ActivityBar'
import { Sidebar } from '@/components/layout/Sidebar'
import { UpdateResumeDialog } from '@/components/layout/UpdateResumeDialog'
import { ErrorBoundary } from '@/components/ui/error-boundary'
import { GlobalHintHost } from '@/components/ui/hint'
import { TaskDock } from '@/components/tasks/TaskDock'
import { useAiWindowValue } from '@/lib/ai-window'
import { str, useUiActions } from '@/lib/ui-actions'
import { cn } from '@/lib/utils'
import { loadPlugins, usePluginPages } from '@/plugins/registry'
import { KeptPluginPages, useKeptPageShown } from '@/plugins/kept-pages'
import type { PluginPage } from '@/plugins/sdk'
import { local } from '@/lib/prefs'

// 不常用、又带着大依赖（流程图画布、设置里的各种表单）的页面按需加载，首次打开更快
const AgentsPage = lazy(() => import('@/pages/AgentsPage').then((m) => ({ default: m.AgentsPage })))
const WorkflowsPage = lazy(() => import('@/pages/WorkflowsPage').then((m) => ({ default: m.WorkflowsPage })))
const LibraryPage = lazy(() => import('@/pages/LibraryPage').then((m) => ({ default: m.LibraryPage })))
const SchedulesPage = lazy(() => import('@/pages/SchedulesPage').then((m) => ({ default: m.SchedulesPage })))
const McpPage = lazy(() => import('@/pages/McpPage').then((m) => ({ default: m.McpPage })))
const OverviewPage = lazy(() => import('@/pages/OverviewPage').then((m) => ({ default: m.OverviewPage })))
const ToolsPage = lazy(() => import('@/pages/ToolsPage').then((m) => ({ default: m.ToolsPage })))
const SummaryPage = lazy(() => import('@/pages/SummaryPage').then((m) => ({ default: m.SummaryPage })))
const PluginPageView = lazy(() => import('@/plugins/PluginPage').then((m) => ({ default: m.PluginPageView })))
const AiWindow = lazy(() => import('@/components/ai-window/AiWindow').then((m) => ({ default: m.AiWindow })))
const SettingsDialog = lazy(() => import('@/pages/SettingsPage').then((m) => ({ default: m.SettingsDialog })))
// 项目设置弹窗带着 AI 助手和流程图画布（@xyflow/react），静态引入会把它们整个带进首屏：第一次打开项目设置时才加载
const ProjectSettingsDialog = lazy(() =>
  import('@/components/projects/ProjectSettingsDialog').then((m) => ({ default: m.ProjectSettingsDialog })),
)

/** 页面登记；新增页面在这里加一项，并在 Sidebar 的 NAV 里加入口 */
const PAGES: Record<Route['page'], () => React.ReactNode> = {
  home: () => <HomePage />,
  schedules: () => <SchedulesPage />,
  projects: () => <ProjectsPage />,
  agents: () => <AgentsPage />,
  workflows: () => <WorkflowsPage />,
  chat: () => <ChatPage />,
  plugin: () => <PluginPageView />,
  library: () => <LibraryPage />,
  mcp: () => <McpPage />,
  summary: () => <SummaryPage />,
  overview: () => <OverviewPage />,
  tools: () => <ToolsPage />,
}

/**
 * 自己分成几块面板的页面：项目工作区（项目首页 / 任务）、打开的聊天、计划（日历 + 详情两块）。
 * 插件的整页由插件自己说（PluginPage.split，例如 UI 设计左边是自己的项目列表），没说时套一块卡片
 */
const pluginSplit = (r: Route, pages: (PluginPage & { plugin: string })[]) => {
  const p = pages.find((x) => x.plugin === r.id && x.id === r.sub)
  return !!p?.split?.(r.msg ?? '')
}
const splitPage = (r: Route, pages: (PluginPage & { plugin: string })[]) =>
  (r.page === 'projects' && !!r.id) ||
  (r.page === 'chat' && !!r.id) ||
  (r.page === 'plugin' && pluginSplit(r, pages)) ||
  r.page === 'schedules'

function useTheme() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'))
  const toggle = () => {
    const next = !dark
    document.documentElement.classList.toggle('dark', next)
    local.set('theme', next ? 'dark' : 'light')
    setDark(next)
  }
  return [dark, toggle] as const
}

/** 地址栏用 hash 记录位置（#/projects/<id>/<sub>/<msg>），刷新、前进后退、复制链接都能回到同一页 */
function parseHash(): Route {
  const parts = location.hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent)
  const [page, id, sub, msg] = parts
  // 插件整页的子位置可以带 /（插件接口 5）：第三段以后整个交给插件
  if (page === 'plugin') {
    const rest = parts.slice(3).join('/')
    return { page: 'plugin', id: id || undefined, sub: sub || undefined, msg: rest || undefined }
  }
  // 项目工具里的插件页（插件接口 9）：#/projects/<项目>/plugin/<插件>/<页面>/<path>
  if (page === 'projects' && id && sub === 'plugin') {
    const rest = parts.slice(5).join('/')
    return { page: 'plugin', project: id, id: msg || undefined, sub: parts[4] || undefined, msg: rest || undefined }
  }
  return page && page in PAGES
    ? { page: page as Route['page'], id: id || undefined, sub: sub || undefined, msg: msg || undefined }
    : { page: 'home' }
}
const toHash = (r: Route) =>
  '#/' +
  (r.page === 'plugin' && r.project ? `projects/${encodeURIComponent(r.project)}/` : '') +
  [r.page, r.id, r.sub, r.msg]
    // 插件整页的子位置按 / 分段编码，地址里还是一段段的（#/plugin/ui-design/ui/<设计>/<子页>）
    .map((x, i) =>
      !x ? '' : r.page === 'plugin' && i === 3 ? x.split('/').map(encodeURIComponent).join('/') : encodeURIComponent(x),
    )
    .filter(Boolean)
    .join('/')

function useHashRoute() {
  const [route, setRoute] = useState<Route>(parseHash)
  useEffect(() => {
    const on = () => setRoute(parseHash())
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [])
  // 只在路由变了时换一个函数：它进了导航上下文的 value，每次都新建会让所有用 useNav 的组件重渲染
  const go = useCallback(
    (r: Route) => {
      const h = toHash(r)
      if (h === location.hash) return
      // 页面自动选中第一项这类跳转不该多出一条历史记录
      const replace = r.page === route.page && !route.id
      history[replace ? 'replaceState' : 'pushState'](null, '', h)
      setRoute(r)
    },
    [route],
  )
  return [route, go] as const
}

/** 任务完成通知和标签页标题 */
function TaskWatcher() {
  const { tasks } = useTasks()
  const { route, go, openSettings } = useNav()
  // 正在看的对话：项目里的任务或 Chat 里的聊天
  const viewing = route.page === 'projects' && route.sub ? route.sub : route.page === 'chat' ? (route.id ?? '') : ''
  useTaskDoneUnread(tasks, viewing)
  useScheduleAlerts()
  useAppProxyAlerts()
  usePanelFaults()
  useSpendAlerts()
  useMountAlerts(openSettings)
  useTaskNotifications(tasks, (t) =>
    go(t.projectId ? { page: 'projects', id: t.projectId, sub: t.id } : { page: 'chat', id: t.id }),
  )
  return null
}

/**
 * 对话里的 Agent 要页面做的界面操作（服务端动作表推来的 ui 事件，见 web/src/lib/ui-actions.ts）。
 * 名字和 server/app-actions 里 pushUi / ctx.ui 用的一致；加界面操作在这里加一项
 */
function UiActions({ reopenProject }: { reopenProject: (id: string, section?: string, item?: string) => void }) {
  const { go, openSettings } = useNav()
  useUiActions({
    navigate: (a) => {
      const page = str(a.page)
      if (page && page in PAGES) go({ page: page as Route['page'], id: str(a.id), sub: str(a.sub) })
    },
    open_settings: (a) => openSettings(str(a.section)),
    open_project: (a) => {
      const id = str(a.id)
      if (id) reopenProject(id, str(a.section), str(a.item))
    },
  })
  return null
}

/** 命令面板和全局快捷键（要在导航上下文里面） */
function Shortcuts() {
  const [open, setOpen] = useState(false)
  const [help, setHelp] = useState(false)
  useShortcuts(
    () => setOpen((o) => !o),
    () => setHelp(true),
  )
  return (
    <>
      <CommandPalette open={open} onOpenChange={setOpen} />
      <ShortcutsHelp open={help} onOpenChange={setHelp} />
      {/* 开发者模式的抓取：快捷键 + 覆盖层（全页只一份） */}
      <ElementPickHost />
    </>
  )
}

function ProjectDialog({
  open,
  id,
  section,
  item,
  onOpenChange,
}: {
  open: boolean
  id?: string
  section?: string
  item?: string
  onOpenChange: (o: boolean) => void
}) {
  const { projects } = useData()
  const project = id ? projects.find((p) => p.id === id) : undefined
  // 要打开的项目已经不在了（例如刚被删掉），就不显示
  return (
    <ProjectSettingsDialog
      open={open && (!id || !!project)}
      project={project}
      section={section}
      item={item}
      onOpenChange={onOpenChange}
    />
  )
}

export function App() {
  const [route, setRoute] = useHashRoute()
  // 插件的整页加载完要重算页面是不是分块的（splitPage）
  const pluginPages = usePluginPages()
  // 一直挂着的插件整页（PluginPage.keep，例如表格）显示着时，不再按地址另挂一份
  const keptShown = useKeptPageShown(route)
  // seq：每要求跳一次加一。设置开着时从里面的按钮跳去别的分类，要的分类可能和上次一样，只比 section 看不出要跳
  const [settings, setSettings] = useState<{ open: boolean; section?: string; loaded?: boolean; seq: number }>({
    open: false,
    seq: 0,
  })
  const aiJob = useAiWindowValue((s) => !!s.job)
  const [project, setProject] = useState<{ open: boolean; id?: string; section?: string; item?: string }>({
    open: false,
  })
  // 项目设置弹窗打开过一次就一直挂着（关闭动画要它在）；打开前不加载
  const projectLoaded = useRef(false)
  if (project.open) projectLoaded.current = true
  const [dark, toggleTheme] = useTheme()
  // 托盘右键「设置」：切到这个页面后打开设置
  usePageSignals((view) => {
    if (view === 'settings') setSettings((s) => ({ open: true, loaded: true, seq: s.seq + 1 }))
  })
  // 插件（ADR 0059）：读装着的插件、加载开着的插件的网页部分；读不到不影响面板
  useEffect(() => void loadPlugins().catch(() => {}), [])

  // 导航上下文有 37 个文件在用：每次渲染都新建对象会让它们全部跟着重渲染，只在路由变了时换
  const nav = useMemo(
    () => ({
      route,
      go: setRoute,
      openSettings: (section?: string) => setSettings((s) => ({ open: true, section, loaded: true, seq: s.seq + 1 })),
      closeSettings: () => setSettings((s) => ({ ...s, open: false })),
      openProject: (id?: string, section?: string, item?: string) => setProject({ open: true, id, section, item }),
      closeProject: () => setProject((s) => ({ ...s, open: false })),
    }),
    [route, setRoute],
  )

  return (
    <DataProvider>
      <NavCtx.Provider value={nav}>
        <div className="flex min-h-full flex-col bg-rail md:h-full">
          {/* 全界面的悬停提示：接住所有原生 title，换成统一样式的浮层（全页只挂这一份） */}
          <GlobalHintHost />
          <TaskWatcher />
          <OutsideCleanupNotice />
          <ImportNotice />
          <Shortcuts />
          <UiActions
            reopenProject={(id, section, item) => {
              // 先关再开：弹窗已经开着时也按这次要的那一栏重新打开（例如 AI 初始化要从头开始）
              setProject((s) => ({ ...s, open: false }))
              setTimeout(() => setProject({ open: true, id, section, item }), 0)
            }}
          />
          <ConnectionBanner />
          <DataVersionBanner />
          <NoCliBanner />
          <div className="flex min-h-0 flex-1 flex-col md:flex-row">
            {/* 最左边的图标栏（功能页、主题、设置），右边是会话侧栏；功能页上会话侧栏让开 */}
            <ActivityBar dark={dark} onToggleTheme={toggleTheme} />
            <Sidebar dark={dark} onToggleTheme={toggleTheme} />
            {/* 页面贴着侧栏铺满、左边一道细线（index.css 的 panel，照 Claude Code）；任务页、项目页自己分成「对话 + 右栏」两块面板（split），外面不再套一块 */}
            <div className="page-area flex min-w-0 flex-1 flex-col md:flex-row md:overflow-hidden">
              <div
                className={cn(
                  'flex min-w-0 flex-1 flex-col md:flex-row md:overflow-hidden',
                  !splitPage(route, pluginPages) && 'panel',
                )}
              >
                {/* 页面出错时只影响这一块，侧栏照常可用；切到别的页面自动恢复 */}
                {!keptShown && (
                  <ErrorBoundary resetKey={toHash(route)}>
                    {/* 换功能页时内容从下方淡入（ADR 0097 的 page）：只按页面种类重放，同一页里换对话、换小节不重挂 */}
                    <PageEnter
                      enterKey={route.page}
                      className="flex min-h-0 min-w-0 flex-1 flex-col md:flex-row md:overflow-hidden"
                    >
                      <Suspense fallback={null}>{PAGES[route.page]()}</Suspense>
                    </PageEnter>
                  </ErrorBoundary>
                )}
                {/* 打开过一次就一直挂着、切走时只藏起来的插件整页：打开的内容、没保存的改动、滚动位置都留着 */}
                <KeptPluginPages route={route} />
              </div>
            </div>
          </div>
        </div>
        {/* 第一次打开设置时才加载；之后一直挂着，关闭动画照常 */}
        {settings.loaded && (
          <Suspense fallback={null}>
            <SettingsDialog
              open={settings.open}
              section={settings.section}
              seq={settings.seq}
              onOpenChange={(open) => setSettings((s) => ({ ...s, open }))}
            />
          </Suspense>
        )}
        {/* 统一的 AI 分析窗口：第一次点「AI 处理」「AI 分析」时才加载 */}
        {aiJob && (
          <Suspense fallback={null}>
            <AiWindow />
          </Suspense>
        )}
        {/* 「转成弹窗」收起来的对话：和 AI 窗口同在最外层，切走页面也还在（状态在 lib/mini-task） */}
        <TaskDock />
        {/* 第一次打开项目设置时才加载；之后一直挂着，关闭动画照常 */}
        {projectLoaded.current && (
          <Suspense fallback={null}>
            <ProjectDialog {...project} onOpenChange={(open) => setProject((s) => ({ ...s, open }))} />
          </Suspense>
        )}
        {/* 上次「强制更新」打断的任务：只挂一次，启动后问要不要接着跑 */}
        <UpdateResumeDialog />
        {/* 提示统一走 web/src/lib/toast.ts；位置、停留时长读设置 → 组件 →「提示」（默认右下角），细节见 ui/toaster.tsx */}
        <AppToaster dark={dark} />
        {/* 按项目列表打开的菜单（openMenu）整个应用挂一个：页面和插件不用各自挂 */}
        <MenuHost />
      </NavCtx.Provider>
    </DataProvider>
  )
}
