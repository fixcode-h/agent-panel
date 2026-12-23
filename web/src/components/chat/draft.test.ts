// 输入框草稿（web/src/components/chat/draft.ts）：插件「带进对话」接一段时，开着的输入框要收得到
import assert from 'node:assert/strict'
import { test } from 'node:test'

const store = new Map<string, string>()
Object.assign(globalThis, {
  window: Object.assign(new EventTarget(), {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    },
  }),
})
Object.assign(globalThis, { localStorage: (globalThis as unknown as { window: Storage & Window }).window.localStorage })
const { appendDraft, onDraftAppended, presetDraft } = await import('./draft.ts')

test('接一段：存进草稿（空一行接在原来的后面），同一个输入框收到通知，别的对话收不到', () => {
  const got: string[] = []
  const off = onDraftAppended('t1', (x) => got.push(x))
  presetDraft('t1', '帮我看看这个 \n')
  appendDraft('t1', '节点 A')
  appendDraft('t2', '节点 B')
  assert.equal(store.get('chat-draft:t1'), '帮我看看这个\n\n节点 A')
  assert.deepEqual(got, ['节点 A'])
  off()
  appendDraft('t1', '节点 C')
  assert.deepEqual(got, ['节点 A'])
})
