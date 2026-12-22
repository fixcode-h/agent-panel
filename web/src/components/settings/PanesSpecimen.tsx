import type { ComponentType, ReactNode } from 'react'
import { Inbox, Laptop, Server } from 'lucide-react'
import { t } from '@shared/i18n'
import type { CompName } from '@shared/component-style'
import { Button } from '@/components/ui/button'
import { EmptyPanel, PaneEmpty } from '@/components/ui/empty-panel'
import { ChainAdd, ChainLink, ChainNode, LinkChain } from '@/components/ui/link-chain'
import { SplitPanes } from '@/components/ui/split-pane'
import { StatusPill } from '@/components/ui/status-pill'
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
      <Specimen name="LinkChain · ChainNode · ChainLink · ChainAdd">
        <LinkChainSpecimen />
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
    // 设置窗口窄于分栏的门槛（768px）时会变成上下排，样张固定宽度，看得到左右排和拖动线
    <div className="w-full overflow-x-auto">
      <div className="flex h-[340px] w-[800px] overflow-hidden rounded-xl border">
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
    </div>
  )
}

/** 一条链路：哪一段断了看两个端点之间的线。样张固定成宽版那一行，不等容器够宽 */
function LinkChainSpecimen() {
  return (
    <div className="w-full overflow-x-auto">
      <LinkChain className="w-[1280px]">
        <ChainNode
          icon={Laptop}
          tone="ok"
          title={t('这台电脑')}
          pill={<StatusPill tone="ok">{t('运行中')}</StatusPill>}
          main="127.0.0.1:3389"
        >
          {t('端点里放地址、说明和自己的操作')}
        </ChainNode>
        <ChainLink tone="ok" label="7000" title={t('这一段通了')} />
        <ChainNode
          icon={Server}
          tone="err"
          title={t('云服务器')}
          pill={<StatusPill tone="err">{t('出错了')}</StatusPill>}
          main="47.100.x.x"
          actions={<Button size="sm">{t('启动')}</Button>}
        />
        <ChainLink tone="err" label="33890" title={t('这一段断了')} />
        <ChainNode icon={Laptop} tone="idle" title={t('别的电脑')}>
          {t('没通的线是虚线，断了带 ×')}
        </ChainNode>
        <ChainLink tone="idle" title={t('还空着的一段')} />
        <ChainAdd title={t('再加一段')} onClick={() => {}}>
          {t('链路上能加却还没加的位置')}
        </ChainAdd>
      </LinkChain>
    </div>
  )
}
