import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { gitRun } from '../exec/git.ts'
import { jobChanges, jobChangesText, jobSnapshot } from './changes.ts'

test('后台命令跑的期间把共享文件写空：记下改了哪个文件，推回的那段带大量删除告警', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'bg-changes-'))
  await gitRun(root, ['init', '-q'])
  await gitRun(root, ['config', 'user.email', 'a@b.c'])
  await gitRun(root, ['config', 'user.name', 't'])
  await writeFile(path.join(root, 'big.lua'), Array.from({ length: 800 }, (_, i) => `x${i}`).join('\n'))
  await gitRun(root, ['add', '.'])
  await gitRun(root, ['commit', '-qm', 'init'])
  const before = await jobSnapshot(root)
  await writeFile(path.join(root, 'big.lua'), 'x0\n')
  const r = await jobChanges(root, before)
  assert.equal(r.changed, true)
  assert.equal(r.changes?.[0].file, 'big.lua')
  assert.match(
    jobChangesText(r.changes),
    /跑的期间工作目录里改了：big\.lua（\+\d+ −\d+）\n【注意】big\.lua 一次删掉了大量内容/,
  )
  // 没动过：不算改过、不写这一段
  const same = await jobChanges(root, await jobSnapshot(root))
  assert.deepEqual(same, { changed: false })
  assert.equal(jobChangesText(undefined), '')
})

test('编译：跑的期间只改了文档和资源，不算结果可能不准；改了源码才算（2026-11-29 实跑分析）', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'bg-changes-'))
  await gitRun(root, ['init', '-q'])
  await gitRun(root, ['config', 'user.email', 'a@b.c'])
  await gitRun(root, ['config', 'user.name', 't'])
  await writeFile(path.join(root, 'a.md'), 'doc\n')
  await writeFile(path.join(root, 'A.cpp'), 'int a;\n')
  await gitRun(root, ['add', '.'])
  await gitRun(root, ['commit', '-qm', 'init'])
  const before = await jobSnapshot(root)
  await writeFile(path.join(root, 'a.md'), 'doc\nmore\n')
  await writeFile(path.join(root, 'M_Fur.uasset'), 'bin')
  assert.deepEqual(await jobChanges(root, before, true), { changed: false })
  // 不是编译的命令照旧都算
  assert.equal((await jobChanges(root, before)).changed, true)
  await writeFile(path.join(root, 'A.cpp'), 'int a;\nint b;\n')
  const r = await jobChanges(root, before, true)
  assert.equal(r.changed, true)
  assert.deepEqual(
    r.changes?.map((c) => c.file),
    ['A.cpp'],
  )
})
