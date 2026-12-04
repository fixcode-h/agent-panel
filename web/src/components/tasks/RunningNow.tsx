import { useLiveById } from '@/lib/live/store'
import { useMemo, useState, useSyncExternalStore } from 'react'
import { CircleSlash, ClipboardCheck, Hand, Loader2 } from 'lucide-react'
import type { Task, TaskJob, TaskStep, ToolUse } from '@shared/schema'
import { stepMs, splitStepJobs, type ChildEntry } from '@shared/task'
import { helperRunning, helperShown, sortHelpers } from '@shared/tasks/helpers'
import { cn } from '@/lib/utils'
import { useData } from '@/lib/data'
import { componentsSnapshot, subscribeComponents } from '@/lib/appearance'
import { compValue } from '@shared/component-style'
import { LiveText } from '@/components/ui/live-text'
import { jobLabel, toolView } from '@/lib/tasks'
import { toolTitle } from '@shared/tool-names'
import { useNow } from '@/lib/useNow'
import { RowShell, ToolRows } from './ToolRow'
import { ChildReportButton, DiagnosisAutoOpen } from './ChildReport'
import { BugReportCards, reportCards } from './BugReportCard'
import { useChildList, useChildOpen, useJobOpen } from './child-open'
import {
  childClosedHint,
  childLabelClass,
  childLabels,
  childNeedsYou,
  childNote,
  listedChildren,
  stageConfirm,
  staleLine,
  type ChildSummary,
} from './child-line'
import { BugStepDots } from './BugStepDots'
import { ChildConfirmButton } from './ChildConfirm'
import { DesignConfirmButton } from './DesignConfirm'
import { StopJobsButton } from './StopJobsButton'
import { Button } from '@/components/ui/button'
import { usePlugins } from '@/plugins/registry'
import { chatHelperIds, helperBrief, HelperWindow, StopHelper } from './HelperCards'
import { t } from '@shared/i18n'
import { isHelperAgent } from '@shared/builtin/core'

/** 这一轮里还在跑的工具：回复说完了它们还在跑，要拿出来放在总结下面，不能跟着过程一起折叠 */
export const runningTools = (msgs: { role: string; tools: ToolUse[] }[]) =>
  msgs.flatMap((m) => (m.role === 'agent' ? m.tools.filter((x) => x.running) : []))

/**
 * 运行区这一刻要列的东西：没收尾的工具、子任务、后台命令、子对话。
 * 判定只写这一处：RunningNow 列什么、分隔线画不画都走它，两处对不上就会出现
 * 「一根空横线」或者「有内容但没分隔」。子任务、后台命令、子对话的归类见 shared/task.ts
 * 的 splitStepJobs、chatHelperIds、visibleChildren
 */
export function runningRows<C extends ChildEntry>({
  task,
  tools,
  jobs,
  taskJobs,
  kids,
  children,
}: {
  task?: Task
  tools: ToolUse[]
  jobs: boolean
  /** 对话上还在跑、排队的后台命令：服务端给的 live.jobs（web/src/lib/live/store.ts） */
  taskJobs: TaskJob[]
  kids: boolean
  /** 子对话摘要：RunningNow 从 ChildListCtx 拿，调用处也拿得到同一份，传进来免得两处判断不一致 */
  children: C[]
}) {
  const list = jobs ? taskJobs : []
  // 后台命令按来源分两批：子任务（slot='sub' 的步骤）起的单独列，父对话自己起的照旧。
  const split = splitStepJobs(task?.steps ?? [], list)
  const own = split.own
  const sub = split.sub
  // 已标记解决但还在跑、在等后台命令、计划没做完的子对话都要列（见 visibleChildren）；
  // 等你确认诊断报告、同时又提了问的子对话也留着（见 listedChildren）
  const rows = kids ? listedChildren(children) : []
  // 对话派出的子任务：只要没结束（在跑、在排队）就列一行，跟子对话同一批出现在最新一段上；
  // 在跑的排前面，同一组按派出的顺序
  const helpers = kids && task ? activeHelpers(task) : []
  // 诊断报告卡片（ADR 0045）：交报告那一行会被收进工具的折叠里，报告入口只在这里（用户 2026-11-07 定，
  // 输入框上方不再放），同一个 Bug 只列最新一份，一直列着，确认、提意见、不修了之后也留着
  const reports = kids ? reportCards(task) : []
  // 模型正在写一个工具调用的入参（交诊断报告这类要写一二十秒）：转圈写「正在写」，不然像卡死了。
  // 对话不在跑时不算（服务端没来得及清掉的旧记号）
  const drafting = kids && task?.working ? task.drafting : undefined
  return {
    sub,
    own,
    rows,
    helpers,
    reports,
    drafting,
    empty:
      !tools.length && !own.length && !sub.length && !rows.length && !helpers.length && !reports.length && !drafting,
  }
}

