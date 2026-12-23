import type { Task } from '../../../shared/schema.ts'
import { taskChanges } from '../../own-changes.ts'
import { peekTurnFiles } from '../../turn/changes.ts'
import { generatedFile, sinceReview } from '../../exec/review-since.ts'
import type { ChangedSince } from '../../../shared/review/since.ts'
import { keptEdits, markReview } from '../../turn/keep/since.ts'
import { isGit } from '../helpers.ts'

/**
 * 请父对话收尾前把改动清单补到现在：清单在写文件后隔 1.5 秒才刷新，用命令、脚本改的文件要到一轮结束才记上，
 * 而 submit_merge 就在这一轮里调用。照旧的清单看，刚改完马上收尾的会被当成没改过文件，
 * 共用目录的子对话就不用评审、方案范围和临时代码也查不到。
 * 只补不减：git 没读出来时保持原样
 */
export async function catchUpChanges(tk: Task, dir: string): Promise<void> {
  if (await catchUpKept(tk, dir)) return
  const now = await taskChanges(dir, tk, await peekTurnFiles(tk.id).catch(() => [])).catch(() => null)
  if (!now?.length) return
  const all = new Map(tk.changes.map((c) => [c.path, c]))
  for (const c of now) all.set(c.path, c)
  tk.changes = [...all.values()]
}

/**
 * 不是 git 的目录（P4、SVN、没有版本管理）：清单只记 CLI 报的写文件，`sed -i`、rm、mv 改的有留底、不在清单里，补上。
 * 留底分得清是谁改的，不在跑的时候也能补。返回这个目录是不是靠留底记的
 */
export async function catchUpKept(tk: Task, dir: string): Promise<boolean> {
  if (await isGit(dir)) return false
  const more = await keptEdits(tk, dir).catch(() => [])
  for (const { path, add, del } of more) tk.changes.push({ path, add, del })
  return true
}

/** 请求收尾的那一刻记个标记。git 项目不记：共用目录里的快照分不清是它改的还是父对话改的，会误拦 */
export const wrapMark = async (tk: Task, dir: string) =>
  (await isGit(dir)) ? undefined : (await markReview(tk, dir).catch(() => undefined))?.mark

/**
 * 请求收尾之后又改了的文件（提示里说了不要再改，模型有时还是顺手补一笔）：这部分没评过、没验过，父对话不能就这么收。
 * 没有标记（git 项目、旧记录）、接不上、一时读不出来的照原来的收
 */
export async function changedAfterWrap(tk: Task, dir: string): Promise<ChangedSince[]> {
  const req = tk.child?.wrapRequest
  if (!req?.mark || (await isGit(dir))) return []
  const r = await sinceReview(dir, tk, { snapshot: req.mark, startedAt: req.at }).catch(() => null)
  return r && 'files' in r ? r.files.filter((f) => !generatedFile(f.path)) : []
}
