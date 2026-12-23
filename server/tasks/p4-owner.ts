/**
 * 分 changelist 没写 files 时，打开着的文件是谁的（server/p4-split.ts 用）。
 * 几个对话（顶层的、共用目录的子对话）在同一个 P4 工作区、同一个 default changelist 里：不分清的话，
 * 一个对话分的时候会把别的对话正在改的、用户自己打开的一起带走。
 */
import path from 'node:path'
import type { Task } from '../../shared/schema.ts'
import { claimedBy } from '../claims.ts'
import type { P4Owner } from '../p4-split.ts'
import { ownFiles } from '../own-changes.ts'
import { absKey, foundOpen, lastTouch } from '../turn/keep/ledger.ts'
import { keptWhole } from '../turn/keep/since.ts'
import type { TasksScope } from './scope.ts'

const over = (x: Task) => !!(x.resolved || x.archived || x.deletedAt)

export async function p4Owner(
  sc: Pick<TasksScope, 'claims' | 'store' | 'deps'>,
  me: Task,
  dir: string,
): Promise<P4Owner> {
  const own = new Set<string>()
  for (const f of ownFiles(me, dir)) own.add(absKey(path.join(dir, f)))
  // 命令改的（sed、脚本、p4 add 进来的）更改清单里没有；这一轮还没结束的也在这里
  for (const f of (await keptWhole(me, dir, 'p4')) ?? []) own.add(absKey(path.join(dir, f.path)))
  // 子对话名下的认领：可能是整个目录，还没改过的也是它的
  const claimed = claimedBy(sc.claims, me).map((p) => absKey(path.join(dir, p)))

  const all = (await sc.store.list()).filter((x) => x.id !== me.id)
  const titles = new Map(all.map((x) => [x.id, x]))
  const roots = new Map((await sc.deps.projects.list()).map((p) => [p.id, p.path]))
  /** 文件 → 改过它的别的对话。同一个工作区里可以有几个项目，按各自的项目目录算 */
  const changed = new Map<string, Task>()
  // 没做完的、最近的排在后面，盖掉前面的
  for (const x of all.sort((a, b) => Number(over(b)) - Number(over(a)) || a.updatedAt.localeCompare(b.updatedAt))) {
    const root = roots.get(x.projectId)
    if (root) for (const c of x.changes) changed.set(absKey(path.resolve(root, c.path)), x)
  }
  const other = (abs: string) => {
    const last = lastTouch(abs)
    return last === me.id ? undefined : (last && titles.get(last)) || changed.get(absKey(abs))
  }
  // 自己碰它之前就打开着的：里面可能有别人还没提交的改动
  const found = new Set([...(await foundOpen(me.id, dir))].map((f) => absKey(path.join(dir, f))))
  return {
    mine: (abs) => {
      const k = absKey(abs)
      if (claimed.some((c) => k === c || k.startsWith(`${c}/`))) return true
      // 自己以前改过、后来是别的对话在改的：多半是它的，自己那份早提交了
      const last = lastTouch(abs)
      return own.has(k) && (!last || last === me.id)
    },
    other: (abs) => other(abs)?.title,
    shared: (abs) => {
      const x = found.has(absKey(abs)) ? changed.get(absKey(abs)) : undefined
      return x && !over(x) ? x.title : undefined
    },
  }
}