/** 对话派出的、还没结束的子任务：顺序和「子任务」列表同一套（在跑的在前，同一组里最新的在最上面，见 sortHelpers） */
export function activeHelpers(task: Task) {
  const steps = chatHelperIds(task)
    .map((id) => task.steps.find((s) => s.id === id))
    // 被打断的子任务在对话停着时不列（见 helperShown）
    .filter((s): s is TaskStep => !!s && helperShown(task, s))
  return sortHelpers(steps)
}

/**
 * 模型正在写一个工具调用（入参整段写完才会报调用）：转圈、写明在写哪个工具、写了多久，
 * 所有工具都走这一行；开子对话、派子任务、交诊断报告这类登记过的（shared/live/draft-tools.ts）下面像思考过程一样
 * 实时显示写到哪了（入参转成的文字，见 shared/live/draft-text.ts；用户 2026-11-19），点整行收起 / 展开下面的内容；
 * 别的工具（更新计划、写文件……）只转圈计时，不看写的过程（用户 2026-11-28）。
 * 面板工具按对话里那一行的叫法（交修复方案、记 Bug 档案），设计、插件的工具按 shared/tool-names.ts 的中文名，别家的工具照原名
 */
export function DraftRow({ tool, since, text, now }: { tool: string; since: string; text?: string; now: number }) {
  const [open, setOpen] = useState(true)
  const view = toolView({ kind: 'other', name: tool, label: '', detail: '' })
  const name = view?.tool.name && view.tool.name !== tool ? view.tool.name : toolTitle(tool)
  const at = Date.parse(since)
  // 设置 → 组件 →「实时输出」能关掉下面的内容，只留这一行
  const style = useSyncExternalStore(subscribeComponents, componentsSnapshot)
  const has = !!text?.trim() && compValue(style, 'liveText', 'draft') !== false
  return (
    <RowShell
      glyph={spin}
      verb={t('正在写')}
      title={name}
      titleClass={NAME_TITLE}
      detailStart
      detail={has ? undefined : <span className="truncate text-subtle">{t('内容较长时要写一会儿')}</span>}
      ms={at ? Math.max(0, now - at) : undefined}
      open={has && open}
      onToggle={has ? () => setOpen(!open) : undefined}
    >
      {has && <LiveText text={text ?? ''} live className="my-2 ml-1 pr-2" />}
    </RowShell>
  )
}

/** 标题是名字（子任务、子对话）而不是路径或命令：用正文字体，和组件库里「派发子对话 · 代码审查」一样 */
const NAME_TITLE = 'font-sans text-footnote'

const spin = <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-accent-text" />

/**
 * 子对话这一行右边显示的时长：还在干活就走到现在（每秒刷新）；
 * 停在等你（待确认的请求、没回答的提问）时停在最后一次有变化的时刻，不会一直往上涨
 */
