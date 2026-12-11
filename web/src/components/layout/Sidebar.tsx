import { useEffect, useId, useState, useSyncExternalStore } from 'react'
import {
  Code2,
  MessagesSquare,
  FolderSearch,
  Menu as MenuIcon,
  Moon,
  Plus,
  Settings,
  Sun,
  X,
  type LucideIcon,
} from 'lucide-react'
import type { Task } from '@shared/schema'
import { useData, useNav, type PageId, type Route, useTasks } from '@/lib/data'
import { cn } from '@/lib/utils'
import { useAppUpdate } from '@/lib/app-update'
import { deployedUpdateHint, sharedUpdateHint, useSkillUpdates } from '@/lib/skill-updates'
import { rowTip } from '@/lib/sidebar-hint'
import { useTaskSearch } from '@/lib/use-task-search'
import { useCurrentProject } from '@/lib/projects/current'
import { IconButton } from '@/components/ui/icon-button'
import { Sheet } from '@/components/ui/sheet'
import { Kbd } from '@/components/ui/kbd'
import { NAV_ROW, SidebarModeTabs } from '@/components/ui/sidebar'
import { isMac } from '@/lib/hotkey'
import { ResizeHandle, contentPaneWidth, usePaneWidth } from '@/components/ui/resize'
import { TOGGLE_SIDEBAR } from './CommandPalette'
import { t } from '@shared/i18n'
import {
  ChatList,
  ContentHits,
  SIDEBAR_CONTENT_HITS,
  SIDEBAR_GROUP_LABEL,
  SIDEBAR_ROW_OFF,
  SIDEBAR_ROW_ON,
  TaskRow,
  TaskSearch,
  matchTask,
  type TaskFilter,
} from './SidebarTasks'
import {
  McpIcon,
  ToolsIcon,
  OverviewIcon,
  RoleIcon,
  ScheduleIcon,
  SkillIcon,
  SummaryIcon,
  WorkflowIcon,
  type NavIcon,
} from './rail-icons'
import { isTaskUnread, useUnreadTasks } from '@/lib/task-unread'
import { byAskedAt } from '@shared/task'
import { useLiveOf } from '@/lib/live/store'
import { useOwnedByPlugin, usePluginPages } from '@/plugins/registry'
import { useCoversSidebar } from '@/plugins/cover'
import { rememberProjectRoute } from '@/lib/projects/return-route'
import type { PluginPage } from '@/plugins/sdk'
import { ProjectPicker } from './sidebar/ProjectPicker'
import { ProjectTools } from './sidebar/ProjectTools'
import { FileIndexSidebarStatus } from './sidebar/FileIndexSidebarStatus'
import { BgJobsSidebarStatus } from './sidebar/BgJobsSidebarStatus'
import { ProjectTasks } from './sidebar/ProjectTasks'
import { useProjectActions } from './sidebar/project-actions'
import { projectStats } from './sidebar/project-stats'

/** 产品图标：陶土橙渐变圆角方块（--logo-bg，品牌色不跟配色变）+ 白色节点图，顶上一道高光、底下一点投影浮起来 */
export function Logo({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      style={{ background: 'var(--logo-bg)' }}
      className={cn(
        'grid h-7 w-7 shrink-0 place-items-center rounded-lg text-white',
        'shadow-[inset_0_1px_0_rgb(255_255_255/0.28),0_1px_2px_rgb(0_0_0/0.18)]',
        className,
      )}
    >
      <svg
        viewBox="0 0 24 24"
        className="h-[18px] w-[18px]"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <circle cx="12" cy="5" r="2.2" />
        <circle cx="5.5" cy="18" r="2.2" />
        <circle cx="18.5" cy="18" r="2.2" />
        <path d="M10.9 7l-4.3 9M13.1 7l4.3 9M7.8 18h8.4" />
        <circle cx="12" cy="13.3" r="1.3" fill="currentColor" stroke="none" />
      </svg>
    </span>
  )
}

/**
 * 功能页：宽屏时放在最左边的图标栏（ActivityBar）里，打开时不显示会话侧栏、图标栏顶上换成「回到主页」；
 * 手机的抽屉菜单里照旧列在会话侧栏里
 */
