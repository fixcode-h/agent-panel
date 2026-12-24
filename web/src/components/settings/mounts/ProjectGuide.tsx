import { useState } from 'react'
import { ArrowRight, Check, Loader2 } from 'lucide-react'
import { mountsContract as K } from '@shared/api-contract/mounts'
import { SHARED_DOC } from '@shared/docs'
import { t } from '@shared/i18n'
import type { ProjectGuide } from '@shared/mounts/project-guide'
import { api } from '@/lib/api'
import { call } from '@/lib/api/call'
import { useResource } from '@/lib/api/use-resource'
import { useData, useNav } from '@/lib/data'
import { toast, toastSaved } from '@/lib/toast'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { ConfirmDialog } from '@/components/ui/dialog'
import { openMenuAt } from '@/components/ui/item-menu'
import { Modal } from '@/components/ui/modal'
import { StatusPill } from '@/components/ui/status-pill'
import type { ProjectDocsState } from '@/components/projects/settings/use-project-docs'

/**
 * 项目设置「能力」页右栏的「项目指路」（ADR 0115）：在项目的 AGENTS.md 里写一小段，告诉 Agent 这个项目里什么事用什么工具。
 * 和这一页别的开关不一样，它写的是项目里的文件、会提交给整个组：点了马上写，不等下面的「确认」，写之前先给看内容
 */
