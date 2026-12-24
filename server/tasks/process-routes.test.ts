import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseSuggested } from './process-routes.ts'

test('进程清理建议：代码块里的 kill 取得出来，编造的、不归这个对话的 pid 丢掉', () => {
  const text =
    '看了一下。\n```json\n{"kill":[{"pid":11,"reason":"跑完的开发服务器"},{"pid":99,"reason":"编的"},{"pid":"12"},null]}\n```'
  assert.deepEqual(parseSuggested(text, new Set([11, 12])), [{ pid: 11, reason: '跑完的开发服务器' }])
  assert.deepEqual(parseSuggested('没有可以关的', new Set([11])), [])
})
