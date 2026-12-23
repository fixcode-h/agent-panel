import { test } from 'node:test'
import assert from 'node:assert/strict'
import { TaskData } from '../schema.ts'
import { Diagnosis } from '../bug/diagnosis-schema.ts'
import { childStage, type StageTask } from './stage.ts'

const agents = [{ id: 'rev', name: '评审', origin: 'builtin:reviewer' }]
const tk = (over: Record<string, unknown> = {}): StageTask =>
  TaskData.parse({ projectId: 'p', title: '卡死', mode: 'chat', status: 'done', parentTaskId: 'top', ...over })
const at = '2026-12-23T08:00:00.000Z'
const report = (version: number, phase: string, status: string, over: Record<string, unknown> = {}) =>
  Diagnosis.parse({ id: `d${version}`, version, rev: 1, phase, status, at, level: 'standard', ...over })
const bug = (...diagnoses: unknown[]) => ({ bug: { kind: 'report', diagnoses } })
const text = (over: Record<string, unknown>) => childStage(tk(over), agents).text

test('诊断走到哪：第几版、这一版用户点没点、哪几样确认过', () => {
  assert.equal(text({ bug: { kind: 'report' } }), '还没交过诊断报告')
  assert.equal(
    text(bug(report(1, 'cause', 'pending'))),
    '诊断第 1 版（根因）在等用户确认；还没确认根因、修复方案、修复',
  )
  const approved = [report(1, 'cause', 'approved'), report(2, 'plan', 'approved')]
  assert.equal(text(bug(...approved)), '诊断第 1 版（修复方案）：用户已确认根因、修复方案，还没确认修复')
  assert.equal(
    text(bug(...approved, report(3, 'fix', 'approved'))),
    '诊断第 1 版（修复）：用户已确认根因、修复方案、修复',
  )
  assert.match(text(bug(report(1, 'cause', 'questioned', { intent: 'reject' }))), /用户不认同，在改/)
  assert.equal(text(bug(report(1, 'cause', 'cancelled'))), '诊断第 1 版（根因）用户点了「不修了」')
  // 直接修的没有报告要确认
  assert.equal(text({ bug: { kind: 'fix' } }), '')
})

test('评审、测试、收尾走到哪；用户拍板的那部分单独给，提问前只看它', () => {
  const step = (over: Record<string, unknown>) => ({ id: 's1', title: '评审', agentId: 'rev', slot: 'sub', ...over })
  const plan = (status: string) => ({
    plans: [{ id: 'p1', createdAt: at, steps: [{ id: 'r', title: '评审', status, review: true }] }],
  })
  assert.equal(text(plan('pending')), '评审还没做')
  assert.equal(text({ ...plan('running'), steps: [step({ status: 'running' })] }), '评审进行中')
  const done = step({ status: 'done', submitted: { verdict: 'pass' } })
  assert.equal(text({ ...plan('running'), steps: [done] }), '评审给了结论，在处理意见')
  // 收尾门禁查出评审之后又改了文件：那一步退回进行中，父对话看到的不能还是「在处理意见」
  const back = { ...plan('running'), steps: [done] }
  const again = back.plans[0].steps[0] as Record<string, unknown>
  again.note = '需要修复：评审之后又改了 a.ts（+1 -0）'
  assert.equal(text(back), '评审之后又改了文件，要接着看这部分')
  const s = childStage(
    tk({
      ...plan('done'),
      steps: [done],
      testRuns: [{ stepId: 't', stepName: '单测', ok: true }],
      child: {
        wrapRequest: { state: 'requested', at },
        parentAsks: [{ id: 'q', question: '选哪个' }],
      },
    }),
    agents,
  )
  assert.equal(s.text, '有 1 个提问或确认在等回答；评审做完；测试通过；已请父对话收尾，等 finish_child')
  assert.equal(s.decided, '')
  // 普通子对话刚开始：没什么可说
  assert.equal(text({}), '')
})
