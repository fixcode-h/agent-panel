import assert from 'node:assert/strict'
import { test } from 'node:test'
import { saveRunning } from './exit-save.ts'
import type { Live } from './types.ts'

test('退出前写盘：在跑的写内存里最新的，等着下一句的和已放弃的不写；一个写不进去不耽误别的', async () => {
  const did: string[] = []
  const entry = (id: string, working: boolean, orphaned?: boolean) => ({ task: { id, working }, orphaned }) as Live
  const save = saveRunning([entry('坏', true), entry('跑', true), entry('等', false), entry('弃', true, true)], {
    update: async (id, _task, opts) => {
      if (id === '坏') throw new Error('盘满了')
      did.push(`${id} ${JSON.stringify(opts)}`)
      return null
    },
    flushAll: async () => void did.push('flush'),
  })
  await assert.rejects(save, /盘满了/, '写不进去的要让调用方记下来')
  assert.deepEqual(did, ['跑 {"keepUpdatedAt":true,"now":true}', 'flush'])
})