function childMs(
  k: { working?: boolean; requests?: number; asking?: number; startedAt?: string; updatedAt?: string },
  now: number,
) {
  const start = k.startedAt ? Date.parse(k.startedAt) : 0
  // 没有开始时间（旧数据、演示数据）就不显示，别从 1970 算起
  if (!start) return undefined
  const waiting = !k.working || !!k.requests || !!k.asking
  const end = waiting && k.updatedAt ? Date.parse(k.updatedAt) : now
  return Math.max(0, (Number.isFinite(end) ? end : now) - start)
}

/**
 * 一条后台命令：标题是名字（没有就用命令第一行），长命令被截断时悬停看完整命令。
 * 和工具行一样：整行点了展开命令原文，点标题打开命令行窗口看实时输出（命令跑在服务端，输出不在对话里，
 * 窗口按 jobId 自己轮询，见 JobDialog）。窗口挂在任务页顶层而不是这一行里：命令跑完这一行就消失了，
 * 跟着行卸载的话用户正好看不到最终输出
 */
function JobRow({ job, now, taskId }: { job: TaskJob; now: number; taskId?: string }) {
  const [open, setOpen] = useState(false)
  const openJob = useJobOpen()
  const started = job.startedAt ? Date.parse(job.startedAt) : 0
  const title = jobLabel(job)
  return (
    <RowShell
      glyph={spin}
      verb={t('后台命令')}
      title={title}
      titleTip={job.command || title}
      detail={
        job.state === 'queued' ? <span className="shrink-0 font-sans text-subtle">{t('排队中')}</span> : undefined
      }
      ms={started ? now - started : undefined}
      open={open}
      onToggle={() => setOpen(!open)}
      onOpen={
        openJob
          ? () => openJob({ id: job.id, command: job.command, state: job.state, startedAt: job.startedAt })
          : undefined
      }
      openTip={t('打开命令行窗口')}
      action={taskId ? <StopJobsButton taskId={taskId} jobs={[job]} compact /> : undefined}
    >
      <pre className="border-t bg-card/60 px-3.5 py-2.5 font-mono text-footnote leading-[1.65] whitespace-pre-wrap text-fg/90 [overflow-wrap:anywhere]">
        {job.command}
      </pre>
    </RowShell>
  )
}

/**
 * 插件不经 AI 的活（出图、切图，插件接口 23）：行首是插件的名字，后面是插件报的进度；
 * 没有命令原文和命令行窗口，只留终止按钮（停掉插件这件活）
 */
function PluginJobRow({ job, now, taskId }: { job: TaskJob; now: number; taskId?: string }) {
  const name = usePlugins().rows.find((r) => r.manifest.id === job.plugin)?.manifest.name ?? job.plugin
  const started = job.startedAt ? Date.parse(job.startedAt) : 0
  return (
    <RowShell
      glyph={spin}
      verb={name}
      title={job.name}
      detail={job.progress ? <span className="min-w-0 truncate font-sans text-subtle">{job.progress}</span> : undefined}
      ms={started ? now - started : undefined}
      open={false}
      action={taskId ? <StopJobsButton taskId={taskId} jobs={[job]} compact /> : undefined}
    />
  )
}

/**
 * 子任务起的后台命令：一个子任务只占一行（行首「子任务」、标题是它的名字），后面写命令名或「n 条后台命令」，
 * 展开看每条命令。计时从最早开始的那条算，和父对话的后台命令同一个口径
 */
