import assert from 'node:assert/strict'
import { test } from 'node:test'
import { wrapRequestLetter } from './wrap.ts'

test('收尾请求：处置、放行记录是列表，后面空一行再接下一段，不然页面上会把「请你收尾」画进最后一条里', () => {
  const base = { title: '改判断', id: 'k1', worktree: { branch: 'b1', baseBranch: 'main' }, tests: 'npm test 通过' }
  const triage = '- logic.ts：没再评（评审之后改的）。只补了一行注释'
  assert.match(wrapRequestLetter({ ...base, triage }), /只补了一行注释\n\n请你收尾：/)
  assert.match(wrapRequestLetter({ ...base, triage, fixBrief: '根因：少判了空' }), /只补了一行注释\n\n根因：少判了空\n/)
  assert.match(wrapRequestLetter({ ...base, bypass: '- 谁放行：用户' }), /- 谁放行：用户\n\n请你收尾：/)
  // 没有列表的不多空行
  assert.match(wrapRequestLetter(base), /npm test 通过\n请你收尾：/)
})
