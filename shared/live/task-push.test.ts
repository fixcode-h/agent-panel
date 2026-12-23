/**
 * 服务端推送过来的增量怎么合到页面手上的任务上：任务本身只换变了的字段，子任务和消息按 id 替换或追加。
 * 合错会让对话里重复显示同一条回复或者丢掉一段输出，所以这段单独测。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Task, TaskMessage } from '../schema.ts'
import { applyTaskPatch, type TaskMetaChange } from './task-push.ts'

const msg = (id: string, text: string) => ({ id, role: 'agent', text }) as TaskMessage
const step = (id: string, status: string) => ({ id, status }) as Task['steps'][number]
const task = (messages: TaskMessage[], more: Partial<Task> = {}) =>
  ({ id: 't1', title: '任务', steps: [], turns: [], messages, ...more }) as unknown as Task
const change = (c: Partial<TaskMetaChange>, messages: TaskMessage[] = []) => ({
  change: { set: {}, unset: [], steps: [], ...c },
  messages,
})

test('没见过的消息按顺序追加到最后', () => {
  const out = applyTaskPatch(task([msg('a', '一')]), change({}, [msg('a', '一'), msg('b', '二')]))
  assert.deepEqual(
    out.messages.map((m) => m.id),
    ['a', 'b'],
  )
})

test('同一个 id 原地替换，顺序不变', () => {
  const before = task([msg('a', '一'), msg('b', '二')])
  const out = applyTaskPatch(before, change({}, [msg('b', '二改')]))
  assert.deepEqual(
    out.messages.map((m) => m.text),
    ['一', '二改'],
  )
})

test('流式输出时同一条回复被反复替换，只在末尾留一份', () => {
  let out = task([])
  for (const text of ['你', '你好', '你好世界']) out = applyTaskPatch(out, change({}, [msg('a', text)]))
  assert.equal(out.messages.length, 1)
  assert.equal(out.messages[0].text, '你好世界')
})

test('登记后的第一包带任务本身的整份：直接换成它，消息照样合', () => {
  const { messages: _, ...meta } = task([], { title: '新标题' })
  const out = applyTaskPatch(task([msg('a', '一')], { mergedAt: '旧的' }), { meta, messages: [] })
  assert.deepEqual([out.title, 'mergedAt' in out, out.messages.length], ['新标题', false, 1])
})

test('只换变了的字段：删掉的去掉，没变的字段、子任务、消息还是原来的对象', () => {
  const before = task([msg('a', '一')], { steps: [step('s1', 'done'), step('s2', 'running')], mergedAt: '旧的' })
  const out = applyTaskPatch(
    before,
    change({ set: { updatedAt: '新' }, unset: ['mergedAt'], steps: [step('s2', 'done'), step('s3', 'running')] }),
  )
  assert.deepEqual([out.updatedAt, 'mergedAt' in out, out.title], ['新', false, '任务'])
  assert.deepEqual(
    out.steps.map((s) => [s.id, s.status]),
    [
      ['s1', 'done'],
      ['s2', 'done'],
      ['s3', 'running'],
    ],
  )
  assert.equal(out.steps[0], before.steps[0])
  assert.equal(out.turns, before.turns)
  assert.equal(out.messages, before.messages)
  // 子任务一个没变时整个数组也沿用：按它记忆的列表不重算
  assert.equal(applyTaskPatch(before, change({ set: { updatedAt: '新' } })).steps, before.steps)
})

test('不改动传进来的任务', () => {
  const before = task([msg('a', '一')], { steps: [step('s1', 'running')] })
  applyTaskPatch(before, change({ unset: ['title'], steps: [step('s1', 'done')] }, [msg('b', '二')]))
  assert.deepEqual([before.messages.length, before.title, before.steps[0].status], [1, '任务', 'running'])
})
