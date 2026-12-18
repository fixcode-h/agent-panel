import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { toast } from '@/lib/toast'
import type {
  Agent,
  Category,
  CliStatus,
  Tag,
  Project,
  ProjectCategory,
  Settings,
  Task,
  Workflow,
} from '@shared/schema'
import { api } from './api'
import { rememberAskUserDefault } from './askUserDefault'
import { applySavedAppearance } from './appearance'
import { setCliModes } from './cli-models'
import { registerCliSpecs } from '@shared/clis'
import { getLang, isLangAuto, t } from '@shared/i18n'
import { taskSummary } from '@shared/task'
import { helpersWorking } from '@shared/tasks/helpers'
import { dropLive, useLiveOf } from './live/store'
import { useServerEvents } from './live/events'
import { liveActive } from '@shared/live/task-live'
import { loadInitialData, part } from './data-load/initial'
import { usePluginContentSync } from './data-load/plugin-content'
import { local } from '@/lib/prefs'

/** 换语言：记在浏览器里（页面加载时就要用），重新加载让所有文案换掉 */
export function switchLang(setting: string) {
  try {
    if ((local.get('lang') ?? 'auto') === setting) return
    local.set('lang', setting)
  } catch {
    return
  }
  location.reload()
}

/** 内容区宽度用 CSS 变量，项目首页、任务页、流程视图里的 max-w-(--content-w) 都跟着它 */
export function applyContentWidth(w: number | undefined) {
  if (w) document.documentElement.style.setProperty('--content-w', `${w}px`)
}

interface Data {
  loading: boolean
  agents: Agent[]
  categories: Category[]
  /** 全局标签：Agent 和工作流共用 */
  tags: Tag[]
  workflows: Workflow[]
  clis: CliStatus[]
  projects: Project[]
  projectCategories: ProjectCategory[]
  settings: Settings | null
  upsertTask: (t: Task) => void
  removeTask: (id: string) => void
  reloadTasks: () => Promise<void>
  setSettings: (s: Settings) => void
  setProjects: React.Dispatch<React.SetStateAction<Project[]>>
  setProjectCategories: React.Dispatch<React.SetStateAction<ProjectCategory[]>>
  setAgents: React.Dispatch<React.SetStateAction<Agent[]>>
  setCategories: React.Dispatch<React.SetStateAction<Category[]>>
  setTags: React.Dispatch<React.SetStateAction<Tag[]>>
  setWorkflows: React.Dispatch<React.SetStateAction<Workflow[]>>
  /** force：重新跑一遍检测；不带时用服务端的缓存（改了命令、环境变量时服务端会自己重新检测） */
  refreshClis: (force?: boolean) => Promise<void>
}

const Ctx = createContext<Data | null>(null)
/**
 * 任务列表单独一个上下文：有任务在执行时它每 2.5 秒、流式输出时更勤地变，
 * 和别的数据放在一起的话，只用到角色、设置的一百多个组件也会跟着一起重渲染
 */
interface TasksData {
  /** 所有项目的任务（侧栏的最近任务、项目工作区共用） */
  tasks: Task[]
  tasksLoaded: boolean
}
const TasksCtx = createContext<TasksData | null>(null)

/**
 * 任务摘要里列表和侧栏会用到的字段：流式推送每个增量都会重发整个摘要，
 * 这些没变时沿用原来的对象和数组，所有 useData() 的消费者就不用跟着重渲染。
 * 运行时状态（state、CLI 存活、子对话计数）不在这里比：它们在 live-store 里单独存、单独通知
 */
function sameTask(a: Task, b: Task) {
  return (
    a.title === b.title &&
    a.status === b.status &&
    a.updatedAt === b.updatedAt &&
    a.turnDoneAt === b.turnDoneAt &&
    a.turnSeenAt === b.turnSeenAt &&
    a.working === b.working &&
    helpersWorking(a) === helpersWorking(b) &&
    (a.child?.parentAsks?.length ?? 0) === (b.child?.parentAsks?.length ?? 0) &&
    a.archived === b.archived &&
    a.pinned === b.pinned &&
    a.projectId === b.projectId &&
    a.parentTaskId === b.parentTaskId &&
    a.askedAt === b.askedAt &&
    (a.requests?.length ?? 0) === (b.requests?.length ?? 0) &&
    a.worktree?.state === b.worktree?.state
  )
}

/** 定时全量刷新：只把真正变了的任务换掉；整份列表没变时连数组都不换 */
function mergeTasks(cur: Task[], next: Task[]) {
  const sameOrder = cur.length === next.length && cur.every((x, i) => x.id === next[i].id && sameTask(x, next[i]))
  if (sameOrder) return cur
  const before = new Map(cur.map((x) => [x.id, x]))
  return next.map((x) => {
    const old = before.get(x.id)
    return old && sameTask(old, x) ? old : x
  })
}

