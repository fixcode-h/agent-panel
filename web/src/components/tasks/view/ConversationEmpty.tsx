/**
 * 插件对话类型的空对话（插件接口 24，ADR 0096）：还没有消息时消息区交给插件的 ConversationKit.Empty
 * （例如 UI 设计的预设示例）。点示例只把话填进输入框，让用户改了再发，所以 fill 走输入框句柄，不走发送
 */
import type { RefObject } from 'react'
import type { Task } from '@shared/schema'
import type { RichInputHandle } from '@/components/chat/RichInput'
import { useConversationKit } from '@/plugins/registry'

// working 是 TaskView 按 convState 算好传进来的（和 FollowComposer 一样），不是读对话上的运行时字段
export function ConversationEmpty({
  task,
  empty,
  working,
  editor,
}: {
  task: Task
  /** 消息流里一段都没有（含刚发出、还没回来的） */
  empty: boolean
  working: boolean
  editor: RefObject<RichInputHandle | null>
}) {
  const kit = useConversationKit(task.plugin)
  if (!kit?.Empty || !empty) return null
  // 和「撤回到输入框」一样整段换掉草稿再聚焦；setText 已经把光标放到末尾，聚焦后再放一次防止浏览器把光标挪回开头
  const fill = (text: string) => {
    const ed = editor.current
    if (!ed) return
    ed.setText(text)
    ed.focus()
    ed.setCaret(Number.MAX_SAFE_INTEGER)
  }
  return <kit.Empty task={task} working={working} fill={fill} />
}
