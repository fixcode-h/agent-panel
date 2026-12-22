import type { ComponentType, ReactNode } from 'react'
import { Inbox } from 'lucide-react'
import { t } from '@shared/i18n'
import type { CompName } from '@shared/component-style'
import { Button } from '@/components/ui/button'
import { EmptyPanel, PaneEmpty } from '@/components/ui/empty-panel'
import { SplitPanes } from '@/components/ui/split-pane'
import { PaneSection } from '@/components/tools/frame/ToolFrame'

/** 设置 → 组件「空状态」一组：一段内容里的小空态，和铺满一页的分栏 */
export function EmptySpecimens({
  Specimen,
}: {
  Specimen: ComponentType<{ name: string; tune?: CompName[]; children: ReactNode }>
}) {
  return (
    <>
      <Specimen name="EmptyPanel" tune={['empty']}>
        <EmptyPanel size="md" className="w-full max-w-md">
          {t('还没有计划')}
        </EmptyPanel>
      </Specimen>
      <Specimen name="SplitPanes · PaneSection · PaneEmpty">
        <PanesSpecimen />
      </Specimen>
    </>
  )
}

/**
 * 铺满一页的两栏：右边定宽、中间那道线能拖（记在本机，双击恢复），栏里用 PaneSection 分小节，
 * 整栏空着时用 PaneEmpty。小工具页的各个工具都是这么拼的
 */
function PanesSpecimen() {
  return (
    <div className="flex h-[340px] w-full overflow-hidden rounded-xl border">
      <SplitPanes
        id="specimen.panes"
        at="md"
        size="280px"
        min={220}
        mainMin={320}
        pane={
          <>
            <PaneSection title={t('来源')} hint={t('按顺序试')}>
              <p className="text-body text-muted">{t('拖中间的线调宽度，双击恢复默认')}</p>
            </PaneSection>
            <PaneSection title={t('保存到')} actions={<Button size="sm">{t('选择…')}</Button>}>
              <p className="text-body text-muted">{t('小节之间一道细线，不套圆角卡片')}</p>
            </PaneSection>
          </>
        }
      >
        <PaneEmpty icon={Inbox} title={t('这里还没有内容')}>
          {t('整栏空着时用，图标、标题和说明居中')}
        </PaneEmpty>
      </SplitPanes>
    </div>
  )
}
