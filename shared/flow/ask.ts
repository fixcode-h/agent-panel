/**
 * 工作流节点在「提问」关着时提的问题（「待你决定」）：流程不停下等，问题记成对话里一条带 flowAsk 的系统消息，
 * 界面画成能回答的卡片（web/src/components/tasks/FlowAskCard.tsx）。
 * 2026-12-02 用户截图：以前这条挂成 panel 警告，显示成「面板出错」、只给「继续执行」，用户没法直接回答。
 * 正式后端（server/exec/flow-ask.ts、发消息接口）共用这里的结构、回答的写法和交给谁。
 */
import type { Task, TaskMessage } from '../schema.ts'
import type { AskQuestion, FlowAsk } from '../tasks/request.ts'
import { t } from '../i18n.ts'
import { nodeMessagePlan } from './node-message.ts'

/** CLI 提问事件里用得上的几项：一次问了几个问题时有 questions，旧的只有标题、说明和选项 */
export interface AskLike {
  title: string
  detail: string
  options?: string[]
  questions?: { question: string; header?: string; options?: { label: string; description?: string }[] }[]
}

/** 提问事件整理成 flowAsk 的问题：没有 questions 的旧事件按标题和选项拼一个 */
export function flowAskQuestions(q: AskLike): AskQuestion[] {
  const qs = (q.questions ?? []).filter((x) => x.question.trim())
  if (qs.length)
    return qs.map((x) => ({
      header: x.header ?? '',
      question: x.question.trim(),
      options: (x.options ?? []).map((o) => ({ label: o.label, description: o.description ?? '' })),
      multiSelect: false,
    }))
  const question = [q.title, q.detail].filter((s) => s.trim()).join('：')
  return question
    ? [
        {
          header: '',
          question,
          options: (q.options ?? []).map((label) => ({ label, description: '' })),
          multiSelect: false,
        },
      ]
    : []
}

/** 问题写成一行：多个问题时逐个列出（对话里那行文字、日志用） */
export const flowAskBrief = (qs: AskQuestion[]) =>
  qs
    .map((x) => x.question)
    .join('；')
    .slice(0, 400)

/** 对话里那一行的文字：卡片画不出来的地方（导出、旧界面、搜索）照这句显示 */
export const flowAskText = (qs: AskQuestion[]) =>
  t('待你决定：Agent 想问「{q}」。提问关着没有弹给你，流程照常往下走；收不回的事它先不做，会写进报告交给你定。', {
    q: flowAskBrief(qs),
  })

/** 给系统消息挂上 flowAsk */
export function withFlowAsk(note: TaskMessage, q: AskLike): TaskMessage {
  const questions = flowAskQuestions(q)
  return { ...note, text: flowAskText(questions), flowAsk: { questions } }
}

/**
 * 用户的回答写成交给 Agent 的一段话（也是对话里显示的那条用户消息）。发给 Agent 的是提示词，不翻译
 */
export function flowAskReply(fa: Pick<FlowAsk, 'questions'>, answers: string[]): string {
  const lines = fa.questions.map(
    (q, i) => `${fa.questions.length > 1 ? `${i + 1}. ` : ''}${q.question}\n→ ${answers[i] ?? ''}`,
  )
  return `回答你前面提的问题（提问关着时记成了「待你决定」）：\n${lines.join('\n')}\n按这个回答调整；之前因为没人拍板先不做的事，现在按回答处理。`
}

/**
 * 回答交给谁：节点在跑、没开始、等确认时直接交给这个节点（插话 / 开始时带上 / 按意见修改）；
 * 节点已经做完时不退回重跑（代价大，用户在输入框里自己选），交给整个运行，返回 undefined
 */
export function flowAskTarget(task: Pick<Task, 'steps' | 'flowRun'>, step: string): string | undefined {
  if (!step || !task.flowRun) return undefined
  const plan = nodeMessagePlan(task, step)
  return 'error' in plan || plan.kind === 'rerun' ? undefined : step
}

/** 把这条「待你决定」标成已回答；找不到或已经答过返回 false */
export function markFlowAsk(
  task: Pick<Task, 'messages'>,
  id: string,
  answer: string,
  at: string,
  redo?: FlowAsk['redo'],
): boolean {
  const m = task.messages.find((x) => x.id === id)
  if (!m?.flowAsk || m.flowAsk.answer) return false
  m.flowAsk = { ...m.flowAsk, answer, answeredAt: at, ...(redo ? { redo } : {}) }
  return true
}

/** 还没回答的「待你决定」：收起来的节点、流程图上的节点按它提醒，不能折没了 */
export const openFlowAsks = (msgs: TaskMessage[]) => msgs.filter((m) => m.flowAsk && !m.flowAsk.answer)
