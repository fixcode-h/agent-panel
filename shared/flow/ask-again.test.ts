/** 运行结束后再回答「待你决定」：照实说、按选择再做一次走哪条路（shared/flow/ask-again.ts）。运行：npm run test:unit */
import assert from 'node:assert/strict'
import test from 'node:test'
import type { Task, TaskStep } from '../schema.ts'
import { FlowRun, type FlowRunPhase } from '../tasks/flow-schema.ts'
import { FlowAsk } from '../tasks/request.ts'
import { nodeMessagePlan } from './node-message.ts'
import { flowAskAgainText, flowAskLetter, flowAskLive, flowAskRoute, type FlowAskHave } from './ask-again.ts'
import { decisionsText, namedWorkflow } from './run.ts'

const step = (id: string, status: TaskStep['status'], o: Partial<TaskStep> = {}) =>
  ({ id, nodeId: id, title: id, status, parentId: '', verdict: '', branch: '', endedAt: '', ...o }) as TaskStep

type RunTask = Pick<Task, 'id' | 'title' | 'mode' | 'workflowId' | 'steps' | 'flowRun' | 'status'>
const run = (phase: FlowRunPhase, o: { owner?: string; status?: TaskStep['status'] } = {}): RunTask => ({
  id: 'r1',
  status: phase === 'failed' ? 'failed' : 'running',
  title: '加登录页',
  mode: 'workflow',
  workflowId: 'wf',
  steps: [step('plan', 'done'), step('impl', o.status ?? 'done'), step('impl/sub', 'done', { parentId: 'impl' })],
  flowRun: FlowRun.parse({ owner: o.owner ?? 'p', workflowName: '规范开发', input: '做一个登录页', phase }),
})
const all: FlowAskHave = { graph: true, template: true, owner: true }
const kind = (tk: RunTask, have: Partial<FlowAskHave> = {}, at = 'impl') =>
  flowAskRoute(tk, at, { ...all, ...have }).kind

test('没结束的照旧直接回答；失败、待合回的退回提问的节点；收下、放弃、终止的交给发起它的对话', () => {
  assert.equal(kind(run('running')), 'live')
  assert.equal(kind(run('confirm')), 'live')
  // 不是工作流运行（对话里的子任务提的问题）：没有「运行结束」这回事
  assert.equal(kind({ ...run('done'), mode: 'agent', flowRun: undefined }), 'live')
  for (const phase of ['failed', 'ready'] as const) assert.equal(kind(run(phase)), 'rerun', phase)
  for (const phase of ['done', 'discarded', 'cancelled'] as const) assert.equal(kind(run(phase)), 'owner', phase)
  // 失败时提问的节点被退回过、还没轮到它：记给它就行，不用重跑
  assert.equal(kind(run('failed', { status: 'pending' })), 'live')
  // 这时流程是停着的，不能照抄「流程没有停下等你」
  assert.match(flowAskLive(run('failed')), /失败停下了.*接着跑时会带上/)
  assert.match(flowAskLive(run('running')), /没有停下等你/)
  // 用户暂停着：回答交给整个运行时一交就接着跑，要先说出来；只记给没做完的节点时不会自己跑
  const paused = { ...run('running'), status: 'stopped' as const }
  assert.match(flowAskLive(paused), /暂停着：回答以后会带着你的选择接着跑/)
  assert.match(flowAskLive(paused, 'impl'), /暂停着.*可以先回答/)
  // 节点里的子任务提的问题：退回到它所在的节点
  const r = flowAskRoute(run('ready'), 'impl/sub', all)
  assert.equal(r.kind === 'rerun' && r.step.id, 'impl')
})

test('直接运行的没有父对话：跑完了也退回提问的节点重跑，流程图里选中节点发消息同样可以', () => {
  const tk = run('done', { owner: '' })
  assert.equal(kind(tk, { owner: false }), 'rerun')
  const p = nodeMessagePlan(tk, 'impl')
  assert.equal('error' in p ? p.error : p.kind, 'rerun')
  // 有父对话的照旧：已经收下的不在原来那次上重跑
  assert.ok('error' in nodeMessagePlan(run('done'), 'impl'))
})

test('做不到的写清原因和怎么办：发起它的对话没了、旧版任务、工作流删了', () => {
  const why = (tk: RunTask, have: Partial<FlowAskHave>) => {
    const r = flowAskRoute(tk, 'impl', { ...all, ...have })
    return r.kind === 'none' ? r.why : `不该有出口：${r.kind}`
  }
  assert.match(why(run('done'), { owner: false }), /发起它的对话已经删除.*回收站.*新建一个对话/)
  assert.match(why({ ...run('done'), flowRun: undefined }, {}), /旧版.*新建一个对话/)
  assert.match(why(run('done', { owner: '' }), { graph: false, owner: false }), /工作流已经删除.*新建一个对话/)
  // 模板删了、发起它的对话还在：交给它直接按选择做，不让它再去起一个没有的工作流
  const gone = flowAskRoute(run('done'), 'impl', { ...all, template: false })
  assert.equal(gone.kind === 'owner' && gone.how, 'direct')
})

const fa = FlowAsk.parse({
  questions: [{ question: `用哪种登录方式？\n\n${'背景'.repeat(400)}` }, { question: '要不要记住我？' }],
})

test('退回重跑带的话：问题再长，每个回答都进得了后面节点的决定记录', () => {
  const text = flowAskAgainText(fa, ['短信验证码', '要'])
  const got = decisionsText({ decisions: [{ at: '', node: 'impl', kind: 'back', text }], notes: [] })
  assert.match(got, /用哪种登录方式？/)
  assert.match(got, /→ 短信验证码/)
  assert.match(got, /→ 要/)
})

test('交给发起它的对话的信：点名原来的工作流；终止的用 revise_workflow 退回；工作流删了就直接做', () => {
  const letter = (phase: FlowRunPhase, have: Partial<FlowAskHave> = {}) => {
    const tk = run(phase)
    const r = flowAskRoute(tk, 'impl', { ...all, ...have })
    assert.equal(r.kind, 'owner')
    return r.kind === 'owner' ? flowAskLetter(tk, r, fa, ['短信验证码', '要']) : ''
  }
  const again = letter('done')
  assert.equal(namedWorkflow(again)?.name, '规范开发', '第一句点名工作流：父对话直接起，不再弹授权')
  for (const x of [/做一个登录页/, /加登录页/, /r1/, /「impl」/, /→ 短信验证码/]) assert.match(again, x)
  const back = letter('cancelled')
  assert.equal(namedWorkflow(back), undefined)
  assert.match(back, /revise_workflow.*r1.*「impl」|r1[\s\S]*revise_workflow[\s\S]*「impl」/)
  const direct = letter('done', { template: false })
  assert.equal(namedWorkflow(direct), undefined)
  assert.match(direct, /→ 短信验证码/)
})
