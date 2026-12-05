import assert from 'node:assert/strict'
import test from 'node:test'
import { setLang } from '../i18n.ts'
import { StageReport } from '../flow/stage-report.ts'
import { FollowUpInput } from '../schema.ts'
import {
  DesignDecision,
  TaskDesign,
  decideDesign,
  designEditDeny,
  designGate,
  designPending,
  designReview,
  submitDesign,
} from './index.ts'

/** 方案子对话的阶段机：方案 → 文档定稿 → 写文件，每版等用户确认；改文件和收尾按阶段和定稿清单拦 */
setLang('zh')

const fresh = () => ({ child: { design: TaskDesign.parse({}) } })
const report = (extra: Partial<StageReport> = {}) =>
  StageReport.parse({
    summary: '用注册表接新类型',
    decisions: [
      {
        id: 'Q1',
        title: '放哪',
        options: [
          { id: 'a', label: 'shared' },
          { id: 'b', label: 'server' },
        ],
        pick: 'a',
      },
    ],
    ...extra,
  })

test('方案阶段：交一版就等确认，重复交被拒，不许改文件也不许收尾', () => {
  const task = fresh()
  assert.equal(designPending(task), false)
  const r = submitDesign(task, report(), undefined, 'x')
  assert.equal(r.ok, true)
  assert.match(r.info, /结束这一轮/)
  assert.equal(designPending(task), true)
  assert.equal(designReview(task)?.stage, 'plan')
  assert.equal(submitDesign(task, report(), undefined, 'x').ok, false)
  assert.match(designEditDeny(task, ['src/a.ts']), /等用户确认/)
  assert.match(designGate(task, []), /没有请求收尾/)
})

test('退回带意见，确认后进文档定稿；定稿必须列 files', () => {
  const task = fresh()
  submitDesign(task, report(), undefined, 'x')
  const back = decideDesign(task, { allow: false, answer: '换成 server' })
  assert.equal(back.ok, true)
  assert.match(back.ok ? back.message : '', /换成 server/)
  assert.equal(designPending(task), false)
  assert.equal(task.child.design.stage, 'plan')

  // 改了决策：沿用节点确认的规矩，退回按用户的选择重出一版
  submitDesign(task, report(), undefined, 'y')
  const changed = decideDesign(task, { allow: true, picks: { Q1: 'b' } })
  assert.match(changed.ok ? changed.message : '', /改选「server」/)
  assert.equal(task.child.design.stage, 'plan')

  submitDesign(task, report(), undefined, 'y2')
  const ok = decideDesign(task, { allow: true })
  assert.equal(ok.ok, true)
  assert.match(ok.ok ? ok.message : '', /文档定稿/)
  assert.equal(task.child.design.stage, 'draft')
  // 没有等确认的版本时再决定一次：报已经处理过
  assert.equal(decideDesign(task, { allow: true }).ok, false)

  const noFiles = submitDesign(task, report(), [], 'z')
  assert.equal(noFiles.ok, false)
  assert.match(noFiles.info, /files/)
})

test('定稿确认后只许写定稿里的文件，文档也按清单核对', () => {
  const task = fresh()
  submitDesign(task, report(), undefined, 'x')
  decideDesign(task, { allow: true })
  submitDesign(task, report(), ['docs/design/a.md', './docs/adr/0001-x.md'], 'y')
  const w = decideDesign(task, { allow: true })
  assert.equal(task.child.design.stage, 'write')
  assert.match(w.ok ? w.message : '', /docs\/design\/a\.md/)
  assert.equal(designEditDeny(task, ['docs/design/a.md']), '')
  assert.match(designEditDeny(task, ['docs/other.md']), /不在用户确认的文档定稿里/)
  assert.equal(designGate(task, ['docs/design/a.md', 'docs/adr/0001-x.md']), '')
  assert.match(designGate(task, ['src/a.ts']), /src\/a\.ts/)
  // 写文件阶段不再收报告
  assert.equal(submitDesign(task, report(), undefined, 'z').ok, false)
})

test('确认这一轮接着问：下一版没有新问题时面板直接记成通过往下走', () => {
  const task = fresh()
  submitDesign(task, report({ next: '还要定接口形状' }), undefined, 'x')
  const r = decideDesign(task, { allow: true })
  assert.equal(r.ok, true)
  assert.equal(task.child.design.stage, 'plan')
  const auto = submitDesign(task, report(), undefined, 'y')
  assert.equal(auto.ok, true)
  assert.match(auto.info, /面板按通过记下/)
  assert.equal(task.child.design.stage, 'draft')
})

test('不是方案子对话：不拦', () => {
  assert.equal(designEditDeny({}, ['a.ts']), '')
  assert.equal(designGate({}, ['a.ts']), '')
  assert.equal(submitDesign({}, report(), undefined, 'x').ok, false)
})

test('方案详情很长时确认、退回交给子对话的话也发得出去（2026-12-05 确认报告后报错）', () => {
  const long = '方案正文'.repeat(6000) // 2.4 万字，超过消息上限
  const task = fresh()
  submitDesign(task, report({ details: long }), undefined, 'x')
  const back = decideDesign(task, DesignDecision.parse({ allow: false, answer: '意'.repeat(18000) }))
  assert.equal(back.ok, true)
  assert.equal(FollowUpInput.safeParse({ text: back.ok ? back.message : '' }).success, true)

  submitDesign(task, report({ details: long }), undefined, 'y')
  const ok = decideDesign(task, { allow: true, picks: {}, answer: '' })
  assert.equal(ok.ok, true)
  const msg = ok.ok ? ok.message : ''
  assert.equal(FollowUpInput.safeParse({ text: msg }).success, true)
  // 不把 details 原样贴回去，只说是第几版；结论和决策照样带上
  assert.doesNotMatch(msg, /方案正文/)
  assert.match(msg, /第 2 版 submit_report 的 details/)
  assert.match(msg, /用注册表接新类型/)
  assert.match(msg, /Q1 放哪：shared/)
  assert.equal(task.child.design.stage, 'draft')
  // 意见超过上限时在决定这一步就拒，不会记下了却发不出去
  assert.equal(DesignDecision.safeParse({ allow: false, answer: '意'.repeat(18001) }).success, false)
})
