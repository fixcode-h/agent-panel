/**
 * 工作流运行停下以后，用户才来回答节点留下的「待你决定」（shared/flow/ask.ts）：这时没有节点在等这个回答，
 * 照旧发过去只会得到一句「这次运行已经结束了」，选择白点。这里定「按这个选择再做一次」走哪条现成的路：
 * - 失败停下、做完待合回，或者直接运行的（没有父对话）：退回到提问的那个节点，带着选择重跑（node-message.ts）
 * - 已经收下、放弃、终止的：运行不再收消息（workflow-runs 设计第 8 节），发给发起它的对话，由它再起一次或退回
 * - 都做不到的：写清原因和怎么办
 * 卡片（FlowAskCard.tsx）和服务端（server/tasks/flow-ask.ts）用同一份判定：卡片先说清会怎么做，点下去以服务端当时的状态为准
 */
import type { Task, TaskStep, Workflow } from '../schema.ts'
import type { FlowAsk } from '../tasks/request.ts'
import { askLayout } from '../tasks/ask-layout.ts'
import { clip } from '../text.ts'
import { t } from '../i18n.ts'
import { flowAskTarget } from './ask.ts'
import { taskWorkflows, topSteps } from './index.ts'
import { nodeMessagePlan } from './node-message.ts'
import { RUN_ENDED, RUN_NO, nodeTitle, runPaused, workflowPrompt } from './run.ts'

type RunTask = Pick<Task, 'steps' | 'flowRun' | 'mode'> & { imported?: unknown; messages?: Task['messages'] }

/** 判定要的外部事实，两端各自查 */
export interface FlowAskHave {
  /** 流程图还在（运行存的快照，或者工作流库里那份）：退回重跑要照它走 */
  graph: boolean
  /** 工作流库里还有这个工作流：发起它的对话能照它再起一次 */
  template: boolean
  /** 发起它的对话还在（不在回收站里） */
  owner: boolean
}

/** 发起它的对话接到以后怎么做：start 照原来的工作流再起一次；revise 把终止的运行退回；direct 不走工作流、直接按选择做 */
export type OwnerHow = 'start' | 'revise' | 'direct'

export type FlowAskRoute =
  /** 没结束：回答交给节点（node）或整个运行 */
  | { kind: 'live'; node?: string }
  | { kind: 'rerun'; step: TaskStep }
  /** given：同一次运行里别的问题已经交给它的选择。再各起一次的话，两次都只带着一半的选择 */
  | { kind: 'owner'; how: OwnerHow; node: string; given: string[] }
  | { kind: 'none'; why: string }

export const flowAskHave = (
  task: Pick<Task, 'workflowId' | 'workflows'>,
  workflows: Workflow[],
  owner: boolean,
): FlowAskHave => ({
  graph: !!taskWorkflows(task, workflows).workflow,
  template: workflows.some((w) => w.id === task.workflowId),
  owner,
})

