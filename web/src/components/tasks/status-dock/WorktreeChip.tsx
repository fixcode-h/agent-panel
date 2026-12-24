import { ArrowRight, GitBranch, GitMerge, Loader2, Trash2 } from 'lucide-react'
import { t } from '@shared/i18n'
import type { Task } from '@shared/schema'
import { cn } from '@/lib/utils'
import { needsMerge } from '@/lib/worktrees'
import { Button } from '@/components/ui/button'
import {
  WorktreeMark,
  useWorktreeActions,
  useWorktrees,
  useWorktreeKey,
  worktreeIdle,
  worktreeSummary,
} from '../Worktrees'

/**
 * 状态条右端的独立分支：从哪个分支开出 → 独立分支，合没合回去（绿勾 / 感叹号），
 * 这一轮没在动手时可以直接合并或删除。以前是输入框上面单独一张带框的卡片，和上面几行四种样子（方案 A 收进一行）；
 * 说明文字（「在独立分支上执行…」「n 个提交未合并」）挪进悬停提示
 */
export function WorktreeChip({ task }: { task: Task }) {
  const wt = task.worktree
  const items = useWorktrees(task.id, useWorktreeKey(task), !!wt)
  const actions = useWorktreeActions(task.id)
  // 要改文件时才开：还没开时说明现在在哪个目录，免得以为已经在分支里了
  if (!wt && task.wantsWorktree)
    return (
      <span
        className="flex min-w-0 items-center gap-1.5 px-1.5 text-footnote text-subtle"
        title={t('还在项目目录里查看，要改文件时才开独立分支')}
      >
        <GitBranch className="h-3.5 w-3.5 shrink-0" />
        <span className="truncate">{t('项目目录')}</span>
      </span>
    )
  if (!wt) return null
  const item = items?.find((x) => x.taskId === task.id)
  const active = wt.state === 'active'
  const busy = actions.busy === task.id
  // 改动撤光以后收掉的：没有丢东西，不标「未合并」的感叹号
  const dropped = !active && !!task.child?.droppedAt
  const summary = dropped
    ? t('改动都撤掉了，分支已删除')
    : item
      ? worktreeSummary(item)
      : !active
        ? wt.state === 'merged'
          ? t('已合并到「{branch}」，分支已删除', { branch: wt.note || wt.baseBranch })
          : t('已删除，改动没有合并')
        : t('在独立分支上执行，不改动项目目录')
  return (
    <span data-worktree-chip className="flex min-w-0 items-center gap-1.5">
      <span className="flex min-w-0 items-center gap-1.5 px-1.5" title={`${wt.path}\n${summary}`}>
        {busy ? (
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-accent-text" />
        ) : item && !dropped ? (
          <WorktreeMark item={item} />
        ) : (
          <GitBranch className={cn('h-3.5 w-3.5 shrink-0', active ? 'text-accent-text' : 'text-subtle')} />
        )}
        <span className="flex min-w-0 items-center gap-1 font-mono text-footnote">
          {/* 分支名只给 8rem：整条状态栏一行（用户 2026-12-04），完整路径和名字在悬停提示里 */}
          <span className="shrink-0 text-subtle max-2xl:hidden">{wt.baseBranch || 'HEAD'}</span>
          <ArrowRight className="h-3 w-3 shrink-0 text-subtle max-2xl:hidden" />
          <span className={cn('max-w-32 min-w-0 truncate', active ? 'text-fg' : 'text-subtle line-through')}>
            {wt.branch}
          </span>
        </span>
      </span>
      {item && worktreeIdle(item) && (
        <span className="flex shrink-0 items-center gap-0.5">
          {needsMerge(item) && (
            <Button
              size="sm"
              variant="secondary"
              className="h-6 px-2 text-xs"
              disabled={busy}
              title={t('合并到「{branch}」', { branch: item.baseBranch || t('原分支') })}
              onClick={() => void actions.merge(item)}
            >
              <GitMerge className="h-3.5 w-3.5" />
              {t('合并')}
            </Button>
          )}
          <Button
            size="icon-sm"
            variant="ghost"
            disabled={busy}
            title={t('删除独立分支')}
            aria-label={t('删除独立分支')}
            className="hover:bg-danger/10 hover:text-danger"
            onClick={() => actions.askRemove(item)}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        </span>
      )}
      {actions.confirm}
    </span>
  )
}
