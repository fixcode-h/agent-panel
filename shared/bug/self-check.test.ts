import assert from 'node:assert/strict'
import test from 'node:test'
import { setLang } from '../i18n.ts'
import { decideDiagnosis, submitDiagnosis, updateBugCase, type DiagnosisInput } from './diagnosis.ts'
import { diagnosisMarkdown } from './diagnosis-md.ts'
import { phaseFeedback } from './phase.ts'
import { keyValues, selfGaps, selfVerified } from './self-check.ts'
import type { Task } from '../schema.ts'

/** Agent 亲手验证（ADR 0092）：自证核对、还没验到、脚本闭环合进修复确认 */
setLang('zh')

let n = 0
const id = () => `s${++n}`
const ok = (r: { ok: boolean; info?: string; error?: string }) => assert.ok(r.ok, r.info ?? r.error ?? '')
const yes = { approve: true, notes: [], overall: '' }
const last = (tk: Task) => tk.bug!.diagnoses!.at(-1)!

const LUA =
  '{"world":"/Game/Maps/Home/Dun_Home_P","result":"Tag=HomeDecorationColorApply AppliedSlotCount=0 FailedCount=1"}'
const RED =
  '{"succeeded":false,"outcome":"failed","name":"家装换色失败不留残留","scenario":"regression/home/color.json","runId":"gt-7"}'
const GREEN =
  '{"succeeded":true,"outcome":"passed","name":"家装换色失败不留残留","scenario":"regression/home/color.json","runId":"gt-8"}'

/** 对话里跑过的工具：一次 Lua 查询、两次跑脚本 */
const bugTask = () =>
  ({
    bug: { kind: 'report', diagnoses: [] },
    requests: [],
    changes: [],
    messages: [
      {
        id: 'm1',
        role: 'assistant',
        text: '',
        at: 'x',
        tools: [
          { kind: 'other', name: 'MCP', label: 'ue_lua', detail: '', output: LUA },
          { kind: 'other', name: 'MCP', label: 'ue_gametest', detail: '', output: RED },
          { kind: 'other', name: 'MCP', label: 'ue_gametest', detail: '', output: GREEN },
        ],
      },
    ],
  }) as unknown as Task

const base = (over: Partial<DiagnosisInput> = {}): DiagnosisInput => ({
  symptom: '家具切回后颜色不恢复',
  repro: '选中台面换色，切到别的家具再切回',
  location: 'SPHomeDecorationMaterialApplier.cpp:120',
  stack: [
    { id: 'S1', file: 'ui/HomesteadDecoration.lua', line: 10, fn: 'OnTabClick', role: 'entry' },
    { id: 'S2', parent: 'S1', file: 'ui/HomesteadDecoration.lua', line: 40, fn: 'SelectFurniture' },
    { id: 'S3', parent: 'S2', role: 'fault', file: 'Applier.cpp', line: 120, fn: 'Apply' },
    { id: 'S4', parent: 'S3', role: 'symptom', file: 'Applier.cpp', line: 160, fn: 'Restore' },
  ],
  evidence: '见 V1',
  rootCause: '部分槽位失败时没有回滚',
  gist: '重试间隔算错了单位，等的时间越来越长',
  confirmed: true,
  fix: '失败时整体回滚',
  files: ['Applier.cpp'],
  verify: '脚本改前红改后绿',
  impact: [{ area: '换色预览', effect: '失败回滚', verify: '脚本' }],
  level: 'quick',
  attribution: { category: 'recent', change: 'a1b2c3', author: '张三', how: 'blame', confidence: 'high' },
  rating: { tier: 'mid', percent: 90, why: '失败分支没想全' },
  quotes: [
    { id: 'Q1', kind: 'run', text: 'AppliedSlotCount=0 FailedCount=1' },
    { id: 'Q2', kind: 'run', text: '"succeeded":false' },
    { id: 'Q3', kind: 'run', text: '"succeeded":true' },
  ],
  ...over,
})

test('关键值：键=值、引号里的字、两位以上的数字，单个数字不核', () => {
  assert.deepEqual(keyValues('AppliedSlotCount=0, FailedCount: 1，选中 "厨房台面" 179 → 0'), [
    'AppliedSlotCount=0',
    'FailedCount=1',
    '厨房台面',
    '179',
  ])
})

