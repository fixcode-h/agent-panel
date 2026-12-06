/**
 * 登记等待前查死锁（ADR 0098）：把所有在等的记录看成一张图（等的一方 → 被等的），
 * 加上这一条会成环就拒绝；等自己的祖先「完成 / 停下」也拒绝（祖先名下还有在动的子对话，就不可能到那个状态）
 */
import type { TaskWatch } from './schema.ts'
import { condOf } from './conditions.ts'

/** 每个对话在等谁：只算还在等的 */
export function waitEdges(tasks: { id: string; watch?: TaskWatch }[]): Map<string, string[]> {
  const edges = new Map<string, string[]>()
  for (const t of tasks) {
    const to = (t.watch?.waits ?? []).filter((w) => w.state === 'waiting').flatMap((w) => w.targets.map((x) => x.id))
    if (to.length) edges.set(t.id, [...new Set(to)])
  }
  return edges
}

/**
 * waiter 再等 targets 会不会成环：从每个对象顺着「它在等谁」走，走回 waiter 就是环。
 * 返回环路（waiter → … → waiter 的 id 列表），不成环返回 undefined。mode any 的边也算：保守起见按会等住算
 */
export function cyclePath(waiter: string, targets: string[], edges: Map<string, string[]>): string[] | undefined {
  for (const start of targets) {
    if (start === waiter) return [waiter, waiter]
    const seen = new Set<string>()
    const stack: { id: string; path: string[] }[] = [{ id: start, path: [waiter, start] }]
    while (stack.length) {
      const { id, path } = stack.pop()!
      if (seen.has(id)) continue
      seen.add(id)
      for (const next of edges.get(id) ?? []) {
        if (next === waiter) return [...path, waiter]
        stack.push({ id: next, path: [...path, next] })
      }
    }
  }
  return undefined
}

/** 等祖先时会死锁的条件：返回撞上的条件 id，没有返回空数组 */
export const ancestorDeadlock = (until: string[]) => until.filter((id) => condOf(id)?.blocksAncestor)
