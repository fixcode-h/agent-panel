/**
 * 对话页的停靠区：计划和子对话贴在输入框上方、在消息流外面，不跟着滚，也不插在用户消息和回复之间。
 * 计划、子任务、子对话、独立分支收成一行状态条（status-dock/StatusDock，用户 2026-12-04 选方案 A），和输入框左对齐。
 * 从 TaskView.tsx 拆出来（重构文档第 13 条）
 */
import { useConversationKit } from '@/plugins/registry'
import type { TaskStep } from '@shared/schema'
import type { TaskPage } from '@/lib/api'
import { FloatAbove } from '@/components/chat/FloatAbove'
import type { TraceStep } from '@/lib/load-trace'
import { ParentAskPanel } from '../ChildAskCard'
import { ChildRequestBar } from '../ChildRequestBar'
import { ParentBar } from '../ChildMail'
import { TaskApplyCtx } from '../task-apply'
import type { ChildSummary } from '../child-line'
import { ImportedBar, ResolvedBar } from '../InputBars'
import { LoadTracePill } from '../LoadTrace'
import { LocalProgramOffers } from '../LocalProgramOffer'
import { TaskRequestCard, asksQuestion } from '../RequestCard'
import { stepConfirms } from '../StageReportBar'
import { SharedDirNotice } from '../SharedDirNotice'
import { TaskMeta } from '../TaskMeta'
import { FlowBar } from '../TaskViewParts'
import { UserActionPanel } from '../UserActionPanel'
import { WaitBar } from '../WaitBar'
import { SwapNote } from '../SwapNote'
import { FollowWeakHint } from '../WeakModelHint'
import { StatusDock } from '../status-dock/StatusDock'

export interface ConversationDockProps {
  task: TaskPage
  pane?: boolean
  /** 加载日志收起后还在跑的后台步骤：留一个小胶囊 */
  traceSteps?: TraceStep[]
  kids: ChildSummary[]
  helperIds: string[]
  teamNames: Set<string>
  openChild: string
  onOpenChild: (id: string) => void
  /** 在等这个对话的别的对话（live.waitedBy，ADR 0099） */
  waitedBy?: { id: string; title: string }[]
  onResumeChild: (id: string) => void
  onAnswerChild: (childId: string, rid: string, allow: boolean, always?: boolean) => Promise<void>
  onFloatHeight: (h: number) => void
  /** 输入框（没有时是 false：导入的、已收尾的、在提问的） */
  composer: React.ReactNode
  /** 输入框挪进了运行面板 / 子对话里就地打开的运行，这里先空着 */
  composerElsewhere: boolean
  askOpen: boolean
  closedChild: boolean
  flowLeft: boolean
  blocked?: TaskStep
  resuming: boolean
  onResume: () => void
  onAnalyze: () => void
  projectName?: string
  projectPath?: string
  workflowName?: string
  node?: TaskStep
  inRail: boolean
  apply: (t: TaskPage) => void
}