export const NAV: { id: PageId; label: string; icon: NavIcon }[] = [
  { id: 'overview', label: t('对话总览'), icon: OverviewIcon },
  { id: 'summary', label: t('工作总结'), icon: SummaryIcon },
  { id: 'schedules', label: t('计划'), icon: ScheduleIcon },
  // 2026-12-10 收进设置后，2026-12-11 用户说「必要的还是保留在这」又放回图标栏；设置左栏里的入口也留着
  { id: 'agents', label: t('角色'), icon: RoleIcon },
  { id: 'workflows', label: t('工作流'), icon: WorkflowIcon },
  { id: 'library', label: t('Skills'), icon: SkillIcon },
  // MCP 整页已并进设置 →「MCP」，#/mcp 只做跳转（pages/McpPage.tsx），这一格点了就打开设置里那一页
  { id: 'mcp', label: t('MCP 工具'), icon: McpIcon },
  { id: 'tools', label: t('小工具'), icon: ToolsIcon },
]

/** 新建任务的快捷键（见 CommandPalette：浏览器不让网页占 Ctrl+N），行尾悬停时提示 */
const NEW_TASK_KEY = isMac ? '⌘⇧O' : 'Ctrl+Shift+O'

/**
 * 会话侧栏收没收起：图标栏顶上的按钮、⌘B、命令面板都改它，侧栏和图标栏读同一份（记在本机）
 */
let collapsedNow = (() => {
  try {
    return localStorage.getItem('sidebar') === 'collapsed'
  } catch {
    return false
  }
})()
const collapsedSubs = new Set<() => void>()
export function toggleSidebar() {
  collapsedNow = !collapsedNow
  try {
    localStorage.setItem('sidebar', collapsedNow ? 'collapsed' : 'open')
  } catch {}
  for (const f of collapsedSubs) f()
}
export function useSidebarCollapsed() {
  return useSyncExternalStore(
    (cb) => {
      collapsedSubs.add(cb)
      return () => void collapsedSubs.delete(cb)
    },
    () => collapsedNow,
  )
}

function useCollapsed() {
  const v = useSidebarCollapsed()
  // ⌘B 和命令面板发来的切换（侧栏只挂一份，监听也只有一份）
  useEffect(() => {
    window.addEventListener(TOGGLE_SIDEBAR, toggleSidebar)
    return () => window.removeEventListener(TOGGLE_SIDEBAR, toggleSidebar)
  }, [])
  return v
}

function Row({
  icon: Icon,
  label,
  on,
  onClick,
  collapsed = false,
  className,
  badge,
  dot,
  kbd,
}: {
  icon: LucideIcon | NavIcon
  label: string
  on?: boolean
  onClick: () => void
  collapsed?: boolean
  className?: string
  /** 右上角的提示点，例如有新版本 */
  badge?: string
  /** 圆点的提示（例如部署内容有差异），文字放在悬停提示和无障碍标签里 */
  dot?: string
  /** 行尾的快捷键提示：悬停才露出，不算进按钮的可访问名称 */
  kbd?: string
}) {
  // 收起时文字都不显示，悬停提示要把名字和两条提示都带上；展开时 chip 自己带文字，只把圆点的说明放进去
  const tip = rowTip(label, dot, badge)
  // 提示挂在按钮的 aria-describedby 上：直接放进按钮里会被算进可访问名称，按名字找「设置」的定位和读屏都受影响
  const hintId = useId()
  return (
    <>
      <button
        onClick={onClick}
        aria-current={on ? 'page' : undefined}
        aria-describedby={dot ? hintId : undefined}
        title={collapsed ? tip || undefined : dot}
        className={cn(
          'group/nav',
          NAV_ROW,
          on ? SIDEBAR_ROW_ON : SIDEBAR_ROW_OFF,
          on && 'font-medium',
          collapsed && 'justify-center px-0',
          className,
        )}
      >
        <span className="relative shrink-0">
          <Icon className="h-4 w-4" strokeWidth={2.2} />
          {(badge || dot) && collapsed && (
            <span
              aria-hidden="true"
              className="absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full bg-accent ring-2 ring-rail"
            />
          )}
        </span>
        {!collapsed && <span className="truncate">{label}</span>}
        {/* 圆点和 chip 可以同时有：圆点在左、chip 在右，两条提示都不吃 */}
        {dot && !collapsed && (
          <span
            aria-hidden="true"
            title={dot}
            className={cn('h-1.5 w-1.5 shrink-0 rounded-full bg-accent', !badge && 'ml-auto')}
          />
        )}
        {badge && !collapsed && (
          <span className="ml-auto shrink-0 rounded-full bg-accent-soft px-1.5 py-px text-caption text-accent-text">
            {badge}
          </span>
        )}
        {kbd && !collapsed && (
          <Kbd className="ml-auto opacity-0 transition-opacity group-hover/nav:opacity-100">
            <span aria-hidden>{kbd}</span>
          </Kbd>
        )}
      </button>
      {dot && (
        <span id={hintId} className="sr-only">
          {dot}
        </span>
      )}
    </>
  )
}

