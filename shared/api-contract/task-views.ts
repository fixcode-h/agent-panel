/**
 * 读一条对话各方面情况的接口契约（写法见 ./define.ts）：后台命令输出、用量、进程和内存、目录里的文件、
 * 独立分支、状态诊断、排查补丁，以及几张跨对话的清单（Bug、流程、磁盘占用、保活会话）。
 * 改对话的那批在 ./task-actions.ts。
 *
 * 返回的结构大多是 shared/ 里已有的类型，这里用 shaped 指定完整类型，运行时只查界面必读的那几项；
 * 本身就是 zod schema 的（进程、内存）直接用
 */
import { z } from 'zod'
import type { FlowBrief } from '../agents/stats.ts'
import type { LogFetchResult, LogStartResult, LogWatchStatus } from '../bug/log-watch.ts'
import type { BugBrief } from '../bug/overview.ts'
import type { PatchResult, PatchStatus } from '../bug/patch.ts'
import type { CollabEvent } from '../collab-timeline.ts'
import type { ContentSearch, DirLevel, FileContent, FileDiff, FileTree, NameSearch } from '../files.ts'
import type { LifeReport } from '../lifecycle.ts'
import {
  CleanProcessesInput,
  CleanProcessesResult,
  KillProcessResult,
  ProcessSuggestResult,
  TaskMemoryAnalysis,
  TaskMemoryHistory,
  TaskProcesses,
} from '../process-schema.ts'
import type { RunUsage } from '../run/usage.ts'
import { TaskJobView, type SessionInfo, type Task } from '../schema.ts'
import type { SharedDirInfo } from '../shared-dir.ts'
import type { ChildHold } from '../task.ts'
import type { StatsTotal } from '../tasks/export.ts'
import type { SearchHit } from '../tasks/search.ts'
import { endpoint, shaped } from './define.ts'
import { TaskShape } from './tasks.ts'

/** 一个对话在磁盘上占多少（任务文件 + 对话文件） */
export interface TaskDiskItem {
  id: string
  title: string
  projectId: string
  parentTaskId: string
  updatedAt: string
  archived: boolean
  working: boolean
  bytes: number
}

/** 设置「数据」里的保活会话列表（server/tasks/index.ts 的 keepAliveList） */
export interface KeepAliveItem {
  id: string
  title: string
  projectId: string
  parentTaskId: string
  cli: string
  /** 正开着这个对话的页面：释放全部时不动它 */
  viewing: boolean
  /** 这一轮回复完的时间 */
  since: string
  /** 进程（含子进程）的内存，读不到时为空 */
  rss: number | null
}

/** 一个独立分支（git worktree）和它在 git 里的实际情况 */
export interface WorktreeItem {
  taskId: string
  title: string
  /** 对话的创建时间：列表按它排序，父对话永远在第一位 */
  createdAt: string
  /** 是名下的子对话的（不是对话自己的） */
  child: boolean
  /** 那个对话正在动手 */
  working: boolean
  branch: string
  /** 从哪个分支开出、要合回哪个分支 */
  baseBranch: string
  path: string
  state: 'active' | 'merged' | 'discarded'
  note: string
  /** 合回去的目录 */
  home: string
  exists: boolean
  /** 原分支里还没有的提交数 */
  ahead: number
  /** 没提交的文件数 */
  dirty: number
  /** 改动都已经在原分支里了 */
  merged: boolean
  /** 没合回，但改动都撤掉了、分支里真的什么都不剩（最多几个互相抵消的提交） */
  emptied?: boolean
  /** git 没读出来的原因：ahead、dirty、merged 这时都不作数，不能当成已合并 */
  unreadable?: string
  /** 子对话还没彻底完成、所以独立分支还留着的原因（合回去了才有） */
  holds?: ChildHold[]
}

const Brief = z.looseObject({ id: z.string(), title: z.string(), projectId: z.string(), parentTaskId: z.string() })
const Empty = z.object({})
const PatchState = z.looseObject({ eligible: z.boolean() })
const Search = z.looseObject({ files: z.array(z.looseObject({})), truncated: z.boolean() })

/** 一个文件的差异 */
const PathDiff = z.looseObject({ path: z.string(), diff: z.string() })

