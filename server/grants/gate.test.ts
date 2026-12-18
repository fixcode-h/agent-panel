/**
 * 授权的统一入口 grantGate 和存盘格式迁移：自动放行来源命中就不弹卡并留记录，否则弹卡、勾着允许的记规则；
 * 旧的 allowRules / remotePush 迁成 grants。运行：npm run test:unit
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setLang } from '../../shared/i18n.ts'
import { grantRules } from '../../shared/grants/store.ts'
import type { Task } from '../../shared/schema.ts'
import { answerRequest } from '../exec/requests.ts'
import { liftGrants } from '../migrations/0023-task-grants.ts'
import { grantGate } from './gate.ts'

setLang('zh')

function setup() {
  const task = { id: 't', mode: 'chat', workflows: [], steps: [], messages: [], requests: [], grants: { rules: [] } }
  let n = 0
  const ctx = {
    task: task as unknown as Task,
    signal: new AbortController().signal,
    newId: () => `id${++n}`,
    changed: () => {},
  }
  return ctx
}
const spec = {
  rule: 'ctool:project:x',
  label: '自建工具「导表」',
  title: '运行自建工具「导表」？',
  detail: '',
  step: '',
  agentId: '',
}

test('没放行过弹卡：只允许一次不记规则；勾着允许记规则，之后同一类不弹卡、留一行记录', async () => {
  const ctx = setup()
  const once = grantGate(ctx, spec)
  assert.equal(ctx.task.requests[0].rule, 'ctool:project:x')
  answerRequest(ctx.task, ctx.task.requests[0].id, { allow: true }, ctx.newId)
  assert.deepEqual(await once, { allow: true, always: false, via: 'user', message: '' })
  assert.deepEqual(grantRules(ctx.task), [])

  const always = grantGate(ctx, spec)
  answerRequest(ctx.task, ctx.task.requests[0].id, { allow: true, always: true }, ctx.newId)
  assert.equal((await always).allow, true)
  assert.deepEqual(grantRules(ctx.task), ['ctool:project:x'])

  const auto = await grantGate(ctx, { ...spec, line: 'python export.py' })
  assert.deepEqual(auto, { allow: true, always: true, via: 'rule', message: '' })
  assert.equal(ctx.task.requests.length, 0)
  const note = ctx.task.messages.at(-1)!
  assert.match(note.text, /按这个对话的放行规则自动允许（自建工具「导表」）：python export.py/)
  assert.equal(note.grant?.rule, 'ctool:project:x')
})

test('拒绝和作废分得开；没有规则键的每次都问、勾了也不记', async () => {
  const ctx = setup()
  const denied = grantGate(ctx, spec)
  answerRequest(ctx.task, ctx.task.requests[0].id, { allow: false, message: '先别跑' }, ctx.newId)
  assert.deepEqual(await denied, { allow: false, gone: false, message: '先别跑' })

  const abort = new AbortController()
  const gone = grantGate({ ...ctx, signal: abort.signal }, spec)
  abort.abort()
  assert.deepEqual(await gone, { allow: false, gone: true, message: '' })

  const bare = grantGate(ctx, { ...spec, rule: '', label: '' })
  assert.equal(ctx.task.requests[0].rule, undefined)
  answerRequest(ctx.task, ctx.task.requests[0].id, { allow: true, always: true }, ctx.newId)
  assert.deepEqual(await bare, { allow: true, always: false, via: 'user', message: '' })
  assert.deepEqual(grantRules(ctx.task), [])
})

test('迁移：allowRules、remotePush 收进 grants，旧字段删掉，重复跑不变', () => {
  const raw: Record<string, unknown> = {
    allowRules: ['file:src/', 'command:git status'],
    remotePush: 'denied',
    remotePushAt: '2026-12-01T00:00:00.000Z',
  }
  assert.equal(liftGrants(raw), true)
  assert.deepEqual(raw, {
    grants: {
      rules: [
        { rule: 'file:src/', at: '' },
        { rule: 'command:git status', at: '' },
        { rule: 'push:remote', at: '2026-12-01T00:00:00.000Z', denied: true },
      ],
    },
  })
  assert.equal(liftGrants(raw), false)
  assert.equal(liftGrants({ title: '没有旧字段' }), false)
})