function StepJobsRow({ title, jobs, now, taskId }: { title: string; jobs: TaskJob[]; now: number; taskId?: string }) {
  const [open, setOpen] = useState(false)
  const starts = jobs.map((j) => (j.startedAt ? Date.parse(j.startedAt) : 0)).filter((x) => x > 0)
  const started = starts.length ? Math.min(...starts) : 0
  const queued = jobs.every((j) => j.state === 'queued')
  const names = jobs.map(jobLabel).join(t('、'))
  return (
    <RowShell
      glyph={spin}
      verb={t('子任务')}
      title={title}
      titleClass={NAME_TITLE}
      detail={
        <span className="flex min-w-0 max-w-[58%] shrink items-center gap-1.5 overflow-hidden">
          <span className="min-w-0 truncate font-mono" title={names}>
            {jobs.length === 1 ? jobLabel(jobs[0]) : t('{n} 条后台命令', { n: jobs.length })}
          </span>
          {queued && <span className="shrink-0 font-sans text-subtle">{t('排队中')}</span>}
        </span>
      }
      ms={started ? now - started : undefined}
      open={open}
      onToggle={() => setOpen(!open)}
      action={taskId ? <StopJobsButton taskId={taskId} jobs={jobs} compact /> : undefined}
    >
      <div className="flex flex-col divide-y border-t bg-card/60">
        {jobs.map((j) => (
          <div key={j.id} className="px-3.5 py-2.5">
            <p className="mb-1 flex items-center gap-1.5 text-xs text-subtle">
              <span className="truncate font-mono">{jobLabel(j)}</span>
              {j.state === 'queued' && <span className="shrink-0">{t('排队中')}</span>}
            </p>
            <pre className="font-mono text-footnote leading-[1.65] whitespace-pre-wrap text-fg/90 [overflow-wrap:anywhere]">
              {j.command}
            </pre>
          </div>
        ))}
      </div>
    </RowShell>
  )
}

/**
 * 对话派出的、还没结束的子任务：和子对话同一个样式的一行——转圈、「子任务」、标题（点开只读窗口）、
 * 状态标签、这会儿在做什么、耗时，最后是终止按钮。它起的后台命令并进这一行的标签，不再单独占一行
 */
function HelperRow({
  task,
  step,
  jobs,
  now,
  onOpen,
  className,
}: {
  task: Task
  step: TaskStep
  jobs: TaskJob[]
  now: number
  onOpen: () => void
  /** 画在派单行里时去掉自己的底色：外层派单行已经有一层 */
  className?: string
}) {
  const { agents } = useData()
  // 默认的「子任务」角色不用再写一遍，点名派给「测试验收」这类角色时才标出来（和子任务栏同一个口径）
  const agent = agents.find((a) => a.id === step.agentId && !isHelperAgent(a))
  const running = helperRunning(step)
  const title = step.title || t('未命名')
  const note = helperBrief(task, step)
  const names = jobs.map((j) => j.name).join(t('、'))
  return (
    <RowShell
      className={className}
      glyph={
        // 被打断的不转圈：它这会儿没人在跑，等对话接着做时才会重新开始
        !running && step.interrupted ? (
          <CircleSlash className="h-3.5 w-3.5 shrink-0 text-subtle" />
        ) : (
          <Loader2 className={cn('h-3.5 w-3.5 shrink-0 animate-spin', running ? 'text-accent-text' : 'text-subtle')} />
        )
      }
      verb={<span className="sr-only md:not-sr-only">{t('子任务')}</span>}
      title={title}
      titleClass={NAME_TITLE}
      open={false}
      onOpen={onOpen}
      // 和子对话行一样整行都是打开入口（用户要求：动作名、标题、状态标签、耗时点了都开只读窗口）。
      // 行尾的终止按钮自带 stopPropagation，点它只终止、不会连带打开窗口
      rowOpen={onOpen}
      openTip={t('打开子任务「{title}」', { title })}
      detailStart
      detail={
        <span className="flex min-w-0 items-center gap-1.5 overflow-hidden">
          {agent && <span className={cn(childLabelClass.plain, 'max-[359px]:hidden')}>{agent.name}</span>}
          <span
            className={running ? childLabelClass.accent : childLabelClass.subtle}
            title={
              step.apiWait?.reason === 'start'
                ? t('API「{api}」的并发名额满了，前面的释放了再开始', { api: step.apiWait.api })
                : undefined
            }
          >
            {running
              ? t('执行中')
              : step.apiWait?.reason === 'start'
                ? t('排队等 API「{api}」', { api: step.apiWait.api })
                : step.interrupted
                  ? t('已打断')
                  : t('正在启动…')}
          </span>
          {jobs.length > 0 && (
            <span className={cn(childLabelClass.plain, 'max-[359px]:hidden')} title={names}>
              {jobs.length === 1
                ? t('后台命令 {name}', { name: jobs[0].name })
                : t('{n} 条后台命令', { n: jobs.length })}
            </span>
          )}
          {note && (
            <span className="hidden min-w-0 truncate font-sans text-subtle md:block" title={note}>
              {note}
            </span>
          )}
        </span>
      }
      ms={step.startedAt ? stepMs(step, now) : undefined}
      action={<StopHelper task={task} step={step} compact />}
    />
  )
}

