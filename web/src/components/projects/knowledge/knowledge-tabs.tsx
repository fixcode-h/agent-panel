import { GraduationCap, Inbox, Layers, Lightbulb, Waypoints, type LucideIcon } from 'lucide-react'
import type { Project } from '@shared/schema'
import { t } from '@shared/i18n'
import { TabBar, TabItem } from '@/components/ui/tab-bar'

/**
 * 项目设置的「知识」（2026-11-28）：以前教训、经验、候选、提炼是左栏四项，现在合成一项、页内用页签切。
 * 页签按注册表排，加一页只在这里加一行；节的键沿用原来的（lessons、experience……），旧链接 openProject(id, 'lessons') 照样能打开
 */
export interface KnowledgeTab {
  key: string
  label: () => string
  icon: LucideIcon
  /** 什么时候有这一页：any 新建项目也有；project 存过的项目；path 有目录的项目 */
  needs: 'any' | 'project' | 'path'
}

export const KNOWLEDGE_TABS: KnowledgeTab[] = [
  { key: 'lessons', label: () => t('教训'), icon: GraduationCap, needs: 'any' },
  { key: 'experience', label: () => t('经验'), icon: Lightbulb, needs: 'path' },
  { key: 'candidates', label: () => t('候选'), icon: Inbox, needs: 'project' },
  { key: 'destinations', label: () => t('去处'), icon: Waypoints, needs: 'project' },
  { key: 'distill', label: () => t('提炼'), icon: Layers, needs: 'project' },
]

export const isKnowledgeSection = (s: string) => KNOWLEDGE_TABS.some((x) => x.key === s)

const shown = (tab: KnowledgeTab, project?: Project) =>
  tab.needs === 'any' || (tab.needs === 'project' ? !!project : !!project?.path)

/** 这个项目能看到的页签（新建项目只有教训，没设目录的没有经验） */
export const projectKnowledgeTabs = (project?: Project) => KNOWLEDGE_TABS.filter((x) => shown(x, project))

/** 设置 →「知识」（全局）的页签：全局只有教训和经验的开关，候选、去处、提炼都是按项目的 */
export const GLOBAL_KNOWLEDGE_TABS: Pick<KnowledgeTab, 'key' | 'label' | 'icon'>[] = [
  { key: 'lessons', label: () => t('教训'), icon: GraduationCap },
  { key: 'experience', label: () => t('经验'), icon: Lightbulb },
]

/**
 * 「知识」页顶上的页签条：项目设置、侧栏「知识」整页、设置里的全局「知识」共用，
 * 三处页签的样子和切换一致，只是页签清单不同
 */
export function KnowledgeTabBar({
  tabs,
  section,
  onSection,
  className = '-mt-1 mb-1',
}: {
  tabs: Pick<KnowledgeTab, 'key' | 'label' | 'icon'>[]
  section: string
  onSection: (s: string) => void
  className?: string
}) {
  return (
    <TabBar variant="underline" label={t('知识页签')} className={className}>
      {tabs.map((x) => {
        const Icon = x.icon
        return (
          <TabItem
            key={x.key}
            active={section === x.key}
            onSelect={() => onSection(x.key)}
            icon={<Icon className="h-3.5 w-3.5" />}
          >
            {x.label()}
          </TabItem>
        )
      })}
    </TabBar>
  )
}
