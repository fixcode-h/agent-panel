import assert from 'node:assert/strict'
import test from 'node:test'
import { setLang } from '../i18n.ts'
import type { Task } from '../schema.ts'
import type { Diagnosis } from './diagnosis-schema.ts'
import { decideDiagnosis, requestLogs, submitDiagnosis, updateBugCase, type DiagnosisInput } from './diagnosis.ts'

/**
 * 档案字段先用 update_bug_case 记、再用 submit_diagnosis 交（2026-12-23）：submit_diagnosis 的参数表不再带档案字段，
 * 旧会话直接带着字段交的照收；漏记时一次列全缺什么、下一步调哪个工具
 */
setLang('zh')

let n = 0
const id = () => `id${++n}`
const bugTask = () =>
  ({
    bug: { kind: 'report', diagnoses: [] },
    requests: [],
    messages: [{ id: 'u1', role: 'user', text: '查一下' }],
    changes: [],
  }) as unknown as Task
const ok = (r: { ok: boolean; info?: string; error?: string }) => assert.ok(r.ok, r.info ?? r.error ?? '')
const last = (tk: Task) => tk.bug!.diagnoses!.at(-1)!
const decide = (tk: Task, over: Partial<Parameters<typeof decideDiagnosis>[2]> = {}) =>
  ok(decideDiagnosis(tk, last(tk).version, { approve: true, notes: [], overall: '', ...over }, id))

const EVIDENCE: DiagnosisInput = {
  symptom: '登录超时后一直转圈',
  hypotheses: [
    { id: 'H1', text: '单位混用', status: 'open', basis: 'max 来自 config' },
    { id: 'H2', text: '后端超时', status: 'excluded', basis: '日志里请求 200ms 就回来了' },
  ],
  logPlan: [{ id: 'L1', file: 'login.ts:44', print: "console.log('[排查-登录] L1', retries, max)", hypothesis: 'H1' }],
  collect: {
    steps: ['断网后点登录'],
    outcomes: [
      { see: 'max 大于 10', means: 'H1 成立' },
      { see: 'max 是 3', means: 'H1 排除' },
    ],
  },
}
const CAUSE: DiagnosisInput = {
  symptom: '登录超时后一直转圈',
  level: 'quick',
  stack: [
    { id: 'S1', file: 'login.ts', line: 40, fn: 'retry' },
    { id: 'S2', parent: 'S1', role: 'fault', file: 'login.ts', line: 44, fn: 'retries < max' },
  ],
  evidence: '日志「retry 3」← login.ts:44',
  rootCause: 'max 用的是秒，retries 按次数累加',
  gist: '重试间隔算错了单位，等的时间越来越长',
  confirmed: true,
  attribution: { category: 'recent', change: 'a1b2c3', how: 'blame' },
  rating: { tier: 'low', percent: 95, why: '写错了常量名' },
}
const PLAN: DiagnosisInput = {
  fix: '把 max 换成次数上限',
  files: ['login.ts'],
  verify: 'login.test.ts 改前失败改后通过',
}
const FIX: DiagnosisInput = {
  changes: [{ file: 'login.ts', what: 'max 换成次数上限常量', why: 'retries 按次数累加' }],
  result: { reproBefore: '超时用例失败', reproAfter: '通过', regressionTests: ['login.test.ts'] },
}
const VERIFY: DiagnosisInput = { collect: { steps: ['登录一次，等超时'], expect: '超时后提示重试' } }
const FLOW = [
  ['evidence', EVIDENCE],
  ['cause', CAUSE],
  ['plan', PLAN],
  ['fix', FIX],
  ['verify', VERIFY],
] as const

/** 五个阶段走一遍：direct 是旧会话的写法（字段直接写在 submit_diagnosis 里），否则先记档案、交的时候只写阶段 */
function walk(direct: boolean) {
  const tk = bugTask()
  for (const [phase, fields] of FLOW) {
    if (!direct) ok(updateBugCase(tk, fields))
    ok(submitDiagnosis(tk, direct ? { phase, ...fields } : { phase }, id))
    decide(tk)
  }
  return tk.bug!.diagnoses!.map(({ at: _a, decidedAt: _d, env: _e, ...d }: Diagnosis) => d)
}