/**
 * 还在运行的东西：没收尾的工具调用、后台命令、还在干活的子对话。
 * 不收进过程的折叠，一直转圈，跑完就从这里消失；命令的结果推回来后 AI 会接着处理、重新总结，
 * 运行区就跟着挂到新一段总结下面。什么都没在跑时不占位置
 */
export function RunningNow({
  task,
  tools,
  jobs,
  kids,
}: {
  task?: Task
  /** 这一段里还没收尾的工具调用；回复还在流式输出时它们就在过程里转圈，不用再列一遍 */
  tools: ToolUse[]
  /** 列出对话的后台命令：只在对话最新的一轮上列，旧的几轮不重复 */
  jobs: boolean
  /**
   * 列出子对话：读的是和悬浮层「运行中」、状态栏计数同一批（见 shared/task.ts 的 visibleChildren），
   * 所以两处条目数、顺序、状态标签一致；不再自己写 `working && !resolved`
   */
  kids: boolean
}) {
  const children = useChildList()
  const openChild = useChildOpen()
  const comp = useSyncExternalStore(subscribeComponents, componentsSnapshot)
  const grouped = compValue(comp, 'row', 'grouped') !== false
  const taskJobs = useLiveById(task?.id)?.jobs ?? []
  // 列什么只算一次：RunningNow 自己列的行和外面画不画分隔线读的是同一个函数
  const {
    sub: stepJobs,
    own: ownJobs,
    rows,
    helpers,
    reports,
    drafting,
  } = runningRows({ task, tools, jobs, taskJobs, kids, children })
  // 已经有子任务行的，后台命令并进那一行；剩下的（子任务做完了命令还在跑）照旧单独一行
  const helperJobs = new Map(stepJobs.map((x) => [x.step.id, x.jobs]))
  const restJobs = stepJobs.filter((x) => !helpers.some((s) => s.id === x.step.id))
  const [win, setWin] = useState('')
  const { agents } = useData()
  const teamNames = useMemo(() => new Set(agents.map((a) => a.name)), [agents])
  const now = useNow(ownJobs.length > 0 || stepJobs.length > 0 || rows.length > 0 || helpers.length > 0 || !!drafting)
  // 只为独立调用方保留的兜底：RunningFooter 已经用 runningRows 先判过空（判空和渲染读同一个值），
  // 这边不再判会画出只有分割线、没有内容的一块
  if (
    !tools.length &&
    !ownJobs.length &&
    !stepJobs.length &&
    !rows.length &&
    !helpers.length &&
    !reports.length &&
    !drafting
  )
    return null
  const box = (
    // 过程行连成一组（见 index.css 的 proc-list）：每行默认浅底，行间留一点间距，不画分隔线
    <div className="proc-list flex flex-col" aria-label={t('运行中')}>
      <ToolRows tools={tools} task={task} />
      {drafting && <DraftRow tool={drafting.tool} since={drafting.at} text={drafting.text} now={now} />}
      {task && reports.length > 0 && <BugReportCards task={task} list={reports} />}
      {task &&
        helpers.map((s) => (
          <HelperRow
            key={s.id}
            task={task}
            step={s}
            jobs={helperJobs.get(s.id) ?? []}
            now={now}
            onOpen={() => setWin(s.id)}
          />
        ))}
      {restJobs.map(({ step, jobs }) => (
        <StepJobsRow key={step.id} title={step.title || t('未命名')} jobs={jobs} now={now} taskId={task?.id} />
      ))}
      {ownJobs.map((j) =>
        j.plugin ? (
          <PluginJobRow key={j.id} job={j} now={now} taskId={task?.id} />
        ) : (
          <JobRow key={j.id} job={j} now={now} taskId={task?.id} />
        ),
      )}
      {/* 连着的子对话行合成一块（index.css 的 row-grouped）：只靠样式拼，不另包一层，行还是运行区的直接子元素 */}
      {rows.map((k) => (
        <ChildLiveRow
          key={k.id}
          k={k}
          now={now}
          openChild={openChild}
          grouped={grouped && rows.length > 1}
          className={grouped && rows.length > 1 ? 'row-grouped' : undefined}
        />
      ))}
      {/* 报告交上来时自动弹一次审阅弹窗（每一版只弹一次） */}
      <DiagnosisAutoOpen ids={rows.filter((k) => k.diagnosis && !k.design).map((k) => k.id)} />
      {task && win && <HelperWindow task={task} id={win} teamNames={teamNames} onClose={() => setWin('')} />}
    </div>
  )
  return box
}

