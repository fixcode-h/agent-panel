import path from 'node:path'
import { HistoryState } from '../../../shared/knowledge/history/types.ts'
import { resourceChanged } from '../../page-events.ts'
import { enqueueWrite, writeTextAtomic } from '../../projects/lessons.ts'
import { DATA_DIR, readJson } from '../../store.ts'

/** 后台任务里这种作业的名字：清数据、导入数据前要看它在不在跑 */
export const HISTORY_JOB = 'knowledge-history'

/**
 * 「从以前的对话里找」找到了什么、看过哪些对话：每个项目一个 JSON，放数据目录 knowledge-history/。
 * 里面有用户在对话里的原话，只在本机，不写进项目。改完通知开着这一页的页面重取
 */
const fileOf = (projectId: string) =>
  path.join(DATA_DIR, 'knowledge-history', `${projectId.replace(/[^A-Za-z0-9_-]/g, '_')}.json`)

export async function readHistory(projectId: string): Promise<HistoryState> {
  return HistoryState.parse((await readJson(fileOf(projectId))) ?? {})
}

/** 正在找的项目，和找的这段时间里彻底删掉了的对话 */
const deleted = new Map<string, Set<string>>() // 模块状态：运行时，找完就去掉

/**
 * 找的时候跑在这里面：这期间删掉的对话，写结果时一律去掉。模型的回答可能在路上，
 * 手里拿的还是删之前的条目，直接写回去等于把刚清掉的原话又存了一份
 */
export async function whileFinding<T>(projectId: string, run: () => Promise<T>): Promise<T> {
  deleted.set(projectId, new Set())
  try {
    return await run()
  } finally {
    deleted.delete(projectId)
  }
}

/** 找的这段时间里被彻底删掉了：后面几段不用再发给模型 */
export const deletedNow = (projectId: string, taskId: string) => !!deleted.get(projectId)?.has(taskId)

/** 去掉这些对话里说过的；只剩它们说过的那几条整条去掉 */
const without = (s: HistoryState, gone: ReadonlySet<string>): HistoryState => ({
  ...s,
  convs: s.convs.filter((c) => !gone.has(c.id)),
  items: s.items.flatMap((i) => {
    const quotes = i.quotes.filter((q) => !gone.has(q.task))
    const { opposite, ...rest } = i
    return quotes.length ? [{ ...rest, quotes, ...(opposite && !gone.has(opposite.task) && { opposite }) }] : []
  }),
})

/** 读改写，同一个项目排队：几个对话同时看完时不互相盖 */
export async function updateHistory(projectId: string, fn: (cur: HistoryState) => HistoryState): Promise<HistoryState> {
  const file = fileOf(projectId)
  let next!: HistoryState
  await enqueueWrite(file, async () => {
    const now = fn(await readHistory(projectId))
    const gone = deleted.get(projectId)
    next = HistoryState.parse(gone?.size ? without(now, gone) : now)
    await writeTextAtomic(file, JSON.stringify(next, null, 2))
  })
  resourceChanged('knowledge-history', [projectId])
  return next
}

/** 对话彻底删掉了：里面说过的话也不留，之后再找时更不能又发给模型 */
export async function forgetTalks(projectId: string, taskIds: string[]) {
  for (const id of taskIds) deleted.get(projectId)?.add(id)
  if (!(await readJson(fileOf(projectId)))) return
  const gone = new Set(taskIds)
  await updateHistory(projectId, (s) => without(s, gone))
}
