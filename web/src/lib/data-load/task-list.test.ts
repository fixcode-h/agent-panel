/**
 * 全局任务列表跟着接口和实时推送更新：没变的沿用原对象，进了回收站的不再冒出来。
 * 运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { newTask } from '@shared/task'
import type { Task } from '@shared/schema'
import { mergeTasks, upsertRow } from './task-list'

const task = (id: string, more: Partial<Task> = {}) =>
  ({
    ...newTask({ projectId: '', mode: 'chat', prompt: id } as never, undefined, '', id),
    id,
    updatedAt: '1',
    ...more,
  }) as Task

test('放一个对话进列表：没变不换数组，变了只换那一行；进了回收站的去掉、不再加回来', () => {
  const list = [task('a'), task('b')].reduce(upsertRow, [] as Task[])
  assert.equal(upsertRow(list, task('a')), list)
  const renamed = upsertRow(list, task('a', { title: '新名字' }))
  assert.deepEqual(
    renamed.map((x) => x.title),
    ['新名字', 'b'],
  )
  assert.equal(renamed[1], list[1])

  const deleted = task('a', { deletedAt: '2026-12-23T00:00:00.000Z', updatedAt: '2' })
  const left = upsertRow(list, deleted)
  assert.deepEqual(
    left.map((x) => x.id),
    ['b'],
  )
  // 列表已经先拉过一遍、没有它了，打开着的对话这时才推来最后的样子
  assert.equal(upsertRow(left, deleted), left)
})

test('重新拉来整份：没变连数组都不换，变了的只换那几个', () => {
  const list = [task('a'), task('b')]
  assert.equal(mergeTasks(list, [task('a'), task('b')]), list)
  const next = mergeTasks(list, [task('a', { updatedAt: '2' }), task('b')])
  assert.notEqual(next[0], list[0])
  assert.equal(next[1], list[1])
})
