import { lazy, memo, Suspense, useMemo, useState, type ReactNode } from 'react'
import { CircleCheck, CircleX, Loader2, Workflow as WorkflowIcon, X } from 'lucide-react'
import type { Task } from '@shared/schema'
import { stepMs } from '@shared/task'
import { topSteps } from '@shared/flow'
import { useData } from '@/lib/data'
import { useEscape } from '@/lib/useEscape'
import { useNow } from '@/lib/useNow'
import { useStickToBottom } from '@/lib/useStickToBottom'
import { fmtDuration } from '@/lib/tasks'
import { IconButton } from '@/components/ui/icon-button'
import { FlowStrip, type FlowNode } from '@/components/ui/flow-strip'
import { StepIcon } from './TaskStatusIcon'
import { RouteProvider } from './route-context'
import { StepSection } from './StepSection'
import { Segmented } from '@/components/ui/segmented'
import { t } from '@shared/i18n'
import { NeedsButton, RunNeeds } from './RunNeeds'
import { local } from '@/lib/prefs'

// 流程图画布（@xyflow）只在切到「流程图」时才加载，看输出的时候不拖慢打开
const TaskFlow = lazy(() => import('./TaskFlow').then((m) => ({ default: m.TaskFlow })))

/** 看一次运行的两页：按节点铺开的输出、流程图（ADR 0044）。选到哪一页记在本机，下次打开还是这一页 */
export type RunTab = 'output' | 'flow'
const RUN_TAB_KEY = 'run-view-tab'
export function useRunTab(initial?: RunTab) {
  const [tab, setTab] = useState<RunTab>(() => {
    if (initial) return initial
    try {
      return local.get(RUN_TAB_KEY) === 'flow' ? 'flow' : 'output'
    } catch {
      return 'output'
    }
  })
  const pick = (v: RunTab) => {
    setTab(v)
    local.set(RUN_TAB_KEY, v)
  }
  return [tab, pick] as const
}

/** 标题栏里的「输出 / 流程图」切换 */
export function RunTabs({ tab, onTab }: { tab: RunTab; onTab: (v: RunTab) => void }) {
  return (
    <Segmented
      size="sm"
      value={tab}
      onChange={onTab}
      label={t('运行的视图')}
      options={[
        { id: 'output', label: t('输出') },
        { id: 'flow', label: t('流程图') },
      ]}
      className="shrink-0"
    />
  )
}

/** 运行页的正文：输出页是 RunFlow，流程图页是按这次运行画的流程图（点节点在下面看它的输出） */
export function RunBody({
  task,
  run,
  tab,
  onTab,
}: {
  task: Task
  run: number
  tab: RunTab
  onTab: (v: RunTab) => void
}) {
  if (tab === 'output') return <RunFlow task={task} run={run} />
  return (
    <Suspense fallback={null}>
      <TaskFlow task={task} run={run} onOpenChat={() => onTab('output')} openLabel={t('看这次运行的完整输出')} />
    </Suspense>
  )
}

/** 一次运行的状态：有失败的算失败，还在跑的算执行中，全做完算完成。运行面板和子对话里的运行视图共用 */
export function runState(task: Task, run: number) {
  const steps = topSteps(task, run)
  if (steps.some((s) => s.status === 'failed')) return 'failed' as const
  if (steps.some((s) => s.status === 'running')) return 'running' as const
  if (steps.length && steps.every((s) => s.status === 'done' || s.status === 'skipped')) return 'done' as const
  return 'waiting' as const
}

/** 这张卡片用到的内容：节点状态、结论和时间变了才需要重画 */
const runSig = (task: Task, run: number) =>
  `${task.status}|${runNeeds(task, run)
    .map((n) => `${n.id}${n.marks.length}`)
    .join(',')}|${topSteps(task, run)
    .map((s) => `${s.id}:${s.status}:${s.verdict}:${s.endedAt}:${s.title}`)
    .join(',')}`

