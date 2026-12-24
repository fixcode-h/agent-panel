import { test } from 'node:test'
import assert from 'node:assert/strict'
import { changeList, convChanges, fileSpans, firstScope, recorded, scopeChanges } from './conv-changes.ts'

const turn = (id: string, files: { path: string; add: number; del: number }[], revertedAt?: string) => ({
  id,
  turnChanges: {
    spans: [{ from: `${id}-a`, to: `${id}-b` }],
    files: files.map((f) => ({ ...f, status: 'modified' as const })),
    ...(revertedAt ? { revertedAt } : {}),
  },
})

test('整个对话的改动：各轮按先后合起来，同一文件增删相加，撤销过的轮不算', () => {
  const ch = convChanges([
    { id: 'u1' },
    turn('m1', [
      { path: 'a.ts', add: 3, del: 1 },
      { path: 'b.ts', add: 2, del: 0 },
    ]),
    turn('m2', [{ path: 'c.ts', add: 9, del: 9 }], '2026-01-01T00:00:00Z'),
    turn('m3', [{ path: 'a.ts', add: 1, del: 4 }]),
  ] as never)
  assert.deepEqual(ch.turns, ['m1', 'm3'])
  assert.equal(ch.reverted, 1)
  assert.deepEqual(
    ch.spans.map((s) => s.from),
    ['m1-a', 'm3-a'],
  )
  assert.deepEqual(
    ch.files.map((f) => [f.path, f.add, f.del]),
    [
      ['a.ts', 4, 5],
      ['b.ts', 2, 0],
    ],
  )
})

test('整个对话的改动：都撤销过时没有文件、只记轮数', () => {
  const ch = convChanges([turn('m1', [{ path: 'a.ts', add: 1, del: 0 }], '2026-01-01T00:00:00Z')] as never)
  assert.deepEqual(ch.files, [])
  assert.equal(ch.reverted, 1)
})

test('整个对话的改动：剔除掉的别的对话的文件合起来说明，自己别的轮里改过的不算', () => {
  const m1 = { ...turn('m1', [{ path: 'a.ts', add: 1, del: 0 }]) }
  const m2 = { ...turn('m2', [{ path: 'b.ts', add: 1, del: 0 }]) }
  const m3 = { ...turn('m3', [{ path: 'c.ts', add: 1, del: 0 }], '2026-01-01T00:00:00Z') }
  Object.assign(m1.turnChanges, { others: ['x.ts', 'b.ts'] })
  Object.assign(m2.turnChanges, { others: ['x.ts', 'y.ts'] })
  // 撤销过的那一轮不算
  Object.assign(m3.turnChanges, { others: ['z.ts'] })
  assert.deepEqual(convChanges([m1, m2, m3] as never).others, ['x.ts', 'y.ts'])
  assert.deepEqual(convChanges([turn('m1', [{ path: 'a.ts', add: 1, del: 0 }])] as never).others, [])
})

test('改动卡片的范围：这一轮只算用户最后一次发话以后的，整个对话算全部', () => {
  const ch = (path: string) => ({ spans: [], files: [{ path, add: 1, del: 0 }] })
  const msgs = [
    { id: 'u1', role: 'user' as const },
    { id: 'a1', role: 'agent' as const, turnChanges: ch('old.ts') },
    { id: 'u2', role: 'user' as const },
    { id: 'a2', role: 'agent' as const, turnChanges: ch('new.ts') },
  ]
  assert.deepEqual(
    scopeChanges(msgs, 'round').files.map((f) => f.path),
    ['new.ts'],
  )
  assert.deepEqual(scopeChanges(msgs, 'round').turns, ['a2'])
  assert.deepEqual(
    scopeChanges(msgs, 'conv').files.map((f) => f.path),
    ['old.ts', 'new.ts'],
  )
})

