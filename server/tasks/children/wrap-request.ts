import { setChild } from '../../../shared/children/task-child.ts'
import { markChildWrapUp } from '../../../shared/plan/index.ts'
import type { Task } from '../../../shared/schema.ts'
import { taskLog } from '../log.ts'
import type { TasksScope } from '../scope.ts'

/**
 * 请过收尾又开始干活（父对话退回、用户追加要求）：收尾请求作废，做完要重新请求；正在合并的不动
 * （记录上是 merging、内存里却没在合并的是残留：旧版本完成时没清掉，留着它 submit_merge 会一直被拒）。
 * 父对话已经收下、还没收口的（accepted）也一样：有了新的要求，停下不再等于做完。
 * by 是谁让它作废的：asked 又有了新的要求；panel 面板自己的提示（收尾信、后台结果），不是新的要求，收下的照旧算数；
 * undone 用户把它的改动全撤掉了，请求里说的那些已经没有了，留着的话父对话一直被推去收，又一律收不了。
 * 收尾请求作废了返回 true
 */
export function dropWrapRequest(
  sc: Pick<TasksScope, 'merging' | 'reportedState'>,
  task: Task,
  by: 'asked' | 'panel' | 'undone' = 'asked',
): boolean {
  const undone = by === 'undone'
  if (by !== 'panel') setChild(task, { accepted: undefined })
  if (!task.child?.wrapRequest || sc.merging.has(task.id)) return false
  if (task.child.wrapRequest.state === 'requested')
    markChildWrapUp(
      task,
      'running',
      undone ? '改动被用户撤掉了：重做、验证后再请父对话收尾' : '又有新的要求：做完、验证后再请父对话收尾',
    )
  setChild(task, { wrapRequest: undefined })
  sc.reportedState.delete(task.id)
  taskLog(task.id, `收尾请求作废：${undone ? '改动被用户撤光了' : '又有新的要求'}`, {})
  return true
}
