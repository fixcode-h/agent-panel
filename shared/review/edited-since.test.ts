import assert from 'node:assert/strict'
import { test } from 'node:test'
import { editedSince } from './edited-since.ts'

const msg = (at: string, kind: 'edit' | 'run' | 'read', role: 'agent' | 'user' = 'agent') => ({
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
  // git 仓库里每轮记下的改动也算
  assert.equal(
    editedSince(
      [
        {
          role: 'agent',
          at: '2026-11-30T08:10:00.000Z',
          tools: [],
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
})