/** 全局数据：页面之间共享 Agent、分类、工作流和 CLI 检测结果 */
export function DataProvider({ children }: { children: React.ReactNode }) {
  const [loading, setLoading] = useState(true)
  const [agents, setAgents] = useState<Agent[]>([])
  const [categories, setCategories] = useState<Category[]>([])
  const [tags, setTags] = useState<Tag[]>([])
  const [workflows, setWorkflows] = useState<Workflow[]>([])
  const [clis, setClis] = useState<CliStatus[]>([])
  const [projects, setProjects] = useState<Project[]>([])
  const [projectCategories, setProjectCategories] = useState<ProjectCategory[]>([])
  const [settings, setSettings] = useState<Settings | null>(null)
  useEffect(() => applyContentWidth(settings?.contentWidth), [settings?.contentWidth])
  // 模型下拉按每个 CLI 现在的登录方式取列表（账号和 API 各列各的）
  useEffect(() => {
    if (settings) setCliModes(settings)
  }, [settings])
  const appearance = settings?.appearance
  useEffect(() => {
    if (appearance) applySavedAppearance(appearance)
  }, [appearance])
  // 新会话的「提问」开关要同步读默认值，设置还没取回来时也能用上次存的
  const askDefault = settings?.askUserDefault
  useEffect(() => {
    if (askDefault !== undefined) rememberAskUserDefault(askDefault)
  }, [askDefault])
  // 设置里的语言和浏览器记的不一样（例如在别的浏览器里改过）：以设置为准
  useEffect(() => {
    if (!settings) return
    switchLang(settings.language)
    // 「自动」：把这个浏览器识别出的语言告诉服务端，交给 Agent 的回复语言、服务端文案都按它走；
    // 不报的话服务端只能按系统 locale 猜（和浏览器可能不一样），以前干脆让 Agent 「跟随用户消息」，思考常是英文
    if (settings.language === 'auto' && isLangAuto() && settings.browserLang !== getLang())
      void api
        .saveSettings({ ...settings, browserLang: getLang() })
        .then(setSettings)
        .catch(() => {})
    // 只在语言设置变化时切换
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [settings?.language])
  const [tasks, setTasks] = useState<Task[]>([])
  const [tasksLoaded, setTasksLoaded] = useState(false)

  const reloadTasks = useCallback(async () => {
    try {
      const next = await api.allTasks()
      // 304（null）：数据没变，不动 state，侧栏不用重算
      if (next) setTasks((cur) => mergeTasks(cur, next))
    } catch {
      // 后端暂时连不上时保留现有列表，下次刷新再试
    } finally {
      setTasksLoaded(true)
    }
  }, [])
  useEffect(() => {
    void reloadTasks()
    // 启动时取一次
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // 列表和顶层对话的 live 由全局事件流推过来（server/tasks/events-routes.ts）：服务端发现变了才拉列表，
  // 进程退出、后台命令结束这类不改任务本身的变化也能马上到
  const { down } = useServerEvents(() => void reloadTasks())
  // 事件流连不上（远程代理断开、在线演示没有后端）时退回旧做法：有还在运行的任务就定期拉列表。
  // CLI 还活着的也要刷：进程关掉不一定改状态，侧栏的流光和「CLI 存活」提示要跟着撤
  const liveOf = useLiveOf()
  const anyRunning = tasks.some((t) => {
    const l = liveOf(t)
    return liveActive(l) || l.cliAlive || l.childrenCli > 0
  })
  const poll = down && anyRunning
  useEffect(() => {
    if (!poll) return
    // 标签页在后台时不刷：多开几个标签页时后台的照样每 2.5 秒拉一次列表
    const t = setInterval(() => !document.hidden && void reloadTasks().catch(() => {}), 2500)
    return () => clearInterval(t)
    // 只在需要兜底轮询时开关定时器
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [poll])
  const upsertTask = useCallback(
    // 全局列表只存摘要：暂停、继续、改名这些接口回的是带全部对话的完整任务，原样放进来的话
    // 摘要没变时 mergeTasks 会一直沿用这份，整段对话（几 MB）就跟着列表常驻内存，切走对话也不释放
    (full: Task) => {
      setTasks((ts) => {
        const i = ts.findIndex((x) => x.id === full.id)
        // 运行时状态（live）在 api 层已经取下放进 live-store，这里只换任务记录
        const t = taskSummary(full)
        if (i < 0) return [...ts, t]
        // 摘要没变时沿用原数组：流式输出期间每 200ms 来一次，不能每次都让侧栏重算
        if (sameTask(ts[i], t)) return ts
        const next = ts.slice()
        next[i] = t
        return next
      })
    },
    [],
  )
  const removeTask = useCallback((id: string) => {
    dropLive(id)
    setTasks((ts) => ts.filter((t) => t.id !== id))
  }, [])

  useEffect(() => {
    // CLI 检测可能要跑一遍各个 CLI，不挡住页面：其他数据到了就先显示
    // 先注册用户自己加的 CLI 配置，CLI 列表、设置页才认得它们
    api
      .cliSpecs()
      .then((r) => registerCliSpecs(r.specs))
      .catch(() => {})
      .then(() => api.clis())
      .then(setClis)
      .catch(() => {})
    // 每份各取各的，失败的自动重取，都取到才算加载完（见 loadInitialData：以前一份失败项目列表就一直是空的）
    return loadInitialData(
      [
        part('agents', api.agents, setAgents),
        part('categories', api.categories, setCategories),
        part('workflows', api.workflows, setWorkflows),
        part('projects', api.projects, setProjects),
        part('projectCategories', api.projectCategories, setProjectCategories),
        part('settings', api.settings, setSettings),
        // 旧版本的服务没有标签接口：取不到当作没有标签
        part('tags', () => api.tags().catch(() => [] as Tag[]), setTags),
      ],
      () => setLoading(false),
      (msg) => toast.error(t('加载失败：{msg}（会自动重试）', { msg })),
    )
  }, [])

  // 插件装上、升级、开关后，服务端会补上或清掉插件带的角色和工作流：这里跟着重取，不然要刷新页面才认得新角色
  usePluginContentSync(setAgents, setWorkflows)

  const refreshClis = useCallback(async (force = true) => {
    setClis(await api.clis(force))
  }, [])

  // 每次渲染都换新对象会让所有 useData() 的消费者一起重渲染：上面的数据都没变时沿用同一个值
  const value = useMemo(
    () => ({
      loading,
      agents,
      categories,
      tags,
      workflows,
      clis,
      projects,
      projectCategories,
      settings,
      upsertTask,
      removeTask,
      reloadTasks,
      setSettings,
      setAgents,
      setCategories,
      setTags,
      setWorkflows,
      setProjects,
      setProjectCategories,
      refreshClis,
    }),
    [
      loading,
      agents,
      categories,
      tags,
      workflows,
      clis,
      projects,
      projectCategories,
      settings,
      upsertTask,
      removeTask,
      reloadTasks,
      refreshClis,
    ],
  )

  const tasksValue = useMemo(() => ({ tasks, tasksLoaded }), [tasks, tasksLoaded])
  return (
    <Ctx.Provider value={value}>
      <TasksCtx.Provider value={tasksValue}>{children}</TasksCtx.Provider>
    </Ctx.Provider>
  )
}

/** 导入的任务里用到了本机没有的 Agent：任务页里换成带上它们的列表，名字、图标照常显示 */
export function WithAgents({ agents, children }: { agents: Agent[]; children: React.ReactNode }) {
  const d = useContext(Ctx)
  const value = useMemo(() => (d && d.agents !== agents ? { ...d, agents } : d), [d, agents])
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useData() {
  const d = useContext(Ctx)
  if (!d) throw new Error('useData 必须在 DataProvider 内使用')
  return d
}

/** 任务列表：只有真用到任务的组件订阅它（见 TasksCtx） */
export function useTasks() {
  const d = useContext(TasksCtx)
  if (!d) throw new Error('useTasks 必须在 DataProvider 内使用')
  return d
}

/** 当前页面和选中项；用于跨页面跳转，例如从 Agent 跳到使用它的工作流 */
export type PageId =
  | 'home'
  | 'schedules'
  | 'agents'
  | 'workflows'
  | 'projects'
  | 'chat'
  | 'plugin'
  | 'library'
  | 'mcp'
  | 'summary'
  | 'overview'
  | 'tools'
export interface Route {
  page: PageId
  id?: string
  /** 二级选择，例如项目里的任务 id、'new'（新建任务） */
  sub?: string
  /** 对话里要定位到的消息 id：从搜索结果点进来时带上（见 web/src/lib/message-anchor.ts） */
  msg?: string
  /**
   * 按项目的插件页（PluginPage.scope = 'project'，插件接口 9）属于哪个项目：
   * 地址是 #/projects/<项目>/plugin/<插件>/<页面>/<path>，会话侧栏照常开着，项目工具里那一行亮着
   */
  project?: string
}
export const NavCtx = createContext<{
  route: Route
  go: (r: Route) => void
  /** 打开设置；section 指定打开哪一栏 */
  openSettings: (section?: string) => void
  /** 关掉设置（设置里的按钮要跳到别的页面时用） */
  closeSettings: () => void
  /** 打开项目设置弹窗；不传 id 是新建项目。section 指定打开哪一栏，item 是那一栏里要展开的条目（例如教训 id） */
  openProject: (id?: string, section?: string, item?: string) => void
}>({ route: { page: 'home' }, go: () => {}, openSettings: () => {}, closeSettings: () => {}, openProject: () => {} })
export const useNav = () => useContext(NavCtx)
