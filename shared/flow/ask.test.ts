/** 工作流「待你决定」的问题整理、回答写法、交给谁（shared/flow/ask.ts）。运行：npm run test:unit */
import assert from 'node:assert/strict'
import test from 'node:test'
import type { Task, TaskMessage, TaskStep } from '../schema.ts'
import { FlowRun } from '../tasks/flow-schema.ts'
import { flowAskQuestions, flowAskReply, flowAskTarget, markFlowAsk, withFlowAsk } from './ask.ts'

const step = (id: string, status: TaskStep['status'], o: Partial<TaskStep> = {}) =>
  ({ id, nodeId: id, title: id, status, parentId: '', verdict: '', branch: '', endedAt: '', ...o }) as TaskStep

const note = (): TaskMessage => ({ id: 'n1', role: 'system', agentId: 'a', step: 'impl', text: '', tools: [], at: '' })

test('一次问几个：每个问题带上选项；旧事件只有标题和选项时拼成一个', () => {
  const qs = flowAskQuestions({
    title: '',
    detail: '',
    questions: [
      { question: '碰杯 NPC 的 Actor 体系采用哪种取舍？', options: [{ label: '继承', description: '改动小' }] },
      { question: '3C 侧需要补的接口按哪个范围定？' },
    ],
  })
  assert.equal(qs.length, 2)
  assert.deepEqual(qs[0].options, [{ label: '继承', description: '改动小' }])
  assert.deepEqual(qs[1].options, [])
  const old = flowAskQuestions({ title: '日期格式？', detail: '', options: ['A', 'B'] })
  assert.equal(old[0].question, '日期格式？')
  assert.equal(old[0].options.length, 2)
})

test('记成带 flowAsk 的系统消息，不挂警告', () => {
  const m = withFlowAsk(note(), { title: '', detail: '', questions: [{ question: 'Q1' }, { question: 'Q2' }] })
  assert.equal(m.alert, undefined)
  assert.match(m.text, /待你决定.*Q1；Q2/)
  assert.equal(m.flowAsk?.questions.length, 2)
})

test('回答逐个写在问题下面；答过一次就不再改', () => {
  const m = withFlowAsk(note(), { title: '', detail: '', questions: [{ question: 'Q1' }, { question: 'Q2' }] })
  const text = flowAskReply(m.flowAsk!, ['甲', '乙'])
  assert.match(text, /1\. Q1\n→ 甲\n2\. Q2\n→ 乙/)
  const tk = { messages: [m] }
  assert.equal(markFlowAsk(tk, 'n1', text, 'now'), true)
  assert.equal(tk.messages[0].flowAsk?.answer, text)
  assert.equal(markFlowAsk(tk, 'n1', 'again', 'now'), false)
  assert.equal(markFlowAsk(tk, 'nope', 'x', 'now'), false)
})

test('交给谁：节点在跑、没开始、等确认时给节点；做完了、不是运行时给整个对话', () => {
  const tk = {
    steps: [
      step('plan', 'done'),
      step('impl', 'running'),
      step('check', 'pending'),
      step('ask', 'running', { awaitConfirm: true }),
    ],
    flowRun: FlowRun.parse({ owner: 'p', workflowName: 'w', kind: 'change', input: 'x', phase: 'running' }),
  } as Pick<Task, 'steps' | 'flowRun'>
  assert.equal(flowAskTarget(tk, 'impl'), 'impl')
  assert.equal(flowAskTarget(tk, 'check'), 'check')
  assert.equal(flowAskTarget(tk, 'ask'), 'ask')
  assert.equal(flowAskTarget(tk, 'plan'), undefined)
  assert.equal(flowAskTarget(tk, 'nope'), undefined)
  assert.equal(flowAskTarget({ steps: tk.steps }, 'impl'), undefined)
})
