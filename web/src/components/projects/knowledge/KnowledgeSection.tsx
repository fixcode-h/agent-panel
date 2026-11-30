import type { Project, ProjectInput } from '@shared/schema'
import { useData } from '@/lib/data'
import { ExperiencePage, LessonsPage } from '../settings/RecordPages'
import type { SetDraft, SetField } from '../settings/project-draft'
import { CandidatesPage } from './CandidatesPage'
import { DestinationsPage } from './DestinationsPage'
import { DistillPage } from './DistillPage'
import { KnowledgeTabBar, projectKnowledgeTabs } from './knowledge-tabs'

/**
 * 项目设置 →「知识」：顶上页签，下面是选中的那一页。
 * 去处页直接改服务端的教训（标成已沉淀、恢复单条推送），写完把返回的教训换进草稿：
 * 不然随后点「确认」时草稿里的旧状态会把刚标的已沉淀整份盖回去
 */
export function KnowledgeSection({
  section,
  onSection,
  project,
  draft,
  setDraft,
  set,
  item,
}: {
  section: string
  onSection: (s: string) => void
  project?: Project
  draft: ProjectInput
  setDraft: SetDraft
  set: SetField
  item?: string
}) {
  const { setProjects } = useData()
  const onSaved = (p: Project) => {
    setProjects((ps) => ps.map((x) => (x.id === p.id ? p : x)))
    const fresh = new Map(p.lessons.map((l) => [l.id, l]))
    setDraft((d) => ({ ...d, lessons: d.lessons.map((l) => fresh.get(l.id) ?? l) }))
  }
  const page =
    section === 'experience' && project ? (
      <ExperiencePage project={project} item={item} />
    ) : section === 'candidates' && project ? (
      <CandidatesPage project={project} />
    ) : section === 'destinations' && project ? (
      <DestinationsPage project={project} onSaved={onSaved} onSection={onSection} />
    ) : section === 'distill' && project ? (
      <DistillPage project={project} />
    ) : (
      <LessonsPage project={project} draft={draft} set={set} item={item} />
    )
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-4">
      <KnowledgeTabBar tabs={projectKnowledgeTabs(project)} section={section} onSection={onSection} />
      {page}
    </div>
  )
}
