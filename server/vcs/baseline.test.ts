/**
 * 版本管理外的文件改前留底（碰杯复盘 O14 ②）：哪些算版本管理外、只拍第一次、评审差异把基线比的结果带上。
 * 运行：npm run test:unit
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const data = mkdtempSync(path.join(tmpdir(), 'agent-panel-baseline-'))
process.env.AGENT_PANEL_DATA = data
const { outsideVcs, saveBaseline, baselineDiff, withBaselineDiff } = await import('./baseline.ts')

// 系统临时目录本身不算版本管理外，所以项目和项目外的文档根建在仓库的 .tmp 里
const work = path.resolve('.tmp', `baseline-${process.pid}`)
const project = path.join(work, 'Game')
const docs = path.join(work, 'ProjectDoc', 'docs')
mkdirSync(project, { recursive: true })
mkdirSync(docs, { recursive: true })
test.after(() => {
  rmSync(work, { recursive: true, force: true })
  rmSync(data, { recursive: true, force: true })
})

test('项目外的文件算版本管理外；项目有版本管理时项目里的不算，没有时算（.tmp 除外）', () => {
  const files = [path.join(docs, 'a.json'), 'Source/x.cpp', '.tmp/y.txt', path.join(tmpdir(), 'z.txt')]
  assert.deepEqual(outsideVcs(files, { cwd: project, projectPath: project, projectHasVcs: true }), [
    path.join(docs, 'a.json'),
  ])
  assert.deepEqual(outsideVcs(files, { cwd: project, projectPath: project, projectHasVcs: false }), [
    path.join(docs, 'a.json'),
    path.join(project, 'Source/x.cpp'),
  ])
})

test('只拍第一次改之前的内容；新建的标「新建」；没变的不列；评审差异接在版本管理那份后面', async () => {
  const a = path.join(docs, 'a.json')
  const b = path.join(docs, 'b.json')
  writeFileSync(a, 'one\ntwo\n')
  await saveBaseline('t1', [a, b])
  writeFileSync(a, 'one\nTWO\n')
  // 第二次拍不覆盖「改之前」
  await saveBaseline('t1', [a])
  writeFileSync(b, 'new\n')
  const d = await baselineDiff('t1', project)
  assert.ok(d)
  assert.match(d.stat, /a\.json \| \+1 -1/)
  assert.match(d.stat, /b\.json（新建） \| \+1 -0/)
  assert.match(d.diff, /^-two$/m)
  assert.match(d.diff, /^\+TWO$/m)

  const review = withBaselineDiff('t1', project, async () => ({ snapshot: 's', stat: 'src/x.ts | +1 -0', diff: '+x' }))
  const r = await review()
  assert.ok(r)
  assert.match(r.stat, /^src\/x\.ts \| \+1 -0\n# 版本管理外的文件/)
  assert.match(r.diff, /^\+x\n\n# 版本管理外的文件/)

  // 改回原样就不再列
  writeFileSync(a, 'one\ntwo\n')
  const d2 = await baselineDiff('t1', project, [a])
  assert.equal(d2, null)
})