/** 这次运行的需求原话对照表（shared/run/needs.ts） */
const runNeeds = (task: Task, run: number) => task.runs?.find((r) => r.id === run)?.needs ?? []

/** 这次运行花的工夫：各个节点的执行时间相加 */
function runDuration(task: Task, run: number, now: number) {
  const ms = topSteps(task, run).reduce((n, s) => n + stepMs(s, now), 0)
  return ms >= 1000 ? fmtDuration(ms) : ''
}

/**
 * 对话流里代表一次工作流运行的卡片：节点输出不直接铺在对话里。
 * 点卡片和标题栏「流程图」一样切到当前对话的流程图，点某个节点胶囊就在流程图里选中那一步
 */
function RunCardBase({
  task,
  run,
  name,
  onOpen,
  onStep,
  strip = true,
}: {
  task: Task
  run: number
  /** 工作流名字，显示在标题旁边 */
  name?: string
  /** 下面一排节点胶囊：对话里节点已经按段铺开（RunStepCards）时不再重复 */
  strip?: boolean
  onOpen: () => void
  /** 点了某个节点胶囊 */
  onStep?: (id: string) => void
}) {
  const now = useNow(task.status === 'running')
  const steps = topSteps(task, run)
  const state = runState(task, run)
  const done = steps.filter((s) => s.status === 'done' || s.status === 'skipped').length
  const time = runDuration(task, run, now)
  const needs = runNeeds(task, run)
  // 组件库「计划 · 工作流」：浅底卡片，头一行写工作流和进度，下面一排节点胶囊（完成绿、运行中强调、没开始灰）
  const nodes: FlowNode[] = steps.map((s) => ({
    id: s.id,
    label: s.title || t('未命名'),
    state:
      s.status === 'done' ? 'done' : s.status === 'running' ? 'running' : s.status === 'failed' ? 'failed' : 'idle',
  }))
  return (
    // 设计稿：浅底卡片、不描边；头一行图标块 +「工作流」+ 名字，右边「查看流程图 · 3/6 ›」是链接样式。
    // 整张卡片可点（切到流程图），链接只是视觉提示；里面的节点胶囊是按钮，所以外层不用 button 套 button
    <div
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return
        e.preventDefault()
        onOpen()
      }}
      title={`${t('在流程图里查看')} · ${t('运行 {n}', { n: run })}`}
      data-run={run}
      className="group flex w-full cursor-pointer flex-col gap-2 rounded-xl bg-sel/45 px-3 py-2.5 text-left transition-colors hover:bg-sel/70"
    >
      <span className="flex w-full min-w-0 items-center gap-2 text-body">
        <span className="grid h-[22px] w-[22px] shrink-0 place-items-center rounded-lg bg-card shadow-[0_0_0_1px_var(--line)]">
          {state === 'running' ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-accent-text" />
          ) : state === 'done' ? (
            <CircleCheck className="h-3.5 w-3.5 text-success" />
          ) : state === 'failed' ? (
            <CircleX className="h-3.5 w-3.5 text-danger" />
          ) : (
            <WorkflowIcon className="h-3.5 w-3.5 text-muted" />
          )}
        </span>
        <span className="shrink-0 font-semibold">{t('工作流')}</span>
        {name && <span className="min-w-0 truncate text-muted">{name}</span>}
        <span className="flex-1" />
        {time && <span className="shrink-0 font-mono text-xs text-subtle tabular-nums">{time}</span>}
        <span className="shrink-0 text-xs whitespace-nowrap text-subtle underline decoration-transparent underline-offset-[3px] transition-colors group-hover:text-fg group-hover:decoration-current">
          {t('查看流程图')}
          {steps.length > 0 && ` · ${done}/${steps.length}`} ›
        </span>
      </span>
      {strip && nodes.length > 0 && <FlowStrip nodes={nodes} onPick={onStep} />}
      {needs.length > 0 && <NeedsButton needs={needs} name={name} />}
    </div>
  )
}

