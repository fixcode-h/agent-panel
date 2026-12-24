import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { DirLevel } from '@shared/files'
import { buildChangeTree, changeMark, visibleChangeRows } from './changes-tree'

test('按目录分组：目录排在文件前，目录行是下面所有文件的增删合计', () => {
  const tree = buildChangeTree([
    { path: 'web/src/a.ts', add: 3, del: 1 },
    { path: 'web/src/nested/b.ts', add: 4, del: 2 },
    { path: 'README.md', add: 1, del: 0 },
  ])
  assert.deepEqual(
    tree.map((n) => [n.name, n.dir, n.add, n.del]),
    [
      ['web', true, 7, 3],
      ['README.md', false, 1, 0],
    ],
  )
  const web = tree[0]
  assert.deepEqual(
    web.children.map((n) => [n.name, n.add, n.del]),
    [['src', 7, 3]],
  )
  const src = web.children[0]
  assert.deepEqual(
    src.children.map((n) => [n.name, n.add, n.del]),
    [
      ['nested', 4, 2],
      ['a.ts', 3, 1],
    ],
  )
})

test('没有 / 的路径直接放在根层，反斜杠也按目录拆', () => {
  const tree = buildChangeTree([{ path: 'a\\b.ts', add: 2, del: 0 }])
  assert.equal(tree[0].name, 'a')
  assert.equal(tree[0].children[0].name, 'b.ts')
})

test('收起的目录下面不产出可见行，再展开能恢复', () => {
  const tree = buildChangeTree([
    { path: 'a/b/c.ts', add: 1, del: 1 },
    { path: 'a/d.ts', add: 1, del: 0 },
  ])
  assert.deepEqual(
    visibleChangeRows(tree, new Set()).map((r) => [r.node.name, r.depth]),
    [
      ['a', 0],
      ['b', 1],
      ['c.ts', 2],
      ['d.ts', 1],
    ],
  )
  assert.deepEqual(
    visibleChangeRows(tree, new Set(['a/b'])).map((r) => r.node.name),
    ['a', 'b', 'd.ts'],
  )
  assert.deepEqual(
    visibleChangeRows(tree, new Set(['a'])).map((r) => r.node.name),
    ['a'],
  )
})

test('新建的文件标 A：不是 git 的项目没有状态、提交过的状态是干净的，都按这个对话的记录认；删了的照旧标 D', () => {
  const entry = (path: string, status?: string) => ({ path, name: path, dir: false, status })
  const levels = {
    src: { entries: [entry('src/new.ts'), entry('src/old.ts'), entry('src/git.ts', '?')] },
  } as unknown as Record<string, DirLevel>
  const made = new Set(['src/new.ts', 'src/gone.ts', 'far/new.ts'])
  assert.deepEqual(
    ['src/new.ts', 'src/old.ts', 'src/git.ts', 'src/gone.ts', 'far/new.ts', 'far/old.ts'].map((p) =>
      changeMark(levels, p, made),
    ),
    ['A', 'M', 'A', 'D', 'A', 'M'],
  )
  // 独立分支里新建的、项目目录里还没有的不是删了；合回以后照目录看
  assert.equal(changeMark(levels, 'src/gone.ts', made, { state: 'active' }), 'A')
  assert.equal(changeMark(levels, 'src/gone.ts', made, { state: 'merged' }), 'D')
})
