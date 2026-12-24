import { useState } from 'react'
import { Check, MessageCircleQuestion } from 'lucide-react'
import type { Task, TaskMessage } from '@shared/schema'
import { flowAskReply } from '@shared/flow/ask'
import {
  flowAskEnded,
  flowAskExit,
  flowAskHave,
  flowAskLive,
  flowAskPairs,
  flowAskRoute,
  type FlowAskRoute,
} from '@shared/flow/ask-again'
import { nodeMessageDone } from '@shared/flow/node-message'
import { t } from '@shared/i18n'
import { api } from '@/lib/api'
import { copyText } from '@/lib/copy-text'
import { useData, useTasks } from '@/lib/data'
import { toast, toastError } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { QuestionPanel } from '@/components/chat/QuestionPanel'
import { dropQuestionDraft, questionDraft } from '@/components/chat/question-draft'
import { useTaskApply } from './task-apply'

/** 这个问题此刻怎么处理（shared/flow/ask-again.ts）。列表还没取到时先当都在：点下去以服务端的判断为准 */
function useRoute(task: Task | undefined, step: string): { route: FlowAskRoute; title: string } {
  const { workflows, loading } = useData()
  const { tasks, tasksLoaded } = useTasks()
  if (!task) return { route: { kind: 'live' }, title: '' }
  const owner = task.flowRun?.owner ? tasks.find((x) => x.id === task.flowRun?.owner) : undefined
  const have = flowAskHave(task, workflows, !!owner || !tasksLoaded)
  const known = loading ? { ...have, graph: true, template: true } : have
  return { route: flowAskRoute(task, step, known), title: owner?.title ?? '' }
}

/** 回答过的：照常交出去的看对话里那条消息；再做一次的写明去了哪里，选了什么也留在这里 */
function Answered({ m, node }: { m: TaskMessage; node: string }) {
  const fa = m.flowAsk!
  const label =
    fa.redo === 'rerun'
      ? t('待你决定 · 已按你的选择重跑')
      : fa.redo === 'owner'
        ? t('待你决定 · 已交给发起它的对话')
        : t('待你决定 · 已回答')
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-xl border px-3 py-2 text-body" data-flow-ask="answered">
      <div className="flex items-center gap-2 text-xs text-muted">
        <Check className="h-3.5 w-3.5 text-success" />
        <span className="font-medium">{label}</span>
        {node && <span className="truncate text-subtle">{node}</span>}
      </div>
      <div className="text-xs leading-relaxed whitespace-pre-wrap text-muted [overflow-wrap:anywhere]">
        {fa.redo ? fa.answer : fa.questions.map((q) => q.question).join('\n')}
      </div>
    </div>
  )
}

/**
 * 工作流节点在「提问」关着时提的问题（shared/flow/ask.ts）：流程没有停下等，问题留在对话里，用户随时可以回答。
 * 平时收成一张小卡（不抢输入框的焦点，几张同时在也不打架），点「回答」才展开成提问面板；
 * 回答交给那个节点（在跑插话、没开始带上、等确认按意见修改），节点做完了就交给整个运行。
 * 运行已经停下的没有节点在等：照实说回答改不了它的结果，按钮换成「再做一次」（shared/flow/ask-again.ts）；
 * 选到一半才停下的，面板和选好的都留着，只换说明和按钮。
 * 2026-12-02 以前它挂成 panel 警告，显示成「面板出错」、只能点继续执行
 */