export function ProjectGuideCard({ projectId, docs }: { projectId: string; docs: ProjectDocsState }) {
  const { data, error, set } = useResource<ProjectGuide>(() => call(K.projectGuide, { query: { projectId } }), {
    deps: [projectId],
  })
  const [open, setOpen] = useState<'look' | 'drop' | null>(null)
  const [busy, setBusy] = useState(false)
  // 说明文件页里 AGENTS.md 改了还没存：这时写进去，之后点「保存」又会被那份草稿盖掉
  const draft = docs.isChanged([SHARED_DOC])

  const run = async (on: boolean) => {
    if (!data) return
    setBusy(true)
    try {
      // 页面上已经给看过要写的内容、问过要不要撤，改过的照做
      const next = await call(K.setProjectGuide, { body: { projectId, on, force: data.state === 'changed' } })
      set(next)
      toastSaved(
        on ? t('已写进 {file}', { file: next.file }) : t('已从 {file} 撤掉', { file: next.file }),
        next.untracked,
      )
      await reloadDoc(projectId, docs)
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
      setOpen(null)
    }
  }
  if (error)
    return (
      <Card padding="md" className="flex flex-col gap-2">
        <h4 className="text-body font-semibold">{t('项目指路')}</h4>
        <p className="text-footnote leading-relaxed break-words text-warning">{error.message}</p>
      </Card>
    )
  // 没什么可指的（不是 UE、没有 Lua、不归 P4 管）就不占地方；以前写过的还要能撤
  if (!data || (!data.text && data.state === 'none')) return null
  const { state } = data
  return (
    <Card padding="md" data-project-guide={state} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="text-body font-semibold">{t('项目指路')}</h4>
        {state === 'ours' && <StatusPill tone="ok">{t('写着')}</StatusPill>}
        {state === 'changed' && <StatusPill tone="wait">{t('和现在的不一样')}</StatusPill>}
      </div>
      <p className="text-footnote leading-relaxed text-subtle">
        {state === 'none'
          ? t(
              '在项目的 AGENTS.md 末尾加一小段，告诉 Agent 这个项目里什么事用什么工具。提交以后整个组都有，不开面板也管用。',
            )
          : state === 'ours'
            ? t('项目的 AGENTS.md 里写着这个项目里什么事用什么工具。提交以后整个组都有。')
            : t('项目的 AGENTS.md 里有这一段，但被改过，或者是以前写的、已经过时。')}
      </p>
      {data.note && (
        <p className="text-footnote leading-relaxed break-words whitespace-pre-line text-warning">{data.note}</p>
      )}
      {draft && (
        <p className="text-footnote leading-relaxed text-warning">
          {t('AGENTS.md 还有没保存的修改，先保存或撤销再来。')}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {data.text && !data.broken && (
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => setOpen('look')}>
            {state === 'none' ? t('看看写什么') : state === 'ours' ? t('看内容') : t('换成现在的')}
          </Button>
        )}
        {state !== 'none' && !data.broken && (
          <Button size="sm" variant="ghost" disabled={busy || draft} onClick={() => setOpen('drop')}>
            {t('撤掉')}
          </Button>
        )}
      </div>
      <GuideDialog
        guide={data}
        open={open === 'look'}
        busy={busy}
        draft={draft}
        fresh={!docs.hasDoc([SHARED_DOC])}
        onWrite={() => void run(true)}
        onClose={() => setOpen(null)}
      />
      <ConfirmDialog
        open={open === 'drop'}
        title={t('撤掉项目指路？')}
        description={
          state === 'changed'
            ? t('AGENTS.md 里这一段会整段删掉，包括在里面改过的。别的内容一个字不动。')
            : t('AGENTS.md 里这一段会删掉，别的内容一个字不动。')
        }
        confirmText={t('撤掉')}
        onConfirm={() => run(false)}
        onOpenChange={(v) => !v && setOpen(null)}
      />
    </Card>
  )
}

/** 项目设置里还开着 AGENTS.md 的内容：换成写完以后的，不然那一页看着没变，存一次又写回旧的 */
async function reloadDoc(projectId: string, docs: ProjectDocsState) {
  // 走到这里时那份草稿和文件是一样的（改过没存的不让写），留着反而会被当成改动
  docs.setDocDrafts(({ [SHARED_DOC]: _, ...rest }) => rest)
  docs.setDocs(await api.projectDocs(projectId))
}

/** 写之前给看的内容；写着的时候只看 */
function GuideDialog({
  guide,
  open,
  busy,
  draft,
  fresh,
  onWrite,
  onClose,
}: {
  guide: ProjectGuide
  open: boolean
  busy: boolean
  draft: boolean
  /** 项目里还没有 AGENTS.md */
  fresh: boolean
  onWrite: () => void
  onClose: () => void
}) {
  const write = guide.state !== 'ours'
  return (
    <Modal
      open={open}
      onOpenChange={(v) => !v && onClose()}
      size="lg"
      stacked
      title={t('项目指路')}
      footer={
        write && (
          <>
            <Button variant="ghost" className="ml-auto" onClick={onClose}>
              {t('取消')}
            </Button>
            <Button disabled={busy || draft} onClick={onWrite}>
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
              {guide.state === 'none' ? t('写进 AGENTS.md') : t('换成现在的')}
            </Button>
          </>
        )
      }
    >
      <div className="flex flex-col gap-3">
        <p className="text-body leading-relaxed text-subtle">
          {!write
            ? t('{file} 里现在写着：', { file: guide.file })
            : fresh
              ? t('项目里还没有 AGENTS.md：会新建 {file}，里面只有这一段，随时能撤掉。', { file: guide.file })
              : guide.state === 'none'
                ? t('会接在 {file} 的末尾，别的内容一个字不动，随时能撤掉。', { file: guide.file })
                : t('{file} 里那一段会整段换成下面这样，在里面改过的会丢掉。别的内容一个字不动。', {
                    file: guide.file,
                  })}
        </p>
        <pre className="rounded-lg bg-sel/60 p-3.5 font-mono text-footnote leading-relaxed break-words whitespace-pre-wrap">
          {guide.text}
        </pre>
        {write && (
          <p className="text-footnote leading-relaxed text-subtle">
            {t('点了马上写进文件，不等项目设置下面的「确认」。P4 里的会先签出。这段是给 Agent 看的，所以只有中文。')}
          </p>
        )}
      </div>
    </Modal>
  )
}

/** 挂载页上跳到某个项目「能力」页的入口 */
export function GuideJump() {
  const { projects } = useData()
  const { closeSettings, openProject } = useNav()
  const list = projects.filter((p) => p.path)
  if (!list.length) return null
  const go = (id: string) => {
    closeSettings()
    openProject(id, 'caps')
  }
  return (
    <p className="pt-2.5 pl-1 text-footnote leading-relaxed text-subtle">
      {t('想让整个组的 Agent 都知道一个项目里什么事用什么工具：在它的 AGENTS.md 里写一段指路。')}{' '}
      <Button
        variant="link"
        className="align-baseline"
        onClick={(e) =>
          list.length === 1
            ? go(list[0].id)
            : openMenuAt(
                e.currentTarget,
                list.map((p) => ({ label: p.name, onClick: () => go(p.id) })),
              )
        }
      >
        {list.length === 1 ? t('去「{name}」的能力页', { name: list[0].name }) : t('选一个项目')}
        <ArrowRight className="h-3 w-3" />
      </Button>
    </p>
  )
}
