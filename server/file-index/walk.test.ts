import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { skipRule } from '../../shared/file-index/rules.ts'
import { NameTable } from '../../shared/file-index/table.ts'
import { readTree, verifyTree } from './walk.ts'

const rule = skipRule([], false)

test('核对一棵子树只取这棵（按层、取够就停），不把全部目录过一遍', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'fi-walk-'))
  try {
    const t = new NameTable()
    t.setDir('', 0, [], ['A', 'B'])
    t.setDir('A', 0, [], ['A1'])
    t.setDir('A/A1', 0, ['x.txt'], [])
    t.setDir('B', 0, [], [])
    const r = await verifyTree(t, root, rule, { under: 'A', limit: 1 })
    assert.equal(r.checked, 1, '只核对 A 自己这一层')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('盘上是半份（写盘写到一半时读进来的新目录没写上）：父目录的修改时间对得上也能补齐', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'fi-walk-'))
  try {
    mkdirSync(path.join(root, 'New', 'Sub'), { recursive: true })
    writeFileSync(path.join(root, 'New', 'Sub', 'x.txt'), '')
    const half = () => {
      const t = new NameTable()
      t.setDir('', statSync(root).mtimeMs, [], ['New'])
      return t
    }
    const t = half()
    assert.deepEqual((await verifyTree(t, root, rule)).added, ['New/Sub/x.txt'])
    assert.equal(t.has('New/Sub/x.txt'), 'file')
    // 只取一层的要马上回答，不等整棵子树读完
    assert.deepEqual((await verifyTree(half(), root, rule, { limit: 1 })).added, [])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('上万个起点的重读不是平方级（以前 shift 整段搬移，28 万个目录卡在 0）', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'fi-walk-'))
  try {
    const t = new NameTable()
    const n = 20_000
    const start = Array.from({ length: n }, (_, i) => `gone/${i}`)
    const t0 = Date.now()
    let last = 0
    await readTree(t, root, rule, { start, onProgress: (d) => (last = d) })
    assert.equal(last, 0, '目录都不存在，一个也没读进来')
    assert.ok(Date.now() - t0 < 30_000, `用了 ${Date.now() - t0}ms`)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
