import assert from 'node:assert/strict'
import test from 'node:test'
import { BugCase, Diagnosis } from './diagnosis-schema.ts'
import { stackProblem } from './stack-check.ts'
import { tidyCase } from './tidy.ts'

/** 编号和标记由面板直接改正，不拿它们退回（报告 B4，2026-12-23）；内容不替它补 */
const hop = (id: string, parent = '', over: Record<string, unknown> = {}) => ({
  id,
  parent,
  file: 'src/cart.ts',
  line: 1,
  fn: `f${id}`,
  ...over,
})
const now = '2026-12-01T00:00:00Z'

test('两个出错点：留写了走哪边的那一跳，改完栈的核对能过', () => {
  const c = BugCase.parse({
    stack: [
      hop('S1', '', { role: 'entry' }),
      hop('S2', 'S1', { role: 'fault' }),
      hop('S3', 'S2', { role: 'fault', cond: { text: 'left === 0', took: '真' } }),
    ],
  })
  assert.match(stackProblem(structuredClone(c), 'cause'), /出错点/)
  const notes = tidyCase(c)
  assert.deepEqual(
    c.stack.map((h) => h.role),
    ['entry', 'path', 'fault'],
  )
  assert.match(notes.join('\n'), /出错点只能有一个：留了 S3，S2 改成了 path/)
  assert.equal(stackProblem(c, 'cause'), '')
  assert.deepEqual(tidyCase(c), [], '改过的不再说一遍')
})

test('编号没写的补上，不和已有的撞；整组都没编号的旧写法不动', () => {
  const c = BugCase.parse({
    stack: [hop('S1'), hop('', 'S1')],
    quotes: [
      { id: '', kind: 'note', text: 'a' },
      { id: 'Q1', kind: 'note', text: 'b' },
    ],
    codeRefs: [{ id: '', file: 'src/cart.ts', start: 1, end: 2 }],
  })
  assert.match(tidyCase(c).join('\n'), /已补上：S2、Q2、C1/)
  assert.equal(c.quotes[0].id, 'Q2')
  const old = BugCase.parse({ stack: [hop(''), hop('')] })
  assert.deepEqual(tidyCase(old), [])
  assert.equal(old.stack[0].id, '')
})

test('「S2 → S4」拆成一跳一跳：同一条路上的把中间几跳带上，不在一条路上的只留写了的；认不出的不动', () => {
  const c = BugCase.parse({
    stack: [hop('S1'), hop('S2', 'S1'), hop('S3', 'S2'), hop('S4', 'S3'), hop('S5', 'S1')],
    hypotheses: [
      { id: 'H1', text: 'a', hop: 'S2 → S4' },
      { id: 'H2', text: 'b', hop: 'login.ts' },
    ],
    logPlan: [{ id: 'L1', file: 'src/cart.ts', print: 'x', hypothesis: 'H1', hop: 's3' }],
    options: [
      { id: 'A', title: '一', hops: ['S2 → S4'] },
      { id: 'B', title: '二', hops: ['S4、S5', 'S1'] },
    ],
  })
  const notes = tidyCase(c).join('\n')
  assert.deepEqual(c.options[0].hops, ['S2', 'S3', 'S4'])
  assert.deepEqual(c.options[1].hops, ['S4', 'S5', 'S1'])
  assert.equal(c.hypotheses[0].hop, 'S2')
  assert.equal(c.hypotheses[1].hop, 'login.ts', '一处都认不出：留着让编号核对退回')
  assert.equal(c.logPlan[0].hop, 'S3')
  assert.match(notes, /「S2 → S4」拆成 S2、S3、S4/)
})

test('重写 quotes 时漏了证据链还在引用的：从最近一版带回来；哪一版都没有的不管', () => {
  const q = (id: string, text: string) => ({ id, kind: 'log', file: 'a.log', start: 3, end: 3, text })
  const list = [
    Diagnosis.parse({ version: 1, at: now, quotes: [q('Q3', '旧的')] }),
    Diagnosis.parse({ version: 2, at: now, quotes: [q('Q3', '新的')] }),
  ]
  const c = BugCase.parse({
    quotes: [q('Q1', 'x')],
    chain: [{ step: 'fault', text: '重试没停', refs: ['Q1', 'Q3', 'Q9'] }],
  })
  assert.match(tidyCase(c, list).join('\n'), /还引用着、这次没写的 Q3 已从之前的报告里带回来/)
  assert.deepEqual(
    c.quotes.map((x) => [x.id, x.text]),
    [
      ['Q1', 'x'],
      ['Q3', '新的'],
    ],
  )
})
