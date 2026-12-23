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
import type { SettingsPatch } from '@shared/setting-fields/patch'
import { dropLive, useLiveOf } from './live/store'
import { useServerEvents } from './live/events'
import { liveActive } from '@shared/live/task-live'
import { loadInitialData, part } from './data-load/initial'
import { mergeTasks, upsertRow } from './data-load/task-list'
import { usePluginContentSync } from './data-load/plugin-content'
import { useSettingsSync } from './data-load/settings'
import { local } from '@/lib/prefs'

/** 这个页面加载时用的语言设置（文案在加载时就定了，shared/i18n.ts 读的是同一个键） */
const loadedLang = local.get('lang') ?? 'auto'

/** 换语言：记在浏览器里（页面加载时就要用），重新加载让所有文案换掉 */
export function switchLang(setting: string) {
  if ((local.get('lang') ?? 'auto') !== setting) local.set('lang', setting)
  // 和加载时用的比，不和浏览器里记的比：同一个浏览器的另一个页面可能已经先记上了新的，这个页面还是旧文案
  if (setting === loadedLang) return
  // 浏览器不让存：重新加载还是原来的语言，会没完没了
  if (local.get('lang') !== setting) return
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
  /** 改设置：只传改了的字段（合并规则见 shared/setting-fields/patch.ts），返回存好后的整份；存不上会抛错 */
  patchSettings: (p: SettingsPatch) => Promise<Settings>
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
 * 任务列表单独一个上下文：有任务在执行时它几秒变一次、流式输出时更勤，
 * 和别的数据放在一起的话，只用到角色、设置的一百多个组件也会跟着一起重渲染
 */
interface TasksData {
  /** 所有项目的任务（侧栏的最近任务、项目工作区共用） */
  tasks: Task[]
  tasksLoaded: boolean
}
const TasksCtx = createContext<TasksData | null>(null)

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
  const refreshClis = useCallback(async (force = true) => {
    setClis(await api.clis(force))
  }, [])
  const { settings, loadSettings, patchSettings } = useSettingsSync(refreshClis)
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
  // 设置里的语言和这个页面用的不一样（在别的页面、别的浏览器里改过，或者 Agent 改的）：以设置为准，重新加载换掉文案。
  // 在后台的页面等切回来再换
  const language = settings?.language
  useEffect(() => {
    if (!settings || !language) return
    const follow = () => {
      if (!document.hidden) switchLang(language)
    }
    follow()
    // 「自动」：把这个浏览器识别出的语言告诉服务端，交给 Agent 的回复语言、服务端文案都按它走；
    // 不报的话服务端只能按系统 locale 猜（和浏览器可能不一样），以前干脆让 Agent 「跟随用户消息」，思考常是英文
    if (language === 'auto' && isLangAuto() && settings.browserLang !== getLang())
      void patchSettings({ browserLang: getLang() }).catch(() => {})
    document.addEventListener('visibilitychange', follow)
    return () => document.removeEventListener('visibilitychange', follow)
    // 只在语言设置变化时做：browserLang 变了也报的话，两种语言的浏览器同时开着会互相改来改去
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [language])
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
  // 列表和顶层对话的 live 由全局事件流推过来（server/tasks/page-feed.ts）：服务端发现变了才拉列表，
  // 进程退出、后台命令结束这类不改任务本身的变化也能马上到
  const { down } = useServerEvents(() => void reloadTasks())
  // 事件流连不上（远程代理断开没有后端）时退回旧做法：有还在运行的任务就定期拉列表。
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
  const upsertTask = useCallback((full: Task) => setTasks((ts) => upsertRow(ts, full)), [])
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
        part('settings', loadSettings, () => {}),
        // 旧版本的服务没有标签接口：取不到当作没有标签
        part('tags', () => api.tags().catch(() => [] as Tag[]), setTags),
      ],
      () => setLoading(false),
      (msg) => toast.error(t('加载失败：{msg}（会自动重试）', { msg })),
    )
  }, [loadSettings])

  // 插件装上、升级、开关后，服务端会补上或清掉插件带的角色和工作流：这里跟着重取，不然要刷新页面才认得新角色
  usePluginContentSync(setAgents, setWorkflows)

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
      patchSettings,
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
      patchSettings,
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
