import { MessageCircleQuestion } from 'lucide-react'
import { t } from '@shared/i18n'
import { childWord } from '@shared/tasks/word'
import { NumberRoll } from '@/components/ui/motion'
import { childNeedsYou, stageConfirm, type ChildSummary } from '../child-line'

/**
 * 等你处理的子对话，按要紧程度排：提问 > 诊断报告 / 方案待确认 > 阶段结果待确认 > 别的等你处理（等你操作、权限确认）。
 * 已解决、已收起的不算：用户已经把它删了，不能还在催他回答
 */
export function waitingChildren(kids: ChildSummary[]): ChildSummary[] {
  const rank = (c: ChildSummary) => (c.asking ? 0 : c.diagnosis ? 1 : stageConfirm(c) ? 2 : childNeedsYou(c) ? 3 : -1)
  return kids.filter((c) => !c.resolved && !c.gone && rank(c) >= 0).sort((a, b) => rank(a) - rank(b))
}

/**
 * 状态条最左边的「N 件等你」（方案 A）：只有真有事等你时出现，提醒色；点一下直接打开最要紧的那个子对话。
 * 以前「等你回答」的黄色块夹在子对话那一行中间，和右边的小卡片挤在一起，一眼看不出哪件要先处理
 */
export function WaitingChip({ kids, onOpen }: { kids: ChildSummary[]; onOpen: (id: string) => void }) {
  const list = waitingChildren(kids)
  if (!list.length) return null
  const first = list[0]
  return (
    <button
      type="button"
      data-status-waiting
      onClick={() => onOpen(first.id)}
      title={list.map((c) => `${c.title} · ${childWord(c).word}`).join('\n')}
      className="flex h-7 max-w-56 min-w-0 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg bg-warning/12 px-2.5 text-xs font-medium text-warning transition-colors hover:bg-warning/18"
    >
      <MessageCircleQuestion className="h-3.5 w-3.5 shrink-0" />
      <span className="min-w-0 truncate">
        {/* 一件时写清是哪个子对话在等什么（短词和运行区、标题栏同一处取，shared/tasks/word.ts）；多件只写个数 */}
        {list.length > 1 ? (
          <>
            <NumberRoll value={list.length} /> {t('件等你')}
          </>
        ) : (
          t('「{title}」{word}', { title: first.title, word: childWord(first).word })
        )}
      </span>
    </button>
  )
}
