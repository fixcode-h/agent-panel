import { useEffect, useMemo, useState } from 'react'
import { ArrowLeft, Loader2, TriangleAlert } from 'lucide-react'
import type { AgentsPreview } from '@shared/knowledge/agents-block'
import type { DestinationGroup, DestinationView } from '@shared/knowledge/destination'
import { lineDiffText } from '@shared/review/semantic'
import type { Project } from '@shared/schema'
import { t } from '@shared/i18n'
import { knowledgeApi } from '@/lib/api-experience'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { UnifiedDiff } from '@/components/ui/UnifiedDiff'
import { ResizeHandle, usePaneWidth } from '@/components/ui/resize'

/**
 * 「去处 → 写进项目 AGENTS.md」：左边勾选要写的教训，右边是 AGENTS.md 的改动预览（只动面板那一段，手写的内容不变）。
 * 写进去后那一段的条数、字数超过上限时不让写，提示先把旧条目打包成技能或转成钩子。只写项目根目录的 AGENTS.md
 */
export function AgentsPreviewView({
  project,
  group,
  titleOf,
  limits,
  onBack,
  onWrite,
  busy,
}: {
  project: Project
  group: DestinationGroup
  titleOf: (id: string) => string
  limits: DestinationView['agents']
  onBack: () => void
  onWrite: (ids: string[]) => void
  busy: boolean
}) {
  const pane = usePaneWidth('knowledge-agents-preview', 260, 200, 420)
  const [picked, setPicked] = useState(group.lessonIds)
  const [pv, setPv] = useState<AgentsPreview>()
  const [loading, setLoading] = useState(false)
  useEffect(() => {
    if (!picked.length) {
      setPv(undefined)
      return
    }
    let off = false
    setLoading(true)
    knowledgeApi
      .agentsPreview(project.id, picked)
      .then((r) => !off && setPv(r))
      .catch((e) => toast.error((e as Error).message))
      .finally(() => !off && setLoading(false))
    return () => {
      off = true
    }
  }, [project.id, picked])
  const diff = useMemo(() => (pv ? lineDiffText(pv.before, pv.after) : ''), [pv])

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-3" data-agents-preview="">
      <div className="flex items-center gap-2">
        <Button size="sm" variant="ghost" onClick={onBack}>
          <ArrowLeft className="h-3.5 w-3.5" />
          {t('返回去处')}
        </Button>
        <span className="min-w-0 flex-1 truncate text-body font-medium">{t('写进项目 AGENTS.md')}</span>
        {loading && <Loader2 className="h-3.5 w-3.5 animate-spin text-subtle" />}
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-md border border-line md:flex-row">
        <div
          style={{ '--pane-w': `${pane.width}px` } as React.CSSProperties}
          className="relative flex shrink-0 flex-col gap-1 border-b border-line p-3 md:w-(--pane-w) md:border-r md:border-b-0"
        >
          <span className="text-caption text-subtle">
            {t('写哪几条（{n}/{m}）', { n: picked.length, m: group.lessonIds.length })}
          </span>
          {group.lessonIds.map((id) => (
            <Checkbox
              key={id}
              checked={picked.includes(id)}
              onChange={(v) =>
                setPicked((p) =>
                  v ? group.lessonIds.filter((x) => x === id || p.includes(x)) : p.filter((x) => x !== id),
                )
              }
              label={<span className="text-footnote">{titleOf(id)}</span>}
            />
          ))}
          <ResizeHandle pane={pane} side="right" label={t('拖动调整教训列表宽度')} className="hidden md:block" />
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-2 overflow-auto p-3">
          {pv && (
            <span className="flex flex-wrap items-center gap-x-3 text-caption text-subtle">
              <span className="font-mono">{pv.file}</span>
              <span className={cn('tabular-nums', pv.rules > limits.maxRules && 'text-danger')}>
                {t('{n}/{max} 条', { n: pv.rules, max: limits.maxRules })}
              </span>
              <span className={cn('tabular-nums', pv.chars > limits.maxChars && 'text-danger')}>
                {t('{n}/{max} 字', { n: pv.chars, max: limits.maxChars })}
              </span>
            </span>
          )}
          {pv?.over && (
            <p className="flex items-start gap-1.5 text-footnote text-danger">
              <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              {t('写进去会超过上限：AGENTS.md 每次对话都读，先把旧条目打包成技能或转成钩子，或者少勾几条')}
            </p>
          )}
          {diff ? (
            <UnifiedDiff diff={diff} file="AGENTS.md" label={t('AGENTS.md 的改动')} />
          ) : (
            <p className="text-footnote text-subtle">{picked.length ? t('正在生成预览…') : t('至少勾一条教训')}</p>
          )}
        </div>
      </div>
      <div className="flex items-center justify-end gap-2">
        <span className="min-w-0 flex-1 truncate text-caption text-subtle">
          {t('只改项目根目录 AGENTS.md 里面板那一段；写好后这几条不再单条推')}
        </span>
        <Button size="sm" variant="ghost" onClick={onBack}>
          {t('取消')}
        </Button>
        <Button
          size="sm"
          disabled={!pv || pv.over || busy || loading || !picked.length}
          onClick={() => onWrite(picked)}
        >
          {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          {t('写入 AGENTS.md')}
        </Button>
      </div>
    </div>
  )
}
