// 改名、删除的统一入口（server/vcs/tracked-files.ts）：磁盘上照做，P4 里记成 move / delete；没记上时返回原因
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { p4Runner, type P4Run } from '../p4-split.ts'
import { fakeP4Workspace, noFakeP4 } from './fixtures/fake-p4.ts'
import { moveTracked, recordOnDisk, removeTracked } from './tracked-files.ts'

test(
  '改名：文件和整个文件夹记成 move，留在原来的变更列表；新位置刚标了删除的、盖掉库里另一个文件的记成「删旧的 + 改新的」',
  { skip: noFakeP4 },
  async () => {
    const ws = fakeP4Workspace()
    const run = p4Runner(ws.root)
    ws.inDepot('a@1.txt', 'd/x.txt', 'd/y.txt', 'from.txt', 'to.txt', 'over.txt', 'there.txt')
    assert.equal(await moveTracked(ws.at('a@1.txt'), ws.at('b@1.txt')), undefined)
    await run(['edit', '-c', '12', ws.at('d/x.txt')])
    assert.equal(await moveTracked(ws.at('d'), ws.at('e')), undefined)
    assert.equal(await removeTracked(ws.at('to.txt')), undefined)
    assert.equal(await moveTracked(ws.at('from.txt'), ws.at('to.txt')), undefined)
    assert.equal(await moveTracked(ws.at('over.txt'), ws.at('there.txt')), undefined)
    assert.deepEqual(ws.opened(), {
      'a@1.txt': 'move/delete',
      'b@1.txt': 'move/add',
      'd/x.txt': 'move/delete@12',
      'e/x.txt': 'move/add@12',
      'd/y.txt': 'move/delete',
      'e/y.txt': 'move/add',
      'from.txt': 'delete',
      'to.txt': 'edit',
      'over.txt': 'delete',
      'there.txt': 'edit',
    })
    assert.deepEqual([existsSync(ws.at('d')), readFileSync(ws.at('e/x.txt'), 'utf8')], [false, 'old'])
    // 服务器不分大小写时只改大小写：P4 记不了，说清楚，不能标成删除
    ws.patch({ nocase: true })
    ws.inDepot('Case.txt')
    assert.match((await moveTracked(ws.at('Case.txt'), ws.at('case.txt'))) ?? '', /只改大小写的改名记不上/)
    assert.equal(ws.opened()['Case.txt'], 'edit')
  },
)

test(
  '删除：库里的标删除，只在本地加过的取消就行，改名来的删掉原来那个；P4 连不上时磁盘照做、返回原因',
  { skip: noFakeP4 },
  async () => {
    const ws = fakeP4Workspace()
    const run = p4Runner(ws.root)
    ws.inDepot('a.txt', 'm.txt', 'off.txt', 'off2.txt')
    writeFileSync(ws.at('new.txt'), 'x')
    await run(['add', ws.at('new.txt')])
    await moveTracked(ws.at('m.txt'), ws.at('m2.txt'))
    for (const f of ['a.txt', 'new.txt', 'm2.txt']) assert.equal(await removeTracked(ws.at(f)), undefined)
    assert.deepEqual(ws.opened(), { 'a.txt': 'delete', 'm.txt': 'delete' })
    ws.patch({ down: true })
    assert.match((await removeTracked(ws.at('off.txt'))) ?? '', /Connect to server failed/)
    assert.match((await moveTracked(ws.at('off2.txt'), ws.at('on.txt'))) ?? '', /Connect to server failed/)
    assert.deepEqual([existsSync(ws.at('off.txt')), existsSync(ws.at('on.txt'))], [false, true])
  },
)

test('磁盘上已经删掉的文件太多：一个都不登记，说有多少个', async () => {
  const asked: string[] = []
  const run: P4Run = async (args) => {
    asked.push(args[1]!)
    const rec = (i: number) => `... depotFile //d/x/${i}\n... clientFile /none/x/${i}\n... haveRev 1\n`
    return { ok: true, out: Array.from({ length: 501 }, (_, i) => rec(i)).join('\n'), err: '' }
  }
  const r = await recordOnDisk(run, [{ path: '/none/x/1' }], [])
  assert.deepEqual([r.many, r.deleted, asked], [501, [], ['fstat']])
})

test('不在 P4 工作区里：只动磁盘，一条 p4 都不跑', { skip: noFakeP4 }, async () => {
  const ws = fakeP4Workspace()
  const dir = mkdtempSync(path.join(tmpdir(), 'agent-panel-no-p4-'))
  writeFileSync(path.join(dir, 'a'), 'x')
  assert.equal(await moveTracked(path.join(dir, 'a'), path.join(dir, 'b')), undefined)
  assert.equal(await removeTracked(path.join(dir, 'b')), undefined)
  assert.deepEqual([existsSync(path.join(dir, 'a')), existsSync(path.join(dir, 'b')), ws.count()], [false, false, 0])
})
