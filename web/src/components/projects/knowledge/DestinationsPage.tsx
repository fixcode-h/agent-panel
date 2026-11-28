import { useCallback, useEffect, useState } from 'react'
import { Archive, FileText, Puzzle, RotateCcw, ShieldAlert, type LucideIcon } from 'lucide-react'
import type { KnowledgeDestinations } from '@shared/api-contract/knowledge'
import type { DestinationGroup, DestinationKind } from '@shared/knowledge/destination'
import type { Project } from '@shared/schema'
import { t } from '@shared/i18n'
import { knowledgeApi } from '@/lib/api-experience'
import { toast } from '@/lib/toast'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { DestinationBadge } from '@/components/ui/destination-badge'
import { EmptyPanel } from '@/components/ui/empty-panel'
import { PageIntro } from '../settings/parts'
import { AgentsPreviewView } from './AgentsPreviewView'
import { SkillDraftView } from './SkillDraftView'

const KIND: Record<
  DestinationKind,
  { icon: LucideIcon; title: (g: DestinationGroup) => string; action: () => string }
> = {
  skill: { icon: Puzzle, title: (g) => t('打包成技能：{label}', { label: g.label }), action: () => t('看草稿') },
  agents: { icon: FileText, title: () => t('写进项目 AGENTS.md'), action: () => t('预览改动') },
  hook: { icon: ShieldAlert, title: () => t('转成钩子'), action: () => t('转成钩子') },
  stale: { icon: Archive, title: () => t('可以停用'), action: () => t('去教训页处理') },
}

type Open = { kind: 'skill'; group: DestinationGroup } | { kind: 'agents'; group: DestinationGroup } | null

/**
 * 项目设置 →「知识 → 去处」（shared/knowledge/destination.ts，2026-11-28）：面板按命中和反馈算出每条教训该沉淀到哪，
 * 按去处分组列出来——优先打包成技能，必要的（所有改动都适用、常帮上的）才写进项目根目录的 AGENTS.md，推了还犯的转钩子。
 * 写文件都由面板做，写完来源教训标成已沉淀；下面列出已沉淀的和沉淀后又犯了几次，又犯了可以恢复单条推送
 */
