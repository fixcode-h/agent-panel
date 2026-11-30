import assert from 'node:assert/strict'
import { test } from 'node:test'
import { childStatusLetter } from './child-report.ts'

test('子对话中断时，未完成的步骤和最后一条要求写进状态信', () => {
  const text = childStatusLetter({
    title: '碰杯测试',
    id: 'c1',
    why: '已中断',
    next: '',
    summary: '',
    left: ['s3「E 类选项」', 's4「Z 改 0」'],
    lastAsk: '把 Z 改成 0',
  })
  assert.match(text, /未完成：s3「E 类选项」；s4「Z 改 0」/)
  assert.match(text, /它收到的最后一条要求：把 Z 改成 0/)
  assert.doesNotMatch(childStatusLetter({ title: 't', id: 'c', why: '', next: '', summary: '' }), /未完成/)
})
