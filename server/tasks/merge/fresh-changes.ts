import type { Task } from '../../../shared/schema.ts'
import { taskChanges } from '../../own-changes.ts'
import { peekTurnFiles } from '../../turn/changes.ts'

/**
 * 请父对话收尾前把改动清单补到现在：清单在写文件后隔 1.5 秒才刷新，用命令、脚本改的文件要到一轮结束才记上，
 * 而 submit_merge 就在这一轮里调用。照旧的清单看，刚改完马上收尾的会被当成没改过文件，
 * 共用目录的子对话就不用评审、方案范围和临时代码也查不到。
 * 只补不减：不是 git 的目录、git 没读出来时保持原样
 */
export async function catchUpChanges(tk: Task, dir: string): Promise<void> {
  const now = await taskChanges(dir, tk, await peekTurnFiles(tk.id).catch(() => [])).catch(() => null)
  if (!now?.length) return
  const all = new Map(tk.changes.map((c) => [c.path, c]))
  for (const c of now) all.set(c.path, c)
  tk.changes = [...all.values()]
}
