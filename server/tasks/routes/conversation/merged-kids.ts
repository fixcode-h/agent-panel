import { diagnosisLeft } from '../../../../shared/bug/phase.ts'
import { settleWait } from '../../../../shared/plan/index.ts'
import type { Task } from '../../../../shared/schema.ts'
import { taskDeleted } from '../../../../shared/task.ts'
import { log } from '../../../log.ts'
import { isolated } from '../../helpers.ts'
import type { TasksScope } from '../../scope.ts'

/**
 * 父对话继续时，名下已经做完、停着的时候分支被合回的子对话（用户在页面上点「合并」、自己用 git 合）直接收口成完成。
 * 它按做完算（settleMerged），不会和被打断的一起拉起来，也就不会再有一轮结束去收口：
 * 不在这里收，它一直停在「做完了没收尾」，排在它后面的子对话（create_conversation 的 after）永远等不到它。
 * 合的那一刻不收：合完分支和目录还留着，用户可能接着在里面改。没合回的、还差别的没收口的由 advanceChildTo 原样留着。
 * parent 是执行位里那份。返回写进续接说明的话
 */
export async function closeMergedKids(
  s: Pick<TasksScope, 'store' | 'live' | 'advanceChildTo' | 'releaseAfter'>,
  parent: Task,
): Promise<string[]> {
  const kids = (await s.store.childrenOf(parent.id)).filter(
    (k) =>
      k.status === 'done' &&
      !k.resolved &&
      !k.archived &&
      !k.imported &&
      !taskDeleted(k) &&
      isolated(k) &&
      // 请过收尾的由父对话 finish_child；诊断流程走到一半的，分支没改动时看着也像合回了
      !k.child?.wrapRequest &&
      !diagnosisLeft(k) &&
      !s.live.has(k.id),
  )
  const closed: Task[] = []
  for (const k of kids) {
    // 不发信：父对话正要续接，结果写进续接说明就够了
    const r = await s.advanceChildTo(k.id, { quiet: true }).catch((e) => {
      log.warn('task', '父对话继续时收口已合回的子对话失败', { task: k.id, error: (e as Error).message })
      return null
    })
    if (!r || r.holds.length) continue
    settleWait(parent, 'child', k.id, true)
    closed.push(k)
  }
  if (!closed.length) return []
  void s
    .releaseAfter(parent.id)
    .catch((e) => log.warn('task', '启动排在后面的子对话失败', { task: parent.id, error: (e as Error).message }))
  return [
    `- 停下的时候已经合回的子对话：${closed.map((k) => `「${k.title}」（id ${k.id}）`).join('、')}。它们的活做完了，面板已经收尾、删掉独立分支，计划里等它们的步骤也标完成了：不要让它们重做，也不用再 finish_child。`,
  ]
}
