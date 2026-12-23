/**
 * 归档对话：归档的不再接收结果，后台命令要一起停掉。停它们要等进程退出，等的时候对话可能又开始执行了
 * （用户发了消息、排着的消息接上了），那时照旧归档的话，它就在列表外面自己跑，用户看不到。
 * 所以停完还要再看一次，又开始执行的不归档。自动归档也在这里。
 */
import { autoArchivePicks, taskDeleted } from '../../shared/task.ts'
import { forgetClaims } from '../claims.ts'
import { getSettings } from '../settings.ts'
import { cancelWait } from '../exec/steering.ts'
import { log } from '../log.ts'
import type { TasksScope } from './scope.ts'
import type { Live } from './types.ts'

type ArchiveScope = Pick<TasksScope, 'live' | 'store' | 'startQueue' | 'claims' | 'endBackground'>

/** 正在执行这一轮，或者刚占到执行位、还在启动；只是活着（等下一句、预热）的不算 */
const turnRunning = (e: Live | undefined) => !!e && (e.task.working || (!e.done && !e.task.prewarming))

/**
 * 归档前收掉这个对话：结束只是活着的进程和它名下的子对话，停掉后台命令。
 * 返回空表示收好了、可以归档；before 一开始就在执行，什么都没动；after 停后台命令的时候又开始执行了
 */
export async function closeForArchive(
  s: ArchiveScope & Pick<TasksScope, 'stopTask' | 'closeChildren'>,
  id: string,
): Promise<'' | 'before' | 'after'> {
  const close = (e: Live | undefined) => {
    if (!e) return
    if (!cancelWait(id)) s.stopTask(id, 'archive')
    else void s.closeChildren(id)
  }
  const e = s.live.get(id)
  if (turnRunning(e)) return 'before'
  close(e)
  await s.endBackground(id)
  const now = s.live.get(id)
  if (turnRunning(now)) return 'after'
  // 等的时候打开了对话页、又预热起来的：同样收掉。原来那份正在收尾，不能再停一次（会被记成中途停下）
  if (now !== e) close(now)
  return ''
}

/** 自动归档（设置里的 autoArchiveDays，默认关）：只改 archived，不动列表时间；归档的对话随时可以取消归档 */
export async function autoArchive(s: ArchiveScope) {
  const { autoArchiveDays: days } = await getSettings()
  if (!days) return
  const alive = (id: string) => s.live.has(id) || s.startQueue.has(id)
  // 回收站里的不算：它们已经不在列表里了，到期会被物理删除
  const all = async () => (await s.store.list()).filter((x) => !taskDeleted(x))
  let done = 0
  for (const id of autoArchivePicks(await all(), days, Date.now(), alive)) {
    // 一个个停、一个个等，排在后面的轮到时可能早就用过了：按现在的样子再判一次
    const family = (await all()).filter((x) => x.id === id || x.parentTaskId === id)
    if (!autoArchivePicks(family, days, Date.now(), alive).includes(id)) continue
    // 和手动归档一样：归档的对话不再接收结果，后台命令一起停掉。只改任务本身，不读写对话文件
    await s.endBackground(id)
    // 停的时候它或它的子对话又开始执行了：不归档，下一次再看
    if (family.some((x) => alive(x.id))) continue
    await s.store.updateMeta(id, { archived: true }, { keepUpdatedAt: true })
    const tk = family.find((x) => x.id === id)
    if (tk) forgetClaims(s.claims, tk)
    done++
  }
  if (done) log.info('task', '自动归档很久没动的对话', { 天数: days, 对话: done })
}

/** 启动一分钟后看一次，之后每小时一次 */
export function armAutoArchive(s: ArchiveScope) {
  const run = () => void autoArchive(s).catch((e) => log.warn('task', '自动归档失败', { error: (e as Error).message }))
  setTimeout(() => {
    run()
    setInterval(run, 3_600_000).unref()
  }, 60_000).unref()
}
