import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PendingChangesSchema } from '../../shared/vcs/pending.ts'
import { gitRun } from '../exec/git.ts'
import { gitPending, parsePorcelain } from './pending-git.ts'
import { p4Pending } from './pending-p4.ts'
import { pendingChanges } from './pending.ts'

const ztag = (recs: Record<string, string>[]) =>
  recs
    .map((r) =>
      Object.entries(r)
        .map(([k, v]) => `... ${k} ${v}`)
        .join('\n'),
    )
    .join('\n\n')

test('P4：按变更列表分组，默认在最前，描述、搁置、落后、别人开着、二进制都取到', async () => {
  const calls: string[][] = []
  const run = async (args: string[]) => {
    calls.push(args)
    if (args[1] === 'info') return { ok: true, out: ztag([{ clientName: 'hong_ws', userName: 'hong' }]), err: '' }
    if (args[1] === 'changes')
      return {
        ok: true,
        out: ztag([
          { change: '12345', desc: '修复主菜单按钮\n第二行', status: 'pending' },
          { change: '12360', desc: '角色移动', status: 'pending', shelved: '' },
        ]),
        err: '',
      }
    return {
      ok: true,
      out: ztag([
        {
          clientFile: 'D:/P/Content/UI/WBP_Menu.uasset',
          depotFile: '//d/P/Content/UI/WBP_Menu.uasset',
          action: 'edit',
          change: '12345',
          headRev: '7',
          haveRev: '7',
          headType: 'binary+l',
        },
        {
          clientFile: 'D:\\P\\Content\\Data\\DT_Item.uasset',
          action: 'edit',
          change: 'default',
          headRev: '7',
          haveRev: '5',
          headType: 'binary',
        },
        {
          clientFile: 'D:/P/Content/Move.uasset',
          action: 'edit',
          change: '12360',
          headRev: '2',
          haveRev: '2',
          otherOpen: '1',
          otherOpen0: 'zhang@ws2',
        },
        { clientFile: 'D:/P/Content/New.uasset', action: 'add', change: '12345' },
      ]),
      err: '',
    }
  }
  const r = await p4Pending('D:/P', 'D:/P', run)
  PendingChangesSchema.parse(r)
  assert.equal(r.label, 'hong_ws')
  assert.deepEqual(
    r.groups.map((g) => [g.id, g.kind, g.files.length]),
    [
      ['default', 'default', 1],
      ['12345', 'changelist', 2],
      ['12360', 'changelist', 1],
    ],
  )
  // parseZtag 只认「... 」开头的行：多行描述只留第一行，左栏一行也只放得下这么多
  assert.equal(r.groups[1].desc, '修复主菜单按钮')
  assert.equal(r.groups[2].shelved, true)
  assert.deepEqual(r.groups[0].files[0], {
    path: 'D:/P/Content/Data/DT_Item.uasset',
    action: 'edit',
    behind: true,
    have: 5,
    head: 7,
    binary: true,
  })
  assert.deepEqual(r.groups[2].files[0].others, ['zhang@ws2'])
  assert.equal(r.groups[1].files[1].action, 'add')
  assert.ok(calls.some((a) => a.includes('fstat') && a.at(-1) === 'D:/P/...'))
  assert.ok(calls.some((a) => a[1] === 'changes' && a.includes('hong_ws')))
})

test('P4：目录下没有打开的文件不当错误；info 失败写进 note', async () => {
  const empty = await p4Pending('D:/P', 'D:/P', async (a) =>
    a[1] === 'info'
      ? { ok: true, out: ztag([{ clientName: 'c' }]), err: '' }
      : a[1] === 'fstat'
        ? { ok: false, out: '', err: 'D:/P/... - file(s) not opened on this client.' }
        : { ok: true, out: '', err: '' },
  )
  assert.deepEqual(empty.groups, [])
  assert.equal(empty.note, undefined)
  const bad = await p4Pending('D:/P', 'D:/P', async () => ({
    ok: false,
    out: '',
    err: 'Connect to server failed\nmore',
  }))
  assert.equal(bad.note, '问 P4 失败：Connect to server failed')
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
