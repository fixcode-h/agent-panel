/**
 * 状态条（StatusDock）自带的几项：等你、计划 / 待办、放行规则、子任务、子对话、独立分支。
 * 顺序就是方案 A 效果图的顺序：要紧的「N 件等你」最左，分支和合并按钮靠右
 */
import { ChildrenBar } from '../ChildrenBar'
import { GrantRulesButton, hasGrants } from '../GrantRulesButton'
import { HelperBar } from '../HelperCards'
import { PlanButton } from '../PlanPanel'
import { TodoButton } from '../TodoButton'
import { registerStatusItem } from './registry'
import { WaitingChip, waitingChildren } from './WaitingChip'
import { WorktreeChip } from './WorktreeChip'
import { WaitedByChip } from './WaitedByChip'

registerStatusItem({
  id: 'waiting',
  order: 0,
  show: (c) => waitingChildren(c.kids).length > 0,
  render: (c) => <WaitingChip kids={c.kids} onOpen={c.onOpenChild} />,
})

registerStatusItem({
  id: 'plan',
  order: 10,
  // 折叠头只剩「计划 n/m + 进度条 + 等待数」，不再压它（用户 2026-12-04：整条一行），把位置让给后面的项
  show: (c) => c.task.plans?.length > 0,
  render: (c) => <PlanButton task={c.task} kids={c.kids} />,
})

// 没有面板计划时用 CLI 自带的待办（Chat 模式 ADR 0038；全能对话也用自带的待办）：排在计划的位置
registerStatusItem({
  id: 'todos',
  order: 11,
  show: (c) => !c.task.plans?.length && c.task.todos?.length > 0,
  render: (c) => <TodoButton task={c.task} />,
})

registerStatusItem({
  id: 'grants',
  order: 15,
  show: (c) => hasGrants(c.task),
  render: (c) => <GrantRulesButton task={c.task} />,
})

registerStatusItem({
  id: 'helpers',
  order: 20,
  // 计划不再压之后，放不下时先压子任务、子对话这两行后面的说明
  shrink: true,
  show: (c) => !!c.helpers,
  render: (c) => c.helpers && <HelperBar task={c.helpers.task} ids={c.helpers.ids} teamNames={c.helpers.teamNames} />,
})

registerStatusItem({
  id: 'children',
  order: 30,
  shrink: true,
  show: (c) => c.kids.length > 0,
  render: (c) => (
    <ChildrenBar
      kids={c.kids}
      openChild={c.openChild}
      onOpen={c.onOpenChild}
      onClose={c.onCloseChild}
      onResume={c.onResumeChild}
    />
  ),
})

registerStatusItem({
  id: 'waited-by',
  order: 90,
  side: 'end',
  show: (c) => !!c.waitedBy?.length,
  render: (c) => <WaitedByChip list={c.waitedBy ?? []} onOpen={(id) => c.onOpenTask?.(id)} />,
})

registerStatusItem({
  id: 'worktree',
  order: 100,
  side: 'end',
  show: (c) => !!c.task.worktree || !!c.task.wantsWorktree,
  render: (c) => <WorktreeChip task={c.task} />,
})