export function DestinationsPage({
  project,
  onSaved,
  onSection,
}: {
  project: Project
  onSaved: (p: Project) => void
  onSection: (s: string) => void
}) {
  const [view, setView] = useState<KnowledgeDestinations>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const [open, setOpen] = useState<Open>(null)
  const reload = useCallback(async () => {
    try {
      setView(await knowledgeApi.destinations(project.id))
      setError('')
    } catch (e) {
      setError((e as Error).message)
    }
  }, [project.id])
  useEffect(() => void reload(), [reload])

  const titleOf = (id: string) =>
    project.lessons.find((l) => l.id === id)?.title ?? view?.settled.find((s) => s.id === id)?.title ?? id

  /** 写入类操作的统一收尾：成功换掉项目和草稿里的教训、重新拉去处；失败把原因说清楚 */
  const done = async (r: { ok: boolean; info: string; project?: Project }) => {
    if (!r.ok) {
      toast.error(r.info)
      return false
    }
    if (r.project) onSaved(r.project)
    toast.success(r.info)
    await reload()
    return true
  }
  const act = async (key: string, run: () => Promise<{ ok: boolean; info: string; project?: Project }>) => {
    setBusy(key)
    try {
      return await done(await run())
    } catch (e) {
      toast.error((e as Error).message)
      return false
    } finally {
      setBusy('')
    }
  }

  if (open?.kind === 'skill')
    return (
      <SkillDraftView
        project={project}
        group={open.group}
        titleOf={titleOf}
        onBack={() => setOpen(null)}
        onWrite={async (d) => (await act('skill', () => knowledgeApi.writeSkill(project.id, d))) && setOpen(null)}
        busy={busy === 'skill'}
      />
    )
  if (open?.kind === 'agents' && view)
    return (
      <AgentsPreviewView
        project={project}
        group={open.group}
        titleOf={titleOf}
        limits={view.agents}
        onBack={() => setOpen(null)}
        onWrite={async (ids) => (await act('agents', () => knowledgeApi.writeAgents(project.id, ids))) && setOpen(null)}
        busy={busy === 'agents'}
      />
    )

  const hook = (id: string) =>
    act(`hook:${id}`, async () => {
      const r = await knowledgeApi.distill(project.id, { target: 'hook', lessonId: id })
      return { ok: r.ok, info: r.info, project: r.project }
    })

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-4">
      <PageIntro
        title={t('去处')}
        desc={t(
          '教训攒多了，按用得怎么样沉淀到更合适的地方：同一块攒了好几条的打包成项目技能，改到那块时一次推全；所有改动都适用、常帮上的才写进项目根目录的 AGENTS.md（每次对话都读，最贵，所以有上限）；推了还犯、错的做法是一条命令的转成钩子，跑之前直接拦。写好后原来的教训不再单条推，沉淀后又犯了可以恢复。',
        )}
      />
      {error && <p className="text-footnote text-danger">{error}</p>}
      {!view && !error && <p className="text-footnote text-subtle">{t('正在读取…')}</p>}
      {view && (
        <p className="flex flex-wrap gap-x-4 gap-y-1 text-footnote text-subtle">
          <span>
            {t('AGENTS.md 里面板那一段：{n}/{max} 条、{c}/{cmax} 字', {
              n: view.agents.rules,
              max: view.agents.maxRules,
              c: view.agents.chars,
              cmax: view.agents.maxChars,
            })}
          </span>
          <span>{t('项目技能 {n} 个', { n: view.skills.length })}</span>
        </p>
      )}
      {view && !view.groups.length && (
        <EmptyPanel size="sm">{t('现在没有要沉淀的教训：推得多、帮上过或推了还犯的教训会出现在这里')}</EmptyPanel>
      )}
      {view?.groups.map((g) => {
        const k = KIND[g.kind]
        const Icon = k.icon
        return (
          <Card key={g.key} className="flex flex-col gap-2 px-3.5 py-3" data-dest-group={g.kind}>
            <span className="flex items-center gap-2">
              <Icon className="h-4 w-4 shrink-0 text-accent-text" />
              <span className="min-w-0 flex-1 truncate text-body font-medium">{k.title(g)}</span>
              <span className="shrink-0 text-caption text-subtle">{t('{n} 条', { n: g.lessonIds.length })}</span>
            </span>
            <p className="text-footnote leading-relaxed text-subtle">{g.why}</p>
            <ul className="flex flex-col gap-1">
              {g.lessonIds.map((id) => (
                <li key={id} className="flex min-w-0 items-center gap-2 text-footnote">
                  <span className="min-w-0 flex-1 truncate">{titleOf(id)}</span>
                  {g.kind === 'hook' && (
                    <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => void hook(id)}>
                      {t('转成钩子')}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
            {g.kind !== 'hook' && (
              <Button
                size="sm"
                variant="secondary"
                className="self-end"
                disabled={!!busy}
                onClick={() =>
                  g.kind === 'stale'
                    ? onSection('lessons')
                    : setOpen({ kind: g.kind === 'skill' ? 'skill' : 'agents', group: g })
                }
              >
                {k.action()}
              </Button>
            )}
          </Card>
        )
      })}
      {!!view?.settled.length && (
        <section className="flex flex-col gap-2">
          <h3 className="text-footnote font-medium text-muted">{t('已沉淀')}</h3>
          <ul className="flex flex-col divide-y divide-line rounded-md border border-line">
            {view.settled.map((s) => (
              <li key={s.id} className="flex min-w-0 items-center gap-2 px-3 py-2 text-footnote">
                <span className="min-w-0 flex-1 truncate">{s.title}</span>
                <DestinationBadge to={s.to} regressed={s.regressed} />
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={!!busy}
                  title={t('不再算进技能 / AGENTS.md，回到单条推送')}
                  onClick={() => void act(`restore:${s.id}`, () => knowledgeApi.restore(project.id, s.id))}
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  {t('恢复单条推送')}
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {!!view?.skills.length && (
        <section className="flex flex-col gap-2">
          <h3 className="text-footnote font-medium text-muted">{t('项目技能')}</h3>
          <ul className="flex flex-col divide-y divide-line rounded-md border border-line">
            {view.skills.map((s) => (
              <li key={s.name} className="flex min-w-0 flex-col gap-0.5 px-3 py-2 text-footnote">
                <span className="flex min-w-0 items-center gap-2">
                  <Puzzle className="h-3.5 w-3.5 shrink-0 text-subtle" />
                  <span className="font-mono">{s.name}</span>
                  <span className="shrink-0 text-caption text-subtle">{t('{n} 条教训', { n: s.lessons.length })}</span>
                </span>
                <span className="text-subtle">{s.description}</span>
                <span className="truncate font-mono text-caption text-subtle">{s.file}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}
