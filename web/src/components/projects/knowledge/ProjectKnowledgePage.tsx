import { useState } from 'react'
import { Settings2 } from 'lucide-react'
import type { Project } from '@shared/schema'
import { t } from '@shared/i18n'
import { useNav } from '@/lib/data'
import { Button } from '@/components/ui/button'
import { UnsavedBar } from '@/components/ui/unsaved-bar'
import { PageFrame } from '@/components/library/parts'
import { FindInHistory } from './history/FindInHistory'
import { KnowledgeSection } from './KnowledgeSection'
import { useKnowledgeDraft } from './use-knowledge-draft'

/**
 * 项目工具里的「知识」（#/projects/<id>/experience）：和项目设置 →「知识」是同一个组件（KnowledgeSection），
 * 教训、经验、候选、去处、提炼几个页签一样，只是放在右边的整页里、不弹项目设置。
 * 以前这里只有「经验」一页（叫「经验与文档」），和项目设置里的不一样（2026-11-30 用户指出后统一）
 */
export function ProjectKnowledgePage({ project }: { project: Project }) {
  const { openProject } = useNav()
  const [section, setSection] = useState('lessons')
  const k = useKnowledgeDraft(project)
  return (
    <PageFrame
      align="left"
      title={t('知识 · {name}', { name: project.name })}
      intro={t('教训管防错，经验管提速。和项目设置里的「知识」是同一个页面、同一份数据，改哪边都一样。')}
      actions={
        <>
          <FindInHistory project={project.id} />
          <Button variant="secondary" onClick={() => openProject(project.id, section)}>
            <Settings2 className="h-4 w-4" />
            {t('在项目设置里打开')}
          </Button>
        </>
      }
    >
      <div className="flex min-w-0 flex-col gap-4" data-project-knowledge={section}>
        <KnowledgeSection
          section={section}
          onSection={setSection}
          project={project}
          draft={k.draft}
          setDraft={k.setDraft}
          set={k.set}
        />
        {k.dirty && (
          <UnsavedBar
            text={t('教训有未保存的修改，点保存后才会生效')}
            onReset={k.reset}
            onSave={() => void k.save()}
            disabled={k.invalid}
            busy={k.saving}
          />
        )}
      </div>
    </PageFrame>
  )
}
