/**
 * 把一个项目的对话交给「从以前的对话里找」（server/knowledge/history）：列出有哪些、用户说过多少话，再按需读一棵对话树的全文。
 * 读全文走 readMessages、不进内存缓存：一次看几十个对话，不能把用户正开着的挤出去
 */
import type { HistoryTask } from '../../shared/knowledge/history/material.ts'
import type { HistoryTalk } from '../../shared/knowledge/history/pick.ts'
import { saidIn, sameWords } from '../../shared/knowledge/history/said.ts'
import type { Task, TaskMessage } from '../../shared/schema.ts'
import { taskDeleted } from '../../shared/task.ts'
import type { TasksScope } from './scope.ts'

export interface TalkSource {
  /** 这个项目的顶层对话（回收站里的不算），带上名下子对话里用户说的话 */
  list(projectId: string): Promise<HistoryTalk[]>
  /** 一个顶层对话和它名下的子对话，带全部消息；排队等着看的时候被删掉了的返回空 */
  read(id: string, projectPath: string): Promise<HistoryTask[]>
}

/** 工具只留是什么、成没成：输出一条就有几千字，整棵树一起放在内存里能到几个 G */
const slim = (m: TaskMessage): TaskMessage =>
  m.tools.length ? { ...m, tools: m.tools.map(({ input: _i, output: _o, ...x }) => x) } : m

export function talkSource(sc: Pick<TasksScope, 'store' | 'live'>): TalkSource {
  /** 这棵树上的全部对话，顶层的在最前 */
  const treeOf = async (root: Task) => {
    const out = [root]
    for (const t of out) out.push(...(await sc.store.childrenOf(t.id)).filter((x) => !taskDeleted(x)))
    return out
  }
  return {
    async list(projectId) {
      const roots = (await sc.store.list()).filter(
        (t) => t.projectId === projectId && !t.parentTaskId && !taskDeleted(t),
      )
      const trees = await Promise.all(roots.map(treeOf))
      // 早建的先数：分叉出来的对话连以前的话一起抄了一份，那几句归原来的对话
      trees.sort((a, b) => Date.parse(a[0].createdAt) - Date.parse(b[0].createdAt))
      const known = new Set<string>()
      return trees.map((tree) => {
        const mine = new Map<string, { at: string; len: number }>()
        const copied = new Set<string>()
        for (const s of tree.flatMap(saidIn)) {
          const key = sameWords(s)
          if (known.has(key)) copied.add(key)
          else mine.set(key, { at: s.at, len: s.text.length })
        }
        for (const key of mine.keys()) known.add(key)
        return {
          id: tree[0].id,
          title: tree[0].title,
          said: [...mine.values()],
          ...(copied.size && { copied }),
          busy: tree.some((t) => !!sc.live.get(t.id)?.task.working),
        }
      })
    },
    async read(id, projectPath) {
      const root = await sc.store.getMeta(id)
      if (!root || taskDeleted(root)) return []
      const out: HistoryTask[] = []
      // 一个一个读：几十个子对话一起读，光解析就能让面板停住两秒
      for (const t of await treeOf(root)) {
        // 对话文件丢了、坏了的，任务文件里还有用户说过的话
        const messages = (await sc.store.readMessages(t.id)) ?? t.messages
        out.push({
          id: t.id,
          title: t.title,
          messages: messages.map(slim),
          roots: [projectPath, t.worktree?.path ?? ''].filter(Boolean),
          ...(t.analysis && { analysis: t.analysis }),
        })
      }
      return out
    },
  }
}