test('改动卡片先看哪一段：这一轮只聊天时看整个对话，这一轮的刚撤掉时留在这一轮写「已撤销」', () => {
  const user = (id: string) => ({ id, role: 'user' as const })
  const agent = (id: string, path?: string, revertedAt?: string) => ({
    id,
    role: 'agent' as const,
    ...(path && { turnChanges: { spans: [], files: [{ path, add: 1, del: 0 }], ...(revertedAt && { revertedAt }) } }),
  })
  const first = (last: ReturnType<typeof agent>, want: 'round' | 'conv' = 'round') => {
    const msgs = [user('u1'), agent('a1', 'old.ts'), user('u2'), last]
    return firstScope(scopeChanges(msgs, 'round'), scopeChanges(msgs, 'conv'), want)
  }
  assert.equal(first(agent('a2', 'new.ts')), 'round')
  assert.equal(first(agent('a2')), 'conv')
  assert.equal(first(agent('a2', 'new.ts', '2026-01-01T00:00:00Z')), 'round')
  assert.equal(first(agent('a2', 'new.ts', '2026-01-01T00:00:00Z'), 'conv'), 'conv')
})

test('没有留底的文件：带到整个对话上；那一轮撤销过也还列着，因为撤销没动它', () => {
  const m1 = turn('m1', [
    { path: 'a.ts', add: 1, del: 0 },
    { path: 'gen.ts', add: 0, del: 0 },
  ])
  Object.assign(m1.turnChanges, { unkept: [{ path: 'gen.ts', why: 'command' }], unsure: true })
  const ch = convChanges([m1] as never)
  assert.deepEqual(ch.unkept, [{ path: 'gen.ts', why: 'command' }])
  assert.equal(ch.unsure, true)
  Object.assign(m1.turnChanges, { revertedAt: '2026-01-01T00:00:00Z' })
  const after = convChanges([m1] as never)
  assert.deepEqual(
    after.files.map((f) => f.path),
    ['gen.ts'],
    '撤掉的不列，没动的还列',
  )
  assert.deepEqual([after.unkept.length, after.turns, after.reverted, after.unsure], [1, [], 1, false])
  // 撤完以后 Agent 又用编辑工具改了它：这一次有留底，撤得掉，不能还写着「没有留底」、把撤销按钮变灰
  const again = convChanges([m1, turn('m2', [{ path: 'gen.ts', add: 2, del: 1 }])] as never)
  assert.deepEqual([again.unkept, again.files.map((f) => `${f.path} ${f.add}/${f.del}`)], [[], ['gen.ts 2/1']])
})

test('右栏的清单：有留底的换成实际行数，补上只有卡片记着的，撤掉的、改回去的去掉；没记录的照旧，git 项目不动', () => {
  const edit = (...labels: string[]) => labels.map((label) => ({ kind: 'edit', label }))
  const user = { role: 'user', tools: [] }
  const kept = turn('m2', [
    { path: 'a.ts', add: 1, del: 1 },
    { path: 'b.ts', add: 2, del: 0 },
    { path: 'x.bin', add: 0, del: 0 },
    { path: 'sed.ts', add: 3, del: 3 },
  ])
  kept.turnChanges.spans = [{ from: 'keep:t/1', to: 'keep:t/1#end' }]
  Object.assign(kept.turnChanges, { unkept: [{ path: 'x.bin', why: 'binary' }] })
  const agent = (m: object, tools: object[] = []) => ({ role: 'agent', tools, ...m })
  // back.ts 是工具报过、这一轮里又改回去的：记录里没有它
  const changes = ['a.ts', 'b.ts', 'x.bin', 'back.ts'].map((path) => ({ path, add: 9, del: 9 }))
  const list = (messages: object[]) =>
    changeList({ changes, messages } as never).map((c) => `${c.path} ${c.add}/${c.del}`)
  const now = [user, agent({ id: 'm1' }, edit('a.ts', 'back.ts')), agent(kept, edit('b.ts'))]
  assert.deepEqual(list(now), ['a.ts 1/1', 'b.ts 2/0', 'x.bin 9/9', 'sed.ts 3/3'])
  // 更早的一轮（升级前）、正在跑的一轮改过 a.ts，还没有记录
  assert.deepEqual(list([user, agent({ id: 'm0' }, edit('a.ts')), ...now])[0], 'a.ts 9/9')
  assert.deepEqual(list([...now, user, agent({ id: 'm3' }, edit('a.ts'))])[0], 'a.ts 9/9')
  // 在右栏单独撤掉的：卡片和右栏都不再列；撤完又在跑的这一轮改了它，又列出来
  Object.assign(kept.turnChanges, { undone: ['a.ts', 'sed.ts'] })
  assert.deepEqual(list(now), ['b.ts 2/0', 'x.bin 9/9'])
  assert.deepEqual(
    convChanges(now as never).files.map((f) => f.path),
    ['b.ts', 'x.bin'],
  )
  assert.deepEqual(list([...now, user, agent({ id: 'm3' }, edit('a.ts'))])[0], 'a.ts 9/9')
  kept.turnChanges.spans = [{ from: 'abc', to: 'def' }]
  assert.deepEqual(list(now), ['a.ts 9/9', 'b.ts 9/9', 'x.bin 9/9', 'back.ts 9/9'])
})

