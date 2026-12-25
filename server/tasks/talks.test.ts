/** 「从以前的对话里找」取对话：按项目列顶层对话、带上子对话里说的话，读一棵树的全文。运行：npm run test:unit */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after } from 'node:test'

const dir = mkdtempSync(path.join(tmpdir(), 'panel-talks-'))
process.env.AGENT_PANEL_DATA = dir
after(() => rmSync(dir, { recursive: true, force: true }))

const { createTaskStore } = await import('./store.ts')
const { talkSource } = await import('./talks.ts')
const { newTask } = await import('../../shared/task.ts')

const store = createTaskStore()
const at = (n: number) => `2026-12-01T02:0${n}:00.000Z`
const msg = (id: string, role: string, n: number, text: string) => ({ id, role, at: at(n), text, tools: [] })
const make = (id: string, o: { projectId?: string; parentTaskId?: string; messages: unknown[]; deletedAt?: string }) =>
  store.create({
    ...newTask({ projectId: o.projectId ?? 'p1', mode: 'chat', prompt: id } as never, undefined, at(0), id),
    id,
    title: id,
    parentTaskId: o.parentTaskId ?? '',
    messages: o.messages as never,
    ...(o.deletedAt && { deletedAt: o.deletedAt }),
  })

test('只列这个项目的顶层对话；子对话里用户说的算在顶层头上，在跑的标出来，回收站里的不算', async () => {
  await make('top', { messages: [msg('u1', 'user', 1, '一二三'), msg('a1', 'agent', 2, '好')] })
  await make('kid', { parentTaskId: 'top', messages: [msg('u2', 'user', 3, '一二三四五')] })
  await make('other', { projectId: 'p2', messages: [msg('u3', 'user', 1, '别的项目')] })
  await make('binned', { messages: [msg('u4', 'user', 1, '删掉了')], deletedAt: at(5) })

  const live = new Map<string, { task: { working: boolean } }>()
  const talks = talkSource({ store, live } as never)
  const list = await talks.list('p1')
  assert.deepEqual(list, [
    {
      id: 'top',
      title: 'top',
      said: [
        { at: at(1), len: 3 },
        { at: at(3), len: 5 },
      ],
      busy: false,
    },
  ])
  live.set('kid', { task: { working: true } })
  assert.equal((await talks.list('p1'))[0].busy, true, '子对话在跑，也等它停下来再看')

  const tree = await talks.read('top', '/repo')
  assert.deepEqual(
    tree.map((x) => [x.id, x.messages.map((m) => m.id), x.roots]),
    [
      ['top', ['u1', 'a1'], ['/repo']],
      ['kid', ['u2'], ['/repo']],
    ],
    '读全文要带上 Agent 说的',
  )
  assert.deepEqual(await talks.read('nope', '/repo'), [])
})

test('分叉出去的对话：抄来的那几句归原来的对话，只算新说的；回收站里的读不出来，工具的输出不读进内存', async () => {
  const tool = { kind: 'run', label: 'npm test', output: '几千字' }
  const copied = msg('u1', 'user', 1, '表头别固定')
  await make('origin', {
    projectId: 'p3',
    messages: [copied, { ...msg('a1', 'agent', 2, '好'), tools: [tool] }],
  })
  await new Promise((ok) => setTimeout(ok, 5))
  await make('fork', {
    projectId: 'p3',
    messages: [{ ...copied, id: 'u9' }, msg('u2', 'user', 9, '列宽用百分比')],
  })
  const talks = talkSource({ store, live: new Map() } as never)
  const by = new Map((await talks.list('p3')).map((x) => [x.id, x]))
  assert.deepEqual(by.get('origin')!.said, [{ at: at(1), len: 5 }])
  assert.deepEqual(by.get('fork')!.said, [{ at: at(9), len: 6 }])
  assert.equal(by.get('fork')!.copied?.size, 1)

  const [t] = await talks.read('origin', '/repo')
  assert.deepEqual([t.messages[1].tools[0].label, t.messages[1].tools[0].output], ['npm test', undefined])
  assert.deepEqual(await talks.read('binned', '/repo'), [])
})
