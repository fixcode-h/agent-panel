import { t } from '@shared/i18n'
import { ResizeHandle, usePaneWidth } from '@/components/ui/resize'
import { Markdown } from '@/components/tasks/Markdown'

const NO_TEAM = new Set<string>()

/**
 * 提炼页右边的实时预览（ADR 0101）：按勾上的条目和当前设置拼出来的正文，所见即所得。
 * 只在大屏分栏时出现；左边缘拖动调宽度、记在本机，双击恢复默认
 */
export function ReportPreview({ md }: { md: string }) {
  const pane = usePaneWidth('summary-preview', 460, 320, () => Math.max(320, window.innerWidth * 0.55))
  return (
    <aside
      aria-label={t('报告预览')}
      style={{ width: pane.width }}
      className="relative hidden shrink-0 flex-col border-l bg-panel/40 lg:flex"
      data-summary-preview
    >
      <ResizeHandle pane={pane} label={t('拖动调整预览宽度')} />
      <header className="flex shrink-0 items-center gap-2 border-b px-4 py-2.5">
        <h2 className="text-body font-medium">{t('报告预览')}</h2>
        <span className="text-xs text-subtle">{t('按勾上的条目实时拼，保存后就是这样')}</span>
      </header>
      <div className="thin-scroll min-h-0 flex-1 overflow-y-auto px-5 py-4">
        <Markdown text={md} teamNames={NO_TEAM} className="chat-md-report" />
      </div>
    </aside>
  )
}
