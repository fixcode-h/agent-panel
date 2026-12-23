import assert from 'node:assert/strict'
import test from 'node:test'
import { setLang } from '../i18n.ts'
import { BugCase, Diagnosis } from './diagnosis-schema.ts'
import { fixDiffs, logHits, outcomeMatches, resolveSources as resolve, type BugSource } from './quotes.ts'
import { codeRefMd, hitsMd, outcomesMd, quoteMd } from './quotes-md.ts'
import type { TaskMessage } from '../schema.ts'

setLang('zh')

// 实跑（2026-11-10）的样例：load.js 第 15 行是出错的那一行，加了临时日志后挤到第 16 行
const loadJs = [
  'export function normalize(o) {', // 1
  ...Array.from({ length: 12 }, (_, i) => `  // ${i + 2}`), // 2-13
  '  return {', // 14
  "  console.log('[排查-金额] L1', o.shipping, typeof o.shipping)", // 15 临时日志
  '    items: o.items,', // 16
  '    shipping: o.shipping ?? 0,', // 17
  '  }', // 18
  '}', // 19
].join('\n')
const files: Record<string, string> = { 'src/load.js': loadJs }
const src: BugSource = {
  read: (f) => files[f],
  show: () =>
    '@@ -15,2 +15,2 @@\n-    shipping: Number(o.shipping),\n+    shipping: o.shipping ?? 0,\n@@ -40 +40 @@\n-x\n+y',
}
const now = '2026-11-10T00:00:00Z'
/** 多数用例只看有没有对不上的、说了什么：几条合成一段来断言 */
const resolveSources = (...a: Parameters<typeof resolve>) => {
  const { errors, notes } = resolve(...a)
  return { error: errors.join('\n'), errors, notes }
}
const base = (over: Record<string, unknown>) =>
  BugCase.parse({ symptom: '应付 10812', rootCause: 'shipping 是字符串', confirmed: true, ...over })
const ctx = (over: Partial<Parameters<typeof resolveSources>[1]> = {}) => ({
  list: [] as Diagnosis[],
  messages: [] as TaskMessage[],
  phase: 'cause',
  src,
  now,
  ...over,
})

