import { useState } from 'react'
import { ClipboardCheck, Loader2 } from 'lucide-react'
import type { Task, TaskRequest } from '@shared/schema'
import { designPending, designReview, designStageText } from '@shared/design-child/index'
import { t } from '@shared/i18n'
import { api } from '@/lib/api'
import { useData } from '@/lib/data'
import { toast, toastError } from '@/lib/toast'
import { Button } from '@/components/ui/button'
import { ConfirmReview } from './ConfirmReview'

/**
 * 方案子对话（ADR 0095）的方案 / 文档定稿审阅：复用工作流节点确认的弹窗（ConfirmReview：决策勾选、标注退回、切版本、对比上一版），
 * 只是数据从 task.child.design 来，答复走 /tasks/:id/design，再把返回的话作为消息发给子对话（和诊断报告一样）
 */
function designRequest(task: Task): Pick<TaskRequest, 'id' | 'title' | 'detail' | 'reports'> | undefined {
  const r = designReview(task)
  if (!r) return undefined
  const stage = designStageText(r.stage)
  return {
    id: `design-${r.stage}-${r.reports.length}`,
    title: t('{stage}等你确认：{title}', { stage, title: task.title }),
    detail: '',
    reports: r.reports,
  }
}

/** 审阅弹窗本身：父对话页的行尾按钮和子对话自己的输入框上方都用它 */
export function DesignReviewDialog({
  task,
  open,
  onOpenChange,
  onDone,
}: {
  task: Task
  open: boolean
  onOpenChange: (open: boolean) => void
  onDone?: (task: Task) => void
}) {
  const { agents } = useData()
  const req = designRequest(task)
  if (!req) return null
  const a = agents.find((x) => x.id === task.agentId)
  return (
    <ConfirmReview
      req={req}
      agent={a ? { name: a.name, icon: a.icon, cli: a.cli } : undefined}
      open={open}
      onOpenChange={onOpenChange}
      // 出错时抛出：弹窗留着并提示错误，标注不会白写（见 ReviewDialog）
      onAnswer={async (allow, answer, picks) => {
        const r = await api.decideDesign(task.id, { allow, answer: answer ?? '', picks })
        const next = await api.sendMessage(task.id, r.message).catch((e: Error) => {
          toast.error(t('你的决定已经记下，但没能交给子对话：{error}', { error: e.message }))
          return r.task
        })
        onDone?.(next)
        onOpenChange(false)
      }}
    />
  )
}

/** 父对话页子对话那一行的行尾：「查看方案」取子对话的完整任务再打开审阅弹窗 */
export function DesignConfirmButton({
  childId,
  className,
  labelClass,
}: {
  childId: string
  className?: string
  /** 文字的类：运行区行窄时只留图标（宽度先让给状态标签） */
  labelClass?: string
}) {
  const [task, setTask] = useState<Task | null>(null)
  const [busy, setBusy] = useState(false)
  const open = async () => {
    setBusy(true)
    try {
      const tk = await api.task(childId)
      // 取到时已经被别处确认掉了（子对话页、另一个窗口）：说清楚，不打开一个空弹窗
      if (!designPending(tk)) throw new Error(t('这一版已经确认过了'))
      setTask(tk)
    } catch (e) {
      toastError(e)
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <Button
        size="sm"
        variant="primary"
        className={className ?? 'h-6 shrink-0 px-2 text-xs'}
        disabled={busy}
        aria-label={t('查看方案')}
        title={t('查看方案')}
        onClick={(e) => {
          e.stopPropagation()
          void open()
        }}
      >
        {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <ClipboardCheck className="h-3 w-3" />}
        <span className={labelClass}>{t('查看方案')}</span>
      </Button>
      {task && <DesignReviewDialog task={task} open onOpenChange={(o) => !o && setTask(null)} />}
    </>
  )
}

/** 子对话自己的页面：输入框上方一行「方案 · 等你确认  查看方案」，阶段跟着走 */
export function DesignBar({ task }: { task: Task }) {
  const [open, setOpen] = useState(false)
  const d = task.child?.design
  if (!d) return null
  const pending = designPending(task)
  return (
    <div data-design-bar className="flex min-w-0 items-center gap-1 px-3 pt-2">
      <span className="mr-1 shrink-0 text-caption text-subtle">
        {designStageText(d.stage)}
        {pending && ` · ${t('等你确认')}`}
      </span>
      {pending && (
        <Button size="sm" variant="primary" className="ml-auto h-6 shrink-0 px-2 text-xs" onClick={() => setOpen(true)}>
          <ClipboardCheck className="h-3 w-3" />
          {t('查看方案')}
        </Button>
      )}
      {open && <DesignReviewDialog task={task} open onOpenChange={setOpen} />}
    </div>
  )
}
