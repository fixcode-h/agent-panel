import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { NoteGrant, TaskMessage, ToolUse } from '../schema.ts'
import { grantNotes, grantSummary } from './notes.ts'

const at = '2026-11-26T10:00:00.000Z'
const note = (id: string, grant: Partial<NoteGrant> = {}, step = ''): TaskMessage => ({
  id,
  role: 'system',
  agentId: '',
  step,
  text: '按这个对话的放行规则自动允许',
  tools: [],
  at,
  grant: { via: 'rule', rule: 'ctool:project:x', label: '自建工具「x」', title: 'python x.py', ...grant },
})
const agent = (id: string, tools: Partial<ToolUse>[] = []): TaskMessage => ({
  id,
  role: 'agent',
  agentId: 'a',
  step: '',
  text: '',
  tools: tools.map((t) => ({ kind: 'other', label: 'custom_tool', detail: '', ...t })),
  at,
})
const user = (id: string): TaskMessage => ({ id, role: 'user', agentId: '', step: '', text: '继续', tools: [], at })

test('自动允许的不在对话里单独显示，挂没挂上工具卡片都一样（用户 2026-12-25）', () => {
  const msgs = [
    note('n1'),
    agent('a1', [{ grant: { via: 'rule', label: 'x', note: 'n1' } }]),
    note('n2'),
    note('n3', { via: 'readonly', rule: undefined, label: '' }),
    note('n4', { via: 'safe', rule: undefined, label: '' }),
  ]
  const v = grantNotes(msgs)
  for (const id of ['n1', 'n2', 'n3', 'n4']) assert.ok(v.hidden.has(id) && v.skipped.has(id), id)
  assert.equal(v.runs.size, 0)
})

const denied = (id: string, rule = 'ask:x') => note(id, { denied: true, rule, label: '' })

test('按之前的拒绝处理的：挂到工具卡片上就不单独显示', () => {
  const v = grantNotes([denied('n1'), agent('a1', [{ grant: { via: 'rule', label: '', note: 'n1', denied: true } }])])
  assert.ok(v.hidden.has('n1') && v.skipped.has('n1'))
  assert.equal(v.runs.size, 0)
})

test('挂不上卡片的同一条拒绝连续几条合成一行，中间隔着 Agent 回复、自动允许的也算连续', () => {
  const msgs = [denied('n1'), agent('a1'), denied('n2'), note('ok'), agent('a2'), denied('n3')]
  const v = grantNotes(msgs)
  assert.deepEqual(
    v.runs.get('n1')?.map((m) => m.id),
    ['n1', 'n2', 'n3'],
  )
  assert.ok(v.hidden.has('n2') && v.hidden.has('n3') && !v.hidden.has('n1'))
  // 合并掉的还留在同一段里，合并行才数得全
  assert.ok(!v.skipped.has('n2'))
})

test('用户发话、换了一条拒绝都断开；你点的允许不合并也不藏', () => {
  const msgs = [
    denied('n1'),
    user('u1'),
    denied('n2'),
    denied('n3', 'ask:y'),
    note('d1', { via: 'user', always: true }),
  ]
  const v = grantNotes(msgs)
  assert.deepEqual([...v.runs.keys()], ['n1', 'n2', 'n3'])
  assert.ok(!v.hidden.has('d1') && !v.runs.has('d1'))
})

test('旧消息没有 grant：不归这里管', () => {
  const old: TaskMessage = { ...note('o1'), grant: undefined }
  const v = grantNotes([old])
  assert.equal(v.hidden.size + v.runs.size, 0)
})

test('「放行规则」入口：允许的和拒绝的分开数；拒绝过又撤销了的不再留一个点开是空的入口', () => {
  const no = note('n1', { denied: true, rule: 'ask:x' })
  const rule = (r: string, denied?: boolean) => ({ rule: r, at, ...(denied ? { denied } : {}) })
  const sum = (messages: TaskMessage[], ...rules: ReturnType<typeof rule>[]) => {
    const { allowed, denied, autoAllowed, any } = grantSummary({ messages, grants: { rules } })
    return { allowed, denied, auto: autoAllowed.length, any }
  }
  assert.deepEqual(sum([no], rule('ask:x', true)), { allowed: 0, denied: 1, auto: 0, any: true })
  assert.deepEqual(sum([no, note('n2')], rule('ask:x', true), rule('command:*')), {
    allowed: 1,
    denied: 1,
    auto: 1,
    any: true,
  })
  // 撤销以后，对话里按那条拒绝处理过的记录还在
  assert.deepEqual(sum([no]), { allowed: 0, denied: 0, auto: 0, any: false })
  assert.equal(sum([note('n3')]).any, true, '放行过的留着：能回头看替你放行过什么')
})
