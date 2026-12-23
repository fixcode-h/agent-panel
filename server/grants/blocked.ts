/**
 * 拦下了什么（ADR 0070）：门禁拦下、或者按用户之前的拒绝处理时记在这里，request_override 弹卡时按它写「被拦下的是什么」，
 * 不用 Agent 自报的。只在内存里：放行只管这一回合附近的那一次操作，服务重启后 CLI 进程也不在了
 */
export interface Blocked {
  /** 门禁的显示名（卡片标题用） */
  name: string
  /** 被拦下的操作：命令原文、要改的文件；收尾门禁没有 */
  target: string
  /** 门禁给的原因（不含放行提示） */
  reason: string
  /** 按之前的拒绝处理的：是哪一个询问（shared/grants/ask-key.ts），用户同意后撤掉那条拒绝 */
  ask?: string
}

// 模块状态：运行时，对话 id → 门禁 → 最近一次拦下的记录；重启后作废
const blocked = new Map<string, Map<string, Blocked>>()

export function noteBlocked(taskId: string, gate: string, b: Blocked) {
  let mine = blocked.get(taskId)
  if (!mine) blocked.set(taskId, (mine = new Map()))
  mine.set(gate, b)
}

export const blockedOf = (taskId: string, gate: string): Blocked | undefined => blocked.get(taskId)?.get(gate)

/** 不给 gate 就是整个对话的都清掉 */
export function clearBlocked(taskId: string, gate?: string) {
  if (gate === undefined) blocked.delete(taskId)
  else blocked.get(taskId)?.delete(gate)
}