/** 消息里提到的一个路径解析出来的样子（和 server/tasks/paths.ts 的 PathInfo 一致） */
export const PathInfo = z.looseObject({
  path: z.string(),
  abs: z.string(),
  rel: z.string(),
  inTask: z.boolean(),
  exists: z.boolean(),
  dir: z.boolean(),
  text: z.boolean(),
  size: z.number().optional(),
  mtime: z.string().optional(),
})
export type PathInfo = z.infer<typeof PathInfo>

export const taskViewsContract = {
  /** 一条后台命令的当前输出；命令结束后也读得到最终输出 */
  job: endpoint({ method: 'GET', path: '/tasks/:id/jobs/:job', res: TaskJobView }),
  /** 查询参数 lite=1：和实时推送的整份一样，更早的长工具输出只给开头 */
  lite: endpoint({ method: 'GET', path: '/tasks/:id', res: shaped<Task>(TaskShape) }),
  /** 总览页 Bug 视图：所有用户报的 Bug 的精简行（含子对话） */
  bugs: endpoint({ method: 'GET', path: '/tasks/bugs', res: shaped<BugBrief[]>(z.array(Brief)) }),
  /** 总览页流程视图：所有 Agent 模式对话的流程数据 */
  flow: endpoint({ method: 'GET', path: '/tasks/flow', res: shaped<FlowBrief[]>(z.array(Brief)) }),
  disk: endpoint({
    method: 'GET',
    path: '/tasks/disk',
    res: shaped<TaskDiskItem[]>(z.array(Brief.extend({ bytes: z.number() }))),
  }),
  /** 保活中的会话（回复完 CLI 还留着等下一句）和各自进程的内存 */
  keepAlive: endpoint({
    method: 'GET',
    path: '/tasks/keepalive',
    res: shaped<KeepAliveItem[]>(z.array(Brief.extend({ cli: z.string(), viewing: z.boolean(), since: z.string() }))),
  }),
  /** 不给 ids 时放掉所有没开着页面的 */
  releaseKeepAlive: endpoint({
    method: 'POST',
    path: '/tasks/keepalive/release',
    body: z.object({ ids: z.array(z.string()).optional() }),
    res: z.object({ released: z.array(z.string()) }),
  }),
  /** 推送里省掉的工具输出全文；查询参数 msg（消息 id）、i（第几个工具） */
  toolOutput: endpoint({ method: 'GET', path: '/tasks/:id/tool-output', res: z.object({ output: z.string() }) }),
  /** 整个运行的用量：父对话 + 所有子对话（含多层）+ 派出的子任务，带实时速度 */
  runUsage: endpoint({
    method: 'GET',
    path: '/tasks/:id/run-usage',
    res: shaped<RunUsage>(z.looseObject({ total: z.looseObject({}), own: z.looseObject({}), sub: z.looseObject({}) })),
  }),
  childrenStats: endpoint({
    method: 'GET',
    path: '/tasks/:id/children-stats',
    res: shaped<StatsTotal>(z.looseObject({ tasks: z.number(), durationMs: z.number() })),
  }),
  processes: endpoint({ method: 'GET', path: '/tasks/:id/processes', res: TaskProcesses }),
  killProcess: endpoint({
    method: 'POST',
    path: '/tasks/:id/processes/:pid/kill',
    body: Empty,
    res: KillProcessResult,
  }),
  /** pids 是用户在确认列表里勾选的，空表示清这个对话的全部残留 */
  cleanProcesses: endpoint({
    method: 'POST',
    path: '/tasks/:id/processes/clean',
    body: CleanProcessesInput,
    res: CleanProcessesResult,
  }),
  /** 所有对话里留下的 CLI 进程（任务不在跑、进程还活着） */
  staleProcesses: endpoint({
    method: 'GET',
    path: '/tasks/stale-processes',
    res: z.object({
      processes: z.array(
        z.object({
          pid: z.number(),
          command: z.string(),
          ownerTaskId: z.string(),
          ownerTitle: z.string(),
          startedAt: z.number(),
          rss: z.number().nullable(),
        }),
      ),
      unavailable: z.string(),
    }),
  }),
  cleanStaleProcesses: endpoint({
    method: 'POST',
    path: '/tasks/stale-processes/clean',
    body: CleanProcessesInput,
    res: CleanProcessesResult,
  }),
  /** AI 清理建议：只给建议，确认后前端再调清理 */
  suggestProcesses: endpoint({
    method: 'POST',
    path: '/tasks/:id/processes/suggest',
    body: Empty,
    res: ProcessSuggestResult,
  }),
  /** 内存曲线的历史采样点；查询参数 from / to（毫秒时间戳） */
  memory: endpoint({ method: 'GET', path: '/tasks/:id/memory', res: TaskMemoryHistory }),
  memoryAnalysis: endpoint({ method: 'GET', path: '/tasks/:id/memory-analysis', res: TaskMemoryAnalysis }),
  collab: endpoint({
    method: 'GET',
    path: '/tasks/:id/collab',
    res: z.object({ rootId: z.string(), events: shaped<CollabEvent[]>(z.array(z.looseObject({}))) }),
  }),
  /** 状态诊断：这棵对话树每个节点的 CLI 生命周期 */
  lifecycle: endpoint({
    method: 'GET',
    path: '/tasks/:id/lifecycle',
    res: shaped<LifeReport>(
      z.looseObject({ format: z.string(), rootId: z.string(), nodes: z.array(z.looseObject({})) }),
    ),
  }),
  /** 生成诊断文件并放进系统剪贴板；copied 为 false 时只拿到路径 */
  lifecycleFile: endpoint({
    method: 'POST',
    path: '/tasks/:id/lifecycle/file',
    body: Empty,
    res: z.object({ path: z.string(), copied: z.boolean() }),
  }),
  lifecycleReveal: endpoint({
    method: 'POST',
    path: '/tasks/:id/lifecycle/reveal',
    body: Empty,
    res: z.looseObject({ ok: z.boolean() }),
  }),
  /** 查询参数 cli */
  session: endpoint({
    method: 'GET',
    path: '/tasks/:id/session',
    res: shaped<SessionInfo>(z.looseObject({ dir: z.string(), isGit: z.boolean() })),
  }),
  /** 文件弹窗的「查看改动」：任务目录里的文件和 git 的 HEAD 比；查询参数 path */
  fileDiff: endpoint({
    method: 'GET',
    path: '/tasks/:id/file/diff',
    res: shaped<FileDiff>(z.looseObject({ path: z.string(), dir: z.string(), diff: z.string(), git: z.boolean() })),
  }),
  /** 任务页右栏的根信息：任务工作目录（独立分支时是 worktree）的目录和分支 */
  files: endpoint({
    method: 'GET',
    path: '/tasks/:id/files',
    res: shaped<FileTree>(z.looseObject({ dir: z.string(), isGit: z.boolean() })),
  }),
  /** 任务目录里列一层；查询参数 path、refresh */
  fileLevel: endpoint({
    method: 'GET',
    path: '/tasks/:id/files/list',
    res: shaped<DirLevel>(z.looseObject({ dir: z.string(), path: z.string(), entries: z.array(z.looseObject({})) })),
  }),
  /** 查询参数 mode=name、q */
  searchNames: endpoint({ method: 'GET', path: '/tasks/:id/files/search', res: shaped<NameSearch>(Search) }),
  /** 查询参数 mode=content、q */
  searchContent: endpoint({ method: 'GET', path: '/tasks/:id/files/search', res: shaped<ContentSearch>(Search) }),
  /** 在系统的文件管理器里打开这个文件所在的文件夹并选中它；路径为空时打开任务目录 */
  reveal: endpoint({
    method: 'POST',
    path: '/tasks/:id/reveal',
    body: z.object({ path: z.string() }),
    res: z.object({ ok: z.boolean(), dir: z.string() }),
  }),
  /** 同一个目录里正在改文件的别的对话 */
  sharedDir: endpoint({
    method: 'GET',
    path: '/tasks/:id/shared-dir',
    res: shaped<SharedDirInfo>(z.looseObject({ peers: z.array(z.looseObject({})), canIsolate: z.boolean() })),
  }),
  /** 这个对话和它名下子对话的独立分支，带上是否已经合回原分支 */
  worktrees: endpoint({
    method: 'GET',
    path: '/tasks/:id/worktrees',
    res: z.object({
      items: shaped<WorktreeItem[]>(
        z.array(z.looseObject({ taskId: z.string(), branch: z.string(), state: z.string() })),
      ),
    }),
  }),
  /** 排查补丁：独立分支里的临时日志 / 修复有没有放在你的工作区里 */
  patchStatus: endpoint({ method: 'GET', path: '/tasks/:id/diagnosis-patch', res: shaped<PatchStatus>(PatchState) }),
  /** apply 放到工作区、restore 还原、forget 我自己处理；ok 为 false 时什么都没动 */
  patchAction: endpoint({
    method: 'POST',
    path: '/tasks/:id/diagnosis-patch',
    body: z.object({ action: z.enum(['apply', 'restore', 'forget']) }),
    res: shaped<PatchResult>(
      z.looseObject({ ok: z.boolean(), reason: z.string(), files: z.array(z.string()), status: PatchState }),
    ),
  }),
  /** 面板自己取日志：之前点没点过「开始复现」 */
  logWatchStatus: endpoint({
    method: 'GET',
    path: '/tasks/:id/diagnosis-log',
    res: shaped<LogWatchStatus>(z.looseObject({})),
  }),
  /** start 记下日志文件现在多大，fetch 取新增的部分；confirm：报告里写的文件在项目目录外面，用户点了确认 */
  logWatch: endpoint({
    method: 'POST',
    path: '/tasks/:id/diagnosis-log',
    body: z.object({ action: z.enum(['start', 'fetch']), confirm: z.boolean() }),
    res: shaped<LogStartResult | LogFetchResult>(z.looseObject({})),
  }),
  /** 「AI 分析」选中节点：服务端写好诊断文件、整理成 AI 处理的输入 */
  lifecycleAnalysis: endpoint({
    method: 'POST',
    path: '/tasks/:id/lifecycle/analysis',
    body: z.object({ node: z.string() }),
    res: z.looseObject({
      title: z.string(),
      topic: z.string(),
      ask: z.string(),
      error: z.string(),
      output: z.string(),
      context: z.string(),
      cwd: z.string(),
    }),
  }),
  /** 对话目录里一个文件和 git 的差异；查询参数 path */
  diff: endpoint({
    method: 'GET',
    path: '/tasks/:id/diff',
    res: z.looseObject({
      path: z.string(),
      dir: z.string(),
      diff: z.string(),
      git: z.boolean(),
      before: z.boolean(),
      /** 不是 git，但每一轮都有留底（ADR 0112）：差异按各轮拼，能单独撤销这个文件 */
      kept: z.boolean().optional(),
      /** 没有留底的为什么没有 */
      note: z.string().optional(),
    }),
  }),
  /** 一轮改动里一个文件的差异；查询参数 msg、path */
  turnDiff: endpoint({ method: 'GET', path: '/tasks/:id/turn-diff', res: PathDiff }),
  /** 改动卡片里一个文件的差异；查询参数 path、scope=round（只算这一轮） */
  convDiff: endpoint({ method: 'GET', path: '/tasks/:id/conv-diff', res: PathDiff }),
  /** 读对话目录里的文件；editable：任务目录里的能在弹窗里改，附件、项目外的只读。查询参数 path */
  file: endpoint({
    method: 'GET',
    path: '/tasks/:id/file',
    res: shaped<FileContent & { dir: string; editable?: boolean }>(
      z.looseObject({ path: z.string(), exists: z.boolean(), content: z.string(), dir: z.string() }),
    ),
  }),
  /** 一批路径一起解析：完整路径、在不在、是不是目录（悬停卡片和「找不到」的样式用） */
  paths: endpoint({
    method: 'POST',
    path: '/tasks/:id/paths',
    body: z.object({ paths: z.array(z.string()) }),
    res: z.object({ items: z.array(PathInfo) }),
  }),
  /** 用系统默认程序打开（会被执行的类型改成在文件夹里显示）；reveal 时直接在文件夹里显示 */
  openPath: endpoint({
    method: 'POST',
    path: '/tasks/:id/open-path',
    body: z.object({ path: z.string(), reveal: z.boolean() }),
    res: z.looseObject({ ok: z.boolean(), revealed: z.boolean(), abs: z.string() }),
  }),
  /** 搜对话正文：只回命中片段和定位信息；查询参数 q、limit */
  search: endpoint({
    method: 'GET',
    path: '/tasks/search',
    res: shaped<{ hits: SearchHit[]; scanned: number; more: boolean }>(
      z.looseObject({ hits: z.array(z.looseObject({})), scanned: z.number(), more: z.boolean() }),
    ),
  }),
}
