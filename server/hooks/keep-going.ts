import { inputIndex, turnEndSince } from '../../shared/end-turn.ts'
import { grantAllowed, grantOf, STOP_RULE, stopReleased } from '../../shared/grants/store.ts'
import { BUILTIN_HOOKS, builtinOn } from '../../shared/hooks/builtins.ts'
import type { Task } from '../../shared/schema.ts'
import { readHooks } from './store.ts'

/** 「没做完不收尾」这个内置钩子的 id，也是它在放行登记里的门禁名 */
export const KEEP_GOING = 'keep-going'

/**
 * 用户让不让它停在没做完的地方：
 * - override：在放行卡上点了允许（这一次，或本对话不再询问）
 * - off：在设置里关掉了「没做完不收尾」（全局或这个项目）
 * - 空：没说过，面板照常推它接着做
 */
export type StopFree = 'override' | 'off' | ''

/**
 * 面板推一个对话「接着做」之前的唯一判断：结束前钩子（dispatch.ts）和一轮结束后的提醒（server/tasks/drive.ts、
 * children/turn-end.ts）都问这里。以前只有钩子认放行和开关，用户点了放行几秒后又被轮后提醒另开一轮推起来，
 * 关掉开关反而多起几次 CLI（2026-12-23 复查 V1-1）。
 *
 * 钩子没装上（CLI 版本低于门槛、按 CLI 关掉了钩子）不是用户的意思，这里不管：仍由一轮结束后的提醒兜底
 */
export async function stopFree(task: Partial<Pick<Task, 'grants' | 'messages' | 'projectId'>>): Promise<StopFree> {
  if (stopReleased(task) || grantAllowed(task, STOP_RULE)) return 'override'
  const def = BUILTIN_HOOKS.find((h) => h.id === KEEP_GOING)!
  return builtinOn(await readHooks(), def, task.projectId) ? '' : 'off'
}

/**
 * 放行之后又开的一轮里（后台结果、父对话交代的事）它自己用 end_turn 说了卡住：这是新的结论，不是用户让它先停，
 * 上报父对话时不能说成用户放行的。放行的那一轮里说的仍算用户放行：用户看着它停的
 */
export function blockedSinceRelease(task: Pick<Task, 'grants' | 'messages' | 'turnEnds'>): boolean {
  if (turnEndSince(task)?.outcome !== 'blocked') return false
  const at = [task.grants?.released ?? '', grantOf(task, STOP_RULE)?.at ?? ''].sort().at(-1)!
  return (task.messages[inputIndex(task.messages)]?.at ?? '') > at
}

/** 写进日志的原因：和结束前钩子的「放行 why=」用同样的两个词 */
export const freeWhy = (free: Exclude<StopFree, ''>) => (free === 'off' ? 'builtin-off' : 'override')
