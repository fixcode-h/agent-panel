/**
 * 后台命令结束回调：自建工具交给后台跑时，跑完要通知发起方（插件订阅的「项目工具跑完」才不漏掉跑得久的）。
 * 运行：npm run test:unit
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { BgJob } from '../background.ts'
import { fireEnd, holdEnd } from './end-hooks.ts'

const job = (over: Partial<BgJob>): BgJob =>
  ({
    id: 'j1',
    taskId: 't',
    name: 'Lua 编译',
    command: 'build',
    cwd: '.',
    exclusive: false,
    state: 'done',
    code: 0,
    createdAt: '2026-12-01T00:00:00.000Z',
    startedAt: '2026-12-01T00:00:00.000Z',
    endedAt: '2026-12-01T00:00:02.000Z',
    lastOutputAt: '2026-12-01T00:00:02.000Z',
    timeoutMs: 60_000,
    lines: ['编译完成'],
    ...over,
  }) as BgJob

test('登记过回调的后台命令结束时回调一次，带成败、用时和最后一行摘要；没登记的不管', () => {
  const got: { ok: boolean; ms: number; summary: string }[] = []
  holdEnd('j1', (r) => got.push(r))
  fireEnd(job({ id: 'other' }))
  fireEnd(job({}))
  fireEnd(job({}))
  assert.equal(got.length, 1)
  assert.equal(got[0].ok, true)
  assert.ok(got[0].ms >= 0)

  holdEnd('j2', (r) => got.push(r))
  fireEnd(job({ id: 'j2', state: 'failed', code: 1 }))
  assert.equal(got[1].ok, false)
})

test('回调抛错不影响后台命令本身', () => {
  holdEnd('j3', () => {
    throw new Error('boom')
  })
  assert.doesNotThrow(() => fireEnd(job({ id: 'j3' })))
})
