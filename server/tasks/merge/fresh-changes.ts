import type { Task } from '../../../shared/schema.ts'
import { ownFiles, taskChanges } from '../../own-changes.ts'
import { peekTurnFiles } from '../../turn/changes.ts'
import { changedSinceAccept, generatedFile, sinceReview } from '../../exec/review-since.ts'
import type { ChangedSince } from '../../../shared/review/since.ts'
import { keptEdits, markReview } from '../../turn/keep/since.ts'
import { isGit } from '../helpers.ts'

/**
 * 请父对话收尾前把改动清单补到现在：清单在写文件后隔 1.5 秒才刷新，用命令、脚本改的文件要到一轮结束才记上，
 * 而 submit_merge 就在这一轮里调用。照旧的清单看，刚改完马上收尾的会被当成没改过文件，
 * 共用目录的子对话就不用评审、方案范围和临时代码也查不到。
 * 只补不减：git 没读出来时保持原样。留底读不出来时返回一句原因，这次先不收
 */
export async function catchUpChanges(tk: Task, dir: string): Promise<string> {
  const unread = await catchUpKept(tk, dir)
  if (unread) return unread
  const turn = await peekTurnFiles(tk.id).catch(() => [])
  const now = await taskChanges(dir, tk, turn, turn).catch(() => null)
  if (!now?.length) return ''
  const all = new Map(tk.changes.map((c) => [c.path, c]))
  for (const c of now) all.set(c.path, c)
  tk.changes = [...all.values()]
  return ''
}

/**
 * 靠留底记的对话（P4、SVN、没有版本管理）：清单只记 CLI 报的写文件，`sed -i`、rm、mv 改的有留底、不在清单里，补上。
 * 留底分得清是谁改的，不在跑的时候也能补。git 项目没有留底，什么都不做。
 * 读不出来（文件正被别的程序占着）返回一句原因：当成没改过的话，只用命令改了代码的就不要求评审了
 */
export async function catchUpKept(tk: Task, dir: string): Promise<string> {
  let more: Awaited<ReturnType<typeof keptEdits>>
  try {
    more = await keptEdits(tk, dir)
  } catch (e) {
    return `读不出这个对话改了哪些文件（${(e as Error).message}）：稍后再试一次。`
  }
  for (const { path, add, del } of more ?? [])
    if (!tk.changes.some((c) => c.path === path)) tk.changes.push({ path, add, del })
  return ''
}

/**
 * 上次验收之后又自己动手改过没有。editedSince 看消息：命令改的要到一轮结束才记进去，而 submit_merge 就在这一轮里调用，
 * 验收以后只用 `sed -i` 又改了代码、马上收尾的会被当成没改过。git 项目看快照，别的看留底。
 * 读不出来算改过：接着往下看上次评审，那里会说为什么读不出来
 */
export const editedAfterAccept = (tk: Task, dir: string, at: string): Promise<boolean> =>
  isGit(dir)
    .then(async (git) => (git && (await changedSinceAccept(dir, tk))) || !!(await keptEdits(tk, dir, at))?.length)
    .catch(() => true)

/**
 * 上次验收之后又用改文件的工具改过没有：一轮结束时看还能不能凭上次验收收口。只认工具调用，不看快照和留底：
 * 父对话收下以后马上接着在同一个目录里做事，那里面分不清是谁改的，没再改的也会被拦下
 */
export const handEditedSince = (tk: Task, dir: string, at: string): boolean => {
  const later = tk.messages
    .filter((m) => m.at > at)
    .map((m) => ({ ...m, turnChanges: undefined, tools: m.tools.filter((x) => !x.failed) }))
  return [...ownFiles({ messages: later, changes: [] }, dir)].some((f) => !generatedFile(f))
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
