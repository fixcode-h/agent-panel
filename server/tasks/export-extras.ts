/**
 * 导出包里排查用的附带信息：运行环境（系统、用到的 CLI 的版本）、每个对话的日志末尾、导出时还没跑完的工具调用。
 * 只有对话记录时，「这个版本的 CLI 才有的行为」「那两分钟面板在等什么」都看不出来
 * （2026-12-18 用户导出的 Codex 对话：工具全被拒、20 多次模型请求只看得到 5 次工具调用，包里没有能对上的记录）。
 * 导入时不用这些字段
 */
import { readFile } from 'node:fs/promises'
import type { Task } from '../../shared/schema.ts'
import { redactSecrets, type TaskExport } from '../../shared/tasks/export.ts'
import { knownVersion } from '../detect.ts'
import { taskLogPath } from './log.ts'

/** 每个对话的日志只带最后这么多字：够看最近几轮经历了什么，子对话多时也不至于撑大包 */
const LOG_CHARS = 60_000
/** 整个包里日志合计的上限：超过后面的对话不再带 */
const LOGS_TOTAL_CHARS = 600_000

/** 这棵树里用到的 CLI：对话自己的、每条回复实际跑的 */
function clisOf(tree: Task[]) {
  const ids = new Set<string>()
  for (const tk of tree) {
    if (tk.cli) ids.add(tk.cli)
    for (const m of tk.messages) if (m.run?.cli) ids.add(m.run.cli)
  }
  return [...ids]
}

export function exportEnv(tree: Task[]): NonNullable<TaskExport['env']> {
  return {
    os: process.platform,
    clis: Object.fromEntries(clisOf(tree).map((id) => [id, knownVersion(id)])),
  }
}

/** 日志末尾：从整行开始，去掉密钥 */
function tail(text: string) {
  if (text.length <= LOG_CHARS) return text
  const cut = text.slice(-LOG_CHARS)
  return cut.slice(cut.indexOf('\n') + 1)
}

/** 各对话的日志：父对话的 task 为空，子对话按包里的 id */
export async function exportLogs(root: Task, tree: Task[]): Promise<NonNullable<TaskExport['logs']>> {
  const out: NonNullable<TaskExport['logs']> = []
  let total = 0
  // 父对话排最前：超过合计上限时先保住它的
  for (const tk of [root, ...tree.filter((x) => x.id !== root.id)]) {
    const file = taskLogPath(tk.id)
    if (!file) continue
    const text = redactSecrets(tail(await readFile(file, 'utf8').catch(() => '')))
    if (!text.trim() || total + text.length > LOGS_TOTAL_CHARS) continue
    total += text.length
    out.push({ task: tk.id === root.id ? '' : tk.id, title: tk.title, text })
  }
  return out
}

/** 一个对话最多列这么多条：没跑完的一般就一两条，多了是数据有问题，别撑大包 */
const PENDING_PER_TASK = 20

/** 导出时还没跑完的工具调用：父对话的 task 为空，子对话按包里的 id */
export function exportPending(root: Task, tree: Task[], now = Date.now()): NonNullable<TaskExport['pending']> {
  const out: NonNullable<TaskExport['pending']> = []
  for (const tk of [root, ...tree.filter((x) => x.id !== root.id)]) {
    const running = tk.messages.flatMap((m) => m.tools ?? []).filter((x) => x.running)
    for (const x of running.slice(-PENDING_PER_TASK))
      out.push({
        task: tk.id === root.id ? '' : tk.id,
        kind: x.kind,
        label: redactSecrets(x.label).slice(0, 500),
        ...(x.startedAt ? { forMs: Math.max(0, now - x.startedAt) } : {}),
      })
  }
  return out
}