export function flowAskRoute(task: RunTask, stepId: string, have: FlowAskHave): FlowAskRoute {
  const f = task.flowRun
  if (task.imported)
    return { kind: 'none', why: t('这是导入的记录，只能看：要按你的选择做，新建一个对话，把问题和你的选择发过去') }
  // 对话里的子任务提的问题没有「运行结束」这回事；旧版的工作流任务已经不能再执行
  if (!f)
    return task.mode === 'workflow'
      ? {
          kind: 'none',
          why: t('这是旧版的工作流任务，不能再执行：要按你的选择做，新建一个对话，把问题和你的选择发过去'),
        }
      : { kind: 'live' }
  const stopped = RUN_ENDED.includes(f.phase) || f.phase === 'failed' || f.phase === 'ready'
  if (!stopped) return { kind: 'live', node: flowAskTarget(task, stepId) }
  // 节点里的子任务、验收提的问题：退回到它所在的那个节点
  const top = topSteps({ steps: task.steps }, RUN_NO).find((s) => s.id === stepId || stepId.startsWith(`${s.id}/`))
  const plan = top && nodeMessagePlan(task, top.id)
  if (plan && !('error' in plan)) {
    // 失败停下时它还没轮到、在等确认：回答照旧交给它，接着跑时带上
    if (plan.kind !== 'rerun') return { kind: 'live', node: top!.id }
    if (have.graph) return { kind: 'rerun', step: plan.step }
  }
  if (!f.owner)
    return {
      kind: 'none',
      why: t('它用的工作流已经删除，没法重跑：要按你的选择做，新建一个对话，把问题和你的选择发过去'),
    }
  if (!have.owner)
    return {
      kind: 'none',
      why: t('发起它的对话已经删除，没有地方接着做：从回收站恢复它再来选，或者新建一个对话，把问题和你的选择发过去'),
    }
  const node = nodeTitle(task, { id: stepId, title: '' })
  // 终止的运行目录和分支都还在，父对话能把它退回去接着跑（revise_workflow）
  const back = f.phase === 'cancelled' && have.graph && !!top
  const given = (task.messages ?? []).flatMap((m) => (m.flowAsk?.redo === 'owner' ? [m.flowAsk.answer ?? ''] : []))
  return { kind: 'owner', how: back ? 'revise' : have.template ? 'start' : 'direct', node, given }
}

/** 还能直接回答时卡片上的一句：流程现在在不在跑、回答什么时候用上 */
export function flowAskLive(task?: Pick<Task, 'flowRun' | 'status'>, node?: string): string {
  // 别的节点失败、提问的这个被叫停：它改回待执行，等用户让运行接着跑
  if (task?.flowRun?.phase === 'failed')
    return t('这次运行失败停下了，提问的节点还没做完：可以先回答，运行接着跑时会带上你的选择。')
  // 用户暂停着：提问的节点做完了的，回答交给整个运行，一交就接着跑；还没做完的只记给它，等用户点继续
  if (task && runPaused(task))
    return node
      ? t('这次运行暂停着，提问的节点还没做完：可以先回答，运行接着跑时会带上你的选择。')
      : t('这次运行暂停着：回答以后会带着你的选择接着跑，从没完成的节点开始。')
  return t(
    '提问关着，流程没有停下等你：能收回的事 Agent 先按自己的判断做，收不回的先不做、写进报告交给你定。回答后会交给它接着调整。',
  )
}

/** 卡片和报错里的第一句：这次运行停在哪、回答还改不改得了它 */
export function flowAskEnded(task: Pick<Task, 'flowRun'>): string {
  switch (task.flowRun?.phase) {
    case 'failed':
      return t('这次运行失败停下了，回答不会再改它的结果。')
    case 'ready':
      return t('这次运行已经做完、等合回，回答不会再改它的结果。')
    case 'cancelled':
      return t('这次运行已经终止，回答不会再改它的结果。')
    case 'discarded':
      return t('这次运行的改动已经放弃，回答不会再改它的结果。')
    default:
      return t('这次运行已经结束，回答不会再改它的结果。')
  }
}

/** 第二句：点「再做一次」会发生什么；做不到时是原因和怎么办。title 是发起它的对话的标题 */
export function flowAskExit(route: Exclude<FlowAskRoute, { kind: 'live' }>, title: string): string {
  if (route.kind === 'none') return route.why
  if (route.kind === 'rerun')
    return t('「再做一次」会带着你的选择退回到「{node}」重跑，之后的节点也会重跑。', { node: route.step.title })
  if (route.given.length && route.how !== 'direct')
    return t(
      '这次运行的另一个选择已经交给发起它的对话「{title}」了：「再做一次」会把这个也发给它，由它合在一起做，不各做一遍。',
      { title },
    )
  switch (route.how) {
    case 'start':
      return t('「再做一次」会把问题和你的选择发给发起它的对话「{title}」，由它用原来的工作流再做一次。', { title })
    case 'revise':
      return t('「再做一次」会把问题和你的选择发给发起它的对话「{title}」，由它把这次运行退回到「{node}」重跑。', {
        title,
        node: route.node,
      })
    case 'direct':
      return t(
        '它用的工作流已经删除，不能照着重跑：「再做一次」会把问题和你的选择发给发起它的对话「{title}」，由它直接按你的选择做。',
        { title },
      )
  }
}

