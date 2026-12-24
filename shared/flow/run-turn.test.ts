/**
 * 工作流运行交回父对话的结论（shared/flow/run-turn.ts 的 lastSubmittedSummary）。运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import type { EngineHost } from '../engine/host.ts'
import { Workflow, type TaskStep } from '../schema.ts'
import { newTask } from '../task.ts'
import { FlowRun } from '../tasks/flow-schema.ts'
import { flowOver, planTask } from './index.ts'
import { lastSubmittedSummary, runFlowRunTurn } from './run-turn.ts'

const step = (o: Partial<TaskStep>) => ({ status: 'done', parentId: '', endedAt: '', ...o }) as TaskStep

test('交回的结论用最后做完的节点用工具交的总结，不用开头的过程话', () => {
  const steps = [
    step({ id: 'a', endedAt: '2026-11-22T01:00:00Z', submitted: { summary: '方案定了' } as never }),
    step({ id: 'b', endedAt: '2026-11-22T02:00:00Z', submitted: { summary: '测试全过，可以合回' } as never }),
    step({ id: 'c', parentId: 'b', endedAt: '2026-11-22T03:00:00Z', submitted: { summary: '子节点' } as never }),
  ]
  assert.equal(lastSubmittedSummary(steps), '测试全过，可以合回')
  const reported = [
    step({ id: 'd', submitted: { summary: '', reports: [{ report: { summary: '报告结论' } }] } as never }),
  ]
  assert.equal(lastSubmittedSummary(reported), '报告结论')
  assert.equal(lastSubmittedSummary([step({ id: 'e' })]), '')
})

test('结束过又接着跑的：真的开跑时去掉「已经结束」的记号，不然停在前置检查上会被当成做完了', async () => {
  const at = '2026-12-20T08:00:00.000Z'
  const wf = Workflow.parse({
    id: 'wf',
    name: 'w',
    createdAt: at,
    updatedAt: at,
    mainAgentId: 'm',
    flows: [
      {
        id: 'main',
        name: '主流程',
        nodes: [
          { id: 'check', title: '前置检查', agentId: 'm', instructions: '' },
          { id: 'impl', title: '实现', agentId: 'm', instructions: '' },
        ],
        edges: [
          { id: 'e1', from: 'start', to: 'check' },
          { id: 'e2', from: 'check', to: 'impl', when: 'pass' },
          { id: 'e3', from: 'impl', to: 'end' },
        ],
      },
    ],
  })
  const task = {
    ...newTask({ projectId: 'p', mode: 'workflow', prompt: 'x' } as never, wf, at, 't', [wf]),
    id: 't',
    status: 'running' as const,
    flowClosed: true,
    steps: planTask(wf, 1).steps.map((s) =>
      s.nodeId === 'check'
        ? { ...s, status: 'done' as const, branch: 'fail' as const }
        : { ...s, status: 'pending' as const },
    ),
    flowRun: FlowRun.parse({ owner: 'o', workflowName: 'w', kind: 'change', input: 'x', phase: 'running' }),
  }
  const host = { task, workflow: wf, workflows: [wf], agents: [], changed() {}, stopReason: () => undefined }
  await runFlowRunTurn(
    host as unknown as EngineHost,
    { runFlow: async () => ({ ok: true, output: '' }), system() {}, finish: async () => {} } as never,
  )
  assert.equal(task.flowClosed, undefined)
  assert.equal(flowOver(task), false)
  assert.equal(task.flowRun.phase, 'failed', '停在前置检查上等决定，不是做完了')
})
