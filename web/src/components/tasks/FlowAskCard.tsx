import { useState } from 'react'
import { Check, MessageCircleQuestion } from 'lucide-react'
import type { Task, TaskMessage } from '@shared/schema'
import { flowAskReply, flowAskTarget } from '@shared/flow/ask'
import { t } from '@shared/i18n'
import { api } from '@/lib/api'
import { useData } from '@/lib/data'
import { toastError } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { QuestionPanel } from '@/components/chat/QuestionPanel'

/**
 * 工作流节点在「提问」关着时提的问题（shared/flow/ask.ts）：流程没有停下等，问题留在对话里，用户随时可以回答。
 * 平时收成一张小卡（不抢输入框的焦点，几张同时在也不打架），点「回答」才展开成提问面板；
 * 回答交给那个节点（在跑插话、没开始带上、等确认按意见修改），节点做完了就交给整个运行。
 * 2026-12-02 以前它挂成 panel 警告，显示成「面板出错」、只能点继续执行
 */
export function FlowAskCard({ m, task }: { m: TaskMessage; task?: Task }) {
  const { upsertTask } = useData()
  const [open, setOpen] = useState(false)
  // 发出去后先按已回答显示，推送到了以服务端那份为准
  const [sent, setSent] = useState('')
  const fa = m.flowAsk!
  const answer = fa.answer ?? sent
  const node = task?.steps.find((s) => s.id === m.step)?.title ?? ''

  if (answer)
    return (
      <div className="flex min-w-0 flex-col gap-1 rounded-xl border px-3 py-2 text-body">
        <div className="flex items-center gap-2 text-xs text-muted">
          <Check className="h-3.5 w-3.5 text-success" />
          <span className="font-medium">{t('待你决定 · 已回答')}</span>
          {node && <span className="truncate text-subtle">{node}</span>}
        </div>
        <div className="text-xs leading-relaxed whitespace-pre-wrap text-muted [overflow-wrap:anywhere]">
          {fa.questions.map((q) => q.question).join('\n')}
        </div>
      </div>
    )

  const submit = async (answers: string[]) => {
    if (!task) return
    const text = flowAskReply(fa, answers)
    try {
      const target = flowAskTarget(task, m.step) ?? ''
      upsertTask(await api.sendMessage(task.id, text, [], false, '', '', '', target, m.id))
      setSent(text)
      setOpen(false)
    } catch (e) {
      toastError(e)
    }
  }

  if (open && task)
    return (
      <QuestionPanel
        questions={fa.questions}
        label={t('待你决定')}
        who={node || undefined}
        onSubmit={(answers) => submit(answers)}
        onClose={() => setOpen(false)}
        closeLabel={t('先不回答')}
        className="mx-0 max-w-none"
      />
    )

  return (
    <div
      className={cn(
        'flex min-w-0 flex-col gap-1.5 rounded-xl bg-ask px-3 py-2.5 text-body shadow-[0_0_0_1px_var(--ask-line)]',
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        <MessageCircleQuestion className="h-4 w-4 shrink-0 text-warning" />
        <span className="shrink-0 font-semibold text-warning">{t('待你决定')}</span>
        {node && <span className="min-w-0 truncate text-xs text-muted">{node}</span>}
        <span className="flex-1" />
        {task && (
          <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
            {t('回答')}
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
      <div className="pl-6 text-xs text-subtle">
        {t(
          '提问关着，流程没有停下等你：能收回的事 Agent 先按自己的判断做，收不回的先不做、写进报告交给你定。回答后会交给它接着调整。',
        )}
      </div>
    </div>
  )
}
