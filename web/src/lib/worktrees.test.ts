import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { WorktreeItem } from './api'
import { createReloader, deleteIdleChats, groupWorktrees, orderWorktrees } from './worktrees'

const item = (
  taskId: string,
  child: boolean,
  createdAt: string,
  state: WorktreeItem['state'] = 'active',
): WorktreeItem => ({
  taskId,
  title: taskId,
  createdAt,
  child,
  working: false,
  branch: `agent-panel/${taskId}`,
  baseBranch: 'main',
  path: `/worktrees/${taskId}`,
  state,
  note: '',
  home: '',
  exists: true,
  ahead: 0,
  dirty: 0,
  merged: false,
})

test('父对话恒在最前：即使它的创建时间最新', () => {
  const list = [item('parent', false, '2026-03-03T10:00:00.000Z'), item('a', true, '2026-01-01T10:00:00.000Z')]
  assert.deepEqual(
    orderWorktrees(list).map((x) => x.taskId),
    ['parent', 'a'],
  )
})

test('子对话按创建时间升序，不按接口返回的顺序', () => {
  const list = [
    item('late', true, '2026-03-03T10:00:00.000Z'),
    item('parent', false, '2026-01-01T10:00:00.000Z'),
    item('early', true, '2026-01-01T10:00:00.000Z'),
    item('middle', true, '2026-02-02T10:00:00.000Z'),
  ]
  assert.deepEqual(
    orderWorktrees(list).map((x) => x.taskId),
    ['parent', 'early', 'middle', 'late'],
  )
})

test('按删除与否分两组：active 归未删除，merged / discarded 归已删除', () => {
  const list = [
    item('live', true, '2026-02-02T10:00:00.000Z'),
    item('merged', true, '2026-01-01T10:00:00.000Z', 'merged'),
    item('parent', false, '2026-03-03T10:00:00.000Z'),
    item('discarded', true, '2026-01-03T10:00:00.000Z', 'discarded'),
    // 改动撤光收掉、重新打开还没说话：记录上又是 active，目录和分支都不在
    { ...item('undone', true, '2026-01-04T10:00:00.000Z'), exists: false, emptied: true },
  ]
  const groups = groupWorktrees(list)
  assert.deepEqual(
    groups.live.map((x) => x.taskId),
    ['parent', 'live'],
  )
  assert.deepEqual(
    groups.removed.map((x) => x.taskId),
    ['merged', 'discarded', 'undone'],
  )
})

test('分组后组内仍走创建时间升序，父对话在它那组的第一位', () => {
  const list = [
    item('late', true, '2026-03-03T10:00:00.000Z'),
    item('removed-parent', false, '2026-03-03T10:00:00.000Z', 'merged'),
    item('early', true, '2026-01-01T10:00:00.000Z'),
    item('removed-kid', true, '2026-01-01T10:00:00.000Z', 'discarded'),
  ]
  const groups = groupWorktrees(list)
  assert.deepEqual(
    groups.live.map((x) => x.taskId),
    ['early', 'late'],
  )
  // 已删除那组里父对话同样排在最前，即使创建时间和子对话一样
  assert.deepEqual(
    groups.removed.map((x) => x.taskId),
    ['removed-parent', 'removed-kid'],
  )
})

test('没有已删除项时那一组是空数组，不改动入参', () => {
  const list = [item('a', true, '2026-01-01T10:00:00.000Z')]
  const groups = groupWorktrees(list)
  assert.deepEqual(
    groups.live.map((x) => x.taskId),
    ['a'],
  )
  assert.deepEqual(groups.removed, [])
  assert.equal(list.length, 1)
})

test('创建时间相同时按 taskId 兜底，顺序稳定且不改动入参', () => {
  const list = [item('b', true, '2026-02-02T10:00:00.000Z'), item('a', true, '2026-02-02T10:00:00.000Z')]
  assert.deepEqual(
    orderWorktrees(list).map((x) => x.taskId),
    ['a', 'b'],
  )
  assert.deepEqual(
    list.map((x) => x.taskId),
    ['b', 'a'],
  )
})

test('一键删除：没查到独立分支合没合并的留着并带上原因，不当成没有独立分支删掉', async () => {
  const at = '2026-01-01T10:00:00.000Z'
  const answers: Record<string, WorktreeItem[] | Error> = {
    plain: [],
    merged: [{ ...item('merged', false, at), merged: true }],
    ahead: [{ ...item('ahead', false, at), ahead: 1 }],
    gitfail: [{ ...item('gitfail', false, at), unreadable: 'git status：60 秒没有跑完' }],
    neterr: new Error('面板没有响应'),
    locked: [],
  }
  const removed: string[] = []
  const r = await deleteIdleChats(Object.keys(answers), {
    worktrees: async (id) => {
      const a = answers[id]
      if (a instanceof Error) throw a
      return { items: a }
    },
    remove: async (id) => {
      if (id === 'locked') throw new Error('删不掉')
      removed.push(id)
    },
  })
  assert.deepEqual(removed, ['plain', 'merged'])
  assert.deepEqual(r, { ids: removed, failed: 1, unmerged: 1, unknown: 2, why: 'git status：60 秒没有跑完' })
})

test('重新读独立分支：为同一件事的共用一次；正在读的是合并之前开始的，合完以后要再读一次', async () => {
  const calls: (() => void)[] = []
  let merged = false
  let shown: boolean | undefined
  const reload = createReloader(async () => {
    const seen = merged
    await new Promise<void>((r) => calls.push(r))
    shown = seen
  })
  const first = [reload('t', 'k1'), reload('t', 'k1')]
  assert.equal(calls.length, 1)
  merged = true
  const after = [reload('t', 'k2'), reload('t', 'k3')]
  calls[0]()
  await Promise.all(first)
  assert.equal(shown, false)
  await new Promise((r) => setTimeout(r))
  assert.equal(calls.length, 2, '等着的几处合成一次')
  calls[1]()
  await Promise.all(after)
  assert.equal(shown, true)
})
