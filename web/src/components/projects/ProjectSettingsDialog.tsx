import { useMemo, useState } from 'react'
import { FolderCog } from 'lucide-react'
import type { Project, ProjectInput } from '@shared/schema'
import { DEFAULT_FILE_FORMAT } from '@shared/schema'
import { derivedParams } from '@shared/agents/params'
import { AssistDialog } from '@/components/assist/LazyAssistDialog'
import { useData } from '@/lib/data'
import { useUnsaved } from '@/lib/nav/unsaved'
import { projectChecks } from '@/lib/readiness'
import { Modal, ModalHeader } from '@/components/ui/modal'
import { dialogScrollClass } from '@/components/ui/dialog'
import { ReadinessCard } from '@/components/layout/ReadinessCard'
import { useDirInfo } from './DirPicker'
import { t } from '@shared/i18n'
import { GENERAL_NAME } from '@shared/builtin/workflows'
import { cn } from '@/lib/utils'
import { ProjectInitPanel } from './ProjectInitPanel'
import {
  blank,
  folderName,
  draftChanged,
  toInput,
  type AiSession,
  type SetDraft,
  type Vcs,
} from './settings/project-draft'
import { useDirInit, useDirVcs, useDraftStash, useFreshLessons } from './settings/use-project-draft'
import { useProjectDocs } from './settings/use-project-docs'
import { useProjectInit } from './settings/use-project-init'
import { useProjectSave } from './settings/use-project-save'
import { dirReady, saveHint } from './settings/save-hint'
import { useApplyAi } from './settings/use-apply-ai'
import { useAiSession } from './settings/use-ai-session'
import { ProjectSettingsNav } from './settings/ProjectSettingsNav'
import { ProjectSettingsFooter } from './settings/ProjectSettingsFooter'
import { GeneralPage } from './settings/GeneralPage'
import { RolesPage } from './settings/RolesPage'
import { WorkflowsPage } from './settings/WorkflowsPage'
import { TestsPage } from './settings/TestsPage'
import { KnowledgeSection } from './knowledge/KnowledgeSection'
import { isKnowledgeSection } from './knowledge/knowledge-tabs'
import { PluginSectionPage } from './settings/PluginSectionPage'
import { DocsPane } from './settings/DocsPages'
import { CapabilitiesPage } from './caps/CapabilitiesPage'
import { useCapsDraft } from './caps/use-caps-draft'

const projectDialogTitle = (project?: Project) =>
  project ? t('项目设置 · {name}', { name: project.name }) : t('新建项目')

/**
 * 项目设置弹窗：改完点「确认」才保存，「取消」放弃改动。
 * 没有 project 时是新建项目，确认后创建并打开它。
 */
export function ProjectSettingsDialog({
  open,
  project,
  section,
  item,
  onOpenChange,
}: {
  open: boolean
  project?: Project
  /** 打开时先显示哪一栏（例如项目首页点教训时直接到「教训」） */
  section?: string
  /** 那一栏里要展开的条目 */
  item?: string
  onOpenChange: (open: boolean) => void
}) {
  const { workflows, agents } = useData()
  // AI 会话放在外壳：关掉项目设置时 AssistDialog 不卸载，生成继续跑，最小化的浮条留在屏幕上
  const session = useAiSession({ open, project, onOpenChange })
  const { ai } = session
  const aiWorkflow = ai?.workflowId ? workflows.find((w) => w.id === ai.workflowId) : undefined
  return (
    <>
      <Modal
        open={open}
        onOpenChange={onOpenChange}
        title={null}
        size="xl"
        bare
        className="h-[min(800px,calc(100dvh-3.75rem))] max-w-[1120px]"
      >
        {open && (
          <Body
            key={project?.id ?? 'new'}
            project={project}
            initialSection={section}
            item={item}
            session={session}
            onClose={() => onOpenChange(false)}
          />
        )}
      </Modal>
      {/* 放在设置弹窗外面：关掉设置不会连带卸载它，生成和浮条都留着 */}
      {ai && (
        <AssistDialog
          open={!!ai}
          onOpenChange={(o) => !o && session.closeAi()}
          kind={ai.kind}
          projectId={ai.projectId ?? project?.id ?? ''}
          subject={ai.subject}
          title={ai.title}
          autoStart={ai.start}
          paramAgentId={ai.agentId}
          paramSpec={aiWorkflow ? derivedParams(aiWorkflow, agents) : undefined}
          target={aiWorkflow}
          onApply={session.apply}
        />
      )}
    </>
  )
}

