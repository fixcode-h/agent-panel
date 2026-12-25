import type { Task, TaskMessage } from '../schema.ts'
import { splitTurns, type RecordedMessage } from '../conv-changes.ts'
import { leftEdits, leftFiles } from '../turn/left-files.ts'

/**
 * 上次被父对话验收（合回）之后，这个对话还有没有改过文件（碰杯复盘 A5）。
 * 共用目录（P4、没有版本管理）的改动清单会一直留着已经验收过的文件，评审门禁只看清单不空，
 * 于是合回之后只回答了几个问题、一行没改的一轮也被要求再派一次评审。
 *
 * 有改动记录的那一轮只按记录算，之后撤掉的不算：编辑工具的调用撤了也还留在消息里，再看它的话，
 * 改动撤光了还说改过，父对话收不了、要它为已经不存在的改动再请一次收尾。
 * 还没有记录的（这一轮没结束、以前的对话）只认真改文件的调用（kind 为 edit，被拦下、没改成的不算），光跑命令不算：测试、编译不改代码。
 * 不是 git 的项目里命令改了、没有留底的文件只列在卡片上，同样不算（ADR 0112）：
 * 它们多半是编译、测试的产物，算进来的话验收后跑一次测试又要重新评审。
 * 撤回时截掉、文件还留着的那几轮（TaskChild.cutTurns）照样算。
 * 这一轮还没结束时，命令改的还没记进消息：收尾门禁另外看快照或留底（server/tasks/merge/fresh-changes.ts 的 editedAfterAccept）
 */
export function editedSince(tk: { messages: RecordedMessage[]; child?: Task['child'] }, since: string): boolean {
  const left = (m: Pick<TaskMessage, 'at' | 'turnChanges'>) => {
    const mine = new Set(leftEdits(m.turnChanges).map((f) => f.path))
    return filesSince(m, since).some((f) => mine.has(f))
  }
  return (
    !!tk.child?.cutTurns?.some(left) ||
    splitTurns(tk.messages).some(({ messages, record }) =>
      record
        ? left(record)
        : messages.some(
            (m) => m.role === 'agent' && m.at > since && m.tools.some((x) => x.kind === 'edit' && !x.failed),
          ),
    )
  )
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
