import { randomUUID } from 'node:crypto'
import { t } from '../../shared/i18n.ts'
import type { Task } from '../../shared/schema.ts'
import { freeWhy, stopFree, type StopFree } from '../hooks/keep-going.ts'
import { readTask } from './read.ts'
import type { TasksScope } from './scope.ts'

/** 对话里那一行：为什么停在没做完的地方、面板为什么没推，要接着做怎么办 */
const lineOf = (why: Exclude<StopFree, ''>) =>
  why === 'override'
    ? t('按你的放行停在这里，面板不再催它：要接着做就发一条消息')
    : t('「没做完不收尾」关着，面板没有催它接着做：要接着做就发一条消息')

/**
 * 对话停在没做完的地方时写一行，免得看起来像做完了。不是警告（停下是用户要的），也不带 panel（不交给 CLI、不算输入）。
 * 用户每次发话之后最多写一行：后台结果这类又开几轮、每轮都停在这里时不重复刷
 */
async function noteLine(sc: Pick<TasksScope, 'live' | 'store'>, id: string, why: Exclude<StopFree, ''>) {
  const tk = await readTask(sc, id)
  if (!tk) return
  const text = lineOf(why)
  const from = tk.messages.map((m) => m.role === 'user' && !m.panel).lastIndexOf(true)
  if (tk.messages.slice(from + 1).some((m) => m.role === 'system' && !m.panel && m.text === text)) return
  const at = new Date().toISOString()
  tk.messages.push({ id: randomUUID(), role: 'system', agentId: '', step: '', text, tools: [], at })
  tk.updatedAt = at
  const entry = sc.live.get(id)
  if (entry) entry.rev++
  await sc.store.update(id, tk)
}

/**
 * 一轮结束后要推它接着做之前问一次：用户放行过、或关掉了「没做完不收尾」（和结束前钩子同一个判断，
 * server/hooks/keep-going.ts）的不推，只在对话里留一行、日志里记一笔。返回 true 表示这次不推
 */
export async function letGo(
  sc: Pick<TasksScope, 'live' | 'store'>,
  tk: Task,
  say: (data: Record<string, unknown>) => void,
  data: Record<string, unknown> = {},
): Promise<boolean> {
  const free = await stopFree(tk)
  if (!free) return false
  say({ action: 'none', reason: freeWhy(free), ...data })
  await noteLine(sc, tk.id, free)
  return true
}
