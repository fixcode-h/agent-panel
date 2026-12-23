import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PendingChangesSchema } from '../../shared/vcs/pending.ts'
import { gitRun } from '../exec/git.ts'
import type { P4Run } from '../p4-split.ts'
import { p4Reply } from './fixtures/p4-replies.ts'
import { gitPending, parsePorcelain } from './pending-git.ts'
import { p4Pending } from './pending-p4.ts'
import { pendingChanges } from './pending.ts'

const AT = { me: 'D:/P' }

test('P4：按变更列表分组，默认在最前，描述、搁置、落后、要先 resolve、二进制都取到', async () => {
  const calls: string[][] = []
  const run: P4Run = async (args) => {
    calls.push(args)
    return p4Reply(args[1] === 'info' ? 'info' : args[1] === 'changes' ? 'changes' : 'fstat.opened', AT)
  }
  const r = await p4Pending('D:/P/Game', 'D:/P', run)
  PendingChangesSchema.parse(r)
  assert.equal(r.label, 'me')
  assert.deepEqual(
    r.groups.map((g) => [g.id, g.kind, g.files.map((f) => path.basename(f.path))]),
    [
      ['default', 'default', ['Hero.uasset', 'main - 副本.lua', 'Hero.h', 'Win.cpp']],
      ['5', 'changelist', ['Hero.cpp', 'New@1.cpp']],
    ],
  )
  // parseZtag 只认「... 」开头的行：多行描述只留第一行，左栏一行也只放得下这么多
  assert.deepEqual([r.groups[1].desc, r.groups[1].shelved], ['[C++] 血量上限', true])
  assert.deepEqual(r.groups[0].files[0], {
    path: 'D:/P/Game/Content/Hero.uasset',
    depot: '//depot/main/Game/Content/Hero.uasset',
    action: 'edit',
    behind: true,
    have: 2,
    head: 3,
    binary: true,
  })
  assert.deepEqual(
    r.groups[0].files.map((f) => f.unresolved),
    [undefined, true, undefined, undefined],
  )
  assert.equal(r.groups[1].files[1].action, 'add')
  assert.ok(calls.some((a) => a.includes('fstat') && a.at(-1) === 'D:/P/Game/...'))
  assert.ok(calls.some((a) => a[1] === 'changes' && a.includes('me')))
})

test('P4：目录下没有打开的文件不当错误；工作区认不出、连不上写进 note', async () => {
  const none: P4Run = async (a) =>
    p4Reply(a[1] === 'info' ? 'info' : a[1] === 'fstat' ? 'fstat.none-opened' : 'opened.none')
  const empty = await p4Pending('/me/Game', '/me', none)
  assert.deepEqual([empty.groups, empty.note], [[], undefined])
  const lost = await p4Pending('/me/Game', '/me', async () => p4Reply('info.no-client'))
  assert.equal(lost.note, '问 P4 失败：找不到这个目录对应的 client')
  const bad = await p4Pending('/me/Game', '/me', async () => p4Reply('down'))
  assert.match(bad.note ?? '', /^问 P4 失败：.*Connect to server failed/)
})

test('Git 状态解析：改名跳过原路径', () => {
  assert.deepEqual(parsePorcelain('R  new.txt\0old.txt\0 M a.txt\0?? b.txt\0'), [
    { x: 'R', y: ' ', file: 'new.txt' },
    { x: ' ', y: 'M', file: 'a.txt' },
    { x: '?', y: '?', file: 'b.txt' },
  ])
})

test('Git：已暂存 / 未暂存 / 未跟踪三组，只看给的目录，带加减行数', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'pend-'))
  const g = (args: string[]) => gitRun(root, args)
  await g(['init', '-q', '-b', 'main'])
  await g(['config', 'user.email', 'a@b.c'])
  await g(['config', 'user.name', 't'])
  await mkdir(path.join(root, 'Proj'))
  await writeFile(path.join(root, 'Proj/a.txt'), '1\n')
  await writeFile(path.join(root, 'Proj/b.txt'), '1\n')
  await writeFile(path.join(root, 'out.txt'), '1\n')
  await g(['add', '.'])
  await g(['commit', '-qm', 'init'])
  await writeFile(path.join(root, 'Proj/a.txt'), '1\n2\n')
  await g(['add', 'Proj/a.txt'])
  await writeFile(path.join(root, 'Proj/b.txt'), '')
  await writeFile(path.join(root, 'Proj/c.txt'), 'x')
  await writeFile(path.join(root, 'out.txt'), 'changed')
  const r = await gitPending(path.join(root, 'Proj'), root)
  PendingChangesSchema.parse(r)
  assert.equal(r.label, 'main')
  const by = Object.fromEntries(
    r.groups.map((x) => [x.id, x.files.map((f) => [path.basename(f.path), f.action, f.add, f.del])]),
  )
  assert.deepEqual(by, {
    staged: [['a.txt', 'edit', 1, 0]],
    unstaged: [['b.txt', 'edit', 0, 1]],
    untracked: [['c.txt', 'untracked', undefined, undefined]],
  })
  // 经入口：按目录判断出 git
  const viaEntry = await pendingChanges(path.join(root, 'Proj'))
  assert.equal(viaEntry.vcs, 'git')
})