test('先记档案再交、直接带着字段交（旧会话）：五个阶段都收，存下来的报告一样', () => {
  const noted = walk(false)
  assert.deepEqual(
    noted.map((d) => d.phase),
    ['evidence', 'cause', 'plan', 'fix', 'verify'],
  )
  assert.equal(noted[0].logPlan.length, 1)
  assert.equal(noted[4].collect?.steps[0], '登录一次，等超时')
  assert.deepEqual(noted, walk(true))
  assert.ok(!('noted' in noted[0]), '面板自己记的不进报告')
})

test('漏记：一次列全缺什么、下一步先调 update_bug_case；补一次就能交上去，不用一处一处来回', () => {
  const tk = bugTask()
  ok(updateBugCase(tk, { symptom: '登录超时后一直转圈', confirmed: true, level: 'standard' }))
  const bad = submitDiagnosis(tk, { phase: 'cause', whatChanged: '补了证据' }, id)
  assert.equal(bad.ok, false)
  for (const k of ['stack', 'evidence', 'rootCause', 'gist', 'attribution', 'rating', 'timeline', 'consistency'])
    assert.match(bad.info, new RegExp(k), `${k} 也要在这一次里说到`)
  assert.match(
    bad.info,
    /下一步：先调一次 update_bug_case.*再调 submit_diagnosis（phase: "cause"，whatChanged 照样带上）/,
  )
  // 记档案的返回是同一份清单，只点字段名：查的过程中要记好几次，不每次带一整份写法
  const draft = updateBugCase(tk, { rating: CAUSE.rating }).info.replace('已记进档案：rating', '')
  for (const k of ['stack', 'evidence', 'gist', 'attribution', 'timeline']) assert.match(draft, new RegExp(k))
  assert.doesNotMatch(draft, /rating/)
  assert.ok(draft.length < bad.info.length / 2, `返回要短：${draft.length} / ${bad.info.length}`)
  const done = updateBugCase(tk, CAUSE).info
  assert.match(done, /需要的都齐了.*submit_diagnosis（phase: "cause"）/)
  ok(submitDiagnosis(tk, { phase: 'cause' }, id))
})

test('直接带着字段交、被退回：带来的字段先记进档案，只补缺的；会被丢掉的不记', () => {
  const tk = bugTask()
  const { rating, gist, ...rest } = CAUSE
  const bad = submitDiagnosis(tk, { phase: 'cause', ...rest, levelNote: 'x'.repeat(1001) }, id)
  assert.match(bad.info, /levelNote：最多 1000 字[\s\S]*gist[\s\S]*rating/)
  assert.match(bad.info, /没点到的档案里都有，不用重写/)
  assert.equal(tk.bug!.case!.rootCause, CAUSE.rootCause)
  assert.equal(tk.bug!.case!.levelNote, '')
  assert.equal(tk.bug!.diagnoses!.length, 0, '没有产生新的一版')
  ok(updateBugCase(tk, { rating, gist }))
  ok(submitDiagnosis(tk, { phase: 'cause' }, id))
  // 流程没走到的（前一步没确认）也先记下，只说流程那一句
  const early = submitDiagnosis(tk, { phase: 'plan', ...PLAN }, id)
  assert.match(early.info, /还在等用户确认，不要重复交/)
  assert.equal(tk.bug!.case!.fix, '', '在等用户时不动草稿')
  const tk2 = bugTask()
  const noCause = submitDiagnosis(tk2, { phase: 'plan', level: 'standard', ...PLAN }, id)
  assert.match(noCause.info, /^还没有用户同意的根因.*\n\n这次写的档案字段已经记进档案/)
  assert.doesNotMatch(noCause.info, /下一步：先调一次 update_bug_case/)
  assert.equal(tk2.bug!.case!.fix, PLAN.fix)
})

test('同样的问题连退 3 次照样停：末尾的下一步不算进「是不是同样的问题」，最后一版交给用户看', () => {
  const tk = bugTask()
  ok(updateBugCase(tk, { ...CAUSE, gist: '' }))
  submitDiagnosis(tk, { phase: 'cause' }, id)
  submitDiagnosis(tk, { phase: 'cause', whatChanged: 'a' }, id)
  assert.match(submitDiagnosis(tk, { phase: 'cause', answers: [] }, id).info, /已经退回 3 次，面板不再退回/)
  assert.equal(tk.bug!.diagnoses!.at(-1)!.unchecked?.length, 1)
})