/**
 * 一个还没做完的子对话：运行区列的那一行（状态标签、当前活动、等你确认的按钮）
 */
function ChildLiveRow({
  k,
  now,
  openChild,
  className,
  grouped,
}: {
  k: ChildSummary
  now: number
  openChild: ((id: string) => void) | null
  className?: string
  /** 在合成一块的子对话组里（row-group）：状态标签去掉实底只留文字色，免得一块里五六种色块挤在一起 */
  grouped?: boolean
}) {
  // 行上的状态标签、当前活动、多久没新输出都和悬浮层那一行读同一份（见 ./child-line）：
  // 标题、状态、计划进度、正在做什么两处显示一致。
  // 这段详情按弹层里的观感跟在标题后面左对齐（detailStart），不再贴到行尾
  const labels = childLabels(k)
  const note = childNote(k, true)
  const stale = staleLine(k)
  // 进程回收了、对话却还在跑：行上不说「已关闭」（那会和标签同屏矛盾），只在这里补一句
  const gone = childClosedHint(k)
  const detail = [note, stale?.text, gone].filter(Boolean).join(' · ')
  // 工作流节点做完、等你确认这一步的结果（见 stageConfirm）：和诊断报告一样留在这一行，提醒色
  const stage = stageConfirm(k)
  // 在等你处理（提问、等你操作）的：对话还没做完，和阶段确认一样用提醒色转圈留在这里（用户 2026-11-07 要求），
  // 和别的「执行中」分开；等你操作的行尾另给「去操作」
  const needs = childNeedsYou(k)
  const act = needs && !k.diagnosis && !stage && k.waiting?.kind === 'action'
  return (
    <RowShell
      className={className}
      // 行自己的宽度当容器查询的基准（见 RowShell 的 container）：右栏开着时同样的视口
      // 宽度下行会窄一半，按视口断点会误判
      container
      // 行前不放切换子对话的下拉（用户要求去掉）：每个子对话自己一行，要换着看就点另一行
      // 等你确认诊断报告的（ADR 0045）转圈用提醒色：和标签「报告待确认」一起，和别的执行中分开
      // 等你确认阶段结果的也用提醒色转圈：工作流没走完，一直在这里转着等你看；对话停下了就不再转
      glyph={
        stage && k.status === 'stopped' ? (
          <ClipboardCheck className="h-3.5 w-3.5 shrink-0 text-warning" />
        ) : (
          <Loader2
            className={cn(
              'h-3.5 w-3.5 shrink-0 animate-spin',
              stale?.cls ?? (k.diagnosis || stage || needs ? 'text-warning' : 'text-accent-text'),
            )}
          />
        )
      }
      // 窄屏不写动作名：把宽度留给标题、状态标签和耗时，否则「计划 1/2」后面的「执行中」会被裁掉。
      // 用 sr-only 不用 hidden：不占宽度，读屏仍能读到这行是子对话
      // 「子对话」每行都一样，降成次要色、常规字重，让标题当主角（ADR 0097 二期）
      verb={<span className="sr-only font-normal text-subtle md:not-sr-only">{t('子对话')}</span>}
      title={k.title || t('未命名')}
      titleClass={NAME_TITLE}
      open={false}
      // 整段文本（动作名、标题、状态标签、正在做什么、耗时）都能点开这个子对话
      rowOpen={openChild ? () => openChild(k.id) : undefined}
      onOpen={openChild ? () => openChild(k.id) : undefined}
      // 标题被前宽截断时，悬停能看全文（活动文字本来就有 title）
      openTip={t('在右栏打开子对话「{title}」', { title: k.title || t('未命名') })}
      detailStart
      detail={
        <span className="flex min-w-0 items-center gap-1.5 overflow-hidden">
          {labels.map((l, i) => (
            // 超窄屏（<359px）只留第一个状态标签：两个并排会被 overflow-hidden 裁掉，
            // 读起来像「等结 0.1s」；这时活动文字也已隐藏，只保留最要紧的那个状态
            // 按这一行自己的宽度也收：右栏占宽时视口再宽，行也可能只剩两三百像素
            <span
              key={l.text}
              className={cn(
                childLabelClass[l.tone],
                grouped && 'bg-transparent px-0',
                i > 0 && 'max-[359px]:hidden @max-[300px]:hidden',
              )}
            >
              {l.text}
              {l.dots !== undefined && <BugStepDots step={l.dots} className="ml-1" />}
            </span>
          ))}
          {/* 行的宽度留给状态标签和耗时：活动文字是补充信息，行够宽才显示（按这一行自己的
                宽度，见 RowShell 的 container），不让标签被 overflow-hidden 裁成「计划 1」。悬停看全文。
                gone 单独算在内：没有活动文字时也要能悬停看到「进程已回收」 */}
          {(note || stale || gone) && (
            <span
              className={cn('hidden min-w-0 truncate font-sans @min-[380px]:block', stale ? stale.cls : 'text-subtle')}
              title={detail}
            >
              {/* 没有活动文字时退回「进程已回收」那句：不然 span 是空的，悬停根本悬不到 */}
              {stale ? stale.text : note || gone}
            </span>
          )}
        </span>
      }
      ms={childMs(k, now)}
      // 在等你确认诊断报告：行尾直接给「查看报告」，不用先进子对话找交报告那一行
      // 等你确认工作流阶段的结果：行尾「查看结果」在这里直接打开审阅弹窗
      action={
        k.design ? (
          // 行窄时只留图标、再窄就不放（整行能点开子对话，输入框上方也有「查看方案」），宽度先让给状态标签
          <DesignConfirmButton
            childId={k.id}
            className="h-6 shrink-0 px-1.5 text-xs @max-[360px]:hidden @min-[480px]:px-2"
            labelClass="hidden @min-[480px]:inline"
          />
        ) : k.diagnosis ? (
          <ChildReportButton childId={k.id} />
        ) : stage ? (
          <ChildConfirmButton childId={k.id} />
        ) : act && openChild ? (
          // 等你操作（request_user_action）：和子对话列表一样给「去操作」，在右栏打开它，
          // 步骤和交回都在子对话自己的输入框上面
          // 行窄时只留手势图标、再窄就不放（整行本来就能点开它）：按这一行自己的宽度（见 RowShell 的 container），
          // 宽度先让给状态标签「等你操作」
          <Button
            size="sm"
            className="h-6 shrink-0 px-1.5 text-xs @max-[360px]:hidden @min-[480px]:px-2"
            aria-label={t('去操作')}
            title={t('去操作')}
            onClick={(e) => {
              e.stopPropagation()
              openChild(k.id)
            }}
          >
            <Hand className="h-3 w-3" />
            <span className="hidden @min-[480px]:inline">{t('去操作')}</span>
          </Button>
        ) : undefined
      }
    />
  )
}
