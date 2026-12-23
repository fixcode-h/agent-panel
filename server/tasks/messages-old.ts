import { TaskMessage, type Task } from '../../shared/schema.ts'
import { OLD_MESSAGES_LEAD } from '../../shared/alerts.ts'
import { t } from '../../shared/i18n.ts'

/**
 * 只剩更早版本的 `.messages.json`、没有 JSONL 的对话，打开时放在最后的那条说明（读不了的原因、全文在哪、怎么转过来
 * 在 shared/alerts.ts）。能走到这里的只有以前导进来的很旧的备份：启动和导入现在都会拦（server/backup/version.ts）。
 * 没有这条的话只看得到自己发过的几条，像是 Agent 的回复都丢了
 */
export function oldMessagesNotice(meta: Pick<Task, 'id' | 'updatedAt'>, file: string): TaskMessage {
  return TaskMessage.parse({
    id: `${meta.id}-old-messages`,
    role: 'system',
    text: t('这个对话的全文还是旧格式，这个版本读不了，这里只有你发过的消息'),
    alert: { kind: 'panel', level: 'error', detail: `${OLD_MESSAGES_LEAD}${file}` },
    at: meta.updatedAt,
  })
}
