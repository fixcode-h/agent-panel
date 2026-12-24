import { Suspense, useContext, useEffect, useState, type ReactNode } from 'react'
import {
  ClipboardCheck,
  Diff,
  FileText,
  GitBranch,
  List,
  ListTree,
  Loader2,
  MessageSquareText,
  RefreshCw,
  ScanSearch,
  Search,
} from 'lucide-react'
import { toast } from '@/lib/toast'
import { type OutsideChange, type Task, type TaskStep } from '@shared/schema'
import { changeList, convChanges } from '@shared/conv-changes'
import { unkeptWhy } from '@shared/turn/unkept'
import { mergeChanges, taskSummary } from '@shared/task'
import { taskInTurn } from '@shared/tasks/resting'
import { reviewWay } from '@shared/review/ask'
import { defaultSettings } from '@shared/settings'
import { t } from '@shared/i18n'
import { api } from '@/lib/api'
import { useData } from '@/lib/data'
import { cn } from '@/lib/utils'
import { menuItem } from '@/components/ui/menu'
import { TabBar, TabItem } from '@/components/ui/tab-bar'
import { IconButton } from '@/components/ui/icon-button'
import { type FileBrowser, FileExplorer } from '@/components/files/FileTree'
import { ProjectFileDialog } from '@/components/files/ProjectFileDialog'
import { useProjectFiles } from '@/components/files/ProjectFileExplorer'
import { childIcon } from '@shared/task'
import type { ChildSummary } from './child-line'
import { ChangesTree } from './ChangesTree'
import { TaskStatusIcon } from './TaskStatusIcon'
import { ChildSwitcher } from './ChildSwitcher'
import { UnkeptTag } from './TurnChanges'
import { PaneNavCtx, PaneToolbarCtx, useChildList } from './child-open'
import { InlineRename } from '@/components/ui/inline-rename'
import type { DiagnosisRail } from './diagnosis-window'

/** 3D 预览要 three.js（几百 KB），只有模型设计对话用到：单独分块，按需加载 */
import { DiffDialog } from './DiffDialog'
import { useTaskTabs } from '@/plugins/registry'
import { FileDialog } from './FileDialog'
import { useWebTabs } from '@/lib/web-view/tabs'
import { WebTabView } from './view/WebTabView'
import { WebTabItems, useWebRail } from './view/web-rail-tabs'

/**
 * 执行中文件改动合并的时间窗。一次工具调用可能连着改好几个文件，
 * 每个都触发一次文件树重读既没意义又费请求；合并成一波可以接受几百毫秒的延迟。
 */
const REFRESH_DELAY = 350

/** 改动标记最多读这么多个目录的 git 状态；改动散在更多目录时剩下的按「改动」标 */
const MARK_DIRS = 30

const parentOf = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '')

type Mark = 'A' | 'M' | 'D'
const MARK_TONE: Record<Mark, string> = { A: 'text-success', M: 'text-warning', D: 'text-danger' }

/**
 * 改动文件的 A/M/D：任务只记了增删行数，新增、删除要看 git。
 * 所在目录读到了：不在列表里就是删了，状态是新增 / 未跟踪就是新增；没读到先按「改动」标
 */
function changeMark(files: FileBrowser, path: string): Mark {
  const level = files.levels[parentOf(path)]
  if (!level) return 'M'
  const entry = level.entries.find((e) => e.path === path)
  if (!entry) return 'D'
  return entry.status === 'A' || entry.status === '?' ? 'A' : entry.status === 'D' ? 'D' : 'M'
}

/**
 * 刷新键去抖：执行中隔一小段时间合并一次，任务状态一变（跑完、出错）立即生效。
 * 返回的值交给 useProjectFiles 当 refreshKey 用。
 */
function useRefreshKey(raw: string, immediate: boolean) {
  const [key, setKey] = useState(raw)
  useEffect(() => {
    // 任务状态变了就立即跟上，顺带补上还在等待窗口里没落地的那次改动
    if (immediate) {
      setKey(raw)
      return
    }
    if (key === raw) return
    const timer = setTimeout(() => setKey(raw), REFRESH_DELAY)
    return () => clearTimeout(timer)
  }, [raw, immediate, key])
  return key
}

/**
 * 任务页右栏：当前项目的文件树，带 git 状态；没有项目的聊天用任务工作目录。
 * 上方一排 Tab 分「文件」和「改动」：改动页列出改过哪些文件、看差异、撤销或让 CLI 审查。
 * 打开子对话时多一个子对话页签，子对话就在这一栏里看和回复，不占中间的对话。
 */
