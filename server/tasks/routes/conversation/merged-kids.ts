import { diagnosisLeft } from '../../../../shared/bug/phase.ts'
import { openWork, settleWait } from '../../../../shared/plan/index.ts'
import { undoneNext } from '../../../../shared/prompt/letters/child-report.ts'
import type { Task } from '../../../../shared/schema.ts'
import { taskDeleted } from '../../../../shared/task.ts'
import { needsRedo, redoing, undoneSince } from '../../../../shared/turn/undone.ts'
import { log } from '../../../log.ts'
import { countedTask } from '../../children/unaccepted.ts'
import { isolated } from '../../helpers.ts'
import type { TasksScope } from '../../scope.ts'

type Scope = Pick<TasksScope, 'store' | 'live' | 'advanceChildTo' | 'releaseAfter'>

const names = (kids: Task[]) => kids.map((k) => `「${k.title}」（id ${k.id}）`).join('、')

/** 还没完成、面板管得着的子对话 */
const open = (k: Task) => !k.resolved && !k.archived && !k.imported && !taskDeleted(k)

/**
 * 父对话继续时，名下已经做完、停着的时候分支被合回的子对话（用户在页面上点「合并」、自己用 git 合）直接收口成完成。
 * 它按做完算（settleMerged），不会和被打断的一起拉起来，也就不会再有一轮结束去收口：
 * 不在这里收，它一直停在「做完了没收尾」，排在它后面的子对话（create_conversation 的 after）永远等不到它。
 * 合的那一刻不收：合完分支和目录还留着，用户可能接着在里面改。没合回的、还差别的没收口的由 advanceChildTo 原样留着。
 * 改动被用户撤光的（undoneSince）分支看着也像合回了，不收。parent 是执行位里那份。返回写进续接说明的话
 */
export async function closeMergedKids(s: Scope, parent: Task): Promise<string[]> {
  const kids = (await s.store.childrenOf(parent.id)).filter(
    (k) =>
      k.status === 'done' &&
      open(k) &&
      isolated(k) &&
      // 请过收尾的由父对话 finish_child；诊断流程走到一半的，分支没改动时看着也像合回了
      !k.child?.wrapRequest &&
      !diagnosisLeft(k) &&
      !s.live.has(k.id),
  )
  const closed: Task[] = []
  for (const k of kids) {
    // 列表里的那份没有改动记录，撤没撤光要读完整的
    const full = await countedTask(s, k.id)
    if (!full || undoneSince(full)) continue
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
    `- 停下的时候已经合回的子对话：${names(closed)}。它们的活做完了，面板已经收尾、删掉独立分支，计划里等它们的步骤也标完成了：不要让它们重做，也不用再 finish_child。`,
  ]
}

/**
 * 父对话继续时，改动从没收下过、又被用户撤光的子对话：不收口、不拉起来（它不知道自己的改动没了，会当成做完了去请收尾），
 * 写进续接说明让父对话和用户定。计划还没做完的、撤光以后已经让它重做却被打断的（redoing）不算在内，照旧接着做；
 * 用户单独停掉的另有说法（kidsSkipNote）
 */
export async function undoneKids(s: Pick<TasksScope, 'store' | 'live'>, parentId: string): Promise<Task[]> {
  const out: Task[] = []
  for (const k of (await s.store.childrenOf(parentId)).filter(open)) {
    const kid = await countedTask(s, k.id)
    if (!kid || kid.working || kid.status === 'failed' || openWork(kid).length || diagnosisLeft(kid)) continue
    const halted = kid.status === 'stopped' && (kid.stopReason === 'user' || redoing(kid))
    if (!halted && needsRedo(kid)) out.push(kid)
  }
  return out
}

/** 续接说明里关于它们的那一行；一个都没有时为空 */
export const undoneNote = (kids: Task[]): string[] =>
  kids.length
    ? [
        `- 改动被用户撤掉了的子对话：${names(kids)}。它们以前改的文件你从没收下过，现在一个都不剩，面板没有收尾、也没有拉起它们。${undoneNext('它')}`,
      ]
    : []
