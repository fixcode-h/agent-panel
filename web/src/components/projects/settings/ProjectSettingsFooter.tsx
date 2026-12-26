import { Loader2, Trash2 } from 'lucide-react'
import type { Project } from '@shared/schema'
import { TRASH_RETENTION_DAYS } from '@shared/task'
import { t } from '@shared/i18n'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/dialog'
import type { SaveHint } from './save-hint'
import type { useProjectSave } from './use-project-save'

/**
 * 项目设置的底栏（删除、取消、确认，以及为什么还存不了、还差什么没做）和删除确认框（从 ProjectSettingsDialog.tsx 挪出）。
 */
export function ProjectSettingsFooter({
  project,
  save,
  valid,
  hint,
  changedDocs,
  onSection,
  onClose,
}: {
  project?: Project
  save: ReturnType<typeof useProjectSave>
  /** 名称填了、有默认工作流、新建时目录可用（没做过 AI 初始化不拦，只在 hint 里提醒） */
  valid: boolean
  hint: SaveHint | null
  /** 有改动的说明文件数 */
  changedDocs: number
  onSection: (s: string) => void
  onClose: () => void
}) {
  const { saving, confirm, deleting, setDeleting, remove } = save
  return (
    <>
      {/* 窄屏一行放不下：提醒单独占一行放在按钮上面，别把「确认」挤出弹窗 */}
      <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t bg-panel/60 px-6 py-3.5">
        {project && (
          <Button
            variant="ghost"
            className="mr-auto text-danger hover:bg-danger/10 hover:text-danger"
            onClick={() => setDeleting(true)}
          >
            <Trash2 className="h-4 w-4" />
            {t('删除项目')}
          </Button>
        )}
        <Button variant="secondary" onClick={onClose}>
          {t('取消')}
        </Button>
        {changedDocs > 0 && (
          <span className="text-xs text-subtle">{t('{n} 个说明文件有改动', { n: changedDocs })}</span>
        )}
        {hint && (
          <Button
            variant="link"
            tone="warning"
            className="text-xs max-md:order-first max-md:basis-full"
            onClick={() => onSection(hint.section)}
          >
            {hint.text}
          </Button>
        )}
        <Button onClick={() => void confirm()} disabled={!valid || saving}>
          {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          {project ? t('确认') : t('创建')}
        </Button>
      </footer>

      {project && (
        <ConfirmDialog
          open={deleting}
          onOpenChange={setDeleting}
          title={t('删除「{name}」？', { name: project.name })}
          description={t(
            '项目配置和它的所有对话一起放进回收站，{days} 天内可以在「设置 → 数据」里恢复；不会动本地目录里的文件。',
            { days: TRASH_RETENTION_DAYS },
          )}
          onConfirm={remove}
        />
      )}
    </>
  )
}
