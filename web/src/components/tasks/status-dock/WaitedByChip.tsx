import { Hourglass } from 'lucide-react'
import { waitTitle } from '@shared/conv-watch/text'
import { t } from '@shared/i18n'
import type { StatusDockCtx } from './registry'

/**
 * 状态条右边的「N 个对话在等它」（ADR 0098）：别的对话用 message_parent 的 wait、或排在它后面（after）在等这个对话。
 * 只是告诉你它被等着，不要你处理；点一下打开第一个在等的
 */
export function WaitedByChip({
  list,
  onOpen,
}: {
  list: NonNullable<StatusDockCtx['waitedBy']>
  onOpen: (id: string) => void
}) {
  if (!list.length) return null
  return (
    <button
      type="button"
      data-status-waited-by
      onClick={() => onOpen(list[0].id)}
      title={list.map((x) => `${x.title} · ${waitTitle(x.wait)}`).join('\n')}
      className="flex h-7 max-w-56 min-w-0 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-xs text-subtle transition-colors hover:bg-sel hover:text-fg"
    >
      <Hourglass className="h-3.5 w-3.5 shrink-0" />
      <span className="min-w-0 truncate">
        {list.length > 1 ? t('{n} 个对话在等它', { n: list.length }) : t('「{title}」在等它', { title: list[0].title })}
      </span>
    </button>
  )
}
