/**
 * 工作总结的代码改动材料（ADR 0056）：报告里的 Bug 要贴关键修改代码，CLI 只能从这里给的真实改动里挑。
 *
 * 可能在修 Bug 的对话（用户报了问题，或写了「修复」总结卡）先给；需求也带关键代码时（设置「需求带关键代码」，ADR 0101）
 * 其余有改动的对话接着给，预算用完为止。
 * 改动从每轮记下的区间取（git 快照，不是 git 的项目是面板留底）（和对话里「已更改 N 个文件」同一份），测试、文档、锁文件不放；
 * 每个对话、全部对话各有字数上限，超出的写明截断了。取不到（快照被清理、目录没了）就不给，记日志，报告照常生成。
 */
import { spansDiff } from '../turn/spans.ts'
import { log } from '../log.ts'
import { SUMMARY_DIFF_TASK_CHARS, SUMMARY_DIFF_TOTAL_CHARS, type DayProject } from '../../shared/summary/index.ts'

/** 不放进材料的文件：测试、文档、锁文件、快照和样本，这些不是「修复的关键代码」 */
const SKIP_FILE =
  /(?:\.test\.|\.spec\.|(?:^|\/)(?:tests?|__tests__|fixtures|__snapshots__)\/|\.md$|\.lock$|package-lock\.json$|pnpm-lock\.yaml$|\.snap$)/i

/** 一段统一差异按文件拆开，去掉不放的文件和用户单独撤掉的（undone） */
function keepFiles(diff: string, undone: string[] = []) {
  return diff
    .split(/(?=^diff --git )/m)
    .filter((part) => {
      const m = /^diff --git a\/(.+?) b\//.exec(part)
      return m && !SKIP_FILE.test(m[1]) && !undone.includes(m[1]) && !/^Binary files /m.test(part)
    })
    .join('')
}

/** 一个对话留下来的代码改动：一段一段取，哪一轮里单独撤掉的只从那一轮里去掉，之后又改的照样给 */
async function codeOf(dir: string, spans: DayProject['tasks'][number]['spans']) {
  const parts: string[] = []
  for (const { undone, ...span } of spans) parts.push(keepFiles(await spansDiff(dir, [span]), undone))
  return parts.filter(Boolean).join('\n').trim()
}

/** 截到 max 字：在行尾断开，写明后面还有多少字没放 */
function cut(text: string, max: number) {
  if (text.length <= max) return text
  const head = text.slice(0, max)
  const at = head.lastIndexOf('\n')
  const kept = at > 0 ? head.slice(0, at) : head
  return `${kept}\n…（后面还有 ${text.length - kept.length} 字的改动没有放进来）`
}

/**
 * 给对话填上 code（就地改 projects）：先给可能在修 Bug 的，needs 为真时再给其余有改动的。dirOf 按项目 id 给出跑 git 的目录：
 * 快照树存在项目仓库的对象库里，独立分支（worktree）和项目目录共用，用项目目录就能读到
 */
export async function attachCode(projects: DayProject[], dirOf: (projectId: string) => string, needs = false) {
  let left = SUMMARY_DIFF_TOTAL_CHARS
  const isBug = (task: DayProject['tasks'][number]) => task.userBug || !!task.fixCard
  // 两轮：问题的关键代码最要紧，预算先给它们
  const rounds = needs ? [true, false] : [true]
  for (const bugRound of rounds)
    for (const p of projects) {
      const dir = dirOf(p.projectId)
      if (!dir) continue
      for (const task of p.tasks) {
        if (left <= 0) return
        if (isBug(task) !== bugRound || !task.spans.length) continue
        // 快照被清理、目录没了时读不出来：这个对话就不给代码，报告照常生成（Bug 条目没有关键代码）
        const diff = await codeOf(dir, task.spans).catch((e) => {
          log.warn('summary', '取对话的代码改动失败', { task: task.id, error: (e as Error).message })
          return ''
        })
        if (!diff) continue
        task.code = cut(diff, Math.min(SUMMARY_DIFF_TASK_CHARS, left))
        left -= task.code.length
      }
    }
}
