import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { formatVcsStatus, vcsStatus, type VcsStatusReport } from './status.ts'
import { gitRun } from '../exec/git.ts'
import type { P4Run } from '../p4-split.ts'
import { p4Reply } from './fixtures/p4-replies.ts'

test('vcs_status 文字：二进制又落后 / 别人开着的排最前并标「要先问用户」，计数对得上', () => {
  const r: VcsStatusReport = {
    vcs: 'p4',
    rows: [
      { file: 'Script/a.lua', action: 'edit', add: 12, del: 3 },
      { file: 'Data/b.xlsx', action: 'edit', behind: true, have: 3, head: 5, others: ['alice@ws'], binary: true },
      { file: 'Data/c.xlsx', action: 'edit', binary: true },
    ],
  }
  const s = formatVcsStatus(r)
  assert.match(s, /^P4 · 3 个文件，落后 1，别人也开着 1，二进制 2/)
  assert.match(s, /【要先问用户】Data\/b\.xlsx：/)
  const lines = s.split('\n')
  assert.match(lines[2], /^- Data\/b\.xlsx +edit · 落后：本地 #3 \/ 库里 #5 · 别人也开着：alice@ws · 二进制$/)
  assert.ok(lines.some((l) => /^- Script\/a\.lua +edit · \+12 −3$/.test(l)))
})

test('vcs_status 文字：同步过还没 resolve 的写在前面说明下一步，那一行也标出来；没有时一个字不提', () => {
  const rows = [{ file: 'Script/a.lua', action: 'edit', unresolved: true }, { file: 'Script/b.lua' }]
  const s = formatVcsStatus({ vcs: 'p4', rows })
  assert.match(s, /^P4 · 2 个文件，.*，要先 resolve 1\n【要先 resolve】Script\/a\.lua：.*原样告诉用户/)
  assert.match(s, /\n- Script\/a\.lua +edit · 要先 resolve\n/)
  assert.doesNotMatch(formatVcsStatus({ vcs: 'p4', rows: rows.slice(1) }), /resolve/)
  const many = Array.from({ length: 200 }, (_, i) => ({ file: `Script/${'x'.repeat(40)}${i}.lua`, unresolved: true }))
  assert.ok(formatVcsStatus({ vcs: 'p4', rows: many }).length < 4000)
})

test('vcs_status 文字：行太多时截断并说还有几个，不超过约 4000 字', () => {
  const rows = Array.from({ length: 300 }, (_, i) => ({
    file: `Some/Long/Path/To/File_${i}_${'x'.repeat(40)}.lua`,
    add: i,
    del: 0,
  }))
  const s = formatVcsStatus({ vcs: 'git', rows })
  assert.ok(s.length < 4000, `${s.length}`)
  assert.match(s, /还有 \d+ 个没列出：用 files 点名要看的。/)
})

test('P4：点名的文件问 fstat，没点名时再问工作目录下打开着的；落后、二进制、加减行数都取到，p4 不认识的照样列一行', async () => {
  const me = path.join(tmpdir(), 'p4ws')
  const calls: string[][] = []
  const run: P4Run = async (args) => {
    calls.push(args)
    if (args.includes('fstat')) return p4Reply(args.includes('-Ro') ? 'fstat.opened' : 'fstat', { me })
    return p4Reply('diff.summary', { me })
  }
  // 不是真的 P4 工作区：直接测 P4 那一支，detectVcs 判不出来时会走「没有版本管理」
  const { p4StatusForTest } = await import('./status.ts')
  const changes = ['Source/Hero.cpp', 'None.cpp'].map((f) => ({ path: f, add: 9, del: 9 }))
  const r = await p4StatusForTest({ root: path.join(me, 'Game'), changes, p4: run })
  const row = (f: string) => r.rows.find((x) => x.file === f)
  assert.deepEqual(row('Content/Hero.uasset'), {
    file: 'Content/Hero.uasset',
    action: 'edit',
    behind: true,
    have: 2,
    head: 3,
    binary: true,
  })
  assert.deepEqual(row('Source/Hero.cpp'), { file: 'Source/Hero.cpp', action: 'edit', add: 2, del: 1 })
  assert.deepEqual(row('None.cpp'), { file: 'None.cpp', action: 'not in depot', add: 9, del: 9 })
  assert.ok(row('Source/New@1.cpp'), '库路径里转义过的名字按原样列')
  assert.ok(calls.some((c) => c.includes('-Ro')))
})

test('P4 连不上：只列面板记下的改动、写明原因，不把它们说成「不在库里」；没有打开的文件不算失败', async () => {
  const { p4StatusForTest } = await import('./status.ts')
  const changes = [{ path: 'Source/Hero.cpp', add: 2, del: 1 }]
  const down = await p4StatusForTest({ root: '/me/Game', changes, p4: async () => p4Reply('down') })
  assert.deepEqual(down.rows, [{ file: 'Source/Hero.cpp', add: 2, del: 1 }])
  assert.match(down.note ?? '', /^问 P4 失败：.*Connect to server failed.*落后/)
  const none = await p4StatusForTest({ root: '/me/Game', changes: [], p4: async () => p4Reply('fstat.none-opened') })
  assert.deepEqual(none, { vcs: 'p4', rows: [] })
})

test('Git：列出这个对话的改动、新文件、二进制；没有上游时写明不比远端', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'vcs-status-'))
  await gitRun(root, ['init', '-q'])
  await gitRun(root, ['config', 'user.email', 'a@b.c'])
  await gitRun(root, ['config', 'user.name', 't'])
  await writeFile(path.join(root, 'a.txt'), 'one\n')
  await writeFile(path.join(root, 'b.bin'), Buffer.from([0, 1, 2, 3]))
  await gitRun(root, ['add', '.'])
  await gitRun(root, ['commit', '-qm', 'init'])
  await writeFile(path.join(root, 'a.txt'), 'one\ntwo\n')
  await writeFile(path.join(root, 'b.bin'), Buffer.from([0, 9, 9]))
  await mkdir(path.join(root, 'n'))
  await writeFile(path.join(root, 'n/new.lua'), 'x\ny\n')
  const r = await vcsStatus({
    root,
    changes: [
      { path: 'a.txt', add: 1, del: 0 },
      { path: 'b.bin', add: 0, del: 0 },
      { path: 'n/new.lua', add: 2, del: 0 },
    ],
  })
  assert.equal(r.vcs, 'git')
  assert.deepEqual(r.rows, [
    { file: 'a.txt', add: 1, del: 0 },
    { file: 'b.bin', add: 0, del: 0, binary: true },
    { file: 'n/new.lua', action: 'untracked', add: 2, del: 0 },
  ])
  assert.match(r.note ?? '', /没有上游/)
})