test('代码快照：按 marks.text 校准被临时日志挤偏的行号（F5），取当时的代码存档', () => {
  const c = base({
    codeRefs: [
      {
        id: 'C1',
        role: 'fault',
        file: 'src/load.js',
        start: 13,
        end: 17,
        marks: [{ line: 16, text: 'o.shipping ?? 0', level: 'fault' }],
      },
    ],
  })
  const r = resolveSources(c, ctx())
  assert.equal(r.error, '')
  assert.equal(c.codeRefs[0].marks[0].line, 17)
  assert.equal(c.codeRefs[0].start, 14, '整段跟着挪')
  assert.match(r.notes.join('\n'), /src\/load\.js:16 里没有「o\.shipping \?\? 0」，第 17 行有/)
  assert.match(c.codeRefs[0].snapshot!.text, /shipping: o\.shipping \?\? 0/)
  const md = codeRefMd(c.codeRefs[0])
  assert.match(md, /```js start=14 marks=/)
  const marks = JSON.parse(decodeURIComponent(/marks=(\S+)/.exec(md)![1])) as { l: number; v: string }[]
  assert.ok(
    marks.some((m) => m.l === 15 && m.v === 'dim'),
    '临时日志行变淡',
  )
  assert.ok(marks.some((m) => m.l === 17 && m.v === 'fault'))
})

test('一段代码太长：裁到标出来的那几行，放得下的标记一处都不丢；放不下的留出错的那一行', () => {
  const long: BugSource = { read: () => Array.from({ length: 200 }, (_, i) => `line${i + 1}`).join('\n') }
  const cut = (marks: { line: number; level?: string }[], start = 1, end = 100) => {
    const c = base({ codeRefs: [{ id: 'C1', file: 'a.ts', start, end, marks }] })
    const r = resolveSources(c, ctx({ src: long }))
    assert.equal(r.error, '')
    const x = c.codeRefs[0]
    assert.equal(x.end - x.start + 1, 30)
    assert.match(r.notes.join('\n'), new RegExp(`已裁到第 ${x.start}-${x.end} 行`))
    return x.marks.map((m) => m.line)
  }
  assert.deepEqual(cut([{ line: 11 }, { line: 40, level: 'fault' }]), [11, 40], '首尾正好隔 30 行')
  assert.deepEqual(cut([{ line: 12 }, { line: 40, level: 'fault' }]), [12, 40])
  assert.deepEqual(cut([{ line: 5 }, { line: 90, level: 'fault' }]), [90])
  assert.deepEqual(cut([]), [])
})

test('代码原文对不上、读不到文件都拒收', () => {
  const bad = (ref: Record<string, unknown>) =>
    resolveSources(base({ codeRefs: [{ id: 'C1', file: 'src/load.js', start: 14, end: 18, ...ref }] }), ctx()).error
  assert.match(bad({ marks: [{ line: 17, text: 'left == 0' }] }), /src\/load\.js:17 里没有「left == 0」/)
  assert.match(bad({ file: 'src/nope.js' }), /读不到 src\/nope\.js/)
})

test('没有宿主（单测、导入的对话）不取快照；旧写法 codeRef 有宿主时换成一段 codeRefs', () => {
  const c = base({
    codeRefs: [{ id: 'C1', file: 'src/load.js', start: 14, end: 18, snapshot: { text: '假的', at: now } }],
  })
  assert.equal(resolveSources(c, ctx({ src: undefined })).error, '')
  assert.equal(c.codeRefs[0].snapshot, undefined, 'Agent 自己写的快照不认')
  const old = base({ codeRef: { file: 'src/load.js', start: 16, end: 18, mark: 17 } })
  assert.equal(resolveSources(old, ctx()).error, '')
  assert.equal(old.codeRefs[0].role, 'fault')
  assert.ok(old.codeRefs[0].snapshot)
})

const withLogs = (logs: string) =>
  [Diagnosis.parse({ version: 2, at: now, phase: 'evidence', status: 'answered', logs })] as Diagnosis[]
const userLogs = ['[app] start', '[排查-金额] L1 shipping= 12.00 string', '[app] render 应付 10812'].join('\n')

test('日志原文：按行号取；抄的原文被删改（F7）、关键值不在原文里都拒收', () => {
  const c = base({ quotes: [{ id: 'Q1', kind: 'log', from: 2, start: 2, highlight: ['12.00 string'] }] })
  assert.equal(resolveSources(c, ctx({ list: withLogs(userLogs) })).error, '')
  assert.equal(c.quotes[0].text, '[排查-金额] L1 shipping= 12.00 string')
  assert.match(quoteMd(c.quotes[0]), /你贴的日志（报告 #2）第 2~2 行/)
  // 只抄了原文：面板找出行号
  const found = base({ quotes: [{ id: 'Q1', kind: 'log', text: '[app] render 应付 10812' }] })
  assert.equal(resolveSources(found, ctx({ list: withLogs(userLogs) })).error, '')
  assert.equal(found.quotes[0].start, 3)
  const cut = base({ quotes: [{ id: 'Q1', kind: 'log', from: 2, start: 2, text: 'L1 shipping= … string' }] })
  assert.match(resolveSources(cut, ctx({ list: withLogs(userLogs) })).error, /对不上：从日志里原样复制/)
  const hl = base({ quotes: [{ id: 'Q1', kind: 'log', from: 2, start: 2, highlight: ['left=0'] }] })
  assert.match(resolveSources(hl, ctx({ list: withLogs(userLogs) })).error, /原文里没有「left=0」/)
  assert.match(resolveSources(base({ quotes: [{ id: 'Q1', kind: 'log', start: 1 }] }), ctx()).error, /没有用户贴的日志/)
})

// 用户 2026-11-13 报：Agent 自己读的日志文件没地方写，原文塞进描述里折行、标识符变成一个个标签
test('自己读的日志文件：写 file 按文件行号取原文，报告上出处在代码块外面', () => {
  const log = ['a', 'b', '[LogTemp] ResetOverlap Found=1 Offset=0', 'tail line'].join('\n')
  const fsrc: BugSource = { read: (f) => (f === 'Saved/Logs/g.log' ? log : undefined) }
  const c = base({ quotes: [{ id: 'Q1', kind: 'log', file: 'Saved/Logs/g.log', start: 3, highlight: ['Found=1'] }] })
  assert.equal(resolveSources(c, ctx({ src: fsrc })).error, '')
  assert.equal(c.quotes[0].text, '[LogTemp] ResetOverlap Found=1 Offset=0')
  const md = quoteMd(c.quotes[0])
  assert.match(md, /^\*\*Q1\*\* 日志 `Saved\/Logs\/g\.log` 第 3~3 行\n\n```text start=3 marks=/)
  // 只抄了原文：在文件里找行号；按行读优先（大日志）
  const found = base({ quotes: [{ id: 'Q1', kind: 'log', file: 'Saved/Logs/g.log', text: 'tail line' }] })
  assert.equal(resolveSources(found, ctx({ src: fsrc })).error, '')
  assert.equal(found.quotes[0].start, 4)
  const big: BugSource = { read: () => undefined, lines: (_f, a, b) => ({ text: `line ${a}-${b}`, total: 200000 }) }
  const far = base({ quotes: [{ id: 'Q1', kind: 'log', file: 'big.log', start: 109550, end: 109551 }] })
  assert.equal(resolveSources(far, ctx({ src: big })).error, '')
  assert.equal(far.quotes[0].text, 'line 109550-109551')
  const cut = base({
    quotes: [{ id: 'Q1', kind: 'log', file: 'Saved/Logs/g.log', start: 3, text: 'Found=1 … Offset' }],
  })
  assert.match(resolveSources(cut, ctx({ src: fsrc })).error, /对不上：从文件里原样复制/)
  const miss = base({ quotes: [{ id: 'Q1', kind: 'log', file: 'x.log', start: 1 }] })
  assert.match(resolveSources(miss, ctx({ src: fsrc })).error, /读不到日志文件 x\.log/)
})

