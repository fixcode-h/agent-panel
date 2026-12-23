/** 对话里记下的授权（task.grants）的读写：放行、撤销、撤回按时间砍、子对话继承、推送回答。运行：npm run test:unit */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Task } from '../schema.ts'
import {
  addGrant,
  grantAllowed,
  grantRules,
  grantsBefore,
  inheritedGrants,
  pushAnswer,
  PUSH_RULE,
  removeGrant,
} from './store.ts'

const task = () => ({ grants: { rules: [] } }) as Pick<Task, 'grants'>

test('放行规则：串联命令按段各记一条、每段都放行过才算；重复记只留一份；撤销按段撤', () => {
  const t = task()
  addGrant(t, 'command:p4 set\ncommand:p4 describe', { at: '2026-01-02T00:00:00.000Z' })
  addGrant(t, 'command:p4 describe', { at: '2026-01-03T00:00:00.000Z' })
  assert.deepEqual(grantRules(t), ['command:p4 set', 'command:p4 describe'])
  assert.equal(grantAllowed(t, 'command:p4 describe\ncommand:p4 set'), true)
  assert.equal(grantAllowed(t, 'command:p4 describe\ncommand:p4 submit'), false)
  assert.equal(grantAllowed(t, ''), false)
  removeGrant(t, 'command:p4 set')
  assert.deepEqual(grantRules(t), ['command:p4 describe'])
})

test('放行规则：命令勾一次就是所有命令；文件按目录算、含子目录，名字开头一样的目录和绕出去的路径不算', () => {
  const t = task()
  addGrant(t, 'command:*')
  addGrant(t, 'file:src/')
  addGrant(t, 'file:C:/Repo/src/')
  addGrant(t, 'file:README.md')
  for (const rule of [
    'command:*',
    'file:src/',
    'file:src/components/',
    'file:src\\components\\ui\\',
    'file:./src/a/',
    'file:c:/repo/SRC/ui/',
    'file:README.md',
  ])
    assert.equal(grantAllowed(t, rule), true, rule)
  for (const rule of [
    'file:src2/',
    'file:src/../server/',
    'file:src/../../etc/',
    'file:SRC/ui/',
    'file:C:/Repo/src2/',
    'file:docs/README.md/',
    'file:LICENSE',
    'tool:WebFetch',
  ])
    assert.equal(grantAllowed(t, rule), false, rule)
})

test('撤回：被撤掉那段对话里点的授权去掉，之前点的和父对话带来的保留，没记时间的旧规则重新问', () => {
  const t = task()
  addGrant(t, 'file:src/', { at: '2026-01-01T00:00:00.000Z' })
  addGrant(t, 'command:git commit', { at: '2026-01-05T00:00:00.000Z' })
  addGrant(t, 'tool:WebFetch', { at: '' })
  addGrant(t, 'command:npm run', { from: 'parent', at: '2026-01-06T00:00:00.000Z' })
  assert.deepEqual(
    grantsBefore(t, '2026-01-03T00:00:00.000Z').rules.map((g) => g.rule),
    ['file:src/', 'command:npm run'],
  )
})

test('子对话继承：带放行着的规则并标成父对话带来的，推送授权、父对话自己「停在半路不催」和记成拒绝的不带', () => {
  const t = task()
  addGrant(t, 'command:p4 describe')
  addGrant(t, PUSH_RULE)
  addGrant(t, 'gate:keep-going')
  addGrant(t, 'gate:doc-guard', { denied: true })
  const child = { grants: inheritedGrants(t, '2026-02-01T00:00:00.000Z') }
  assert.deepEqual(child.grants.rules, [
    { rule: 'command:p4 describe', at: '2026-02-01T00:00:00.000Z', from: 'parent' },
  ])
  assert.equal(grantAllowed(child, 'command:p4 describe'), true)
})

test('推送授权：允许、拒绝都记，拒绝的不算放行；改口后以最后一次为准', () => {
  const t = task()
  assert.equal(pushAnswer(t), undefined)
  addGrant(t, PUSH_RULE, { denied: true })
  assert.equal(pushAnswer(t), 'denied')
  assert.equal(grantAllowed(t, PUSH_RULE), false)
  addGrant(t, PUSH_RULE)
  assert.equal(pushAnswer(t), 'allowed')
  assert.equal(t.grants.rules.length, 1)
})