function Body({
  project,
  initialSection,
  item,
  session,
  onClose,
}: {
  project?: Project
  initialSection?: string
  item?: string
  /** AI 会话（外壳持有，关掉设置也不丢，见 useAiSession） */
  session: ReturnType<typeof useAiSession>
  onClose: () => void
}) {
  const { projectCategories, setProjects, workflows, agents, clis, settings } = useData()
  const { mine: ai, startAi: onAssist, deliver, bindCreated: onCreated, applyRef, queued, stash, dirty } = session
  const [draft, setDraft] = useState<ProjectInput>(() =>
    project
      ? toInput(project)
      : (stash.current ??
          // 新项目默认用协调 Agent；用户可以在下面改成「无」或别的 Agent
          { ...blank, defaultAgentId: agents.find((a) => a.origin === 'builtin:orchestrator')?.id ?? '' }),
  )
  // 「禁止子对话执行」、cherry-pick 目标和「文档根」都按目录的版本控制判断（见 useDirVcs）
  const vcs = useDirVcs(draft.path)
  // 新建项目时 AI 会话还在跑就关掉了：草稿留给下次打开
  const { created, keep } = useDraftStash({ project, ai, stash, draft })
  // 打开时把角色在对话里新记的教训补进草稿（见 useFreshLessons）
  useFreshLessons(project, setProjects, setDraft)
  const set = <K extends keyof ProjectInput>(k: K, v: ProjectInput[K]) => setDraft((d) => ({ ...d, [k]: v }))
  // 名称没填，或者名称就是原来的文件夹名时，换目录后名称跟着变成新的文件夹名；手动改过的名称不动
  const pickDir = (path: string) =>
    setDraft((d) => {
      const name = d.name.trim()
      const follow = !name || name === folderName(d.path) || (!project && name === t('新项目'))
      return { ...d, path, name: follow && folderName(path) ? folderName(path) : d.name }
    })
  const dir = useDirInfo(draft.path)
  const [dirInit, setDirInit] = useDirInit(dir, draft.initializedAt, setDraft)
  const category = projectCategories.find((c) => c.id === draft.categoryId)
  const inherited = workflows.find((w) => w.id === category?.workflowId)
  const own = workflows.find((w) => w.id === draft.workflowId)
  // 没有单独指定时落到「通用项目」（服务端也是这么解析的），表单上显示实际会用的那个
  const general =
    workflows.find((w) => w.origin === 'builtin:project-general') ?? workflows.find((w) => w.name === GENERAL_NAME)
  const active = own ?? inherited ?? general
  // 没单独选工作流时跟随分类的默认工作流；分类也没有就用「通用项目」，保存时写进去（服务端要求有默认工作流）。
  // 初始化推荐的默认工作流和这个回退一致时「全部应用」没东西可点，不能因此一直存不了
  const valid = !!draft.name.trim() && !!active && dirReady(!project, draft.path, dir)
  const checks = projectChecks(draft, dir, own ?? inherited ?? general, agents, { clis, settings })
  // 项目没单独设置时跟随全局的格式
  const globalFormat = settings?.fileFormat ?? DEFAULT_FILE_FORMAT

  // 左边的菜单：常规、通用的项目说明、各个 CLI 读的说明文件
  // 原来的「Skill」「MCP」两页合成了「能力」（项目目录里的技能、MCP 配置挪到项目工具的「技能与 MCP」页），旧链接落到「能力」
  const [section, setSection] = useState(() => {
    const s = initialSection || 'general'
    return s === 'skills' || s === 'mcp' ? 'caps' : s
  })
  const caps = useCapsDraft({ project, draft, setDraft })
  const docs = useProjectDocs(project, draft.path)
  const changed = useMemo(() => !!project && draftChanged(draft, project), [draft, project])
  useUnsaved(changed || docs.changedDocs.length > 0)
  // 新建的填过目录就算：别的项目的 AI 结果要应用时，换过去前先看它
  dirty.current = project ? changed || docs.changedDocs.length > 0 : !!draft.path.trim()
  const initFlow = useProjectInit({
    project,
    draft,
    setDraft,
    workflows,
    initialSection,
    item,
    onAssist,
    deliver,
    setDirInit,
    setSection,
    setDocs: docs.setDocs,
  })
  // 点了「AI 初始化」还在扫目录、会话没开起来时先别创建：建好以后才开的会话不知道跟着哪个项目走
  const ready = valid && !(!project && initFlow.analyzing)
  const save = useProjectSave({
    project,
    draft,
    setDraft,
    valid: ready,
    init: initFlow.init,
    inherited,
    general,
    changedDocs: docs.changedDocs,
    created,
    keep,
    stash,
    onCreated,
    onClose,
  })
  useApplyAi({
    ai,
    path: draft.path,
    activeId: active?.id,
    workflows,
    agents,
    setDraft,
    set,
    acceptInit: initFlow.acceptInit,
    applyRef,
    queued,
  })

  return (
    <>
      <ModalHeader icon={FolderCog} title={projectDialogTitle(project)} />

      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <ProjectSettingsNav
          section={section}
          onSection={setSection}
          project={project}
          draft={draft}
          docs={docs}
          capRows={caps.probe.rows ?? []}
        />
        {section === 'caps' ? (
          <CapabilitiesPage
            isNew={!project}
            projectId={project?.id}
            draft={draft}
            setDraft={setDraft}
            probe={caps.probe}
            recommended={caps.recommended}
            docs={docs}
            onSection={setSection}
          />
        ) : section === 'doc' || section.startsWith('cli:') ? (
          <DocsPane section={section} project={project} draft={draft} set={set} docs={docs} />
        ) : (
          <form
            id="project-settings"
            onSubmit={(e) => {
              e.preventDefault()
              void save.confirm()
            }}
            className={cn(dialogScrollClass, 'gap-7 md:flex-row')}
          >
            {section === 'init' ? (
              <ProjectInitPanel
                draft={draft}
                setDraft={setDraft}
                result={initFlow.init}
                workflows={workflows}
                activeId={active?.id ?? ''}
                fallbackId={initFlow.initFallbackId}
                fromDir={dirInit}
                globalFormat={globalFormat}
                canStart={!!draft.path.trim()}
                starting={initFlow.analyzing || ai?.kind === 'project'}
                signals={initFlow.signals}
                onStart={() => void initFlow.startInit()}
              />
            ) : (
              <FormPage
                section={section}
                onSection={setSection}
                project={project}
                item={item}
                draft={draft}
                setDraft={setDraft}
                set={set}
                vcs={vcs}
                wf={{ own, inherited, general, active }}
                onAssist={onAssist}
                general={{
                  pickDir,
                  dir,
                  globalFormat,
                  analyzing: initFlow.analyzing || ai?.kind === 'project',
                  onStartInit: () => void initFlow.startInit(),
                }}
              />
            )}
            {section === 'general' && (
              <aside className="flex shrink-0 flex-col gap-4 md:w-[260px]">
                <ReadinessCard checks={checks} />
              </aside>
            )}
          </form>
        )}
      </div>

      <ProjectSettingsFooter
        project={project}
        save={save}
        valid={ready}
        hint={saveHint({
          isNew: !project,
          name: draft.name,
          path: draft.path,
          dir,
          hasWorkflow: !!active,
          // 正在初始化的也不提醒
          initialized: !!draft.initializedAt || !!dir?.initialized || ai?.kind === 'project',
        })}
        changedDocs={docs.changedDocs.length}
        onSection={setSection}
        onClose={onClose}
      />
    </>
  )
}

