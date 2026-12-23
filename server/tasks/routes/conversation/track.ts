import type { Task } from '../../../../shared/schema.ts'
import { t } from '../../../../shared/i18n.ts'
import type { TasksScope } from '../../scope.ts'
import { log } from '../../../log.ts'

/**
 * 用户直接在子对话里交代了事（发消息、点「审查改动」）：父对话计划里挂上等它，做完的状态才会报到父对话并叫起它。
 * 登记不上不打断这次交代，但要留痕：父对话可能收不到状态，得让用户看见
 */
export async function trackDirect(s: TasksScope, child: Task, text: string, fromParent = false) {
  await s.trackUserToChild(child, text, fromParent).catch((e) => {
    log.warn('task', '用户直接发给子对话的要求没能登记到父对话', { task: child.id, error: (e as Error).message })
    s.alertOn(child.id, 'delivery', t('这条消息没能登记到父对话的计划里，做完后父对话可能收不到状态'))(e)
  })
}