/**
 * 手机抽屉菜单里插件的整页（插件接口 2）：和功能页一样一行一个，宽屏时它们在图标栏里。
 * 按项目的页（scope = 'project'，插件接口 9）不在这里，在「项目工具」里
 */
function PluginNavRows() {
  const pages = usePluginPages().filter((p) => p.scope !== 'project')
  return pages.map((p) => <PluginNavRow key={`${p.plugin}/${p.id}`} page={p} />)
}

function PluginNavRow({ page }: { page: PluginPage & { plugin: string } }) {
  const { route, go } = useNav()
  const dot = page.useDot?.()
  return (
    <Row
      icon={page.icon}
      label={page.label}
      on={route.page === 'plugin' && !route.project && route.id === page.plugin && route.sub === page.id}
      onClick={() => go({ page: 'plugin', id: page.plugin, sub: page.id })}
      dot={typeof dot === 'string' ? dot : dot ? page.label : undefined}
    />
  )
}

/** 切到各模式时回到上次在那个模式里看的页面 */
let lastChatRoute: Route = { page: 'chat' }
let lastAgentRoute: Route = { page: 'home' }
/** 最近一次看的会话页（任务、项目、聊天）：功能页上「回到主页」回到这里 */
let lastWorkRoute: Route = { page: 'home' }
export const homeRoute = () => lastWorkRoute
/**
 * 功能页：会话侧栏让开，整页给这个功能。项目工具里的插件页（地址带项目，插件接口 9）不算：
 * 它属于当前项目，侧栏照常开着、那一行亮着
 */
export const isToolPage = (route: Route) =>
  NAV.some((n) => n.id === route.page) || (route.page === 'plugin' && !route.project)

/**
 * 顶部的模式切换，参考 Claude 应用：Agent 是按项目执行任务，Chat 是不属于项目的聊天。
 * UI 设计、模型设计都是插件，入口在图标栏（插件的整页），不占这里的位置。
 * 展开时是侧栏左上角一组小图标按钮（照 Claude 桌面版）；会话侧栏让开时（功能页、收起）竖着排在图标栏里。
 * 功能页不属于哪个模式：两个都不亮，点哪个都回到那个模式最近的页面
 */
export function ModeSwitch({ narrow }: { narrow: boolean }) {
  const { route, go } = useNav()
  const tool = isToolPage(route)
  const chat = route.page === 'chat'
  const modes = [
    {
      id: 'agent',
      name: 'Agent',
      label: t('Agent 模式：在项目里执行任务和工作流'),
      icon: Code2,
      on: !chat && !tool,
      to: lastAgentRoute,
    },
    {
      id: 'chat',
      name: 'Chat',
      label: t('Chat 模式：直接聊天，不用选项目'),
      icon: MessagesSquare,
      on: chat,
      to: lastChatRoute,
    },
  ]
  if (narrow) {
    return (
      <div role="radiogroup" aria-label={t('模式')} className="mb-1 flex flex-col items-center gap-0.5">
        {modes.map((m) => (
          <button
            key={m.id}
            role="radio"
            aria-checked={m.on}
            onClick={() => !m.on && go(m.to)}
            aria-label={m.label}
            title={m.label}
            // 选中用 seg-thumb：深色下 bg-sel 贴着侧栏底色几乎看不出来；未选中用 muted，subtle 在深色下像禁用
            className={cn(
              'press grid h-9 w-9 cursor-pointer place-items-center rounded-xl',
              m.on ? 'seg-thumb' : 'text-subtle hover:bg-hover hover:text-fg',
            )}
          >
            {/* 和图标栏的导航图标同一套线宽，小一号：模式是次一级的切换 */}
            <m.icon className="h-5 w-5" strokeWidth={1.75} />
          </button>
        ))}
      </div>
    )
  }
  return (
    <SidebarModeTabs
      modes={modes}
      onPick={(id) => {
        const m = modes.find((x) => x.id === id)
        if (m) go(m.to)
      }}
    />
  )
}

