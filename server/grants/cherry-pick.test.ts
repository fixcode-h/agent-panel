/** 认不准用户要没要求过 cherry-pick 时弹的授权卡（server/grants/cherry-pick.ts）。运行：npm run test:unit */
import assert from 'node:assert/strict'
import test from 'node:test'
import { CHERRY_PICK_RULE, grantKindOf, rememberOn } from '../../shared/grants/kinds.ts'
import { ruleText } from '../../shared/allow-rules.ts'
import { grantRules } from '../../shared/grants/store.ts'
import type { Task } from '../../shared/schema.ts'
import { replies } from '../exec/panel-requests.ts'
import { cherryPickGrant } from './cherry-pick.ts'

test('弹卡写清搬什么、搬到哪；拒绝的话原样交回；勾了「本对话不再询问」以后直接过', async () => {
  const task = { id: 'cp', requests: [], messages: [], grants: { rules: [] } } as unknown as Task
  let n = 0
  const stop = new AbortController()
  const ctx = { task, signal: stop.signal, newId: () => `cp-${++n}`, changed: () => {} }
  const info = { what: 'changelist 8：补齐流送', targets: ['G:/a', 'G:/b'] }

  let p = cherryPickGrant(ctx, info)
  const card = task.requests[0]!
  assert.equal(card.rule, CHERRY_PICK_RULE)
  assert.match(card.title, /「G:\/a」「G:\/b」/)
  assert.match(card.detail, /changelist 8：补齐流送/)
  replies.get(card.id)!({ allow: false, message: '先别搬' })
  assert.match((await p).info, /没有同意 cherry-pick，说：先别搬/)

  p = cherryPickGrant(ctx, info)
  replies.get(task.requests[0]!.id)!({ allow: true, always: true, message: '只搬 lua' })
  assert.deepEqual(await p, { ok: true, info: '（用户同意时补充：只搬 lua）' })
  assert.deepEqual(grantRules(task), [CHERRY_PICK_RULE])
  assert.equal((await cherryPickGrant(ctx, info)).ok, true)
  assert.equal(task.requests.length, 0, '不再弹卡')

  assert.equal(grantKindOf(CHERRY_PICK_RULE), 'cherry-pick')
  assert.equal(rememberOn(CHERRY_PICK_RULE, undefined), true)
  assert.equal(ruleText(CHERRY_PICK_RULE), 'Cherry-pick 到目标')

  // CLI 掐断了这次调用：卡片收掉，不留一张点了没人收结果的
  task.grants!.rules = []
  const call = new AbortController()
  p = cherryPickGrant(ctx, info, undefined, call.signal)
  call.abort()
  assert.match((await p).info, /请求作废/)
  assert.equal(task.requests.length, 0)

  p = cherryPickGrant(ctx, info)
  stop.abort()
  assert.match((await p).info, /请求作废/)
})
