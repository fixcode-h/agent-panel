/**
 * 启动工作流先问用户（server/grants/workflow.ts）：弹统一的授权卡，「本对话不再询问」后同一个对话不再问，
 * 用户自己点名的工作流不问。运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { workflowPrompt } from '../../shared/flow/run.ts'
import { WORKFLOW_RULE, grantKindOf, rememberOn } from '../../shared/grants/kinds.ts'
import { replies } from '../exec/panel-requests.ts'
import { userNamed, workflowGrant } from './workflow.ts'
import { grantRules } from '../../shared/grants/store.ts'
type Task = import('../../shared/schema.ts').Task

const ctxOf = (id: string, prompt = '做个登录页') => {
  const task = { id, requests: [], messages: [], grants: { rules: [] } } as unknown as Task
  let n = 0
  return { task, prompt, signal: new AbortController().signal, newId: () => `${id}-r${++n}`, changed: () => {} }
}
const INFO = { workflowId: 'g', workflow: '通用项目', title: '通用项目：做登录', input: '做登录页' }

test('授权类型：workflow:start 是「启动工作流」一类，默认给「本对话不再询问」', () => {
  assert.equal(grantKindOf(WORKFLOW_RULE), 'workflow')
  assert.equal(rememberOn(WORKFLOW_RULE, undefined), true)
  assert.equal(rememberOn(WORKFLOW_RULE, { workflow: false }), false)
})

test('弹卡等用户点：拒绝不起、原话交回；同意一次下次还问；本对话不再询问后直接过并留小标', async () => {
  const ctx = ctxOf('w1')
  let p = workflowGrant(ctx, INFO)
  const req = ctx.task.requests[0]
  assert.equal(req.kind, 'tool')
  assert.equal(req.rule, WORKFLOW_RULE)
  assert.match(req.title, /通用项目/)
  assert.match(req.detail, /做登录页/)
  replies.get(req.id)!({ allow: false, message: '先别跑' })
  let r = await p
  assert.equal(r.ok, false)
  assert.match(r.info, /先别跑/)
  assert.equal(ctx.task.requests.length, 0, '卡片收起')

  p = workflowGrant(ctx, INFO)
  replies.get(ctx.task.requests[0].id)!({ allow: true })
  assert.equal((await p).ok, true)
  assert.deepEqual(grantRules(ctx.task), [], '只允许一次不记规则')

  p = workflowGrant(ctx, INFO)
  replies.get(ctx.task.requests[0].id)!({ allow: true, always: true })
  assert.equal((await p).ok, true)
  assert.deepEqual(grantRules(ctx.task), [WORKFLOW_RULE])

  r = await workflowGrant(ctx, { ...INFO, workflowId: 'r', workflow: '代码评审' })
  assert.equal(r.ok, true, '同一个对话里换个工作流也不再问')
  assert.equal(ctx.task.requests.length, 0)
  assert.equal(ctx.task.messages.at(-1)?.grant?.rule, WORKFLOW_RULE, '自动允许留一条记录')
})

test('用户这一轮自己点名了这个工作流：不问；点名的是别的工作流照样问', async () => {
  const prompt = workflowPrompt({ id: 'g', name: '通用项目' }, '做登录页')
  assert.equal(userNamed(prompt, INFO), true)
  assert.equal(userNamed(prompt, { workflowId: 'r', workflow: '代码评审' }), false)
  assert.equal(userNamed('用工作流「通用项目」做：\n做', INFO), true, '没带 id 时按名字认')
  assert.equal(userNamed('帮我用通用项目做登录', INFO), false)
  const ctx = ctxOf('w2', prompt)
  assert.equal((await workflowGrant(ctx, INFO)).ok, true)
  assert.equal(ctx.task.requests.length, 0)
  const stop = new AbortController()
  const ctx2 = { ...ctxOf('w3'), signal: stop.signal }
  const p = workflowGrant(ctx2, INFO)
  stop.abort()
  assert.equal((await p).ok, false, '对话停止时请求作废、不启动')
})