/**
 * 会话侧栏（方案 B，设计稿：Agent侧栏与项目管理重设计）。Agent 模式从上到下：模式切换、当前项目切换器（下拉里切项目、
 * 新建项目）、新建任务、项目工具、当前项目的对话（进行中 / 最近）。Chat 模式是聊天列表。
 * 手机抽屉里同样的分组，另外加上通用功能页和设置（宽屏时它们在最左边的图标栏）
 */
export function Sidebar({ dark, onToggleTheme }: { dark: boolean; onToggleTheme: () => void }) {
  const { route, go, openSettings } = useNav()
  const { projects } = useData()
  const { tasks } = useTasks()
  const unread = useUnreadTasks()
  // 橙点以服务端的 turnDoneAt / turnSeenAt 为准：本地缓存只用来补刚完成、列表还没刷新的那一小段时间
  const isUnread = (tk: Task) => isTaskUnread(tk) || unread.includes(tk.id)
  // 有可以安装的新版本时在「设置」上提示（在线演示不提示）
  const appUpdate = useAppUpdate().data
  const update = !import.meta.env.VITE_DEMO && appUpdate?.packaged ? appUpdate.update : undefined
  // 「自带 Skill」那份有新内容时在「Skills」上亮点；部署的那份归「设置 → 部署」，不在这里算
  const skillUpd = useSkillUpdates()
  const skillDot = sharedUpdateHint(skillUpd)
  // 「设置 → 部署」那份和这一版不同时，「设置」入口本身也要带点：用户在任务页看不到设置内部
  const deployDot = deployedUpdateHint(skillUpd)
  const collapsed = useCollapsed()
  // 侧栏可以拖宽，但中间要留出内容宽度（输入框的宽度），右边有任务面板时也要算进去；除此之外不设上限
  const pane = usePaneWidth('sidebar', 264, 200, () => {
    const panel = document.querySelector('[data-task-panel]')?.getBoundingClientRect().width ?? 0
    // 窗口不够宽时上限不会把侧栏压得比默认还窄，只是不允许再拖宽
    return Math.max(264, window.innerWidth - panel - contentPaneWidth() - 48)
  })
  const [mobileOpen, setMobileOpen] = useState(false)
  useEffect(() => setMobileOpen(false), [route])
  const chatMode = route.page === 'chat'
  // 盖住侧栏的项目工具页（UE、表格）：宽屏时插件自己的导航栏占侧栏的位置
  const covered = useCoversSidebar(route)
  // 功能页不记：从功能页切模式、回主页都回到最近的会话页，不是又回到功能页。
  // 盖住侧栏的工具页也不记成 Agent 模式的落点：从那里点 Agent 回到项目对话
  if (chatMode) lastChatRoute = route
  else if (!isToolPage(route) && !covered) lastAgentRoute = route
  rememberProjectRoute(route)
  if (!isToolPage(route)) lastWorkRoute = route

  const current = useCurrentProject()
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<TaskFilter>('all')
  const filtering = !!query.trim() || filter !== 'all'
  // 正文搜索：标题命中在 found 里（本地筛），正文命中走服务端，排在标题命中后面。
  // Chat 模式的侧栏是 ChatList，不显示任务命中：这里传空串（= 不搜），
  // 免得同一次输入发两份请求或者为看不见的结果白扫一遍对话
  const content = useTaskSearch(chatMode ? '' : query)
  // 子对话只在父对话页的「子对话」一栏里看，不占项目下的任务列表
  // 插件管的对话（插件整页 #/plugin，例如模型设计）在插件那边看，不列进 Agent 模式的项目对话；
  // 插件不在时照常列
  const owned = useOwnedByPlugin()
  // 状态只读服务端给的 live（web/src/lib/live/store.ts）：筛选、「N 个执行中」、下拉里的「等你处理」都是同一份
  const liveOf = useLiveOf()
  const projectTasks = tasks.filter((t) => t.projectId && !t.parentTaskId && !t.flowRun?.owner && !owned(t))
  // 搜索不限当前项目：在所有项目里找，行尾写是哪个项目的
  const found = filtering ? projectTasks.filter((t) => matchTask(t, query, filter, liveOf(t))).sort(byAskedAt) : []
  // 只留项目里的对话：侧栏这一栏不列 Chat，正文命中也不该混进来
  const contentHits = content.hits.filter((h) => projectTasks.some((x) => x.id === h.taskId))
  // 归档的不在项目对话里显示
  const recent = projectTasks.filter((t) => !t.archived).sort(byAskedAt)
  const stats = projectStats(recent, liveOf)
  const actions = useProjectActions(recent)
  const projectName = (id: string) => projects.find((p) => p.id === id)?.name ?? t('已删除的项目')
  // 「新建任务」是当前项目的新对话（项目首页就是新建对话的输入框）；还没有项目时回首页
  const newTask = () => go(current ? { page: 'projects', id: current.id } : { page: 'home' })
  const onNewTask =
    route.page === 'home' || (route.page === 'projects' && !!current && route.id === current.id && !route.sub)

  /**
   * 侧栏的内容。mobile 是手机抽屉：功能页入口和设置都在这里；宽屏时它们在最左边的图标栏（ActivityBar），
   * 侧栏只放会话（项目、新建、项目工具和对话），收起侧栏的按钮也在图标栏顶上
   */
  const body = (mobile = false) => (
    <>
      {/* 左上角：模式切换（一组小图标按钮，靠左，不放 logo） */}
      <div className="flex h-14 shrink-0 items-center pt-1 pr-3 pb-1.5 pl-2.5">
        <ModeSwitch narrow={false} />
      </div>

      {!chatMode && (
        <div className="shrink-0 px-2.5 pb-1.5">
          <ProjectPicker current={current} stats={stats} actions={actions} hotkey={!mobile} />
        </div>
      )}

      <nav aria-label={t('主导航')} className="flex shrink-0 flex-col gap-0.5 px-2.5">
        {chatMode ? (
          <Row icon={Plus} label={t('新建聊天')} on={!route.id} onClick={() => go({ page: 'chat' })} />
        ) : (
          <>
            <Row
              icon={Plus}
              label={t('新建任务')}
              on={onNewTask}
              onClick={newTask}
              kbd={NEW_TASK_KEY}
              // 设计稿：「新建任务」是主入口，前景色 + 600，其余导航是次要色 + 500
              className="font-semibold text-fg"
            />
            {mobile &&
              NAV.map((n) => (
                <Row
                  key={n.id}
                  icon={n.icon}
                  label={n.label}
                  on={route.page === n.id}
                  onClick={() => go({ page: n.id })}
                  dot={n.id === 'library' ? skillDot : undefined}
                />
              ))}
            {mobile && <PluginNavRows />}
          </>
        )}
      </nav>

      {!chatMode && current && (
        <div className="mt-2 shrink-0 px-2.5">
          <ProjectTools project={current} />
        </div>
      )}

      {chatMode ? (
        <ChatList />
      ) : (
        <div className="scroll-fade mt-2 flex min-h-0 flex-1 flex-col overflow-y-auto px-2.5 pb-2">
          <TaskSearch
            query={query}
            onQuery={setQuery}
            filter={filter}
            onFilter={setFilter}
            placeholder={t('搜索任务')}
          />
          {filtering ? (
            <>
              <p className={cn('flex h-7 shrink-0 items-center px-2.5', SIDEBAR_GROUP_LABEL)}>
                {/* 计数和下面实际列出来的行一致：标题命中 + 这一侧栏能显示的正文命中（只算项目里的对话） */}
                {t('找到 {n} 个', { n: found.length + Math.min(contentHits.length, SIDEBAR_CONTENT_HITS) })}
              </p>
              {found.length === 0 && !contentHits.length && (
                <div className="flex flex-col items-center gap-2 px-4 py-8 text-center">
                  <FolderSearch className="h-5 w-5 text-subtle" strokeWidth={2} />
                  <p className="text-xs leading-relaxed text-subtle">{t('没有符合的任务。')}</p>
                </div>
              )}
              <div className="flex flex-col gap-px">
                {found.map((tk) => (
                  <TaskRow
                    key={tk.id}
                    task={tk}
                    hint={projectName(tk.projectId)}
                    active={route.page === 'projects' && route.sub === tk.id}
                    unread={isUnread(tk)}
                    onOpen={() => go({ page: 'projects', id: tk.projectId, sub: tk.id })}
                    onDeleted={() =>
                      route.page === 'projects' && route.sub === tk.id && go({ page: 'projects', id: tk.projectId })
                    }
                    className="px-2.5"
                  />
                ))}
              </div>
              <ContentHits
                hits={contentHits}
                loading={content.loading}
                onOpen={(h) => {
                  const tk = projectTasks.find((x) => x.id === h.taskId)
                  if (tk) go({ page: 'projects', id: tk.projectId, sub: tk.id, msg: h.messageId })
                }}
              />
            </>
          ) : (
            current && (
              <ProjectTasks
                key={current.id}
                projectId={current.id}
                tasks={recent.filter((x) => x.projectId === current.id)}
                liveOf={liveOf}
                isUnread={isUnread}
              />
            )
          )}
        </div>
      )}

      {/* 后台在建文件索引时侧栏底部给个进度（用户 2026-11-23），就绪就不画；后台作业有在跑的也在这一处（ADR 0075） */}
      {!chatMode && (
        <div className="flex shrink-0 flex-col gap-1.5 px-2.5 pb-2 empty:hidden">
          {current && <FileIndexSidebarStatus projectId={current.id} />}
          <BgJobsSidebarStatus />
        </div>
      )}

      {mobile && (
        <div className="flex shrink-0 items-center gap-1 px-2.5 py-2">
          <Row
            icon={Settings}
            label={t('设置')}
            badge={update ? t('有新版本') : undefined}
            dot={deployDot}
            onClick={() => {
              setMobileOpen(false)
              openSettings(update ? 'update' : undefined)
            }}
            className="flex-1"
          />
          <IconButton
            onClick={onToggleTheme}
            icon={dark ? Sun : Moon}
            label={dark ? t('切换到浅色') : t('切换到深色')}
            size="sm"
            strokeWidth={2.1}
          />
        </div>
      )}
    </>
  )

  return (
    <>
      {/* 手机：顶部条 + 抽屉 */}
      <div className="flex h-12 shrink-0 items-center gap-2 bg-rail px-3 md:hidden">
        <IconButton icon={MenuIcon} label={t('打开菜单')} size="sm" onClick={() => setMobileOpen(true)} />
        <Logo />
        <span className="font-serif text-heading font-semibold">{t('Agent 面板')}</span>
      </div>
      {/* 抽屉只在手机宽度用：窗口拉宽时侧栏本身就出来了，抽屉跟着藏起来 */}
      <Sheet
        open={mobileOpen}
        onOpenChange={setMobileOpen}
        title={t('菜单')}
        side="left"
        width="min(280px, 85vw)"
        bare
        className="bg-rail md:hidden"
      >
        <IconButton
          autoFocus
          icon={X}
          label={t('关闭菜单')}
          size="sm"
          onClick={() => setMobileOpen(false)}
          className="absolute top-3 right-3 z-10"
        />
        {body(true)}
      </Sheet>
      {/* 宽屏：收起时整栏让开（图标栏还在），功能页（计划、工作流……）也让开，整页给那个功能；
          盖住侧栏的项目工具页（UE、表格）让给插件自己的导航栏 */}
      {!collapsed && !isToolPage(route) && !covered && (
        <aside
          aria-label={t('侧栏')}
          data-sidebar
          style={{ width: pane.width }}
          // 展开侧栏时淡入滑出（ADR 0097 的 collapse）；收起是直接让开
          className="side-enter relative hidden shrink-0 flex-col bg-rail md:flex"
        >
          {body()}
          <ResizeHandle pane={pane} side="right" label={t('拖动调整侧栏的宽度')} />
        </aside>
      )}
      {actions.dialogs}
    </>
  )
}