/** 表单里的各页（「AI 初始化」除外）：每页只拿自己那几项草稿和要用的东西 */
function FormPage({
  section,
  onSection,
  project,
  item,
  draft,
  setDraft,
  set,
  vcs,
  wf,
  onAssist,
  general,
}: {
  section: string
  onSection: (s: string) => void
  project?: Project
  item?: string
  draft: ProjectInput
  setDraft: SetDraft
  set: <K extends keyof ProjectInput>(k: K, v: ProjectInput[K]) => void
  vcs: Vcs
  /** 默认工作流的几种来源（见 Body） */
  wf: Pick<Parameters<typeof WorkflowsPage>[0], 'own' | 'inherited' | 'general' | 'active'>
  onAssist: (s: AiSession) => void
  /** 只有「常规」页用的 */
  general: Pick<Parameters<typeof GeneralPage>[0], 'pickDir' | 'dir' | 'globalFormat' | 'analyzing' | 'onStartInit'>
}) {
  if (section === 'roles') return <RolesPage project={project} draft={draft} setDraft={setDraft} vcs={vcs} />
  if (section === 'workflows')
    return <WorkflowsPage draft={draft} setDraft={setDraft} set={set} vcs={vcs} {...wf} onAssist={onAssist} />
  if (section.startsWith('plugin:'))
    return <PluginSectionPage section={section} project={project} draft={draft} set={set} dir={general.dir} />
  // 知识：教训、经验、候选、去处、提炼合成一项，页内页签切（knowledge/knowledge-tabs.tsx）
  if (isKnowledgeSection(section))
    return (
      <KnowledgeSection
        section={section}
        onSection={onSection}
        project={project}
        draft={draft}
        setDraft={setDraft}
        set={set}
        item={item}
      />
    )
  if (section === 'tests')
    return <TestsPage projectId={project?.id} draft={draft} set={set} gitRepo={vcs === 'git'} onAssist={onAssist} />
  return <GeneralPage project={project} draft={draft} set={set} vcs={vcs} item={item} {...general} />
}
