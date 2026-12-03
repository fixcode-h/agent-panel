import { t } from '@shared/i18n'
import type { Attachment, Task } from '@shared/schema'
import { toast } from '@/lib/toast'
import { conversationKitFor } from './registry'

/**
 * 插件对话类型发消息前交给插件（插件接口 23，WebPlugin.conversationKits 的 beforeSend）：
 * 插件自己处理了：调 onHandled（清空输入框）并返回 null，面板不再发；出错了返回 null、原文留在输入框；否则返回要发的内容。
 * 等插件时按「正在发送」拦住重复回车
 */
export async function kitBeforeSend(
  task: Task,
  text: string,
  attachments: Attachment[],
  working: boolean,
  setSending: (v: boolean) => void,
  onHandled: () => void,
): Promise<string | null> {
  const kit = conversationKitFor(task.plugin)
  if (!kit?.beforeSend) return text
  setSending(true)
  try {
    const r = await kit.beforeSend({ task, text, attachments, working })
    if (r?.handled) {
      onHandled()
      return null
    }
    return r?.text ?? text
  } catch (e) {
    toast.error(t('没发出去：{error}', { error: (e as Error).message }))
    return null
  } finally {
    setSending(false)
  }
}
