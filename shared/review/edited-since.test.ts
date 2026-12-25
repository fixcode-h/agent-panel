import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { CutTurn, TurnChanges } from '../schema.ts'
import { editedSince as judge } from './edited-since.ts'

type Msg = { role: 'agent' | 'user'; at: string; tools: never; turnChanges?: TurnChanges }
const editedSince = (messages: Msg[], since: string, cutTurns?: CutTurn[]) =>
  judge({ messages: messages.map((m, i) => ({ id: `m${i}`, ...m })), child: cutTurns && { cutTurns } }, since)

const msg = (at: string, kind: 'edit' | 'run' | 'read', role: 'agent' | 'user' = 'agent'): Msg => ({
  role,
  at,
  tools: [{ kind }] as never,
})

test('合回之后只跑命令、读文件不算改过；改了文件才算', () => {
  const since = '2026-11-30T08:00:00.000Z'
  assert.equal(
    editedSince([msg('2026-11-30T07:00:00.000Z', 'edit'), msg('2026-11-30T08:10:00.000Z', 'run')], since),
    false,
  )
  assert.equal(editedSince([msg('2026-11-30T08:10:00.000Z', 'read')], since), false)
  assert.equal(editedSince([msg('2026-11-30T08:10:00.000Z', 'edit')], since), true)
  // 被拦下、报错的写文件没有落盘，不算改过
  const denied = { ...msg('2026-11-30T08:10:00.000Z', 'edit'), tools: [{ kind: 'edit', failed: true }] as never }
  assert.equal(editedSince([denied], since), false)
  // git 仓库里每轮记下的改动也算
  assert.equal(
    editedSince(
      [
        {
          role: 'agent',
          at: '2026-11-30T08:10:00.000Z',
          tools: [] as never,
          turnChanges: { spans: [], files: [{ path: 'a', add: 1, del: 0 }] },
        },
      ],
      since,
    ),
    true,
  )
  // 不是 git 的项目：命令改的只在卡片上列（编译、测试的产物），不要求再评审；命令改的和留了底的一起有时照算
  const kept = (...files: string[]) => ({
    ...msg('2026-11-30T08:10:00.000Z', 'run'),
    turnChanges: {
      spans: [{ from: 'keep:t/1', to: 'keep:t/1#end' }],
      files: files.map((path) => ({ path, add: 0, del: 0 })),
      unkept: [{ path: 'out.log', why: 'command' as const }],
    },
  })
  assert.equal(editedSince([kept('out.log')], since), false)
  assert.equal(editedSince([kept('out.log', 'a.cpp')], since), true)
  // 一轮中间收下的：只看收下以后的那一段，总结说得比收下早也一样
  const crossed = (at: string, files: string[]) => ({
    ...msg(at, 'run'),
    turnChanges: {
      spans: [],
      files: [{ path: 'a', add: 1, del: 0 }],
      accepted: { at: since, tree: 't', files },
    },
  })
  assert.equal(editedSince([crossed('2026-11-30T08:10:00.000Z', [])], since), false, '收下的那部分又算了一遍')
  assert.equal(editedSince([crossed('2026-11-30T07:59:00.000Z', ['a'])], since), true, '收下以后命令改的漏掉了')
  // 撤掉的不算，整轮撤的和一个个撤的一样；撤的时候没有留底、没动的还在
  const undone = (more: object, ...files: string[]) => {
    const m = kept(...files)
    return { ...m, turnChanges: { ...m.turnChanges, ...more } }
  }
  assert.equal(editedSince([undone({ undone: ['a.cpp'] }, 'a.cpp')], since), false)
  assert.equal(editedSince([undone({ undone: ['a.cpp'] }, 'a.cpp', 'b.cpp')], since), true)
  assert.equal(editedSince([undone({ revertedAt: since }, 'a.cpp')], since), false)
  const unkept = [{ path: 'a.uasset', why: 'binary' as const }]
  assert.equal(editedSince([undone({ revertedAt: since, unkept }, 'a.cpp', 'a.uasset')], since), true)
})

test('有改动记录的那一轮只按记录算：编辑工具改的撤光了就不算；没有记录的、撤回时留下文件的照算', () => {
  const since = '2026-11-30T08:00:00.000Z'
  // 一轮里先改再总结：记录挂在总结上，编辑工具的调用在前面几条消息里，撤了也还在
  const round = (more: object) => [
    msg('2026-11-30T08:10:00.000Z', 'run', 'user'),
    msg('2026-11-30T08:10:01.000Z', 'edit'),
    {
      ...msg('2026-11-30T08:10:02.000Z', 'edit'),
      turnChanges: { spans: [], files: [{ path: 'a', add: 1, del: 0 }], ...more },
    },
  ]
  assert.equal(editedSince(round({}), since), true)
  assert.equal(editedSince(round({ undone: ['a'] }), since), false, '在右栏单独撤的')
  assert.equal(editedSince(round({ revertedAt: since }), since), false, '整轮撤的')
  // 撤完又开了一轮、还没说完：没有记录，看工具调用
  const later = [msg('2026-11-30T08:20:00.000Z', 'run', 'user'), msg('2026-11-30T08:20:01.000Z', 'edit')]
  assert.equal(editedSince([...round({ undone: ['a'] }), ...later], since), true)
  const cut = (more: object) => [
    { id: 'c', at: '2026-11-30T08:10:00.000Z', turnChanges: { ...round(more)[2].turnChanges!, ...more } },
  ]
  assert.equal(editedSince([], since, cut({})), true, '撤回时没撤文件')
  assert.equal(editedSince([], since, cut({ revertedAt: since })), false, '撤回时连文件一起撤了')
  assert.equal(editedSince([], '2026-11-30T09:00:00.000Z', cut({})), false, '已经收下的')
})
