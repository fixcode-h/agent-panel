// 停住检测的时限：交出去后按长时限，输出到一半按短时限；答完提问 / 开始思考重新计时时回到长时限
process.env.AGENT_PANEL_NO_RESPONSE_MS = '400'
process.env.AGENT_PANEL_MIDWAY_STALL_MS = '100'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Task } from '../../shared/schema.ts'

const { createStallWatch } = await import('./stall-watch.ts')
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

function watchOf() {
  const task = { id: 't1', working: true, messages: [] } as unknown as Task
  let n = 0
  const w = createStallWatch({
    task,
    step: '',
    agentId: 'a',
    cli: 'Codex',
    watch: true,
    helper: false,
    input: 'hi',
    busy: () => false,
    off: () => false,
    newId: () => `m${++n}`,
    changed: () => {},
    kill: () => {},
  })
  return { task, w }
}

test('输出到一半停住按短时限报', async () => {
  const { task, w } = watchOf()
  w.arm()
  w.heard()
  await sleep(250)
  w.stop()
  assert.equal(task.messages.length, 1)
  assert.equal(task.messages[0].alert?.kind, 'no_response')
})

test('输出后重新计时（答完提问、开始思考）按长时限，不沿用短时限', async () => {
  const { task, w } = watchOf()
  w.arm()
  w.heard()
  w.arm()
  await sleep(250)
  w.stop()
  assert.equal(task.messages.length, 0)
})

test('一次回应的用量到了之后不按短时限报（等的是下一次请求）', async () => {
  const { task, w } = watchOf()
  w.arm()
  w.heard()
  w.responseDone()
  await sleep(250)
  w.stop()
  assert.equal(task.messages.length, 0)
})

test('之后又有输出、再停住时回到短时限', async () => {
  const { task, w } = watchOf()
  w.arm()
  w.heard()
  w.responseDone()
  w.heard()
  await sleep(250)
  w.stop()
  assert.equal(task.messages.length, 1)
})