test('右栏的清单：执行中插进来、排着队的消息不算新的一轮，前面改的照这一轮的记录算；没改成的那次不算又改了', () => {
  const edit = (label: string, failed?: true) => [{ kind: 'edit', label, ...(failed && { failed }) }]
  const at = (n: number) => `2026-01-01T00:00:0${n}.000Z`
  const said = (n: number, delivery?: object) => ({ role: 'user', tools: [], at: at(n), ...(delivery && { delivery }) })
  const did = (n: number, tools: object[] = [], m: object = {}) => ({ role: 'agent', tools, at: at(n), ...m })
  const kept = turn('m', [{ path: 'a.ts', add: 1, del: 1 }])
  kept.turnChanges.spans = [{ from: 'keep:t/1', to: 'keep:t/1#end' }]
  const now = (messages: object[]) => {
    const { open, gone } = recorded(messages as never)
    return [[...open], [...gone]]
  }
  // back.ts 这一轮里又改回去了：插话、排队的消息夹在中间，后面那条总结记的还是这一轮
  const round = (mid: object) => [said(0), did(1, [...edit('a.ts'), ...edit('back.ts')]), mid, did(3, [], kept)]
  for (const how of ['steer', 'notes', 'held'])
    assert.deepEqual(now(round(said(2, { how, at: at(2) }))), [[], ['back.ts']], how)
  for (const how of ['next', 'wait', 'restart']) {
    const queued = round(said(2, { how, at: at(4) }))
    assert.deepEqual(now(queued), [[], ['back.ts']], how)
    assert.deepEqual(now([...queued, did(5, edit('a.ts'))]), [['a.ts'], ['back.ts']], `${how} 的那一轮正在跑`)
  }
  // 以前的对话没有记录：排着的消息开始处理以后才是下一轮，那一轮的记录管不到前一轮改的
  const old = [said(0), did(1, edit('old.ts')), said(2, { how: 'next', at: at(3) }), did(4, [], kept)]
  assert.deepEqual(now(old), [['old.ts'], []])
  // 撤掉以后又改了一次没改成（原文对不上、被拒绝）
  const undone = { ...kept, turnChanges: { ...kept.turnChanges, undone: ['a.ts'] } }
  const gone = [said(0), did(1, edit('a.ts')), did(2, [], undone), said(3)]
  assert.deepEqual(now([...gone, did(4, edit('a.ts', true))]), [[], ['a.ts']])
  assert.deepEqual(now([...gone, did(4, edit('a.ts'))]), [['a.ts'], []])
  // CLI 报过要改、被拒绝了的：这一轮有记录、里面没有它，右栏不列
  assert.deepEqual(now([said(0), did(1, edit('no.ts', true)), did(2, [], kept)]), [[], ['no.ts']])
})

test('看、撤一个文件用哪几段：只要记着改过它、没撤掉的那几轮', () => {
  const file = (path: string) => ({ path, add: 1, del: 0 })
  const undone = turn('m2', [file('a.ts'), file('b.ts')])
  Object.assign(undone.turnChanges, { undone: ['a.ts'] })
  const messages = [
    turn('m1', [file('a.ts')], '2026-01-01T00:00:00Z'),
    undone,
    // 这一轮只有别的对话改了 a.ts：git 的快照里带着，这几段不能用
    turn('m3', [file('b.ts')]),
    turn('m4', [file('a.ts')]),
  ]
  const of = (f: string) => fileSpans(messages as never, f).map((s) => s.from)
  assert.deepEqual([of('a.ts'), of('b.ts')], [['m4-a'], ['m2-a', 'm3-a']])
})