export const RunCard = memo(
  RunCardBase,
  (a, b) =>
    a.run === b.run &&
    a.name === b.name &&
    a.strip === b.strip &&
    !a.onStep === !b.onStep &&
    runSig(a.task, a.run) === runSig(b.task, b.run),
)

/**
 * 这一次运行的内容：主流程每个节点的输出按时间顺排下来，还没开始的节点也列出来，
 * 能看出这次运行还有哪些事。右栏的运行面板和子对话里的运行视图（RunView）用的是同一份，观感和主对话流一致
 */
export function RunFlow({ task, run }: { task: Task; run: number }) {
  const { agents } = useData()
  // 每次推送都换一个新的 Set 的话，每个节点的回复都会整段重算（StepSection、Markdown 按引用比它）
  const teamNames = useMemo(() => new Set(agents.map((a) => a.name)), [agents])
  const steps = topSteps(task, run)
  // 和对话窗口一样：打开时停在最新的输出，停在底部时跟着新输出走，往上翻看时不打扰；换看另一次运行时回到最新输出
  const scroller = useStickToBottom(run, 80)
  return (
    <div ref={scroller.ref} onScroll={scroller.onScroll} className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
      {/* 节点派出的子任务画成和对话里一样的派单行（只读：工作流里没有分诊可改派） */}
      <RouteProvider task={task}>
        <div className="mx-auto flex w-full max-w-(--content-w) flex-col gap-7 px-4 py-5 md:px-6">
          <RunNeeds needs={runNeeds(task, run)} />
          {steps.map((s) => {
            const msgs = task.messages.filter(
              (m) => m.role !== 'user' && (m.step === s.id || m.step.startsWith(s.id + '/')),
            )
            if (!msgs.length && s.status === 'pending')
              return (
                <div key={s.id} className="flex items-center gap-2 text-body text-subtle">
                  <StepIcon status={s.status} />
                  <span className="min-w-0 truncate">{s.title}</span>
                  <span className="shrink-0 text-xs">{t('等待执行')}</span>
                </div>
              )
            return <StepSection key={s.id} task={task} rootId={s.id} msgs={msgs} teamNames={teamNames} sticky="flow" />
          })}
          {!steps.length && <p className="text-body text-subtle">{t('这次运行还没有节点。')}</p>}
        </div>
      </RouteProvider>
    </div>
  )
}

/**
 * 右边打开的这一次运行：占文件面板那一栏，沿用它的宽度和拖动条
 */
export function RunPanel({
  task,
  run,
  name,
  onClose,
  footer,
}: {
  task: Task
  run: number
  name?: string
  onClose: () => void
  /** 输入框：跟着这次运行放在底下，不用关掉面板再回到对话里写 */
  footer?: ReactNode
}) {
  const state = runState(task, run)
  const [tab, setTab] = useRunTab()
  useEscape(true, onClose)
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-bg">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b px-4">
        <WorkflowIcon className="h-4 w-4 shrink-0 text-muted" />
        <span className="flex min-w-0 flex-1 items-center gap-2">
          <span className="truncate text-prose font-medium">{t('运行 {n}', { n: run })}</span>
          {name && <span className="truncate text-xs text-subtle">{name}</span>}
          {state === 'running' && (
            <span className="flex shrink-0 items-center gap-1 text-xs text-accent-text">
              <Loader2 className="h-3 w-3 animate-spin" />
              {t('执行中')}
            </span>
          )}
        </span>
        <RunTabs tab={tab} onTab={setTab} />
        <IconButton size="sm" icon={X} label={t('关闭')} onClick={onClose} />
      </header>
      <RunBody task={task} run={run} tab={tab} onTab={setTab} />
      {footer && <div className="shrink-0 border-t bg-bg px-3 py-3 md:px-4">{footer}</div>}
    </div>
  )
}
