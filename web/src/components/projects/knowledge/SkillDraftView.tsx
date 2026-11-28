import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, Loader2 } from 'lucide-react'
import type { DestinationGroup } from '@shared/knowledge/destination'
import { KNOWLEDGE_SKILL_MAX, SKILL_NAME_RE, type KnowledgeSkillDraft } from '@shared/knowledge/skill-draft'
import type { Project } from '@shared/schema'
import { t } from '@shared/i18n'
import { knowledgeApi } from '@/lib/api-experience'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { CodeField } from '@/components/ui/code-field'
import { Field, Input } from '@/components/ui/input'
import { ResizeHandle, usePaneWidth } from '@/components/ui/resize'

type Triggers = { paths: string[]; commands: string[]; errors: number }

/**
 * 「去处 → 打包成技能」的草稿：左边勾选要打包的教训（宽度能拖、记在本机），右边改技能名、什么时候用、正文。
 * 草稿由面板按教训机械拼好（shared/knowledge/skill-draft.ts），勾选变了重新拼；改过的名字和说明保留
 */
export function SkillDraftView({
  project,
  group,
  titleOf,
  onBack,
  onWrite,
  busy,
}: {
  project: Project
  group: DestinationGroup
  titleOf: (id: string) => string
  onBack: () => void
  onWrite: (d: KnowledgeSkillDraft) => void
  busy: boolean
}) {
  const pane = usePaneWidth('knowledge-skill-draft', 260, 200, 420)
  const [picked, setPicked] = useState(group.lessonIds)
  const [draft, setDraft] = useState<KnowledgeSkillDraft>()
  const [triggers, setTriggers] = useState<Triggers>()
  const [loading, setLoading] = useState(false)
  const touched = useRef({ name: false, description: false })

  useEffect(() => {
    if (!picked.length) return
    let off = false
    setLoading(true)
    knowledgeApi
      .skillDraft(project.id, picked, group.label)
      .then((r) => {
        if (off) return
        setTriggers(r.triggers)
        setDraft((cur) => ({
          ...r.draft,
          name: cur && touched.current.name ? cur.name : r.draft.name,
          description: cur && touched.current.description ? cur.description : r.draft.description,
        }))
      })
      .catch((e) => toast.error((e as Error).message))
      .finally(() => !off && setLoading(false))
    return () => {
      off = true
    }
  }, [project.id, picked, group.label])

  const nameOk = !!draft && SKILL_NAME_RE.test(draft.name)
  const over = (draft?.body.length ?? 0) > KNOWLEDGE_SKILL_MAX
  const ready = !!draft && nameOk && !over && !!draft.description.trim() && !!draft.body.trim() && picked.length > 0
  const set = <K extends 'name' | 'description' | 'body'>(k: K, v: string) => {
    if (k !== 'body') touched.current[k as 'name' | 'description'] = true
    setDraft((d) => (d ? { ...d, [k]: v } : d))
  }

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-3" data-skill-draft="">
      <div className="flex items-center gap-2">
        <Button size="sm" variant="ghost" onClick={onBack}>
          <ArrowLeft className="h-3.5 w-3.5" />
          {t('返回去处')}
        </Button>
        <span className="min-w-0 flex-1 truncate text-body font-medium">
          {t('打包成技能：{label}', { label: group.label })}
        </span>
        {loading && <Loader2 className="h-3.5 w-3.5 animate-spin text-subtle" />}
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-md border border-line md:flex-row">
        <div
          style={{ '--pane-w': `${pane.width}px` } as React.CSSProperties}
          className="relative flex shrink-0 flex-col gap-1 border-b border-line p-3 md:w-(--pane-w) md:border-r md:border-b-0"
        >
          <span className="text-caption text-subtle">
            {t('打包哪几条（{n}/{m}）', { n: picked.length, m: group.lessonIds.length })}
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
          {!!triggers && (
            <div className="mt-2 flex flex-col gap-1 text-caption text-subtle">
              <span className="font-medium text-muted">{t('什么时候推')}</span>
              {triggers.paths.length > 0 && <span>{t('改到：{list}', { list: triggers.paths.join('、') })}</span>}
              {triggers.commands.length > 0 && <span>{t('跑：{list}', { list: triggers.commands.join('、') })}</span>}
              {triggers.errors > 0 && <span>{t('报错对上 {n} 种特征', { n: triggers.errors })}</span>}
              <span>{t('对上任何一条就把整份技能推给 Agent，一个对话只推一次')}</span>
            </div>
          )}
          <ResizeHandle pane={pane} side="right" label={t('拖动调整教训列表宽度')} className="hidden md:block" />
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-3 overflow-auto p-3">
          {draft ? (
            <>
              <Field
                label={t('技能名')}
                hint={t('小写字母、数字和连字符；同名的会覆盖')}
                error={nameOk ? undefined : t('只能用小写字母、数字和连字符，2 到 48 个字')}
              >
                <Input value={draft.name} onChange={(e) => set('name', e.target.value)} className="font-mono" />
              </Field>
              <Field label={t('什么时候用')} hint={t('写给 Agent 看的一句话')}>
                <Input value={draft.description} maxLength={300} onChange={(e) => set('description', e.target.value)} />
              </Field>
              <div className="flex flex-col gap-1.5">
                <span className="flex items-center text-xs text-muted">
                  <span className="flex-1">{t('正文')}</span>
                  <span className={cn('tabular-nums', over ? 'text-danger' : 'text-subtle')}>
                    {draft.body.length}/{KNOWLEDGE_SKILL_MAX}
                  </span>
                </span>
                <CodeField
                  value={draft.body}
                  onChange={(v) => set('body', v)}
                  lang="md"
                  height={240}
                  label={t('正文')}
                />
              </div>
            </>
          ) : (
            <p className="text-footnote text-subtle">{picked.length ? t('正在拼草稿…') : t('至少勾一条教训')}</p>
          )}
        </div>
      </div>
      <div className="flex items-center justify-end gap-2">
        <span className="min-w-0 flex-1 truncate text-caption text-subtle">
          {t('写到项目知识目录的 skills/ 下；写好后这几条不再单条推')}
        </span>
        <Button size="sm" variant="ghost" onClick={onBack}>
          {t('取消')}
        </Button>
        <Button
          size="sm"
          disabled={!ready || busy || loading}
          onClick={() => draft && onWrite({ ...draft, lessons: picked })}
        >
          {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          {t('写入技能')}
        </Button>
      </div>
    </div>
  )
}
