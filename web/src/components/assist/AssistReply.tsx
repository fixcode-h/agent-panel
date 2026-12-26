import { Check, CircleAlert, Loader2 } from 'lucide-react'
import type { AssistJob, AssistMessage, Proposal } from '@shared/assist'
import type { TaskMessage } from '@shared/schema'
import { t } from '@shared/i18n'
import { fmtDuration } from '@shared/duration'
import type { Author } from '@/components/tasks/Messages'
import { ChatReply } from '@/components/tasks/FoldedRun'
import { useNow } from '@/lib/useNow'

/** 弹窗里的一条对话：回复带上结果、报错和这一轮的消息流 */
export type AssistTurn = AssistMessage & { proposal?: Proposal; error?: string; msgs?: TaskMessage[] }

type Speaker = { author: Author; teamNames: Set<string> }

/**
 * 「AI 创建 / 优化」弹窗里 Agent 的回复。生成中和写完的都套 ChatReply：回复头的图标留在最左，正文、过程行、
 * 进度和结果缩进到名字那一列，和普通对话一样。以前生成中直接画消息流，少了这层缩进，整段贴着弹窗左边，
 * 写完又往右跳一格（用户 2026-12-26）
 */
function Reply({ children, ...reply }: React.ComponentProps<typeof ChatReply>) {
  return (
    <div className="text-body leading-relaxed">
      <ChatReply {...reply}>{children}</ChatReply>
    </div>
  )
}

/** 写完的一轮：没有消息流的（还没起来就报错了）只写说明，下面是校验结果或报错 */
export function TurnReply({ turn, ...who }: { turn: AssistTurn } & Speaker) {
  return (
    <Reply msgs={turn.msgs ?? []} {...who}>
      {!turn.msgs?.length && turn.text && <p className="whitespace-pre-wrap">{turn.text.split('```')[0].trim()}</p>}
      {turn.proposal && (
        <span className="flex items-center gap-1.5 text-xs text-success">
          <Check className="h-3.5 w-3.5" />
          {t('格式校验通过，右侧是预览')}
        </span>
      )}
      {turn.error && (
        <span className="flex items-start gap-1.5 text-xs text-danger whitespace-pre-wrap">
          <CircleAlert className="mt-px h-3.5 w-3.5 shrink-0" />
          {turn.error}
        </span>
      )}
    </Reply>
  )
}

/** 生成中：流式显示思考过程、说明文字、用到的工具和已写的字数，加上已用时间 */
export function LiveReply({ job, ...who }: { job: AssistJob } & Speaker) {
  const now = useNow(true)
  const elapsed = job.startedAt ? Math.max(0, now - job.startedAt) : 0
  const writingJson = (job.outChars ?? 0) > job.text.length + 20
  const phase =
    job.attempt > 1
      ? t('格式不对，正在让 Agent 修正')
      : writingJson
        ? t('正在写配置（已写 {n} 字）', { n: (job.outChars ?? 0).toLocaleString() })
        : job.text
          ? t('正在写说明')
          : job.thinking
            ? t('正在思考')
            : t('{cli} 正在生成', { cli: who.author.name })
  return (
    <Reply msgs={job.messages ?? []} live {...who}>
      <span className="flex items-center gap-2 text-xs text-subtle">
        <Loader2 className="h-3.5 w-3.5 animate-spin text-accent-text" />
        {phase}…<span className="tabular-nums">{fmtDuration(elapsed)}</span>
      </span>
    </Reply>
  )
}
