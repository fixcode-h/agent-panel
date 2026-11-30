import type { CliDefinition } from '@shared/clis'
import { GlobalLessonsSection } from '@/components/projects/Lessons'
import { GLOBAL_KNOWLEDGE_TABS, KnowledgeTabBar } from '@/components/projects/knowledge/knowledge-tabs'
import type { CliDraft } from './CliSection'
import { ExperienceSection } from './ExperienceSection'
import { PageTabs } from './section-nav'

/**
 * 设置 →「知识」（2026-11-30）：以前「经验」「教训」是左栏两项，和项目设置的「知识」长得不一样；
 * 现在合成一项，用同一个页签条（knowledge-tabs.tsx），全局教训也有搜索和按标签分页（lesson-list.tsx）。
 * 页签就是节 id（settings-sections.ts 的 KNOWLEDGE_SECTIONS）：旧入口 openSettings('experience')、设置搜索点中经验的开关都直接落到经验页签
 */
export function KnowledgeSettingsSection({
  tab,
  onTab,
  clis,
  drafts,
  isReady,
}: {
  tab: string
  onTab: (tab: string) => void
  clis: CliDefinition[]
  drafts: Record<string, CliDraft>
  isReady: (id: string) => boolean
}) {
  const cur = GLOBAL_KNOWLEDGE_TABS.some((x) => x.key === tab) ? tab : 'lessons'
  return (
    <div className="flex flex-col gap-4" data-knowledge-tab={cur}>
      {/* 页签放到标题下的槽里，排在小节导航上面（section-nav.tsx 的 PageTabs），和「Agent 工具」一样 */}
      <PageTabs>
        <KnowledgeTabBar tabs={GLOBAL_KNOWLEDGE_TABS} section={cur} onSection={onTab} className="mb-4 px-5 md:px-9" />
      </PageTabs>
      {cur === 'experience' ? (
        <ExperienceSection clis={clis} drafts={drafts} isReady={isReady} />
      ) : (
        <GlobalLessonsSection />
      )}
    </div>
  )
}
