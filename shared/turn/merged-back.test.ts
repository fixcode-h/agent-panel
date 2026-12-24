/**
 * 子对话已经合回父对话的几轮：页面上按钮画成什么、接口放不放行都读这一处。
 * 运行：npx tsx --test shared/turn/merged-back.test.ts
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import type { TaskWorktree } from '../schema.ts'
import { fileMerged, undoable } from './merged-back.ts'

const at = '2026-12-23T00:00:00.000Z'
const turn = (id: string, path: string, more: object = {}) => ({
  id,
  turnChanges: { spans: [{ from: id, to: `${id}+` }], files: [{ path, add: 1, del: 0 }], ...more },
})
const kid = (state: TaskWorktree['state'], parentTaskId = 'p') => ({
  parentTaskId,
  worktree: { path: '', branch: 'b', baseBranch: 'dev', note: '', state },
})

test('合回去的几轮撤不了，之后又改的照样能撤；撤销过的、分支收掉以后的、顶层对话的都照旧', () => {
  const list = [
    turn('m1', 'a', { mergedAt: at }),
    turn('m2', 'b', { mergedAt: at }),
    turn('m3', 'c', { mergedAt: at, revertedAt: at }),
    turn('m4', 'a'),
  ]
  const { undo, merged } = undoable(kid('active'), list)
  assert.deepEqual([undo.turns, undo.reverted, merged], [['m4'], 1, ['a', 'b']])
  assert.deepEqual(
    ['a', 'b', 'c', 'd'].map((p) => fileMerged(kid('active'), list, p)),
    ['part', 'all', '', ''],
  )
  for (const tk of [kid('merged'), kid('active', ''), {}]) {
    const all = undoable(tk, list)
    assert.deepEqual([all.undo.turns, all.merged], [['m1', 'm2', 'm4'], []])
  }
})
