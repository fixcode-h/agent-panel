import type { ComponentType, ReactNode } from 'react'
import type { CompName } from '@shared/component-style'
import { SourceLink } from '@/components/ui/source-link'

/** 设置 → 组件里的来源列表样例（从 ComponentsSection 挪出来，那个函数到了行数上限） */
export function SourceLinkSpecimen({
  Specimen,
}: {
  Specimen: ComponentType<{ name: string; tune?: CompName[]; children: ReactNode }>
}) {
  return (
    <Specimen name="SourceLink" tune={['sourceList']}>
      {/* Chat 右栏「来源」页签的一行：域名首字母方块 + 域名，路径和搜索词是小字；
          微调里是「只有来源时也自动打开右栏」（默认关：来源不默认展开） */}
      <div className="flex w-80 flex-col gap-px">
        <SourceLink
          url="https://react.dev/reference/react/use"
          host="react.dev"
          path="/reference/react/use"
          note="react.dev use() 文档"
        />
        <SourceLink url="https://github.com/facebook/react" host="github.com" path="/facebook/react" />
      </div>
    </Specimen>
  )
}