test('日志计划和复现步骤每一轮重新记：上一轮的不算；用户只是提问、按同一轮重出时不用重记', () => {
  const tk = bugTask()
  ok(updateBugCase(tk, EVIDENCE))
  ok(submitDiagnosis(tk, { phase: 'evidence' }, id))
  // 用户提问（没推翻）：还是这一轮，只回应就能交；没回应的只差 answers，不用去记档案
  decide(tk, { approve: false, intent: 'ask', notes: [{ quote: '', kind: 'question', comment: '为什么打这里' }] })
  const owed = submitDiagnosis(tk, { phase: 'evidence' }, id)
  assert.match(owed.info, /这几条意见还没回应：1.*submit_diagnosis 的 answers[\s\S]*下一步：直接再调 submit_diagnosis/)
  assert.doesNotMatch(owed.info, /logPlan|update_bug_case/)
  ok(submitDiagnosis(tk, { phase: 'evidence', answers: [{ id: 1, answer: '这里能分清 H1' }] }, id))
  // 请用户复现、贴了日志：又一轮，logPlan、collect、next 都要重新写
  decide(tk)
  // 加日志时顺手把计划更新成实际位置：那还是上一轮的计划，不能拿来当新一轮的
  ok(updateBugCase(tk, { logPlan: EVIDENCE.logPlan, collect: EVIDENCE.collect }))
  ok(requestLogs(tk, { added: ['L1 login.ts:44'] }))
  decide(tk, { approve: false, supply: true, logs: '[排查-登录] L1 3 3' })
  const again = submitDiagnosis(tk, { phase: 'evidence' }, id).info
  assert.match(again, /logPlan（.*上一轮的，这一轮的要重新记.*next（又一轮论证.*collect\.steps（.*上一轮的/)
  ok(
    updateBugCase(tk, {
      logPlan: EVIDENCE.logPlan,
      collect: EVIDENCE.collect,
      next: 'max 是 3，H1 待定，新怀疑计数被重置',
    }),
  )
  ok(submitDiagnosis(tk, { phase: 'evidence' }, id))
})

test('用 update_bug_case 记的代码和原文，交的时候照常核对，对不上的几处一次说完', () => {
  const tk = bugTask()
  const src = { read: (f: string) => (f === 'login.ts' ? 'a\nif (n > max) retry()\nb' : undefined) }
  ok(
    updateBugCase(tk, {
      ...CAUSE,
      stack: [
        { id: 'S1', file: 'login.ts', line: 2, fn: 'retry' },
        { id: 'S2', parent: 'S1', role: 'fault', file: 'login.ts', line: 2, fn: 'if (n > max)' },
      ],
      codeRefs: [
        { id: 'C1', file: 'login.ts', start: 2, end: 2, marks: [{ line: 2, text: 'n >= max' }] },
        { id: 'C2', file: 'gone.ts', start: 1, end: 1 },
      ],
      quotes: [
        { id: 'Q1', kind: 'run', text: '1 failed' },
        { id: 'Q2', kind: 'log', start: 3, end: 4 },
      ],
      chain: [{ step: 'fault', text: '条件写反', refs: ['C1', 'Q9'] }],
    }),
  )
  const bad = submitDiagnosis(tk, { phase: 'cause' }, id, undefined, src)
  assert.match(bad.info, /这一版有 5 处要改/)
  for (const re of [/没有「n >= max」/, /读不到 gone\.ts/, /Q1 的原文.*找不到/, /Q2：.*没有用户贴的日志/, /没有：Q9/])
    assert.match(bad.info, re)
  assert.doesNotMatch(bad.info, /沿用上一版/, '这一轮刚记的不是沿用的')
})

test('修复：没写全的和漏了的文件一次说完', () => {
  const tk = bugTask()
  for (const [phase, f] of FLOW.slice(1, 3)) {
    ok(submitDiagnosis(tk, { phase, ...f }, id))
    decide(tk)
  }
  tk.changes = [{ path: 'login.ts' }, { path: 'login.test.ts' }] as Task['changes']
  const src = { read: () => 'x', diff: () => '@@ -1 +1 @@\n-a\n+b' }
  assert.match(updateBugCase(tk, { result: FIX.result }).info, /changes 改记成实际改了的每个文件.*再交 phase: fix/)
  ok(updateBugCase(tk, { changes: [{ file: 'login.ts', what: '换常量', why: '' }] }))
  const bad = submitDiagnosis(tk, { phase: 'fix' }, id, undefined, src).info
  assert.match(
    bad,
    /缺 file、what 或 why：login\.ts[\s\S]*changes 里没写：login\.test\.ts[\s\S]*下一步：先调一次 update_bug_case/,
  )
})
