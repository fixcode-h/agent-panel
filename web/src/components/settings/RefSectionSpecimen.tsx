import type { ComponentType, ReactNode } from 'react'
import type { CompName } from '@shared/component-style'
import { Markdown } from '@/components/tasks/Markdown'

/**
 * 设置 → 组件里「涉及的代码」的样例：真的 Markdown 组件画一段按「回复怎么写」写的回复末尾，
 * 微调（默认展开）立刻跟着变。示例数据不翻译
 */
const SAMPLE = [
  '要改跟随逻辑从第 2 步入手。',
  '',
  '### 涉及的代码',
  '',
  '- 设基底：`Source/Move/MoveMode_Grounding.cpp:32`',
  '- 坐下锁基底：`Content/Script/Behaviors/Chair.lua:137-148`',
].join('\n')

/** 微调里是「默认展开」（component-style 的 refSection.open） */
export function RefSectionSpecimen({
  Specimen,
}: {
  Specimen: ComponentType<{ name: string; tune?: CompName[]; children: ReactNode }>
}) {
  return (
    <Specimen name="RefSection" tune={['refSection']}>
      <div className="w-96">
        <Markdown text={SAMPLE} teamNames={new Set()} />
      </div>
    </Specimen>
  )
}
