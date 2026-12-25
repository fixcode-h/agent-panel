import { MessagesSquare } from 'lucide-react'
import { t } from '@shared/i18n'
import { useData, useNav } from '@/lib/data'
import { hasUnsaved } from '@/lib/nav/unsaved'
import { Button } from '@/components/ui/button'
import { openMenuAt } from '@/components/ui/item-menu'
import { toast } from '@/lib/toast'

/** 打开某个项目的「从以前的对话里找」（#/projects/<项目>/experience/history）；从设置弹窗里点的先关掉弹窗 */
export function useOpenHistory() {
  const { go, closeSettings, closeProject } = useNav()
  return (projectId: string) => {
    closeSettings()
    closeProject()
    go({ page: 'projects', id: projectId, sub: 'experience', msg: 'history' })
  }
}

/**
 * 「从以前的对话里找」的入口：知识页右上角、教训还空着的时候。
 * 不给 project 时（设置 →「知识」管的是所有项目）先选是哪个项目。有没保存的修改时不跳走，跳走就丢了
 */
export function FindInHistory({ project, size }: { project?: string; size?: 'sm' }) {
  const { projects } = useData()
  const open = useOpenHistory()
  const list = projects.filter((p) => p.path)
  if (!project && !list.length) return null
  return (
    <Button
      variant="secondary"
      size={size}
      title={t('看你以前纠正过 Agent 的地方，由你勾哪些记下来')}
      onClick={(e) => {
        if (hasUnsaved()) return void toast.info(t('有没保存的修改，先保存再找'))
        const id = project ?? (list.length === 1 ? list[0].id : '')
        if (id) open(id)
        else
          openMenuAt(
            e.currentTarget,
            list.map((p) => ({ label: p.name, onClick: () => open(p.id) })),
          )
      }}
    >
      <MessagesSquare className={size === 'sm' ? 'h-3.5 w-3.5' : 'h-4 w-4'} />
      {t('从以前的对话里找')}
    </Button>
  )
}