test('自证引用的原文要存在、关键值要在工具输出里找得到；环境按工具输出标', () => {
  const tk = bugTask()
  const bad = submitDiagnosis(
    tk,
    base({
      phase: 'cause',
      selfChecks: [
        {
          id: 'V1',
          proves: '失败时没回滚',
          method: 'inject',
          refs: ['Q1'],
          actual: 'AppliedSlotCount=2',
          verdict: 'red',
        },
        { id: 'V2', proves: '没引用', method: 'direct', refs: [], verdict: 'observe' },
      ],
    }),
    id,
  )
  assert.equal(bad.ok, false)
  // 两处一次列全
  assert.match(bad.info, /2 处/)
  assert.match(bad.info, /AppliedSlotCount=2/)
  assert.match(bad.info, /V2 没写 refs/)

  const tk2 = bugTask()
  ok(
    submitDiagnosis(
      tk2,
      base({
        phase: 'cause',
        selfChecks: [
          {
            id: 'V1',
            proves: '失败时没回滚',
            env: { kind: 'pie', map: '别的图' },
            method: 'inject',
            hops: ['S3'],
            refs: ['Q1'],
            actual: 'AppliedSlotCount=0 FailedCount=1',
            verdict: 'red',
          },
        ],
      }),
      id,
    ),
  )
  const v = last(tk2).selfChecks[0]
  assert.equal(v.env?.map, '/Game/Maps/Home/Dun_Home_P')
  assert.deepEqual(v.tools, ['ue_lua'])
  const md = diagnosisMarkdown(last(tk2), undefined, { list: tk2.bug!.diagnoses })
  assert.match(md, /## Agent 亲手验证/)
  assert.match(md, /PIE · `?Dun_Home_P/)
  assert.match(md, /构造故障/)
})

test('还没验到：inject 只覆盖写了的那几跳往下，出错条件标成构造的；真实流程或脚本覆盖整条链', () => {
  const tk = bugTask()
  ok(
    submitDiagnosis(
      tk,
      base({
        phase: 'cause',
        selfChecks: [{ id: 'V1', proves: '失败不回滚', method: 'inject', hops: ['S3'], refs: ['Q1'], verdict: 'red' }],
      }),
      id,
    ),
  )
  const g = selfGaps(last(tk))
  assert.deepEqual(
    g.hops.map((h) => h.id),
    ['S1', 'S2'],
  )
  assert.deepEqual(g.constructed, ['V1'])
  assert.deepEqual(g.areas, ['换色预览'])
})

test('脚本改前红、改后绿且影响面都验了：确认修复就合进验证；报告的结论由面板从测试报告取', () => {
  const script = [
    {
      id: 'V1',
      proves: '改前复现',
      method: 'script' as const,
      when: 'before' as const,
      refs: ['Q2'],
      verdict: 'red' as const,
      areas: ['换色预览'],
    },
    {
      id: 'V2',
      proves: '改后通过',
      method: 'script' as const,
      when: 'after' as const,
      refs: ['Q3'],
      verdict: 'green' as const,
    },
  ]
  // 标反了：报告里是 false 却写 green
  const wrong = bugTask()
  const r = submitDiagnosis(wrong, base({ phase: 'plan', selfChecks: [{ ...script[1], refs: ['Q2'] }] }), id)
  assert.equal(r.ok, false)
  assert.match(r.info, /succeeded 是 false/)

  const tk = bugTask()
  ok(submitDiagnosis(tk, base({ phase: 'plan' }), id))
  ok(decideDiagnosis(tk, last(tk).version, yes, id))
  ok(
    submitDiagnosis(
      tk,
      base({
        phase: 'fix',
        changes: [{ file: 'Applier.cpp', what: '失败时回滚', why: '部分失败留下残留' }],
        selfChecks: script,
      }),
      id,
    ),
  )
  const d = last(tk)
  assert.equal(d.selfChecks[1].scenario?.succeeded, true)
  assert.equal(d.selfChecks[1].scenario?.run, 'gt-8')
  assert.ok(selfVerified(d, tk.bug!.diagnoses))
  ok(decideDiagnosis(tk, d.version, yes, id))
  assert.equal(last(tk).merged, true)
  assert.match(phaseFeedback(last(tk)), /测试脚本自证改前失败、改后通过/)
})

test('有缺口：修复确认后只补缺口；用户跳过验证时写明哪些没验到', () => {
  const tk = bugTask()
  ok(submitDiagnosis(tk, base({ phase: 'plan' }), id))
  ok(decideDiagnosis(tk, last(tk).version, yes, id))
  ok(
    submitDiagnosis(
      tk,
      base({
        phase: 'fix',
        changes: [{ file: 'Applier.cpp', what: '失败时回滚', why: '部分失败留下残留' }],
        selfChecks: [{ id: 'V1', proves: '失败不回滚', method: 'inject', hops: ['S3'], refs: ['Q1'], verdict: 'red' }],
      }),
      id,
    ),
  )
  ok(decideDiagnosis(tk, last(tk).version, yes, id))
  const fb = phaseFeedback(last(tk))
  assert.match(fb, /还没验到：调用栈 S1、S2 没在真实流程里走过/)
  assert.match(fb, /collect 只写缺口/)
  const md = diagnosisMarkdown(tk.bug!.diagnoses!.at(-1)!, undefined, { list: tk.bug!.diagnoses })
  assert.match(md, /还没验到/)
  // 交验证，用户点结束跳过：交给它的话写明哪些没验到，不能写成验证通过
  ok(
    updateBugCase(tk, {
      result: { reproBefore: 'x', reproAfter: 'y', regressionTests: ['手工：切回台面看颜色'] },
    }),
  )
  ok(
    submitDiagnosis(
      tk,
      base({
        phase: 'verify',
        collect: { steps: ['进内景装修预览', '选台面换色后切走再切回'], expect: '颜色恢复' },
      }),
      id,
    ),
  )
  ok(decideDiagnosis(tk, last(tk).version, yes, id))
  assert.match(phaseFeedback(last(tk)), /这些没在真实流程验证过：调用栈 S1、S2/)
})
