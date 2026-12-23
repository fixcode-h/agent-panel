import { memo } from 'react'
import { Crown, Loader2, Workflow as WorkflowIcon } from 'lucide-react'
import type { Task, TaskMessage } from '@shared/schema'
import { verdictOf } from '@shared/submitted'
import { useData } from '@/lib/data'
import { stepDuration, stepLabel, verdictText } from '@/lib/tasks'
import { useNow } from '@/lib/useNow'
import { cn } from '@/lib/utils'
import { AgentAvatar } from '@/components/agents/AgentAvatar'
import { DeliveryLine } from './Messages'
import { FoldedRun } from './FoldedRun'
import { SystemNote } from './SystemNote'
import { deliveryActive } from '@shared/task'
import { UserMessage } from '@/components/chat/ChatMessage'
import { LiveStats } from './LiveStats'
import { StepIcon } from './TaskStatusIcon'
import { StepCommand } from './StepCommand'
import { DispatchSlot } from './route-context'
import { t } from '@shared/i18n'
import { Badge } from '@/components/ui/badge'
import { FrostBarBg } from '@/components/ui/frost'

export { SystemNote }

/** 这个节点（含子节点）里正在执行的 Agent */
function running(task: Task, rootId: string) {
  return task.steps
    .filter((s) => s.status === 'running' && (s.id === rootId || s.id.startsWith(rootId + '/')))
    .map((s) => s.agentId)
}

/** 连续属于同一个节点的消息归成一段；执行中补发的要求自成一段，不和节点输出混在一起 */
function runs(msgs: TaskMessage[]) {
  const out: { step: string; user: boolean; msgs: TaskMessage[] }[] = []
  for (const m of msgs) {
    const last = out.at(-1)
    // 父对话交代的话 role 也是 user：画成「接收消息」，跟着节点输出走
    const user = m.role === 'user' && !m.peer
    if (last && last.step === m.step && last.user === user) last.msgs.push(m)
    else out.push({ step: m.step, user, msgs: [m] })
  }
  return out
}

/**
 * 节点派出的子任务（spawn_agents）和对话里的子任务一样：节点输出里只留派单行（状态 + 点开看过程），
 * 子任务自己的过程不再铺进节点。几个子任务并行时消息交错，按段分组会把同一个子任务拆成好几张卡片。
 * 只收起有派单记录（spawned）的子任务，旧数据里对不上的照旧显示；子任务提的「待你决定」要人回答，不跟着收
 */
export function hideSpawned(task: Task, msgs: TaskMessage[]) {
  const ids = new Set(task.messages.flatMap((m) => m.spawned ?? []))
  if (!ids.size) return msgs
  const mine = (step: string) => {
    for (const id of ids) if (step === id || step.startsWith(`${id}/`)) return true
    return false
  }
  return msgs.filter((m) => (m.flowAsk && !m.flowAsk.answer) || !mine(m.step))
}

/** 消息对象都没换（流式增量只替换变了的那几条） */
const sameMsgs = (a: TaskMessage[], b: TaskMessage[]) =>
  a === b || (a.length === b.length && a.every((m, i) => m === b[i]))

/** 这个节点和它下面的节点：状态、结论、结束时间变了才要重画 */
const stepSig = (task: Task, rootId: string) =>
  task.steps
    .filter((s) => s.id === rootId || s.id.startsWith(`${rootId}/`))
    .map((s) => `${s.id}:${s.status}:${s.verdict}:${s.endedAt}`)
    .join('|')

/**
 * 一个主流程节点的输出：节点自己的消息，以及开始、验收、结束流程里各节点的消息（缩进显示）。
 * 验收不通过后节点继续修改的输出按时间顺序接在验收后面。
 */