/** 决定记录里一条最多带多少字给后面的节点（run.ts 的 decisionsText）：退回重跑的话按它压问题，回答要放得下 */
const REDO_CHARS = 600

/** 问题和回答各一行；问题只留第一句（为什么问、证据不带），最多 max 字 */
export const flowAskPairs = (fa: Pick<FlowAsk, 'questions'>, answers: string[], max: number) =>
  fa.questions
    .map((q, i) => {
      const title = clip(askLayout(q.question).title, max, { oneLine: true, total: true })
      return `${fa.questions.length > 1 ? `${i + 1}. ` : ''}${title}\n→ ${answers[i] ?? ''}`
    })
    .join('\n')

/** 退回重跑时带给节点的话（发给 Agent 的提示词，不翻译） */
export function flowAskAgainText(fa: Pick<FlowAsk, 'questions'>, answers: string[]): string {
  const head = '你前面提的问题当时没等到我回答（记成了「待你决定」），现在按我的选择重做：\n'
  const left = REDO_CHARS - head.length - answers.reduce((n, a) => n + a.length + 8, 0)
  return head + flowAskPairs(fa, answers, Math.min(160, Math.max(20, Math.floor(left / fa.questions.length))))
}

/** 起运行时的要求带给父对话多少：太长的它按 id 自己查得到 */
const INPUT_CHARS = 2000

/** 交给发起它的对话的一条（以用户的名义发，提示词不翻译）：点名原来的工作流时第一句就是 workflowPrompt，父对话直接起 */
export function flowAskLetter(
  task: Pick<Task, 'id' | 'title' | 'workflowId' | 'flowRun'>,
  route: Extract<FlowAskRoute, { kind: 'owner' }>,
  fa: Pick<FlowAsk, 'questions'>,
  answers: string[],
): string {
  const f = task.flowRun!
  const picks = flowAskPairs(fa, answers, 300)
  const run = `工作流运行「${task.title}」（id ${task.id}）`
  const at = route.node ? `节点「${route.node}」` : '其中一个节点'
  const asked = `${at}当时提的问题没等到我回答，现在我的选择是：\n${picks}`
  if (route.given.length && route.how !== 'direct')
    return `${run}已经停下，${asked}\n这次运行里别的问题，我的选择前面已经发给你了：\n${route.given.join('\n')}\n几个选择合在一起做，不要各起一次：先用 list_workflows 看你按前面的选择重做的那次，还在跑就用 message_workflow 把这个选择补给它，提问的节点已经做完就用 revise_workflow 退回到它；那次已经收下、或者还没起的，再起一次，把几个选择都带上。`
  if (route.how === 'revise')
    return `${run}已经终止，${asked}\n用 revise_workflow 把这次运行退回到「${route.node}」，带上这个选择接着做。`
  const kept =
    f.phase === 'discarded'
      ? '上次的改动已经放弃，要重新做。'
      : f.kind === 'change'
        ? '上次的改动已经收下，在它的基础上按这个选择改。'
        : ''
  if (route.how === 'direct')
    return `${run}已经结束，${asked}\n它用的工作流「${f.workflowName}」已经删除，不用再起工作流，直接按这个选择接着做。${kept}`
  return workflowPrompt(
    { id: task.workflowId, name: f.workflowName },
    `${clip(f.input.trim(), INPUT_CHARS)}\n\n这是${run}的再做一次：${asked}\n${kept}和这个选择无关、上次已经做完的节点可以跳过。`,
  )
}
