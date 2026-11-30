import { useEffect, useMemo, useState } from 'react'
import type { Project, ProjectInput } from '@shared/schema'
import { t } from '@shared/i18n'
import { api } from '@/lib/api'
import { useData } from '@/lib/data'
import { toast } from '@/lib/toast'
import { toInput, type SetField } from '../settings/project-draft'

/**
 * 侧栏「知识」整页（不在项目设置弹窗里）的草稿：只有「知识」里要点保存的两样——教训列表和「随仓库存」。
 * 和项目设置一样改完点保存才写；没改的时候跟着项目走（对话里角色新记的教训马上出现）。
 * 保存时以最新的项目为底、只换这两样，期间角色新记的教训（草稿里没有、开始编辑时也没有）一起留下
 */
export function useKnowledgeDraft(project: Project) {
  const { setProjects } = useData()
  const [draft, setDraft] = useState<ProjectInput>(() => toInput(project))
  const [saving, setSaving] = useState(false)
  const dirty = useMemo(
    () =>
      draft.knowledgeInRepo !== project.knowledgeInRepo ||
      JSON.stringify(draft.lessons) !== JSON.stringify(project.lessons),
    [draft, project],
  )
  // 开始编辑时已有的教训：保存时据此分出「编辑期间别处新记的」
  const [base, setBase] = useState(() => new Set(project.lessons.map((l) => l.id)))
  // 没改的时候项目在别处变了（角色记了教训、项目设置里改了）就换成最新的
  useEffect(() => {
    if (dirty) return
    setDraft(toInput(project))
    setBase(new Set(project.lessons.map((l) => l.id)))
    // 只跟着项目的版本走；dirty 变化不该把草稿重置
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [project.updatedAt])
  const set: SetField = (k, v) => setDraft((d) => ({ ...d, [k]: v }))
  const reset = () => {
    setDraft(toInput(project))
    setBase(new Set(project.lessons.map((l) => l.id)))
  }
  const invalid = draft.lessons.some((l) => !l.title.trim())
  const save = async () => {
    if (saving || invalid) return
    setSaving(true)
    try {
      const inDraft = new Set(draft.lessons.map((l) => l.id))
      const fresh = project.lessons.filter((l) => !base.has(l.id) && !inDraft.has(l.id))
      const input = {
        ...toInput(project),
        lessons: [...draft.lessons, ...fresh],
        knowledgeInRepo: draft.knowledgeInRepo,
      }
      const saved = await api.updateProject(project.id, input, project.updatedAt)
      setProjects((ps) => ps.map((p) => (p.id === saved.id ? saved : p)))
      setDraft(toInput(saved))
      setBase(new Set(saved.lessons.map((l) => l.id)))
      toast.success(t('已保存'))
    } catch (e) {
      const err = e as Error & { status?: number }
      // 409：项目在别处被改过。刷新列表拿到最新版本，草稿里的编辑保留，再点一次保存就行
      if (err.status === 409) {
        await api
          .projects()
          .then(setProjects)
          .catch(() => {})
        toast.error(t('项目在别处被修改过，已刷新，请再点一次「保存」'))
      } else toast.error(err.message)
    } finally {
      setSaving(false)
    }
  }
  return { draft, setDraft, set, dirty, invalid, saving, save, reset }
}
