import assert from 'node:assert/strict'
import test from 'node:test'
import type { EngineHost } from './host.ts'
import { inboxParts } from './prompt-parts.ts'

test('停着的时候收到的单独一节、和用户的消息一起交；子对话的来信照旧；预热时不取走', () => {
  let box = [
    { title: '子对话 A', text: '做完了' },
    { title: '后台命令', text: '测试全过', held: true },
  ]
  const host = {
    task: { askUser: true },
    takeInbox: () => {
      const got = box
      box = []
      return got
    },
  } as unknown as EngineHost
  assert.deepEqual(inboxParts({ ...host, prewarm: true }).filter(Boolean), [])
  assert.equal(box.length, 2, '预热时还没有用户的消息，取走就丢了')
  const [kids, held] = inboxParts(host)
  assert.match(kids, /^## 子对话发来的消息\n- 「子对话 A」：做完了\n需要回复的/)
  assert.doesNotMatch(kids, /测试全过/)
  assert.match(held, /^## 停着的时候收到的\n[\s\S]*- 后台命令：测试全过[\s\S]*以用户这次的消息为准/)
  assert.deepEqual(inboxParts(host).filter(Boolean), [])
})
