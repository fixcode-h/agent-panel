/**
 * 用户刚在门禁放行卡上允许过的那次操作（重构设计 2026-12-18 的 A8）：门禁不拦以后 CLI 自己的权限确认还会为同一条命令再弹一张卡，
 * 用户等于为同一件事点两次。门禁用掉一次放行时在这里记下那条命令，CLI 的权限请求来的时候认一次就作废（server/grants/auto.ts）。
 * 只在内存里：放行本来就只管紧接着的那一次重试，重启后重新问
 */

/** 记下以后多久内的请求算「同一次」：Agent 重试到 CLI 发出权限请求之间只隔一次工具调用 */
const PASSED_MS = 60_000

// 模块状态：对话 id → 刚放行的那条命令；认一次就删，过期的在下次读时丢掉
const passed = new Map<string, { target: string; at: number }>()

export function notePassed(taskId: string, target: string) {
  if (target) passed.set(taskId, { target, at: Date.now() })
}

/** 这条命令是不是用户刚放行的那条；是就用掉 */
export function takePassed(taskId: string | undefined, command: string | undefined): boolean {
  if (!taskId || !command) return false
  const p = passed.get(taskId)
  if (!p) return false
  if (Date.now() - p.at > PASSED_MS) {
    passed.delete(taskId)
    return false
  }
  if (p.target !== command.trim()) return false
  passed.delete(taskId)
  return true
}

export function clearPassed(taskId: string) {
  passed.delete(taskId)
}
