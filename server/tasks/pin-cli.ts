/**
 * 第一次启用全局三档时，把已有的对话钉在它现在用的 CLI 上。
 * 没点名 CLI 的对话一直接着会话所在的那个 CLI（sessionCli）；启用三档后它会按三档换到别家、开新会话，而用户只是改了设置，没说要换这个对话。
 * 升级时由迁移 0028 做同一件事（server/migrations/0028-global-tiers.ts），这里管的是用户自己在设置页第一次填三档
 */
import { turnRole } from '../../shared/conv-mode.ts'
import { pinnedCli } from '../../shared/providers/lift.ts'
import { tiersOn } from '../../shared/providers/tiers.ts'
import type { Settings, Task } from '../../shared/schema.ts'
import { withChildRun, withTaskModel } from '../../shared/tasks/run.ts'
import { log } from '../log.ts'
import type { TasksScope } from './scope.ts'

type PinTask = Pick<Task, 'mode' | 'agentId' | 'cli' | 'model' | 'effort' | 'sessionCli'>
type PinRole = { id: string; cli: string; model: string; effort: string }

/**
 * 这个对话要钉在哪个 CLI 上，空串是不用动。role 是它的角色（没有角色、找不到的传 undefined），
 * childRun 是父对话给子对话定的那一套：先盖到角色上再算，和开一轮时的顺序一样（server/tasks/run.ts）
 */
export function pinFor(
  task: Partial<PinTask>,
  role: PinRole | undefined,
  childRun: Task['childRun'],
  before: Settings,
  after: Settings,
): string {
  if (task.mode === 'workflow' || task.cli || !task.sessionCli) return ''
  const t = { ...task, mode: task.mode ?? 'chat', agentId: task.agentId ?? '' }
  const agent = role ? withChildRun(role, childRun) : { id: t.agentId, cli: '', model: '', effort: '' }
  return pinnedCli(withTaskModel(agent, t), before, after)
}

/** 存设置之后调：只在「没启用 → 启用」那一次做，返回钉了几个对话 */
export async function pinSessions(
  s: Pick<TasksScope, 'store' | 'live'> & { deps: Pick<TasksScope['deps'], 'agents'> },
  before: Settings,
  after: Settings,
): Promise<number> {
  if (tiersOn(before.tiers) || !tiersOn(after.tiers)) return 0
  const agents = await s.deps.agents.list()
  const all = await s.store.list()
  const childRunOf = new Map(all.map((x) => [x.id, x.childRun]))
  let n = 0
  // 导入进来只能看的不会再跑，不用动
  for (const task of all.filter((x) => !x.imported)) {
    const childRun = task.parentTaskId ? childRunOf.get(task.parentTaskId) : undefined
    const cli = pinFor(task, turnRole(task, agents, task.agentId), childRun, before, after)
    // 只写这一个字段：不用为它把每段对话都读一遍；也不算「刚有活动」，列表顺序不动
    if (cli && (await s.store.edit(task.id, { cli }, { keepUpdatedAt: true }))) n++
  }
  if (n) log.info('task', `启用了全局三档，${n} 个已有对话留在原来的 Agent 上`)
  return n
}
