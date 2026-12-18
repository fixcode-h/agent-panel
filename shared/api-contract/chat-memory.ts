/**
 * Chat 的「关于我」和长期记忆的接口契约（写法见 ./define.ts；服务端 server/chat-memory.ts）。
 * 四个接口都返回改完之后的整份，设置页直接换上
 */
import { z } from 'zod'
import { endpoint } from './define.ts'

/** 「关于我」最多这么多字 */
export const ABOUT_MAX = 4000

export const ChatMemoryView = z.object({
  about: z.string(),
  items: z.array(z.object({ id: z.string(), text: z.string(), at: z.string() })),
})
export type ChatMemoryView = z.infer<typeof ChatMemoryView>

export const chatMemoryContract = {
  view: endpoint({ method: 'GET', path: '/chat-memory', res: ChatMemoryView }),
  saveAbout: endpoint({
    method: 'PUT',
    path: '/chat-memory/about',
    body: z.object({ about: z.string().max(ABOUT_MAX) }),
    res: ChatMemoryView,
  }),
  add: endpoint({
    method: 'POST',
    path: '/chat-memory/items',
    body: z.object({ text: z.string() }),
    res: ChatMemoryView,
  }),
  forget: endpoint({ method: 'DELETE', path: '/chat-memory/items/:id', res: ChatMemoryView }),
}
