import type { ComponentType, ReactNode } from 'react'
import type { ConvWait } from '@shared/conv-watch'
import { t } from '@shared/i18n'
import type { CompName } from '@shared/component-style'
import { WaitBar } from '@/components/tasks/WaitBar'
import { WaitedByChip } from '@/components/tasks/status-dock/WaitedByChip'

/** 样张用的一条等待：等两个兄弟子对话都合回，一个已经到了 */
function sample(): ConvWait {
  const since = new Date(Date.now() - 26 * 60_000).toISOString()
  return {
    id: 'w-sample',
    targets: [
      { id: 'a', title: t('接口改名') },
      { id: 'b', title: t('数据迁移') },
    ],
    until: ['merged'],
    step: '',
    mode: 'all',
    planStep: '',
    since,
    reason: t('要用改名后的接口和新表结构，两边合回后再改调用方'),
    then: 'wake',
    by: 'agent',
    state: 'waiting',
    marks: [
      { target: 'a', cond: 'merged', ok: true, actual: t('已完成') },
      { target: 'b', cond: 'merged', ok: false, actual: t('执行中，计划 3/5') },
    ],
    note: '',
  }
}

/** 对话等待条（ADR 0098）：输入框上方那一条（展开前后）、子对话栏里的一行、状态条的「N 个对话在等它」 */
export function WaitBarSpecimen({
  Specimen,
}: {
  Specimen: ComponentType<{ name: string; tune?: CompName[]; children: ReactNode }>
}) {
  const w = sample()
  const task = { id: 'sample', projectId: '', watch: { waits: [w] } }
  return (
    <Specimen name="WaitBar · ConditionChecklist · WaitedByChip" tune={['card', 'button']}>
      <div className="flex w-[34rem] max-w-full flex-col gap-2">
        <WaitBar task={task} onChanged={() => {}} />
        <WaitBar task={task} onChanged={() => {}} compact className="rounded-lg bg-sel/40 px-2 py-1" />
        <WaitedByChip
          list={[
            { id: 'x', title: t('调用方改造'), wait: w },
            { id: 'y', title: t('文档更新'), wait: w },
          ]}
          onOpen={() => {}}
        />
      </div>
    </Specimen>
  )
}