export function TaskFiles({
  task,
  dir,
  node,
  onTask,
  child,
  report,
}: {
  task: Task
  /** 项目目录：分支还没读出来时先用它做说明 */
  dir?: string
  /** 流程图里选中的节点：只列这个节点改过的文件 */
  node?: TaskStep
  /** 压缩、审查之后把新的任务状态交回页面 */
  onTask?: (task: Task) => void
  /** 右栏开着的子对话：多一个可关的页签，内容是子对话自己的面板 */
  child?: {
    id: string
    task?: ChildSummary
    view: ReactNode
    onClose: () => void
    /** 父对话里点结果卡片要看这个子对话的总结：已经开着但切到了别的页签时也切回来 */
    focus?: number
    /** 打开的不是子对话（名下的工作流运行）时页签上的叫法 */
    label?: string
    /** 页签 ▾ 里列出来切换的：不给是父对话的子对话；打开的是工作流运行时是名下的几次运行 */
    list?: ChildSummary[]
  }
  /** 停靠到右栏的诊断报告（分析稿 U7）：多一个可关的页签，报告由任务页顶层用 Portal 画进来 */
  report?: DiagnosisRail | null
}) {
  const { upsertTask, agents, settings } = useData()
  const review = reviewWay(task, agents, settings ?? defaultSettings())
  // 插件给的页签（ADR 0059，例如模型设计的「模型」）：标了 home 的默认停在它上面，建模时要盯的是模型，不是文件
  const pluginTabs = useTaskTabs(task)
  const home = pluginTabs.find((x) => x.home)?.id ?? 'files'
  // 网页页签（设计稿第 6 节）：按对话记在这台浏览器里；刚用 openWebTab 打开的（shown）挂上时直接停在它上面
  const web = useWebTabs(task.id)
  const [tab, setTab] = useState<string>(web.shown ? `web:${web.shown}` : child ? 'child' : home)
  // 新开（或换了）子对话就切到它的页签；关掉后回默认页签
  const childId = child?.id ?? ''
  const childFocus = child?.focus
  useEffect(() => {
    setTab((cur) => (childId ? 'child' : cur === 'child' ? home : cur))
    // home 只跟着对话变，不用单独跟
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [childId, childFocus])
  // 停靠了诊断报告（或换了一份）就切到它的页签；关掉后回到子对话或默认页签
  const reportKey = report?.key ?? ''
  useEffect(() => {
    setTab((cur) => (reportKey ? 'report' : cur === 'report' ? (childId ? 'child' : home) : cur))
    // 只跟着报告换；home、childId 变了由上面那个 effect 管
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [reportKey])
  const onReport = tab === 'report' && !!report
  const onChild = tab === 'child' && !!child
  const onPlugin = pluginTabs.find((x) => x.id === tab)
  const onModel = !!onPlugin
  const onWeb = useWebRail(task.id, web, tab, setTab, home)
  /** 右栏正显示的不是文件 / 改动页（文件页的工具和信息行都不画） */
  const onOther = onChild || onModel || onReport || !!onWeb
  const [diffPath, setDiffPath] = useState<string | null>(null)
  const [reviewing, setReviewing] = useState(false)
  const [target, setTarget] = useState<{ path: string; line?: number; local?: boolean } | null>(null)
  /** 右栏只放文件树：查找收进信息行的图标按钮，点开才出搜索栏 */
  const [searchOpen, setSearchOpen] = useState(false)
  /** 改动的显示方式：默认按设计稿平铺（标记 + 路径 + 增删行数），也能切回按目录分组 */
  const [mode, setMode] = useState<'tree' | 'list'>('list')
  /** 最近点开看差异的文件：差异窗口关掉后列表里还标着，知道刚看到哪 */
  const [picked, setPicked] = useState<string | null>(null)
  // 页签条右端留给子对话的工具区（ADR 0047）：子对话面板把按钮挂进来；没选中子对话页签时藏起来、不卸载
  const [childSlot, setChildSlot] = useState<HTMLElement | null>(null)
  // 双击子对话页签改名：页签就地换成输入框
  const [renaming, setRenaming] = useState<string | null>(null)
  // 切换子对话：父对话的子对话列表和「在右栏打开」都在外层的上下文里
  const siblings = useChildList()
  const nav = useContext(PaneNavCtx)
  const renameChild = async (value: string) => {
    const title = value.trim()
    setRenaming(null)
    if (!child || !title || title === child.task?.title) return
    try {
      upsertTask(taskSummary(await api.renameTask(child.id, title)))
    } catch (e) {
      toast.error((e as Error).message)
    }
  }
  // 换了子对话就不再改上一个的名字
  useEffect(() => setRenaming(null), [childId])

  // 改动过一次（新增、改了行数）才重新读：执行中每秒都在更新任务，不能跟着刷
  const changes = node
    ? (() => {
        const out: Task['changes'] = []
        mergeChanges(
          out,
          [node, ...task.steps.filter((s) => s.id.startsWith(node.id + '/'))].flatMap((s) => s.changes ?? []),
        )
        return out
      })()
    : changeList(task)
  // 项目根之外写过的文件：没有 git 快照，只列出来看；看单个节点时只认项目内的改动
  const outside: OutsideChange[] = node ? [] : (task.outsideChanges ?? [])
  const total = changes.length + outside.length
  const stamp = changes.map((c) => `${c.path}:${c.add}:${c.del}`).join('|')
  // 执行中文件一直在改，把接连的改动合并成一次重读；任务结束/出错时立刻重读，保证最终状态及时
  const ended = task.status !== 'running'
  const refreshKey = useRefreshKey(`${task.id}|${stamp}|${ended}`, ended)
  const files = useProjectFiles(task.projectId, refreshKey, task.id)
  const add = changes.reduce((n, c) => n + c.add, 0)
  const del = changes.reduce((n, c) => n + c.del, 0)
  // 改动标记（A/M/D）要看 git 状态：切到「本对话改动」时把改动文件所在的那几层读出来（读过的不重复请求）
  const dirs = [...new Set(changes.map((c) => parentOf(c.path)))].slice(0, MARK_DIRS).join('\n')
  useEffect(() => {
    if (tab !== 'changes' || !dirs) return
    for (const d of dirs.split('\n')) void files.load(d)
    // 只在切页签、改动目录或刷新时读；files 每次渲染都是新对象
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, dirs, files.version])
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* 右栏固定两个页签：项目文件 / 本对话改动，按内容宽度左对齐（设计稿 .ptab.sm）。
          右端是当前页签的工具区（ADR 0047）：文件页放查找 / 显示方式和刷新，子对话页放子对话自己的按钮。
          group/hdr：子对话的「解决」按钮悬停页签条才显示 */}
      <TabBar
        label={t('文件视图')}
        variant="fit"
        className="group/hdr"
        trailingLabel={onChild ? t('子对话操作') : t('文件操作')}
        trailing={
          <>
            {child && <div ref={setChildSlot} className={cn('flex items-center gap-0.5', !onChild && 'hidden')} />}
            {!onOther && (
              <>
                {tab === 'files' ? (
                  <IconButton
                    icon={Search}
                    label={t('查找文件')}
                    size="sm"
                    tone="bare"
                    aria-pressed={searchOpen}
                    onClick={() => setSearchOpen((v) => !v)}
                    className={cn(searchOpen && 'bg-sel text-fg')}
                  />
                ) : (
                  total > 0 && (
                    <IconButton
                      icon={mode === 'tree' ? List : ListTree}
                      label={mode === 'tree' ? t('平铺显示每个文件') : t('按目录分组显示')}
                      size="sm"
                      tone="bare"
                      onClick={() => setMode(mode === 'tree' ? 'list' : 'tree')}
                    />
                  )
                )}
                <IconButton label={t('刷新文件')} size="sm" tone="bare" onClick={files.refresh}>
                  <RefreshCw className={cn('h-3.5 w-3.5', files.loading && 'animate-spin')} />
                </IconButton>
              </>
            )}
          </>
        }
      >
        {pluginTabs.map((x) => (
          <TabItem
            key={x.id}
            active={tab === x.id}
            onSelect={() => setTab(x.id)}
            icon={<x.icon className="h-[0.8125rem] w-[0.8125rem]" />}
          >
            {x.label}
          </TabItem>
        ))}
        <TabItem
          active={tab === 'files'}
          onSelect={() => setTab('files')}
          icon={<FileText className="h-[0.8125rem] w-[0.8125rem]" />}
          title={t('项目文件')}
        >
          {/* 页签条窄了没选中的文件页签只留图标（ADR 0047 收缩顺序最后一步） */}
          <span className={cn(tab !== 'files' && '@max-[440px]:sr-only')}>{t('项目文件')}</span>
        </TabItem>
        <TabItem
          active={tab === 'changes'}
          onSelect={() => setTab('changes')}
          icon={<Diff className="h-[0.8125rem] w-[0.8125rem]" />}
          tag={total > 0 ? total : undefined}
          title={total > 0 ? `${t('本对话改动')} +${add} -${del}` : t('本对话改动')}
        >
          <span className={cn(tab !== 'changes' && '@max-[440px]:sr-only')}>{t('本对话改动')}</span>
        </TabItem>
        {child && renaming !== null ? (
          <div className="flex max-w-[14rem] min-w-0 shrink-0 items-center">
            <InlineRename
              value={renaming}
              size="sm"
              label={t('子对话标题')}
              onCommit={(v) => void renameChild(v)}
              onCancel={() => setRenaming(null)}
              className="w-full"
            />
          </div>
        ) : (
          child && (
            <TabItem
              active={onChild}
              onSelect={() => setTab('child')}
              onDoubleClick={() => setRenaming(child.task?.title ?? '')}
              extra={
                <ChildSwitcher
                  variant="chevron"
                  list={child.list ?? siblings}
                  label={child.list ? t('切换工作流运行') : undefined}
                  current={child.id}
                  onOpen={(id) => {
                    if (id === child.id) setTab('child')
                    else nav?.child?.(id)
                  }}
                />
              }
              onClose={child.onClose}
              closeLabel={t('关闭子对话')}
              title={[child.label ?? t('子对话'), child.task?.title].filter(Boolean).join(' · ')}
              icon={
                child.task ? (
                  <TaskStatusIcon status={child.task.status} icon={childIcon(child.task)} className="h-3.5 w-3.5" />
                ) : (
                  <MessageSquareText className="h-[0.8125rem] w-[0.8125rem]" />
                )
              }
              className="max-w-[14rem] min-w-[5rem] shrink"
            >
              {/* 界面检查按 data-child-tab 读右栏打开的是哪个子对话 */}
              <span data-child-tab>{child.task?.title ?? child.label ?? t('子对话')}</span>
            </TabItem>
          )
        )}
        {report && (
          <TabItem
            active={onReport}
            onSelect={() => setTab('report')}
            onClose={report.onClose}
            closeLabel={t('关闭诊断报告')}
            title={t('诊断报告 · {title}', { title: report.title })}
            icon={<ClipboardCheck className="h-[0.8125rem] w-[0.8125rem] text-warning" />}
            className="max-w-[12rem] min-w-[5rem] shrink"
          >
            <span data-report-tab>{t('诊断报告')}</span>
          </TabItem>
        )}
        <WebTabItems taskId={task.id} tabs={web.tabs} current={onWeb?.id} onSelect={(id) => setTab(`web:${id}`)} />
      </TabBar>
      {onWeb && <WebTabView key={onWeb.id} tab={onWeb} taskId={task.id} projectId={task.projectId} />}
      {/* 停靠的诊断报告：报告组件挂在任务页顶层，用 Portal 画进这块；切到别的页签只是藏起来 */}
      {report && <div ref={report.setSlot} className={cn('flex min-h-0 flex-1 flex-col', !onReport && 'hidden')} />}
      {/* 子对话页签：切到文件、改动时只是藏起来，不卸载 */}
      {child && (
        <section
          aria-label={t('子对话')}
          data-child-view
          className={cn('flex min-h-0 flex-1 flex-col', !onChild && 'hidden')}
        >
          <PaneToolbarCtx.Provider value={childSlot}>{child.view}</PaneToolbarCtx.Provider>
        </section>
      )}
      {onPlugin && (
        <Suspense fallback={<p className="p-4 text-body text-subtle">{t('读取中…')}</p>}>
          <onPlugin.Panel task={task} />
        </Suspense>
      )}
      {!onOther && (
        <>
          {/* 项目信息行：分支 · 改动数，只放信息；这一页的工具在页签条右端（ADR 0047） */}
          <div className="flex h-[1.875rem] shrink-0 items-center gap-1.5 border-b px-4 text-footnote text-subtle">
            <GitBranch className="h-[0.8125rem] w-[0.8125rem] shrink-0" strokeWidth={2.2} />
            <span className="min-w-0 truncate font-mono text-footnote text-muted" title={files.info?.dir ?? dir}>
              {files.info?.branch ?? t('没有分支')}
            </span>
            <span aria-hidden>·</span>
            <span className="shrink-0">{t('{n} 个改动', { n: total })}</span>
          </div>
          {tab === 'files' ? (
            <>
              <FileExplorer
                browser={files}
                onOpen={(path, line) => setTarget({ path, line })}
                compact
                searchOpen={searchOpen}
                onSearchOpenChange={setSearchOpen}
              />
              {/* 文件在中间的查看窗口里打开，右栏只放树；提示一行，免得以为点了没反应 */}
              <p className="shrink-0 px-4 pt-2.5 pb-3 text-center text-footnote text-subtle/80">
                {t('点文件在中间查看')}
              </p>
            </>
          ) : (
            <ChangesList
              changes={changes}
              unkept={node ? undefined : unkeptOf(task)}
              outside={outside}
              mode={mode}
              mark={(path) => changeMark(files, path)}
              picked={picked}
              onDiff={(path) => {
                setPicked(path)
                setDiffPath(path)
              }}
              onOpenOutside={(path) => setTarget({ path, local: true })}
              scoped={!!node}
              canReview={
                !node &&
                !taskInTurn(task) &&
                !task.simulated &&
                // CLI 自己审只认 git；派评审时差异由面板取，P4 和没有版本管理的项目也行
                (review !== 'cli' || !!files.info?.isGit) &&
                changes.length > 0
              }
              reviewHint={
                review === 'subtask'
                  ? t('派一次独立评审看这些改动，只提意见不改文件；意见带编号，由你逐条定采纳还是驳回')
                  : t('让 Agent 审查还没提交的改动，只列问题，不改文件')
              }
              reviewing={reviewing}
              onReview={async () => {
                setReviewing(true)
                try {
                  onTask?.(await api.reviewTask(task.id))
                } catch (e) {
                  toast.error((e as Error).message)
                } finally {
                  setReviewing(false)
                }
              }}
            />
          )}
        </>
      )}
      {task.projectId && !target?.local && (
        <ProjectFileDialog
          projectId={task.projectId}
          dir={files.info?.dir ?? dir ?? ''}
          target={target}
          onOpenChange={(open) => !open && setTarget(null)}
        />
      )}
      {(!task.projectId || target?.local) && (
        <FileDialog
          taskId={task.id}
          projectId={task.projectId}
          target={target}
          onOpenChange={(open) => !open && setTarget(null)}
        />
      )}
      <DiffDialog
        task={{ ...task, changes }}
        path={diffPath}
        files={changes.map((c) => c.path)}
        onPathChange={setDiffPath}
        onOpenChange={(o) => !o && setDiffPath(null)}
        onReverted={(x) => {
          upsertTask(taskSummary(x))
          // 撤销后文件状态变了，重新读一遍
          files.refresh()
        }}
      />
    </div>
  )
}

