import assert from 'node:assert/strict'
import test from 'node:test'
import { setLang } from '../i18n.ts'
import type { Task, TaskMessage } from '../schema.ts'
import { diagnosisPending } from '../task.ts'
import { decideDiagnosis, rejectStop, submitDiagnosis, type DiagnosisInput } from './diagnosis.ts'
import { diagnosisCard } from './diagnosis-card.ts'
import { editScope } from './phase.ts'
import { selfVerified } from './self-check.ts'
import { uncheckedHint } from './unchecked.ts'

/**
 * 连着退回到上限：最后一版原样交给用户看，标「未通过核对」并列出没过的条目，用户照样能确认或退回（报告 B4，2026-12-23）
 */
setLang('zh')
let n = 0
const id = () => `id${++n}`
const task = (): Task =>
  ({
    bug: { kind: 'report', diagnoses: [] },
    requests: [],
    changes: [],
    messages: [{ id: 'u1', role: 'user', text: '购物车合计不对' }],
  }) as unknown as Task
const cause = (over: Record<string, unknown> = {}): DiagnosisInput =>
  ({
    phase: 'cause',
    level: 'quick',
    levelNote: '堆栈直达',
    symptom: '删掉最后一件后合计没清零',
    gist: '合计只在有商品时才重算',
    location: 'src/cart.ts:20 total',
    repro: '删掉最后一件',
    evidence: 'src/cart.ts:20 提前返回',
    rootCause: '列表空了就提前返回，合计还是旧值',
    confirmed: true,
    excluded: '接口返回错：抓包看到的是 0',
    stack: [
      { id: 'S1', role: 'entry', file: 'src/cart.ts', line: 10, fn: 'removeItem' },
      {
        id: 'S2',
        parent: 'S1',
        role: 'fault',
        file: 'src/cart.ts',
        line: 20,
        fn: 'total',
        cond: { text: 'left === 0', took: '真' },
      },
    ],
    attribution: {
      category: 'recent',
      change: 'abc123',
      how: 'blame',
      author: '某人',
      date: '2026-12-01',
      title: '加提前返回',
    },
    rating: { tier: 'low', percent: 90, why: '漏了空列表' },
    fix: '空列表时把合计清零',
    files: ['src/cart.ts'],
    risk: '只影响合计',
    verify: '单测：删到空，合计为 0',
    ...over,
  }) as unknown as DiagnosisInput

/** 同样的问题连交三次：第三次原样交给用户 */
const stuck = (tk: Task, over: Record<string, unknown>) => {
  for (let i = 0; i < 2; i++) assert.equal(submitDiagnosis(tk, cause(over), id).ok, false)
  return submitDiagnosis(tk, cause(over), id)
}

test('到上限：报告照样记下、等用户决定，没过的条目在上面；对话里说一声，Agent 不用再交', () => {
  const tk = task()
  const r = stuck(tk, { symptom: '', attribution: undefined })
  assert.equal(r.ok, true)
  const d = tk.bug!.diagnoses!.at(-1)!
  assert.equal(d.status, 'pending')
  assert.equal(d.rootCause, '列表空了就提前返回，合计还是旧值', '内容原样留着')
  assert.ok(d.unchecked!.length >= 1)
  assert.match(d.unchecked!.join('\n'), /symptom/)
  assert.match(d.unchecked!.join('\n'), /attribution/)
  assert.ok(diagnosisPending(tk), '对话停在等用户决定')
  assert.match(r.info, new RegExp(`报告 #${d.version}`))
  assert.match(r.info, /不要再交、不要改任何文件/)
  assert.match(tk.messages.at(-1)!.text, /退回了 3 次还是没通过面板核对.*照样确认或退回/)
  assert.equal(rejectStop(tk), undefined, '不再另外报「停下了」')
  assert.ok('deny' in editScope(tk.bug!.diagnoses!), '用户决定之前不能改文件')
  const card = diagnosisCard(d, { list: tk.bug!.diagnoses! })
  assert.ok(card?.tags?.some((x) => x.text === '未通过核对'))
  assert.equal(selfVerified(d), false)
  // 它不听、又交一次：还在等用户，不收
  assert.match(submitDiagnosis(tk, cause(), id).info, /还在等用户确认，不要重复交/)
})

test('用户照样确认：流程接着走，没过的条目一起交给 Agent；退回：带着条目让它改', () => {
  const yes = task()
  stuck(yes, { symptom: '' })
  const v = yes.bug!.diagnoses!.at(-1)!.version
  const a = decideDiagnosis(yes, v, { approve: true, notes: [], overall: '' }, id)
  assert.ok(a.ok)
  assert.match(a.message, /1 处没通过面板核对，用户看过、照样确认了/)
  assert.match(a.message, /symptom/)
  const no = task()
  stuck(no, { symptom: '' })
  const b = decideDiagnosis(
    no,
    no.bug!.diagnoses!.at(-1)!.version,
    { approve: false, notes: [], overall: '现象写清楚' },
    id,
  )
  assert.ok(b.ok)
  assert.match(b.message, /还有 1 处没通过面板核对，再交之前一起改好/)
  assert.match(b.message, /现象写清楚/)
  // 改好了：照常收下，不再带标记
  const again = submitDiagnosis(no, cause({ answers: [{ id: 0, answer: '补上了现象' }], whatChanged: '补现象' }), id)
  assert.ok(again.ok, again.info)
  assert.equal(no.bug!.diagnoses!.at(-1)!.unchecked, undefined)
})

test('没过核对的一版不能按对话里的话记成确认，要用户在报告上点', () => {
  const tk = task()
  assert.equal(submitDiagnosis(tk, cause(), id).ok, true)
  const said: TaskMessage = {
    id: 'u2',
    role: 'user',
    agentId: '',
    step: '',
    text: '就这么改',
    at: new Date(Date.now() + 60_000).toISOString(),
  } as TaskMessage
  tk.messages.push(said)
  const r = stuck(tk, { symptom: '', fromChat: { confirm: true } })
  assert.equal(r.ok, true)
  const d = tk.bug!.diagnoses!.at(-1)!
  assert.equal(d.status, 'pending')
  assert.equal(d.approvedBy, undefined)
  assert.ok(d.unchecked?.length)
})

test('弹窗上的说明跟着这一版的状态走：等你决定时说能确认或退回，处理过的只说有几处没过', () => {
  const tk = task()
  stuck(tk, { symptom: '' })
  const d = tk.bug!.diagnoses!.at(-1)!
  assert.match(uncheckedHint(d), /1 处没过.*照样确认，或者退回/)
  decideDiagnosis(tk, d.version, { approve: true, notes: [], overall: '' }, id)
  const done = uncheckedHint(tk.bug!.diagnoses!.at(-1)!)
  assert.match(done, /1 处没过/)
  assert.doesNotMatch(done, /确认|退回让/, '底下已经没有按钮了')
})
