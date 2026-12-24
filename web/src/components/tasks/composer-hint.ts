import { isChatMode } from '@shared/conv-mode'
import { t } from '@shared/i18n'
import type { Task } from '@shared/schema'
import { RUN_ENDED } from '@shared/tasks/flow-schema'

/**
 * 输入框占位里写明这是哪种模式（分析稿 U10）：以前只有左上角三个小图标分得出 Agent 和 Chat。
 * 项目里（Agent 模式）是交一件事让它一路做完，Chat 页是一问一答；插件页、不属于这两种的照旧写原来那句
 */

/** 新建对话的输入框：首页（项目里）和 Chat 页 */
export function newTaskHint(o: { standalone?: boolean; plugin?: string }) {
  if (o.plugin) return t('想问什么，或者让它做什么')
  return o.standalone ? t('想问什么？这里问一句答一句') : t('要做什么？交给它一路做完')
}

/**
 * 工作流运行做完、终止以后发来的话没有节点接（shared/flow/run-turn.ts 只回一句「已经结束了」）：
 * 占位里先说清、给出能走的路，不写「继续输入要求」「由主角色处理」。还收话的返回空
 */
export function runOverHint(task: Pick<Task, 'flowRun'>) {
  const f = task.flowRun
  if (!f || !(f.phase === 'ready' || RUN_ENDED.includes(f.phase))) return ''
  // 待合回的还没结束：从对话里起的也能在流程图里选中一步退回重跑（node-message.ts），别说成只能回去重新发起
  if (f.owner && f.phase === 'ready')
    return t('这次运行做完了，等发起它的对话合回：要改哪一步，在流程图里选中它，退回重跑')
  return f.owner
    ? t('这次运行不再接收要求：要再做一次，从发起它的对话发起')
    : t('这次运行不再接收要求：要改哪一步，在流程图里选中它，退回重跑')
}

/** 对话页没在执行、也没在等什么时的输入框占位 */
export function continueHint(task: Pick<Task, 'mode' | 'projectId' | 'parentTaskId' | 'plugin' | 'flowRun'>) {
  const over = runOverHint(task)
  if (over) return over
  if (task.plugin) return t('继续输入要求')
  if (isChatMode(task)) return t('接着问，这里问一句答一句')
  return task.projectId ? t('继续输入要求，交给它一路做完') : t('继续输入要求')
}