/** 没有留底的文件和原因：和改动卡片上标的是同一批 */
const unkeptOf = (task: Pick<Task, 'messages'>) =>
  new Map(convChanges(task.messages).unkept.map((u) => [u.path, unkeptWhy(u.why)]))

/**
 * 「改动」Tab 的内容：只列改过的文件（标记 + 路径 + 增删行数），点开在中间的差异窗口里看；
 * 项目根之外写过的文件单独一组，只列路径、点开看内容（没有 git 快照，不做差异和撤销）。
 * 底部可以审查这些改动（谁来审见 shared/review/ask.ts）
 */
function ChangesList({
  changes,
  unkept,
  outside,
  mode,
  mark,
  picked,
  onDiff,
  onOpenOutside,
  scoped,
  canReview,
  reviewHint,
  reviewing,
  onReview,
}: {
  changes: Task['changes']
  /** 没有留底的（命令行改的、二进制……，不是 git 的项目才有）：标出来，看不到差异、撤不了 */
  unkept?: ReadonlyMap<string, string>
  /** 项目根之外写过的文件：只有路径，点开查看内容 */
  outside: OutsideChange[]
  mode: 'tree' | 'list'
  mark: (path: string) => Mark
  /** 最近点开的文件，行上标底色 */
  picked: string | null
  onDiff: (path: string) => void
  onOpenOutside: (path: string) => void
  /** 看的是流程图里选中的节点，不是整个任务 */
  scoped: boolean
  canReview: boolean
  reviewHint: string
  reviewing: boolean
  onReview: () => void
}) {
  // 默认全展开，所以这里存的是收起的目录
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const toggleDir = (path: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (!next.delete(path)) next.add(path)
      return next
    })
  // 有项目外的文件才分组显示小标题；没有时保持原来的单列表
  const grouped = outside.length > 0
  const tagOf = (p: string) => unkept?.has(p) && <UnkeptTag why={unkept.get(p)!} />
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {!changes.length && !outside.length ? (
          <p className="mx-2 my-3 rounded-xl border border-dashed border-line-strong p-6 text-center text-body text-subtle">
            {scoped ? t('这个节点没有改动文件。') : t('还没有改动文件。')}
          </p>
        ) : (
          <div className="flex flex-col gap-1">
            {changes.length > 0 && (
              <div className="flex flex-col gap-0.5">
                {grouped && <ChangeGroupHeader label={t('项目改动')} n={changes.length} />}
                {mode === 'tree' ? (
                  <ChangesTree
                    changes={changes}
                    onDiff={onDiff}
                    scoped={scoped}
                    collapsed={collapsed}
                    onToggle={toggleDir}
                    unknown={unkept}
                    tag={tagOf}
                  />
                ) : (
                  changes.map((c) => {
                    const m = mark(c.path)
                    const known = !unkept?.has(c.path)
                    return (
                      <button
                        key={c.path}
                        type="button"
                        onClick={() => onDiff(c.path)}
                        title={t('查看「{path}」的改动', { path: c.path })}
                        className={cn(
                          'flex h-8 w-full shrink-0 cursor-pointer items-center gap-2 rounded-lg px-2 text-left transition-colors hover:bg-sel/60',
                          picked === c.path && 'bg-sel hover:bg-sel',
                        )}
                      >
                        <span
                          className={cn(
                            'grid h-[1.125rem] w-[1.125rem] shrink-0 place-items-center rounded-sm bg-field font-mono text-caption font-bold',
                            MARK_TONE[m],
                          )}
                        >
                          {m}
                        </span>
                        <span className="min-w-0 flex-1 truncate font-mono text-footnote">{c.path}</span>
                        {tagOf(c.path)}
                        {known && c.add > 0 && (
                          <span className="shrink-0 font-mono text-caption text-success">+{c.add}</span>
                        )}
                        {known && c.del > 0 && (
                          <span className="shrink-0 font-mono text-caption text-danger">−{c.del}</span>
                        )}
                      </button>
                    )
                  })
                )}
              </div>
            )}
            {outside.length > 0 && (
              <div className="flex flex-col gap-0.5">
                {grouped && <ChangeGroupHeader label={t('项目外改动')} n={outside.length} />}
                {mode === 'tree' ? (
                  <ChangesTree
                    changes={outside.map((c) => ({ path: c.path, add: 0, del: 0 }))}
                    onDiff={onOpenOutside}
                    plain
                    scoped={scoped}
                    collapsed={collapsed}
                    onToggle={toggleDir}
                  />
                ) : (
                  outside.map((c) => (
                    <button
                      key={c.path}
                      type="button"
                      onClick={() => onOpenOutside(c.path)}
                      title={t('打开「{path}」', { path: c.path })}
                      className="flex h-8 w-full shrink-0 cursor-pointer items-center gap-2 rounded-lg px-2 text-left transition-colors hover:bg-sel/60"
                    >
                      <FileText className="h-3.5 w-3.5 shrink-0 text-subtle" />
                      <span className="min-w-0 flex-1 truncate font-mono text-footnote">{c.path}</span>
                    </button>
                  ))
                )}
              </div>
            )}
          </div>
        )}
      </div>
      {canReview && (
        <div className="shrink-0 border-t p-1">
          <button
            type="button"
            onClick={onReview}
            disabled={reviewing}
            title={reviewHint}
            className={cn(menuItem, 'text-xs')}
          >
            {reviewing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ScanSearch className="h-3.5 w-3.5" />}
            {t('审查改动')}
          </button>
        </div>
      )}
    </div>
  )
}

/** 「本对话改动」按项目内 / 项目外分组时的小标题，带这一组的数量 */
function ChangeGroupHeader({ label, n }: { label: string; n: number }) {
  return (
    <div className="flex items-center gap-1.5 px-2 pt-1 pb-0.5 text-caption font-medium text-subtle first:pt-0">
      <span>{label}</span>
      <span className="font-mono tabular-nums">{n}</span>
    </div>
  )
}