export function ConversationDock(p: ConversationDockProps) {
  const { task, apply, composer } = p
  // 插件对话类型（插件接口 23）的输入框带插件控件，都嵌在插件整页的窄栏里
  const kit = useConversationKit(task.plugin)
  // 子对话入口只在父对话里显示（右栏和子对话自己的页面不列子对话）；
  // 子任务入口哪里都显示：它派在哪个对话里，就在哪里看
  const showChildren = !p.pane && !task.parentTaskId && p.kids.length > 0
  const helpers = p.helperIds.length ? { task, ids: p.helperIds, teamNames: p.teamNames } : undefined
  return (
    // 放行规则浮层里的「撤销」改完对话直接用返回值刷新（task-apply.ts）
    <TaskApplyCtx.Provider value={apply}>
      {/* 面板收起后还在跑的后台步骤（实时更新、子对话列表）：留一个小胶囊，失败时写错误原文 */}
      {p.traceSteps && <LoadTracePill steps={p.traceSteps} />}
      {/* 子对话这一侧：父对话交代的任务原文和最新回答（ADR 0034，原来规划在右栏的「父对话」卡放到这里） */}
      {task.parentTaskId && (
        <div className="shrink-0 px-3 md:px-6">
          <ParentBar task={task} className="mx-auto mb-1 max-w-(--content-w)" />
        </div>
      )}
      {/* 计划、待办、放行规则、子任务、子对话、独立分支收成一行（status-dock，用户 2026-12-04 选方案 A） */}
      <StatusDock
        ctx={{
          task,
          kids: showChildren ? p.kids : [],
          helpers,
          openChild: p.openChild,
          onOpenChild: p.onOpenChild,
          onCloseChild: () => p.onOpenChild(''),
          onResumeChild: p.onResumeChild,
          waitedBy: p.waitedBy,
        }}
      />
      <div className="relative shrink-0 px-3 pt-1 pb-3 md:px-6 md:pb-5">
        {/* 等你确认、等你操作、流程没走完这些提醒紧贴着输入框上方悬浮（用户 2026-11-10）：不把输入框往下顶、
            也不挤掉消息区；盖住上面的计划、子对话那几行没关系，不要浮到消息区里去。越往下越要紧，
            自己这个对话要你点头的请求离输入框最近。子对话等你确认的也浮在这里（用户 2026-11-27），排在自己的请求上面 */}
        <FloatAbove onHeight={p.onFloatHeight}>
          {composer && <SharedDirNotice task={task} onChange={apply} />}
          {/* 面板要用的本机程序没装（例如 rg）：问装不装，点安装直接装 */}
          {composer && <LocalProgramOffers />}
          {p.flowLeft && !task.imported && (
            <FlowBar task={task} blocked={p.blocked} resuming={p.resuming} onResume={p.onResume} onChange={apply} />
          )}
          {composer && <UserActionPanel task={task} onChanged={apply} />}
          {/* 在等别的对话（message_parent 的 wait，ADR 0099）：到了面板叫醒它，用户也能直接让它继续 */}
          {composer && <WaitBar task={task} onChanged={apply} />}
          {/* 供应商出过问题、临时换到备用上了：写明现在用谁，能换回去 */}
          {!task.imported && <SwapNote task={task} onChanged={apply} />}
          {/* 「全能」换成了弱一点的模型：建议改用协调，只提示 */}
          {composer && !kit && !task.parentTaskId && <FollowWeakHint key={task.id} task={task} onChanged={apply} />}
          {showChildren && <ChildRequestBar kids={p.kids} onOpen={p.onOpenChild} onAnswer={p.onAnswerChild} />}
          {!asksQuestion(task.requests) && (
            <TaskRequestCard task={floatRequests(task, p.node)} onAnswered={apply} className="w-full shadow-pop" />
          )}
        </FloatAbove>
        {/* 提问照旧换掉输入框，不浮 */}
        {asksQuestion(task.requests) && <TaskRequestCard task={task} onAnswered={apply} />}
        {p.askOpen && <ParentAskPanel task={task} onClosed={apply} />}
        {task.imported && <ImportedBar task={task} onAnalyze={p.onAnalyze} />}
        {p.closedChild && <ResolvedBar taskId={task.id} onTask={apply} />}
        {/* 点开运行面板、子对话里就地打开运行时输入框挪进去，这里先空着，避免出现两个输入框 */}
        {!p.composerElsewhere && composer}
        {/* 上下文、Token 用量和环境放在输入框下面，右栏留给文件系统 */}
        <TaskMeta
          task={task}
          projectName={p.projectName}
          projectPath={p.projectPath}
          workflowName={p.workflowName}
          node={p.node}
          // 有输入框时上下文圆环在输入框工具条里（设计稿），这里不重复
          // 插件整页里嵌的对话（UI 设计的对话栏）很窄：上下文圆环不放输入框里（发送键才能和开关排在一行），挪到这一行
          hideContext={!!composer && !kit}
          compact={!!kit}
          inRail={p.inRail}
          onTask={apply}
          // 子对话自己的面板里不再套一层右栏
          onOpenChild={p.pane ? undefined : p.onOpenChild}
        />
      </div>
    </TaskApplyCtx.Provider>
  )
}

/**
 * 浮在输入框上方的请求：流程图里选中的节点自己的报告栏已经能打开确认（StageReportBar），
 * 同一份确认就不再浮一张卡片叠在报告栏上（用户 2026-11-26）；别的请求照旧浮着
 */
function floatRequests(task: TaskPage, node?: TaskStep): TaskPage {
  if (!node || !task.requests?.length) return task
  const skip = new Set(stepConfirms(task, node).map((r) => r.id))
  return skip.size ? { ...task, requests: task.requests.filter((r) => !skip.has(r.id)) } : task
}