function StepSectionBase({
  task,
  rootId,
  msgs,
  teamNames,
  bare,
  sticky,
}: {
  task: Task
  rootId: string
  msgs: TaskMessage[]
  teamNames: Set<string>
  /** 不显示节点标题（外面已经有了） */
  bare?: boolean
  /**
   * 标题固定在滚动区域顶部：flow 是流程视图里只看一个节点时；
   * chat 是对话里每个节点的标题，滚到下一个节点时被它顶替
   */
  sticky?: 'flow' | 'chat'
}) {
  const { agents } = useData()
  const now = useNow(task.status === 'running')
  const root = task.steps.find((s) => s.id === rootId)
  if (!root) return <FoldedRun msgs={msgs} task={task} teamNames={teamNames} />
  const a = agents.find((x) => x.id === root.agentId)
  const time = stepDuration(root, now)
  const vt = verdictText(root)
  // 派出子任务的那条消息不跟着输出走：放到节点最下面（和对话里运行区固定在输入框上方一个意思），
  // 输出再长也不会把它顶上去（用户 2026-11-15 要求）
  const spawns = msgs.filter((m) => m.spawned?.length && m.step === rootId)
  const shown = hideSpawned(task, msgs).filter((m) => !spawns.includes(m))

  return (
    <section className="flex flex-col gap-3" data-step={rootId}>
      {!bare && (
        <header
          className={cn(
            'flex flex-wrap items-center gap-x-2.5 gap-y-1',
            // 粘顶的底和对话的回复头一样是毛玻璃通栏（FrostBarBg，铺满滚动区宽度、吸住时底边细线），
            // 底色按 bg 算：内容区统一 bg-bg（父对话、右栏、运行面板都是），不要再按容器换颜色
            sticky === 'flow' && 'frost-bar sticky top-0 z-10 -mx-1 px-1 pt-5 pb-3',
            sticky === 'chat' && 'frost-bar sticky top-0 z-10 -mx-2 -my-2 px-2 py-2',
          )}
        >
          {sticky && <FrostBarBg />}
          <StepIcon status={root.status} />
          <span className="min-w-0 truncate text-prose font-semibold">{root.title}</span>
          <span className="flex items-center gap-1.5 text-xs text-subtle">
            {root.kind === 'main' && <Crown className="h-3.5 w-3.5 text-accent-text" />}
            {root.kind === 'flow' ? (
              <>
                <WorkflowIcon className="h-3.5 w-3.5" />
                {t('调用流程')}
              </>
            ) : (
              a && (
                <>
                  <AgentAvatar icon={a.icon} cli={a.cli} size="xs" />
                  {a.name}
                </>
              )
            )}
          </span>
          {vt && <Badge tone={root.verdict === 'fail' ? 'warning' : 'success'}>{vt}</Badge>}
          <span className="ml-auto flex items-center gap-1.5">
            {time && <span className="font-mono text-caption text-subtle">{time}</span>}
            <StepCommand argv={root.command} />
          </span>
        </header>
      )}
      <div className={cn('flex flex-col gap-4', !bare && 'ml-[7px] border-l pl-5')}>
        {runs(shown).map((r, i) => {
          // 执行中补发的要求：跟着节点的竖线显示，不另起一段，也不再显示一遍节点头部
          if (r.user)
            return (
              <div key={i} className="flex flex-col gap-4">
                {r.msgs.map((m) => (
                  <UserMessage
                    key={m.id}
                    anchorId={m.id}
                    text={m.text}
                    at={m.at}
                    attachments={m.attachments}
                    // 执行中补发的要求也写清去了哪里（插进当前轮 / 排到下一轮）：和工作流里的节点无关，用户看得到
                    status={
                      m.delivery && <DeliveryLine delivery={m.delivery} active={deliveryActive(m.delivery.at, task)} />
                    }
                  />
                ))}
              </div>
            )
          if (r.step === rootId)
            return (
              <FoldedRun key={i} msgs={r.msgs} task={task} teamNames={teamNames} live={root.status === 'running'} />
            )
          const s = task.steps.find((x) => x.id === r.step)
          // 验收结论只认 submit_verdict 交的（ADR 0041 第 16 节），界面和判定是同一个来源
          const v = s?.slot === 'review' ? verdictOf(s) || null : null
          return (
            <div key={i} data-step={r.step} className="flex flex-col gap-3 rounded-xl border bg-panel px-3.5 py-3">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                {s && <StepIcon status={s.status} className="h-3.5 w-3.5" />}
                <span className="min-w-0 truncate font-medium text-muted">{s ? stepLabel(s) : t('子流程')}</span>
                {s && <StepCommand argv={s.command} className="-my-1 ml-auto" />}
                {v && (
                  <Badge tone={v === 'fail' ? 'warning' : 'success'} className={cn(!s?.command.length && 'ml-auto')}>
                    {v === 'fail' ? t('不通过') : t('通过')}
                  </Badge>
                )}
              </div>
              <FoldedRun msgs={r.msgs} task={task} teamNames={teamNames} live={s?.status === 'running'} />
            </div>
          )
        })}
        {spawns.length > 0 && (
          <div className="proc-list flex flex-col" data-step-spawns>
            {spawns.map((m) => (
              <DispatchSlot key={m.id} msgId={m.id} tool={-1} />
            ))}
          </div>
        )}
        {root.status === 'running' && (
          <span className="flex items-center gap-2 text-xs text-subtle">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-accent-text" />
            {shown.length ? t('执行中…') : t('正在启动…')}
            <LiveStats task={task} agentIds={running(task, rootId).length ? running(task, rootId) : [root.agentId]} />
          </span>
        )}
      </div>
    </section>
  )
}

// 任务对象每个流式增量都会换：按这个节点用到的内容比较，没变就不重画
export const StepSection = memo(
  StepSectionBase,
  (a, b) =>
    a.rootId === b.rootId &&
    a.bare === b.bare &&
    a.sticky === b.sticky &&
    a.teamNames === b.teamNames &&
    a.task.id === b.task.id &&
    a.task.status === b.task.status &&
    // 运行停下以后「待你决定」的说法和按钮不一样
    a.task.flowRun?.phase === b.task.flowRun?.phase &&
    sameMsgs(a.msgs, b.msgs) &&
    stepSig(a.task, a.rootId) === stepSig(b.task, b.rootId),
)