// 实跑 2026-11-18：sed -n 'a,bp' | rg -n 打出的是相对行号，Agent 换算错了几十行，highlight 对不上被退回
test('日志引用行号偏了：附近找原文和关键值都对得上的一段挪过去，告诉 Agent', () => {
  const lines = Array.from({ length: 400 }, (_, i) => `[08.16.59] line ${i + 1}`)
  lines[313] = '[08.16.59] PreDestroyTargetTask TaskID : 111016'
  lines[314] = '[08.16.59] AppendTaskStateStack TaskID : 111016 State : PreDestroy'
  const log = lines.join('\n')
  const fsrc: BugSource = { read: (f) => (f === 'g.log' ? log : undefined) }
  const c = base({
    quotes: [{ id: 'Q4', kind: 'log', file: 'g.log', start: 280, end: 281, highlight: ['PreDestroyTargetTask'] }],
  })
  const r = resolveSources(c, ctx({ src: fsrc }))
  assert.equal(r.error, '')
  assert.deepEqual([c.quotes[0].start, c.quotes[0].end], [313, 314], '离原位置最近、两行都在范围里')
  assert.match(c.quotes[0].text, /PreDestroyTargetTask/)
  assert.ok(r.notes.some((x) => /Q4 写的第 280~281 行对不上.*第 313~314 行对得上.*相对行号/.test(x)))
  // 用户贴的日志一样校准
  const pasted = base({ quotes: [{ id: 'Q1', kind: 'log', start: 2, highlight: ['line 9'] }] })
  assert.equal(resolveSources(pasted, ctx({ list: withLogs(lines.slice(0, 20).join('\n')) })).error, '')
  assert.equal(pasted.quotes[0].start, 9)
  // 附近找不到：照样退回，并提醒相对行号
  const none = base({ quotes: [{ id: 'Q4', kind: 'log', file: 'g.log', start: 5, highlight: ['NotThere'] }] })
  assert.match(resolveSources(none, ctx({ src: fsrc })).error, /Q4 的原文里没有「NotThere」（第 5~5 行.*相对行号/)
})

test('命令输出原文要在这个对话的工具输出里找得到；描述不核对', () => {
  const messages = [
    { tools: [{ kind: 'run', label: 'npm test', output: 'FAIL  total\n  expected 120\n  received "10812.00"' }] },
  ] as unknown as TaskMessage[]
  const ok = base({ quotes: [{ id: 'Q2', kind: 'run', text: 'expected 120 received "10812.00"' }] })
  assert.equal(resolveSources(ok, ctx({ messages })).error, '', '空白归一后对得上')
  const bad = base({ quotes: [{ id: 'Q2', kind: 'run', text: 'expected 120 received 10812' }] })
  assert.match(resolveSources(bad, ctx({ messages })).error, /命令输出里找不到/)
  assert.equal(resolveSources(base({ quotes: [{ id: 'Q3', kind: 'note', text: '截图里是 10812' }] }), ctx()).error, '')
})

