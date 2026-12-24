import type { TaskMessage } from '../schema.ts'
import { leftFiles } from '../turn/left-files.ts'

/**
 * 上次被父对话验收（合回）之后，这个对话还有没有改过文件（碰杯复盘 A5）。
 * 共用目录（P4、没有版本管理）的改动清单会一直留着已经验收过的文件，评审门禁只看清单不空，
 * 于是合回之后只回答了几个问题、一行没改的一轮也被要求再派一次评审。
 * 只认真改文件的调用（kind 为 edit）和每轮记下的改动，光跑命令不算：测试、编译不改代码。
 * 不是 git 的项目里命令改了、没有留底的文件只列在卡片上，同样不算（ADR 0112）：
 * 它们多半是编译、测试的产物，算进来的话验收后跑一次测试又要重新评审。
 * 这一轮还没结束时，命令改的还没记进消息：收尾门禁另外看快照或留底（server/tasks/merge/fresh-changes.ts 的 editedAfterAccept）
 */
export function editedSince(messages: Pick<TaskMessage, 'role' | 'at' | 'tools' | 'turnChanges'>[], since: string) {
  return messages.some((m) => {
    if (m.role !== 'agent') return false
    if (m.at > since && m.tools.some((x) => x.kind === 'edit')) return true
    const byCommand = new Set(m.turnChanges?.unkept?.flatMap((u) => (u.why === 'command' ? [u.path] : [])))
    return filesSince(m, since).some((f) => !byCommand.has(f))
  })
}

/**
 * 这条总结记着的一轮改动里，since 之后改的是哪些。父对话在这一轮中间收下过的只算收下以后的那一段：
 * 总结可能比收下早（改完、说完了父对话才收）也可能晚，只看总结的时间会漏掉后面改的，或者把收下过的又算一遍。
 * 之后撤掉的不算：整轮撤的、在右栏一个个撤的都是
 */
export function filesSince(m: Pick<TaskMessage, 'at' | 'turnChanges'>, since: string): string[] {
  const c = m.turnChanges
  if (!c || (m.at <= since && !(c.accepted && c.accepted.at >= since))) return []
  const left = leftFiles(c).map((f) => f.path)
  return c.accepted ? c.accepted.files.filter((f) => left.includes(f)) : left
}
