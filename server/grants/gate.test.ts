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
import { backgroundGrant } from './background.ts'
import { grantGate } from './gate.ts'
import { notePassed } from './passed.ts'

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

test('后台命令（run_background）和 CLI 自己跑命令同一道授权：平常的不问，要确认的弹命令卡，勾过的不再问', async () => {
  const ctx = setup()
  let waited = 0
  const wait = <T>(ask: () => Promise<T>) => (waited++, ask())
  const run = (command: string, skipAll = '') =>
    backgroundGrant(ctx, { command, step: '', agentId: 'a', mode: { skipAll, askWrites: '' }, wait })
  for (const command of ['npm run build', 'npm test 2>&1 | tail -20', 'Build.bat GameEditor Win64 Development'])
    assert.equal(await run(command), '', command)
  assert.equal(ctx.task.messages.length + ctx.task.requests.length, 0, '平常的命令不弹卡、也不留记录')

  const denied = run('rm -rf dist && npm run build')
  const card = ctx.task.requests[0]
  assert.deepEqual([card.kind, card.rule, card.agentId], ['command', 'command:*', 'a'])
  assert.match(card.title, /运行命令：rm -rf dist && npm run build/)
  assert.match(card.detail, /删除文件/)
  answerRequest(ctx.task, card.id, { allow: false, message: '先别删' }, ctx.newId)
  assert.match(await denied, /没有同意.*先别删/)

  // 门禁放行卡上刚允许过的那条不再弹第二张；权限是「跳过所有确认」的一档也不弹，都留一行记录
  notePassed('t', 'git push --force')
  assert.equal(await run('git push --force'), '')
  assert.equal(await run('rm -rf dist', '跳过所有确认'), '')
  assert.deepEqual(
    ctx.task.messages.slice(-2).map((m) => m.grant?.via),
    ['user', 'mode'],
  )

  const always = run('git push')
  answerRequest(ctx.task, ctx.task.requests[0].id, { allow: true, always: true }, ctx.newId)
  assert.equal(await always, '')
  assert.equal(await run('taskkill /IM UnrealEditor.exe /F'), '', '勾过就是所有命令都不问')
  assert.equal(ctx.task.requests.length, 0)
  assert.equal(waited, 2, '只有真弹了卡的两次让出 API 名额：不用问的让了就要重新排队')
})