test('引用编号要存在；构造数据的复现不能当排除假设的依据（F8）', () => {
  const chain = [{ step: 'fault', text: 'shipping 没转数字', proof: '', refs: ['Q9'] }]
  assert.match(resolveSources(base({ chain }), ctx()).error, /Q9/)
  const hypotheses = [
    { id: 'H1', text: '公式错', status: 'excluded', basis: '凑出了 10812' },
    { id: 'H2', text: '类型不对', status: 'open', basis: '' },
  ]
  assert.match(
    resolveSources(base({ reproKind: 'constructed', hypotheses }), ctx()).error,
    /构造的数据.*H1 的依据要引用用户日志或命令输出原文/,
  )
})

// 实跑 2026-11-25：修完验证后再出第 2 版方案，修复删掉临时日志、代码挪了几十行，日志也轮转了；
// 档案里沿用的 codeRefs / quotes 按现在的文件重核对不上，Agent 不传也照样退回，连退三次停下
test('沿用上一版的引用：核对过的不按现在的文件重核；换了 quotes 而 chain 沿用的，说清要一起重写', () => {
  const ref = {
    id: 'C1',
    role: 'fault',
    file: 'src/load.js',
    start: 40,
    end: 42,
    marks: [{ line: 41, text: 'o.shipping ?? 0', level: 'fault' }],
    snapshot: { text: '    shipping: o.shipping ?? 0,', at: now },
  }
  const q1 = { id: 'Q1', kind: 'log', file: 'x.log', start: 51622, end: 51622, text: '[排查-金额] L1 shipping=10' }
  const list = [Diagnosis.parse({ version: 1, at: now, phase: 'cause', quotes: [q1], codeRefs: [ref] })]
  const chain = [{ step: 'fault', text: 'shipping 没转数字', proof: '', refs: ['C1', 'Q1'] }]
  const carried = () => base({ codeRefs: [ref], quotes: [q1], chain })
  const rotated: BugSource = { ...src, read: (f) => (f === 'x.log' ? 'short\n' : files[f]) }
  // 这次只传了方案相关的字段：沿用的都不重核
  const given = new Set(['phase', 'options', 'chosen'])
  const r = resolveSources(carried(), ctx({ phase: 'plan', list, src: rotated, given }))
  assert.equal(r.error, '')
  // 这次自己又传了一遍同一处：现在的文件对不上，用那时核对过的，并说一声
  const again = resolveSources(
    carried(),
    ctx({ phase: 'plan', list, src: rotated, given: new Set(['codeRefs', 'quotes']) }),
  )
  assert.equal(again.error, '')
  assert.match(again.notes.join('\n'), /Q1 按现在的来源对不上了，用的是之前那份报告里核对过的原文/)
  // 换成了别的位置：照常按现在的文件核对
  const moved = base({ codeRefs: [{ ...ref, start: 60, end: 62, marks: [] }] })
  assert.match(
    resolveSources(moved, ctx({ phase: 'plan', list, src: rotated, given: new Set(['codeRefs']) })).error,
    /只有 19 行，第 60 行不存在/,
  )
  // 关键值改成那时的原文里也没有的：还是看错了，退回
  const wrong = base({ quotes: [{ ...q1, highlight: ['shipping=99'] }] })
  assert.match(
    resolveSources(wrong, ctx({ phase: 'plan', list, src: rotated, given: new Set(['quotes']) })).error,
    /x\.log 只有 1 行，第 51622 行不存在/,
  )
  // 哪一版都没有快照的沿用引用对不上：说清不传就是沿用
  const gone = { ...ref, marks: [], snapshot: undefined }
  const noSnap = base({ codeRefs: [gone] })
  assert.match(resolveSources(noSnap, ctx({ phase: 'plan', given })).error, /沿用上一版的.*codeRefs: \[\]/)
  // 之前某一版有快照：用那时的
  assert.equal(resolveSources(base({ codeRefs: [gone] }), ctx({ phase: 'plan', list, given })).error, '')
  // 只换了 quotes、chain 沿用旧编号
  const q2 = { id: 'Q2', kind: 'note', text: '新日志里 Z 已贴地' }
  const mixed = base({ codeRefs: [ref], quotes: [q2], chain })
  assert.match(
    resolveSources(mixed, ctx({ phase: 'plan', list, src: rotated, given: new Set(['quotes']) })).error,
    /Q1。[\s\S]*chain 这次没传，是档案里沿用上一版的/,
  )
})

