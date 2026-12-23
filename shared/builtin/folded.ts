import type { AgentInput, WorkflowInput } from '../schema.ts'
import type { BuiltinOps } from './install.ts'

/**
 * 「收起」：角色、工作流照常装着、照常能用，只是不占列表——角色页、工作流页放进最下面的「已收起」一组，
 * 各处的选择列表不列（搜索、已经选中的照样看得到）。用户点「放回列表」就是普通的一个。
 *
 * 只管显示，不影响执行：工作流节点、技能、执行角色挂载的能力、派活按名字点到它们时和没收起一样。
 * 所以不用「停用」来做——停用的角色在节点上会报错，执行角色也不会再派它。
 */

/** 新装时默认收起的内置角色和工作流：用得少，或者只有某个工作流才用（内置定义的 key） */
const FOLDED_AGENTS = ['spec', 'developer', 'uiqa', 'i18n']
const FOLDED_WORKFLOWS = ['openspec']

const hit = (keys: string[], origin?: string) => keys.some((k) => origin === `builtin:${k}`)

/**
 * 新装时用这一套建内置的：该收起的建出来就是收起的。只有数据目录是空的那一次启动才用（server/index.ts）——
 * 已经在用的人升级后列表不变，之后自己从「内置」里添加的也不收起
 */
export function foldingOps(ops: BuiltinOps): BuiltinOps {
  const fold = <T extends AgentInput | WorkflowInput>(input: T, keys: string[]): T =>
    hit(keys, input.origin) ? { ...input, folded: true } : input
  return {
    ...ops,
    createAgent: (input) => ops.createAgent(fold(input, FOLDED_AGENTS)),
    createWorkflow: (input) => ops.createWorkflow(fold(input, FOLDED_WORKFLOWS)),
  }
}

/** 选择列表里列哪些：收起的不列，已经选中的除外 */
export const unfolded = <T extends { id: string; folded?: boolean }>(list: T[], selected?: string): T[] =>
  list.filter((x) => !x.folded || x.id === selected)
