import { useEffect, useRef, useState } from 'react'
import type { Project, ProjectInput } from '@shared/schema'
import type { Proposal } from '@shared/assist'
import { t } from '@shared/i18n'
import { api } from '@/lib/api'
import { useData, useNav } from '@/lib/data'
import { hasUnsaved } from '@/lib/nav/unsaved'
import { toast } from '@/lib/toast'
import type { AiSession, ApplyAi } from './project-draft'

/**
 * 新建项目时初始化开始以后换过目录：AGENTS.md 写在原来那个目录里，填进来会把现在这个也标成初始化过。
 * 项目已经建好的（projectId）不用比，创建时比过了（bindCreated），而且服务端会把路径改成规范写法
 */
export function checkInitDir(ai: AiSession, path: string) {
  const did = ai.projectId ? undefined : ai.subject?.path
  if (did !== undefined && did !== path.trim())
    throw new Error(t('这次初始化的是「{path}」，和新建项目里填的目录不一样，改回去再应用', { path: did }))
}

/**
 * 项目设置里那一个 AI 窗口的会话：在外壳手里，关掉设置时生成继续跑，结果按它是哪个项目的交回去。
 * 从 ProjectSettingsDialog.tsx 挪出。没初始化也能创建项目以后，初始化还在跑就点「创建」是常见走法，
 * 会话从「新建项目」变成跟着建好的项目走（projectId），归属的几条规则都收在这里。
 */
export function useAiSession({
  open,
  project,
  onOpenChange,
}: {
  open: boolean
  project?: Project
  onOpenChange: (open: boolean) => void
}) {
  const { projects, setProjects } = useData()
  const { openProject } = useNav()
  const [ai, setAi] = useState<AiSession | null>(null)
  // 交结果、绑项目都可能在好几分钟以后才执行，那时闭包里的还是开始时的值：一律读现在的
  const now = useRef({ ai, open, project, projects })
  now.current = { ai, open, project, projects }
  // Body 挂载时注册「把结果填进表单」；它没挂载（设置关着）时先排队，重新打开后补上
  const applyRef = useRef<ApplyAi | null>(null)
  const queued = useRef<Proposal[]>([])
  // 新建项目还没保存就关掉了设置：草稿留到下次打开，应用结果时接着用（不然目录、名称都没了）
  const stash = useRef<ProjectInput | null>(null)
  // 现在开着的设置里有没有没保存的内容（Body 每次渲染写进来）
  const dirty = useRef(false)

  const apply = (p: Proposal) => {
    // 会话期间项目已经建好：打开那个项目再应用。按新建项目打开会再建一个同名的
    if (ai?.projectId && project?.id !== ai.projectId) {
      // 正开着别的项目的设置：换过去会把没保存的内容丢掉（草稿看 dirty，里面单独保存的表单看 hasUnsaved）。
      // 报错留在 AI 窗口里，处理完再点一次就行
      if (open && (dirty.current || hasUnsaved())) throw new Error(t('还有没保存的修改，先保存或取消再应用'))
      queued.current.push(p)
      openProject(ai.projectId, 'init')
      return
    }
    if (applyRef.current) {
      applyRef.current(p)
      return
    }
    // 设置关着：目录对不上的现在就说，等重新打开再发现时 AI 窗口已经关了，结果没法再应用
    if (ai && p.kind === 'project') checkInitDir(ai, stash.current?.path ?? '')
    queued.current.push(p)
    if (!open) onOpenChange(true)
  }

  // 项目对话里做完的结果：这个项目的设置开着就直接填进草稿；关着（或开的是别的项目）就把推荐记进项目，
  // 下次打开「AI 初始化」页能直接应用。不自动弹出设置，也不会填进别的项目
  const deliver = (projectId: string, p: Proposal) => {
    const cur = now.current
    if (cur.open && applyRef.current && cur.project?.id === projectId) return applyRef.current(p)
    if (p.kind !== 'project' || !cur.projects.some((x) => x.id === projectId)) return
    // 只写初始化的结果：初始化对话可能跑好几分钟，这里手里的项目还是开始那时的，
    // 整份写回会把用户这期间应用的推荐（名称、简介、测试步骤……）覆盖回旧值
    void api
      .saveProjectInitResult(projectId, { initResult: p })
      .then((saved) => setProjects((ps) => ps.map((x) => (x.id === saved.id ? saved : x))))
      .catch((e) => toast.error((e as Error).message))
  }

  // 换了项目就不再沿用上一份会话（AssistDialog 卸载时会停掉还在跑的生成）
  const pid = useRef(project?.id)
  useEffect(() => {
    if (pid.current === project?.id) return
    pid.current = project?.id
    // 会话已经跟着建好的项目走：打开哪个项目的设置都让它跑完，结果按 projectId 交回去
    if (ai?.projectId) return
    setAi(null)
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [project?.id])
  // 它的项目被删掉了（设置里删、侧栏删都算）：停下来，别接着往那个目录写，结果也没有地方可填
  const gone = !!ai?.projectId && !projects.some((x) => x.id === ai.projectId)
  useEffect(() => {
    if (gone) setAi(null)
  }, [gone])
  useEffect(() => {
    if (!ai) stash.current = null
  }, [ai])

  // 会话跟着别的项目走时，这个项目的表单不当成自己的：不转圈、不留草稿、不改它的归属
  const mine = !ai?.projectId || ai.projectId === project?.id ? ai : null
  // 只有一个 AI 窗口：已经有会话时不能直接换成新的，窗口里跑着的还是原来那个，新的不会开始、结果还会填错地方
  const startAi = (s: AiSession) => {
    const cur = now.current.ai
    if (cur) toast.info(t('「{title}」的窗口还开着，先应用或关掉它再开始', { title: cur.title }))
    else setAi(s)
  }
  /** 新建的项目保存好了：会话跟着它走。初始化开始以后换过目录的，在做的是原来那个目录，不能算到这个项目头上 */
  const bindCreated = (id: string, path: string) => {
    const cur = now.current.ai
    if (!cur || cur.projectId) return
    if (cur.kind === 'project' && cur.subject?.path !== path) {
      setAi(null)
      toast.info(t('创建前换过目录，原来那个目录的 AI 初始化已停止'))
    } else setAi({ ...cur, projectId: id })
  }

  return { ai, mine, startAi, closeAi: () => setAi(null), apply, deliver, bindCreated, applyRef, queued, stash, dirty }
}