export function FlowAskCard({ m, task }: { m: TaskMessage; task?: Task }) {
  const { upsertTask } = useData()
  const apply = useTaskApply()
  // 选到一半被重新挂载（节点跑完重排、流程图跟到下一个节点）：面板照样开着
  const [open, setOpen] = useState(() => !!questionDraft(m.id))
  // 发出去后先按已回答显示，推送到了以服务端那份为准
  const [sent, setSent] = useState<TaskMessage>()
  // 没交出去的原因；gone 是运行的记录已经不在了，之后也交不出去
  const [failed, setFailed] = useState({ text: '', gone: false })
  const now = useRoute(task, m.step)
  const route: FlowAskRoute = failed.gone ? { kind: 'none', why: failed.text } : now.route
  const fa = m.flowAsk!
  const node = task?.steps.find((s) => s.id === m.step)?.title ?? ''
  if (fa.answer) return <Answered m={m} node={node} />
  if (sent) return <Answered m={sent} node={node} />

  const ended = route.kind !== 'live'
  const said = failed.gone
    ? failed.text
    : ended && task
      ? `${flowAskEnded(task)}${flowAskExit(route, now.title)}`
      : failed.text

  const close = () => {
    dropQuestionDraft(m.id)
    setOpen(false)
  }

  const submit = async (answers: string[]) => {
    if (!task) return
    // 没有地方接着做：把问题和选好的一起复制走，不用重打一遍
    if (route.kind === 'none')
      return copyText(flowAskPairs(fa, answers, Infinity), {
        done: t('问题和你的选择已复制'),
        fail: t('复制失败'),
      })
    try {
      if (route.kind === 'live') {
        const text = flowAskReply(fa, answers)
        upsertTask(await api.sendMessage(task.id, text, [], false, '', '', '', route.node ?? '', m.id))
        setSent({ ...m, flowAsk: { ...fa, answer: text } })
      } else {
        const r = await api.flowAskAgain(task.id, m.id, answers)
        if (apply) apply(r.task)
        else upsertTask(r.task)
        setSent({ ...m, flowAsk: { ...fa, answer: flowAskPairs(fa, answers, 300), redo: r.to } })
        toast.info(
          r.to === 'owner'
            ? t('已发给发起它的对话「{title}」，由它接着做', { title: now.title })
            : nodeMessageDone('rerun', route.kind === 'rerun' ? route.step.title : node),
        )
      }
      close()
    } catch (e) {
      const { status, message } = e as Error & { status?: number }
      if (status !== 409 && status !== 404) return toastError(e)
      // 「再做一次」没交出去：面板里那句只讲怎么走，不讲这次为什么没成，原因弹出来，不然像点了没反应
      if (status === 409 && route.kind !== 'live') toastError(e)
      // 选的时候运行刚好停下、记录删了：选择留着，原因写在面板里；取一次最新的，按钮跟着换成现在能做的
      setFailed({ text: message, gone: status === 404 })
      const latest = await api.task(task.id).catch(() => null)
      if (latest) (apply ?? upsertTask)(latest)
    }
  }

  if (open && task)
    return (
      <QuestionPanel
        questions={fa.questions}
        label={t('待你决定')}
        who={node ? <span className="truncate">{node}</span> : undefined}
        onSubmit={(answers) => submit(answers)}
        submitLabel={
          route.kind === 'live' ? undefined : route.kind === 'none' ? t('复制问题和选择') : t('按这个选择再做一次')
        }
        note={said || undefined}
        draftKey={m.id}
        onClose={close}
        closeLabel={t('先不回答')}
        className="mx-0 max-w-none"
      />
    )

  return (
    <div
      className={cn(
        'flex min-w-0 flex-col gap-1.5 rounded-xl bg-ask px-3 py-2.5 text-body shadow-[0_0_0_1px_var(--ask-line)]',
      )}
      data-flow-ask={route.kind}
    >
      <div className="flex min-w-0 items-center gap-2">
        <MessageCircleQuestion className="h-4 w-4 shrink-0 text-warning" />
        <span className="shrink-0 font-semibold text-warning">{t('待你决定')}</span>
        {node && <span className="min-w-0 truncate text-xs text-muted">{node}</span>}
        <span className="flex-1" />
        {task && (
          <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
            {route.kind === 'live' ? t('回答') : route.kind === 'none' ? t('选好后复制') : t('再做一次')}
          </Button>
        )}
      </div>
      <ol className="flex flex-col gap-0.5 pl-6 text-body">
        {fa.questions.map((q, i) => (
          <li key={i} className={cn('[overflow-wrap:anywhere]', fa.questions.length > 1 && 'list-decimal')}>
            {q.question}
          </li>
        ))}
      </ol>
      <div className={cn('pl-6 text-xs', ended ? 'text-muted' : 'text-subtle')}>
        {route.kind === 'live' ? flowAskLive(task, route.node) : said}
      </div>
    </div>
  )
}
