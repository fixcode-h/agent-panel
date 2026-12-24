/**
 * 钩子没到的改动（ADR 0112）：设置里按 CLI 关了工具前事件、CLI 版本太老、钩子没跑起来时，CLI 报了改文件、面板却没赶上留底。
 * 退路：看到调用的那一刻读下来的内容（ledger.ts 的 keepNamed）可能已经是改完的，不能直接信；
 * 和 P4 库里这个工作区的版本一字不差，才说明它确实是改之前的样子。对不上、连不上、不是 P4 的，照实标「没有留底」
 */
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { log } from '../../log.ts'
import { p4Print } from '../../vcs/p4-print.ts'
import { p4Esc } from '../../vcs/p4-path.ts'
import { EARLY_MS, keepable, sameSnap, takeSnap, touchedByOther } from './ledger.ts'
import { putBlob, type KeptFile, type Snap } from './store.ts'

/** 最多拿这么多个文件去问 P4：平时一个都没有 */
const ASK_MAX = 50

const lf = (b: Buffer) => Buffer.from(b.toString('latin1').replace(/\r\n/g, '\n'), 'latin1')

/** at 是这一轮开始的时间 */
export async function missedFiles(
  taskId: string,
  { dir, at: begun }: { dir: string; at: string },
  seen: Map<string, Buffer | null | undefined>,
  p4: boolean,
): Promise<Record<string, KeptFile>> {
  const out: Record<string, KeptFile> = {}
  let asked = 0
  for (const [rel, was] of seen) {
    const abs = path.join(dir, rel)
    const now = await readFile(abs).catch(() => null)
    // 看到的和现在一样：没改成（被拒绝、失败）。文件是这一轮里写的，就是看到时已经改完了，不能当成没改
    if ((was === now || (was && now?.equals(was))) && !(await wroteSince(taskId, abs, Date.parse(begun) - EARLY_MS)))
      continue
    const to = await takeSnap(taskId, abs).catch(() => undefined)
    if (!to) continue
    const at = new Date().toISOString()
    const none = (): Snap => ({ why: now && !keepable(now) ? 'binary' : 'missed', size: -1, mtime: -1 })
    let from = none()
    // 看到调用时还没有这个文件、现在有了：就是新建的
    if (was === null) from = { gone: true }
    else if (was && keepable(was) && p4 && asked++ < ASK_MAX && (await matchesHave(abs, dir, was))) {
      const h = await putBlob(taskId, was)
      from = h ? { h } : { why: 'full', size: was.length, mtime: 0 }
    }
    if (!sameSnap(from, to)) out[rel] = { steps: [{ at, from, to }] }
  }
  const lost = Object.entries(out).flatMap(([f, x]) => ('why' in x.steps[0].from ? [f] : []))
  if (Object.keys(out).length)
    log.warn('task', '有改动没等到工具前钩子', {
      task: taskId,
      files: Object.keys(out).length,
      没留底: lost.slice(0, 20),
    })
  return out
}

/** 这一轮里写过它，又不是别的对话写的 */
async function wroteSince(taskId: string, abs: string, since: number) {
  const st = await stat(abs).catch(() => undefined)
  return !!st && st.mtimeMs >= since && !touchedByOther(abs, taskId, since)
}

/** Windows 工作区里 p4 给的换行可能不一样：换行不算，其余一字不差 */
async function matchesHave(abs: string, dir: string, was: Buffer) {
  const have = await p4Print(`${p4Esc(abs)}#have`, dir).catch(() => null)
  return !!have && (have.equals(was) || lf(have).equals(lf(was)))
}
