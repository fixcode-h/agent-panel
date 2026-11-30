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
})
