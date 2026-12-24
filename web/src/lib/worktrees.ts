import type { WorktreeItem } from './api'

/** 还有东西没合回原分支：分支上有原分支没有的提交，或者目录里有没提交的改动。两边都为 0 时没有可合的东西 */
export const pending = (x: WorktreeItem) => x.ahead > 0 || x.dirty > 0

/** 改动都撤掉了、分支也删了：没有丢东西，也没合过。还没重做之前记录上仍是 active，不能只看 state */
export const undoneGone = (x: WorktreeItem) => !!x.emptied && !x.exists

/** 分支还在，合并、删除才有得做 */
export const alive = (x: WorktreeItem) => x.state === 'active' && !undoneGone(x)

/** 需要合并（界面才给合并按钮）：分支还在、状态还是 active、并且真有东西没合回去 */
export const needsMerge = (x: WorktreeItem) => x.state === 'active' && !x.merged && pending(x)

/** 删之前要提醒的：还没合回去的，和没查到合没合的（不知道就按可能没合算） */
export const riskyOf = (items: WorktreeItem[] | undefined) =>
  (items ?? []).filter((x) => x.state === 'active' && (needsMerge(x) || !!x.unreadable))

/**
 * 环境弹窗里「独立分支」的列表顺序：当前对话（父对话）恒在第一位，
 * 其余子对话按对话创建时间从早到晚；时间相同按 taskId 兜底，刷新、合并前后都不跳。
 */
export function orderWorktrees(items: WorktreeItem[]) {
  return [...items].sort((a, b) => {
    if (a.child !== b.child) return a.child ? 1 : -1
    return a.createdAt.localeCompare(b.createdAt) || a.taskId.localeCompare(b.taskId)
  })
}

/**
 * 「独立分支」按删除与否分成两组：`live` 是分支还在的，
 * `removed` 是已经删掉的（合并掉了、直接删了，或者改动撤光收掉了）。已删除的项后端仍会返回（task 上的记录留着），
 * 所以两组都要显示，不能把它们过滤掉。
 */
export function groupWorktrees(items: WorktreeItem[]) {
  return {
    live: orderWorktrees(items.filter(alive)),
    removed: orderWorktrees(items.filter((x) => !alive(x))),
  }
}

/**
 * 重新读一个对话的独立分支情况（要问 git，大仓库一次几秒）：几处为同一件事（key 一样）要读的共用一次。
 * 正在读的那次是为别的事开始的，读到的可能还是合并之前的样子：等它回来再读一次，不能搭它的，
 * 不然合完了页面一直停在「没合回」。等着的几处合成一次
 */
export function createReloader(load: (id: string) => Promise<void>) {
  const running = new Map<string, { key: string; done: Promise<void>; next?: Promise<void> }>()
  const reload = (id: string, key: string): Promise<void> => {
    const cur = running.get(id)
    if (cur) return cur.key === key ? cur.done : (cur.next ??= cur.done.then(() => reload(id, key)))
    const done = load(id).finally(() => running.delete(id))
    running.set(id, { key, done })
    return done
  }
  return reload
}

/** 一键删除对话的结果 */
export interface BulkDeleted {
  /** 删掉的对话 */
  ids: string[]
  failed: number
  /** 有没合并的独立分支，留着没删 */
  unmerged: number
  /** 没查到独立分支合没合并，也留着没删；why 是第一个没查到的原因 */
  unknown: number
  why: string
}

/**
 * 一键删除一批对话：有没合并的独立分支的不在这里删，免得改动悄悄丢掉；要删就单独删，会先警告。
 * 查不出来（接口失败、git 没读出来）按「不知道」留着并告诉用户，不当成没有独立分支：
 * 对话进回收站后到期会连目录和分支一起清掉，那时已经没有机会再提醒
 */
export async function deleteIdleChats(
  ids: string[],
  io: { worktrees: (id: string) => Promise<{ items: WorktreeItem[] }>; remove: (id: string) => Promise<unknown> },
): Promise<BulkDeleted> {
  const r: BulkDeleted = { ids: [], failed: 0, unmerged: 0, unknown: 0, why: '' }
  const unsure = (why: string) => {
    r.unknown++
    r.why ||= why
  }
  for (const id of ids) {
    let risky: WorktreeItem[]
    try {
      risky = riskyOf((await io.worktrees(id)).items)
    } catch (e) {
      unsure((e as Error).message)
      continue
    }
    if (risky.some(needsMerge)) r.unmerged++
    else if (risky.length) unsure(risky[0].unreadable ?? '')
    else
      await io.remove(id).then(
        () => r.ids.push(id),
        () => r.failed++,
      )
  }
  return r
}
