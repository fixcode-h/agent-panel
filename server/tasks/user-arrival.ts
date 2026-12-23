/**
 * 等你操作带了到达条件（until，ADR 0093）：这一轮结束后请插件盯着条件，状态变了更新卡片上的勾，
 * 全部成立时替用户点「完成了」，把那一刻的现场（和用户录下的操作）交给 Agent。
 * 用户自己点完成 / 跳过 / 交回、对话停止时停掉；卡片上「录一段给它」经插件开始录
 */
import { t } from '../../shared/i18n.ts'
import type { Task } from '../../shared/schema.ts'
import { pendingAction } from '../../shared/user-action.ts'
import { log } from '../log.ts'
import { watchArrival, type ArrivalHandle } from '../plugins/arrival.ts'
import type { ArrivalState } from '../plugins/sdk.ts'
import { taskMap } from '../runtime/task-state.ts'
import { taskLog } from './log.ts'
import { readTask } from './read.ts'
import type { TasksScope } from './scope.ts'
import { settleUserAction } from './user-action-settle.ts'

interface Watching {
  actionId: string
  /** 插件还没回来时为空：同一件事不重复开 */
  handle?: ArrivalHandle
  stopped?: boolean
}
const watching = taskMap<Watching>('user-arrival.watching')

/** 交给 Agent 的现场最多这么长：超了截掉，Agent 需要更多自己再查 */
const SNAPSHOT_MAX = 3000

async function taskOf(s: TasksScope, id: string): Promise<Task | undefined> {
  return (await readTask(s, id)) ?? undefined
}

/** 改还在等的这件事并落盘；那件事已经结束（用户刚点了）就不动 */
async function patchAction(s: TasksScope, id: string, actionId: string, fn: (tk: Task) => void): Promise<boolean> {
  const tk = await taskOf(s, id)
  if (!tk || pendingAction(tk)?.id !== actionId) return false
  fn(tk)
  const e = s.live.get(id)
  if (e) e.rev++
  await s.store.update(tk.id, tk)
  return true
}

const arrivalOf = (st: ArrivalState) => ({
  items: st.items.slice(0, 12).map((x) => ({
    label: String(x.label).slice(0, 200),
    ok: !!x.ok,
    ...(x.actual ? { actual: String(x.actual).slice(0, 300) } : {}),
  })),
  arrived: !!st.arrived,
  error: (st.error ?? '').slice(0, 500),
  at: new Date().toISOString(),
})

/** 一轮结束：还在等的那件事带了 until 就开始盯（已经在盯同一件就不动） */
export async function armArrival(s: TasksScope, id: string): Promise<void> {
  const tk = await taskOf(s, id)
  const a = tk && pendingAction(tk)
  if (!tk || !a?.until || watching.get(id)?.actionId === a.id) return
  await stopArrival(id)
  const w: Watching = { actionId: a.id }
  watching.set(id, w)
  const project = tk.projectId ? await s.deps.projects.get(tk.projectId) : undefined
  if (!project) {
    await patchAction(s, id, a.id, (x) => {
      pendingAction(x)!.arrival = arrivalOf({ items: [], arrived: false, error: t('对话不在项目里，没法判断条件') })
    })
    return
  }
  let done = false
  const emit = (st: ArrivalState) => {
    if (done || w.stopped) return
    if (st.arrived) done = true
    void patchAction(s, id, a.id, (x) => {
      pendingAction(x)!.arrival = arrivalOf(st)
    })
      .then((ok) => (ok && st.arrived ? arrived(s, id, a.id, st) : undefined))
      .catch((e) => log.warn('task', '更新到达条件失败', { task: id, error: (e as Error).message }))
  }
  const h = await watchArrival({ taskId: id, project: { id: project.id, path: project.path }, until: a.until }, emit)
  if (typeof h === 'string') {
    emit({ items: [], arrived: false, error: h })
    return
  }
  // 插件回来之前用户已经点了：马上停
  if (w.stopped || watching.get(id) !== w) return void Promise.resolve(h.stop()).catch(() => undefined)
  w.handle = h
  taskLog(id, '开始判断到达条件', { action: a.id })
}

/** 停止盯（用户点了完成 / 跳过 / 交回、对话停止、到了），返回录下的操作（有的话） */
export async function stopArrival(id: string): Promise<string | undefined> {
  const w = watching.get(id)
  if (!w) return undefined
  watching.delete(id)
  w.stopped = true
  if (!w.handle) return undefined
  try {
    await w.handle.stop()
    return (await w.handle.recorded?.()) || undefined
  } catch (e) {
    log.warn('task', '停止判断到达条件出错', { task: id, error: (e as Error).message })
    return undefined
  }
}

/** 交给 Agent 的那一句后面补上现场和录下的操作 */
export function withScene(prompt: string, snapshot?: Record<string, unknown>, recorded?: string): string {
  const parts = [prompt]
  if (snapshot && Object.keys(snapshot).length) {
    const j = JSON.stringify(snapshot)
    parts.push(`到了那一刻的现场（面板从插件取的）：${j.length > SNAPSHOT_MAX ? `${j.slice(0, SNAPSHOT_MAX)}…` : j}`)
  }
  if (recorded) parts.push(`用户把到这里的操作录下来了：${recorded}（照着它写进脚本的「预备」段）`)
  return parts.join('\n\n')
}

/** 条件全部成立：替用户点「完成了」，叫醒 Agent */
async function arrived(s: TasksScope, id: string, actionId: string, st: ArrivalState) {
  const recorded = await stopArrival(id)
  const tk = await taskOf(s, id)
  if (!tk) return
  const r = settleUserAction(tk, actionId, 'done')
  if (!r.ok) return
  const e = s.live.get(id)
  if (e) e.rev++
  await s.store.update(tk.id, tk)
  taskLog(id, '到达条件全部成立，替用户点了完成', { action: actionId })
  await s
    .wakeConv(id, withScene(r.prompt, st.snapshot, recorded), { panel: 'action', by: 'arrival' })
    .catch(s.alertOn(id, 'delivery', t('条件已经成立，但没能交给它：发一条消息或点「继续执行」会接着处理')))
}

/** 卡片上「录一段给它」：请插件开始录，返回给人看的说明 */
export async function recordArrival(
  s: TasksScope,
  id: string,
  actionId: string,
): Promise<{ ok: boolean; info: string }> {
  const w = watching.get(id)
  if (!w || w.actionId !== actionId || !w.handle)
    return { ok: false, info: t('现在没有在判断条件，不能录：等它重新开始判断或手动点「完成了」') }
  if (!w.handle.record) return { ok: false, info: t('这个插件不支持录制') }
  const info = await w.handle.record()
  await patchAction(s, id, actionId, (x) => {
    pendingAction(x)!.recording = info.slice(0, 500)
  })
  return { ok: true, info }
}
