/**
 * 不是 git 的项目（P4、SVN、没有版本管理）的撤销和看差异（ADR 0112）：同样的三个按钮——撤一个文件、撤一轮、撤回到一条消息——
 * 按每轮的留底走；没有留底的照实说，不装作撤掉了。留底本身见 server/turn/keep/ 的测试，P4 的签出状态见 keep-p4.test.ts
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import type { Task, TurnChanges } from '../../../../shared/schema.ts'

const root = mkdtempSync(path.join(tmpdir(), 'kept-routes-'))
process.env.AGENT_PANEL_DATA = path.join(root, 'data')

const { createTaskStore } = await import('../../store.ts')
const { tasksApi } = await import('../../index.ts')
const { newTask } = await import('../../../../shared/task.ts')
const { TaskMessage } = await import('../../../../shared/schema.ts')
const { setLang } = await import('../../../../shared/i18n.ts')
const { changeList, convChanges } = await import('../../../../shared/conv-changes.ts')
const { keepAfter, keepBefore } = await import('../../../turn/keep/ledger.ts')
const { commandEnds, commandStarts } = await import('../../../turn/keep/commands.ts')
const { beginKeptTurn, endKeptTurn } = await import('../../../turn/keep/turn.ts')
setLang('zh')

const dirOf = (id: string) => path.join(root, id)
const at = '2026-01-01T00:00:00.000Z'
const msg = (id: string, role: 'user' | 'agent', turnChanges?: TurnChanges) =>
  TaskMessage.parse({ id, role, text: id, at, turnChanges })
const seed = createTaskStore()

/** 两轮：第一轮改 a.txt 第一行、新建 new.txt；第二轮改 a.txt 最后一行，再跑一条命令改了 gen.txt */
async function conv(id: string) {
  const dir = dirOf(id)
  mkdirSync(dir)
  const put = (f: string, s: string) => writeFileSync(path.join(dir, f), s)
  put('a.txt', '1\n2\n3\n4\n5\n6\n7\n8\n')
  put('gen.txt', 'old\n')
  const turn = async (work: () => Promise<void>) => {
    let got: TurnChanges | undefined
    await beginKeptTurn(id, dir, false)
    await work()
    await endKeptTurn(id, (c) => (got = c))
    return got!
  }
  const edit = async (files: Record<string, string>) => {
    const abs = Object.keys(files).map((f) => path.join(dir, f))
    await keepBefore(
      id,
      abs.map((f) => ({ abs: f })),
    )
    for (const [f, s] of Object.entries(files)) put(f, s)
    await keepAfter(id, abs)
  }
  const one = await turn(() => edit({ 'a.txt': 'ONE\n2\n3\n4\n5\n6\n7\n8\n', 'new.txt': 'n\n' }))
  const two = await turn(async () => {
    await edit({ 'a.txt': 'ONE\n2\n3\n4\n5\n6\n7\nEIGHT\n' })
    await commandStarts(id, dir, 'node gen.mjs gen.txt', 'c1')
    put('gen.txt', 'generated\n')
    commandEnds(id, 'c1')
  })
  await seed.create({
    ...newTask({ projectId: id, mode: 'chat', prompt: id } as never, undefined, '', id),
    id,
    status: 'done',
    title: id,
    messages: [msg('u1', 'user'), msg('a1', 'agent', one), msg('u2', 'user'), msg('a2', 'agent', two)],
    changes: [
      { path: 'a.txt', add: 2, del: 2 },
      { path: 'new.txt', add: 1, del: 0 },
      { path: 'gen.txt', add: 0, del: 0 },
    ],
  })
}
for (const id of ['one', 'turn', 'rewind', 'clash', 'self', 'sed', 'kid']) await conv(id)
await seed.edit('kid', () => ({ parentTaskId: 'dad' }))
// 真的流程里「更改」清单只记 CLI 报的写文件：用 sed、脚本改的只有改动卡片上有
await seed.edit('sed', (tk) => ({ changes: tk.changes.filter((c) => c.path === 'new.txt') }))
await seed.flushAll()

const empty = { list: async () => [], get: async () => null }
const app = tasksApi({
  agents: empty,
  workflows: empty,
  projectCategories: empty,
  projects: { list: async () => [], get: async (id: string) => ({ id, name: id, path: dirOf(id) }) },
} as never)
const post = async (url: string, body: object) => {
  const r = await app.routes.request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { status: r.status, body: (await r.json()) as Record<string, any> }
}
const diff = async (id: string, f: string) =>
  (await (await app.routes.request(`/${id}/diff?path=${f}`)).json()) as Record<string, any>
const read = (id: string, f: string) => readFileSync(path.join(dirOf(id), f), 'utf8')
const listed = (tk: Task) => tk.changes.map((c) => `${c.path} +${c.add} -${c.del}`)

test('撤一个文件：看得到整个对话的差异，撤回最初的样子，之后用户改的别处留着；命令行改的说明为什么撤不了', async () => {
  const d = await diff('one', 'a.txt')
  assert.equal(d.kept, true)
  assert.match(d.diff, /-1\n\+ONE/)
  assert.match(d.diff, /-8\n\+EIGHT/)
  writeFileSync(path.join(dirOf('one'), 'a.txt'), read('one', 'a.txt').replace('4\n', 'user\n'))
  const r = await post('/one/revert', { path: 'a.txt' })
  assert.equal(r.body.ok, true)
  assert.equal(read('one', 'a.txt'), '1\n2\n3\nuser\n5\n6\n7\n8\n')
  assert.deepEqual(listed(r.body.task), ['new.txt +1 -0', 'gen.txt +0 -0'], '「更改」里去掉撤完的')

  assert.match((await diff('one', 'gen.txt')).note, /命令行改的/)
  const gen = await post('/one/revert', { path: 'gen.txt' })
  assert.equal(gen.status, 400)
  assert.match(gen.body.error, /命令行改的/)
  assert.equal(read('one', 'gen.txt'), 'generated\n')
})