test('提醒：已证实的根因用了猜测的词、出错点没有代码和日志原文', () => {
  const c = base({ rootCause: '可能是 shipping 没转数字', chain: [{ step: 'fault', text: '应该是这里', proof: 'x' }] })
  const r = resolveSources(c, ctx())
  assert.equal(r.error, '')
  assert.match(r.notes.join('\n'), /「可能、应该是」/)
  assert.match(r.notes.join('\n'), /出错点最好引用一段代码/)
})

test('引入点：取引入那次改动里碰到出错点的那一段 diff', () => {
  const c = base({
    attribution: { category: 'recent', change: 'abc1234', how: 'blame' },
    codeRefs: [{ id: 'C1', file: 'src/load.js', start: 16, end: 18, marks: [{ line: 17, text: 'o.shipping ?? 0' }] }],
  })
  assert.equal(resolveSources(c, ctx()).error, '')
  assert.match(c.attribution!.diff!, /\+    shipping: o\.shipping \?\? 0/)
  assert.doesNotMatch(c.attribution!.diff!, /\+y/, '别的段落不带')
})

test('引入点：提交人以版本记录为准，取到就覆盖 Agent 写的并标已核对；取不到保留原样（用户 2026-11-10）', () => {
  const attribution = { category: 'recent', change: 'abc1234', author: '写错的名字', how: 'blame' }
  const c = base({ attribution })
  const commit = () => ({ author: '王五', date: '2026-11-01', title: '运费改成可空' })
  assert.equal(resolveSources(c, ctx({ src: { ...src, commit } })).error, '')
  assert.deepEqual(
    [c.attribution!.author, c.attribution!.date, c.attribution!.title, c.attribution!.verified],
    ['王五', '2026-11-01', '运费改成可空', true],
  )
  const c2 = base({ attribution })
  assert.equal(resolveSources(c2, ctx({ src: { ...src, commit: () => undefined } })).error, '')
  assert.deepEqual([c2.attribution!.author, c2.attribution!.verified], ['写错的名字', undefined])
})

test('日志命中表：按 [排查-…] L<n> 数，L1 不算进 L12；没出现的加粗；结果怎么判自动对上', () => {
  const plan = [
    {
      id: 'L1',
      file: 'src/load.js',
      line: 15,
      fn: '',
      print: "console.log('[排查-金额] L1')",
      hypothesis: 'H1',
      hop: '',
    },
    {
      id: 'L2',
      file: 'src/checkout.js',
      line: 17,
      fn: '',
      print: "console.log('[排查-金额] L2')",
      hypothesis: 'H2',
      hop: '',
    },
  ]
  const logs = `${userLogs}\n[排查-金额] L12 别的\n[排查-金额] L1 again`
  const hits = logHits(logs, plan)
  assert.equal(hits[0].count, 2)
  assert.equal(hits[0].first?.line, 2)
  assert.equal(hits[1].count, 0)
  const d = { logs, logPlan: plan }
  assert.match(hitsMd(d), /\| L2 \| `src\/checkout\.js:17` \| \*\*0 次\*\* \| — \|/)
  const collect = {
    steps: [],
    where: '',
    filter: '',
    expect: '',
    outcomes: [
      { see: '有 L1 没有 L2', means: 'H1', match: { point: 'L2', seen: false } },
      { see: 'L2 出现', means: 'H2', match: { point: 'L2', seen: true } },
      { see: '别的', means: '看路标' },
    ],
  }
  assert.deepEqual(outcomeMatches(collect, hits), [true, false, undefined])
  assert.match(outcomesMd(collect, d), /\| 有 L1 没有 L2 \| H1 \| \*\*✓ 对上了\*\* \|/)
})

test('验证：出错点那几段代码修前（根因版快照）和现在对照，临时日志不算', () => {
  const cause = Diagnosis.parse({
    version: 3,
    at: now,
    phase: 'cause',
    status: 'approved',
    codeRefs: [
      {
        id: 'C1',
        file: 'src/load.js',
        start: 14,
        end: 18,
        snapshot: { text: loadJs.split('\n').slice(13, 18).join('\n'), at: now },
      },
    ],
  })
  files['src/load.js'] = loadJs.replace('    shipping: o.shipping ?? 0,', '    shipping: Number(o.shipping ?? 0),')
  const diffs = fixDiffs([cause], src)
  files['src/load.js'] = loadJs
  assert.equal(diffs.length, 1)
  assert.match(diffs[0].diff, /^-    shipping: o\.shipping \?\? 0,$/m)
  assert.match(diffs[0].diff, /^\+    shipping: Number\(o\.shipping \?\? 0\),$/m)
  assert.doesNotMatch(diffs[0].diff, /排查-/)
})
