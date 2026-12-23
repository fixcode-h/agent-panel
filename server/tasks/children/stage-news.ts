import { childStage, letterStage, stageRows, type ChildStage } from '../../../shared/children/stage.ts'
import type { Agent, Task } from '../../../shared/schema.ts'
import { taskGone } from '../../../shared/task.ts'
import { taskMap } from '../../runtime/task-state.ts'
import { freshTask } from '../read.ts'
import type { TasksScope } from '../scope.ts'

/** 一次最多带几个子对话的变化：多了挤占工具结果，其余的在下一轮的「现有子对话」和 list_conversations 里 */
const NEWS_MAX = 5

/**
 * 这个父对话这一次执行里看到过的子对话阶段（报告 B6）：变了才说一次，不变不重复。
 * 只在内存里：每一轮的提示词都带着当时的「现有子对话」一段（变了才重发，见 shared/prompt/delta.ts），重启后从那里重新算起
 */
export function createChildNews(sc: Pick<TasksScope, 'live' | 'store'>, parentId: string, agents: Agent[]) {
  const seen = new Map<string, ChildStage>()
  return async (decidedOnly = false): Promise<string> => {
    const rows: { id: string; title: string; text: string }[] = []
    for (const k of await sc.store.childrenOf(parentId)) {
      const cur = freshTask(sc, k)
      if (cur.resolved || taskGone(cur)) continue
      const now = childStage(cur, agents)
      const old = seen.get(k.id)
      if (old && old.text === now.text) continue
      if (old && decidedOnly && old.decided === now.decided) continue
      // 超过条数的先不算看过，下一次再说
      if (old && rows.length >= NEWS_MAX) continue
      seen.set(k.id, now)
      // 第一次见到的不说：它是这一轮提示词里列过的，或者父对话刚建的
      if (old && now.text) rows.push({ id: k.id, title: cur.title, text: now.text })
    }
    return stageRows(rows)
  }
}

/** 子对话上一次在信里看到的自己的阶段：没变就不再附 */
const told = taskMap<string>('children.stage-news 信里附过的阶段') // 运行时（task-state 登记）：重启后最多再附一次

/**
 * 父对话写给子对话的信，末尾附上子对话现在的阶段：信是照父对话手上的状态写的，用户刚点了确认时里面的条件句就过时了。
 * 没有阶段、和上一封附的一样时原样返回。它在等的提问不写：这封信往往就是回答
 */
export async function withStage(sc: Pick<TasksScope, 'deps'>, child: Task, letter: string): Promise<string> {
  // 只有认评审子任务要角色列表：没派过子任务就不读
  const agents = child.steps.some((x) => x.slot === 'sub') ? await sc.deps.agents.list().catch(() => []) : []
  const { text } = childStage({ ...child, requests: [], child: { ...child.child, parentAsks: undefined } }, agents)
  if (!text || told.get(child.id) === text) return letter
  told.set(child.id, text)
  return `${letter}\n\n${letterStage(text)}`
}