test('用命令改的文件：右栏和改动卡片列的一样，在右栏里看得到差异、能单独撤；撤完两边都不再列', async () => {
  const task = async () => (await (await app.routes.request('/sed')).json()) as Task
  const both = async () => {
    const tk = await task()
    return [changeList(tk), convChanges(tk.messages).files].map((l) => l.map((f) => f.path).sort())
  }
  const all = ['a.txt', 'gen.txt', 'new.txt']
  assert.deepEqual(await both(), [all, all])
  assert.match((await diff('sed', 'a.txt')).diff, /-8\n\+EIGHT/)
  assert.match((await diff('sed', 'gen.txt')).note, /命令行改的/)
  const r = await post('/sed/revert', { path: 'a.txt' })
  assert.equal(r.body.ok, true)
  assert.equal(read('sed', 'a.txt'), '1\n2\n3\n4\n5\n6\n7\n8\n')
  const left = ['gen.txt', 'new.txt']
  assert.deepEqual(await both(), [left, left])
  await app.flush()
  const saved = (await createTaskStore().get('sed'))!.messages.map((m) => m.turnChanges?.undone)
  assert.deepEqual(saved, [undefined, ['a.txt'], undefined, ['a.txt']], '重启后还记得撤过哪个')
})

test('撤一轮：只撤这一轮的，没有留底的告诉用户没动；「更改」里剩下前一轮的行数', async () => {
  const r = await post('/turn/turn-revert', { msg: 'a2' })
  assert.equal(r.body.ok, true)
  assert.deepEqual(r.body.files, ['a.txt'])
  assert.deepEqual(r.body.left, ['gen.txt'])
  assert.equal(read('turn', 'a.txt'), 'ONE\n2\n3\n4\n5\n6\n7\n8\n')
  assert.deepEqual(listed(r.body.task), ['a.txt +1 -1', 'new.txt +1 -0', 'gen.txt +0 -0'])
  assert.equal((await post('/turn/turn-revert', { msg: 'a2' })).status, 409, '撤过的不能再撤')
  await app.flush()
  const saved = (await createTaskStore().get('turn'))!.messages.find((m) => m.id === 'a2')
  assert.ok(saved?.turnChanges?.revertedAt, '重启后还记得撤过')
})

test('已经自己还原了的文件：撤这一轮时「更改」里照样去掉，不留一行永远撤不掉的', async () => {
  writeFileSync(path.join(dirOf('self'), 'a.txt'), '1\n2\n3\n4\n5\n6\n7\n8\n')
  const r = await post('/self/conv-revert', {})
  assert.deepEqual(r.body.files, ['a.txt', 'new.txt'])
  assert.deepEqual(listed(r.body.task), ['gen.txt +0 -0'])
})

test('撤回到一条消息并还原文件：后面的轮次一起撤，对话截到那条，没有留底的照实说', async () => {
  const r = await post('/rewind/rewind', { messageId: 'u1', files: true })
  assert.equal(r.body.ok, true)
  assert.equal(read('rewind', 'a.txt'), '1\n2\n3\n4\n5\n6\n7\n8\n')
  assert.throws(() => read('rewind', 'new.txt'), /ENOENT/)
  assert.deepEqual(r.body.left, ['gen.txt'])
  assert.deepEqual(r.body.task.messages, [])
  assert.deepEqual(listed(r.body.task), ['gen.txt +0 -0'])
})

test('子对话撤回到前面、没撤文件：右栏还列着，截掉的那一轮改的也看得到差异、撤得掉', async () => {
  assert.equal((await post('/kid/rewind', { messageId: 'u1' })).body.ok, true)
  const d = await diff('kid', 'a.txt')
  assert.deepEqual([d.kept, /\+ONE/.test(d.diff), /\+EIGHT/.test(d.diff)], [true, true, true])
  assert.match((await diff('kid', 'gen.txt')).note, /命令行改的/)
  const r = await post('/kid/revert', { path: 'a.txt' })
  assert.deepEqual([r.body.ok, read('kid', 'a.txt')], [true, '1\n2\n3\n4\n5\n6\n7\n8\n'])
  assert.deepEqual(listed(r.body.task), ['new.txt +1 -0', 'gen.txt +0 -0'])
})

test('同一处后来又改过：和 git 项目一样一个文件都不动，把冲突的文件交回页面', async () => {
  writeFileSync(path.join(dirOf('clash'), 'a.txt'), read('clash', 'a.txt').replace('ONE', 'mine'))
  const r = await post('/clash/conv-revert', {})
  assert.equal(r.body.ok, false)
  assert.deepEqual(
    r.body.conflicts.map((c: { path: string }) => c.path),
    ['a.txt'],
  )
  assert.equal(read('clash', 'new.txt'), 'n\n')
  assert.match(read('clash', 'a.txt'), /EIGHT/)
  assert.equal((await post('/clash/revert', { path: 'a.txt' })).body.ok, false)
})
