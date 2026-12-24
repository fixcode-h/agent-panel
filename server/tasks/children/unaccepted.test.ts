/**
 * 和父对话共用目录的子对话停下时，还有几个改过的文件没被收下（./unaccepted.ts）：
 * git 项目按每轮的快照差认，命令改的也算；不是 git 的按留底认
 */
import assert from 'node:assert/strict'
import { execSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { setLang } from '../../../shared/i18n.ts'
import type { Task, ToolUse } from '../../../shared/schema.ts'

process.env.AGENT_PANEL_DATA = mkdtempSync(path.join(tmpdir(), 'ap-unaccepted-data-'))

const { TaskMessage } = await import('../../../shared/schema.ts')
const { childReport, convState, childFacts, newTask } = await import('../../../shared/task.ts')
const { reopenChild } = await import('../../../shared/children/unaccepted.ts')
const { beginTurnChanges, endTurnChanges } = await import('../../turn/changes.ts')
const { beginKeptTurn, endKeptTurn } = await import('../../turn/keep/turn.ts')
const { noteEdit } = await import('../../turn/owners.ts')
const { turnFilesHook } = await import('../../hooks/turn-files.ts')
const { childMerged } = await import('../merge/after-merge.ts')
const { fakeEdit } = await import('../store-test-kit.ts')
const { noteUnaccepted, recountUnaccepted } = await import('./unaccepted.ts')
const { keepCutTurns } = await import('./cut-turns.ts')
const { taskChanges } = await import('../../own-changes.ts')

setLang('zh')
const wait = () => new Promise((r) => setTimeout(r, 5))
let n = 0

/** 一个和父对话共用目录的子对话；sh / edit 是它自己动手，sh 之外直接写盘就是父对话或用户改的 */
function rig(git: boolean, dad: object | null = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'ap-unaccepted-'))
  const sys = (command: string) => execSync(command, { cwd: dir, stdio: 'pipe' })
  writeFileSync(path.join(dir, 'a.ts'), '1\n')
  writeFileSync(path.join(dir, 'b.ts'), '1\n')
  if (git) sys('git init -q -b dev && git add -A && git -c user.name=t -c user.email=t@t commit -q -m init')
  const id = `kid-${++n}`
  const now = new Date().toISOString()
  const tk = {
    ...newTask({ projectId: 'p1', mode: 'chat', prompt: '改一下' } as never, undefined, '', id),
    id,
    createdAt: now,
    updatedAt: now,
    parentTaskId: 'dad',
    status: 'done',
    ...(git && { baseRef: sys('git rev-parse HEAD').toString().trim() }),
  } as Task
  const sc = {
    live: new Map([[id, { task: tk, rev: 0 }]]),
    store: {
      get: async () => tk,
      list: async () => [tk, ...(dad ? [{ id: 'dad', ...dad }] : [])],
      edit: fakeEdit(() => tk),
    },
    taskDir: async () => dir,
    releaseAfter: async () => {},
    advanceChildTo: async () => ({ holds: [], info: '' }),
  }
  const hook = turnFilesHook({ taskId: id, cwd: dir, commands: true })
  const say = (tools: Partial<ToolUse>[] = []) =>
    tk.messages.push(
      TaskMessage.parse({ id: `m${tk.messages.length}`, role: 'agent', at: new Date().toISOString(), tools }),
    )
  const tool = async (facts: object, row: Partial<ToolUse>, work: () => void) => {
    say([row])
    const call = { tool: { id: `${id}-${Math.random()}`, input: {}, path: '', paths: [], ...facts } } as never
    if (!git) await hook.before(call)
    work()
    if (!git) await hook.after(call)
  }
  return {
    tk,
    sc,
    dir,
    write: (f: string, text: string) => writeFileSync(path.join(dir, f), text),
    /** 父对话用编辑工具改 */
    dadEdit: async (f: string, text: string) => {
      noteEdit('dad', dir, f)
      const call = { tool: { id: `dad-${n}`, kind: 'edit', name: 'Edit', input: {}, path: f, paths: [f] } } as never
      const his = turnFilesHook({ taskId: `dad-${n}`, cwd: dir, commands: true })
      if (!git) await beginKeptTurn(`dad-${n}`, dir, false)
      if (!git) await his.before(call)
      writeFileSync(path.join(dir, f), text)
      if (!git) await his.after(call)
    },
    sh: (command: string) =>
      tool({ kind: 'shell', name: 'Bash', input: { command } }, { kind: 'run', label: command }, () => sys(command)),
    edit: (f: string, text: string) =>
      tool({ kind: 'edit', name: 'Edit', path: f, paths: [f] }, { kind: 'edit', label: f }, () => {
        noteEdit(id, dir, f, 'dad')
        writeFileSync(path.join(dir, f), text)
        if (!tk.changes.some((c) => c.path === f)) tk.changes.push({ path: f, add: 1, del: 1 })
      }),
    begin: async () => {
      await wait()
      tk.working = true
      const keep = { save: (r: Task['turnTrack']) => void (tk.turnTrack = r) }
      await (git ? beginTurnChanges(id, dir, [], false, keep as never) : beginKeptTurn(id, dir, false))
    },
    /** 说完这一轮：改动记在最后那句上，再数一遍 */
    end: async () => {
      say()
      const last = tk.messages.at(-1)!
      const put = (c: NonNullable<typeof last.turnChanges>) => void (last.turnChanges = c)
      await (git ? endTurnChanges(id, put) : endKeptTurn(id, put))
      tk.working = false
      await noteUnaccepted(sc as never, id)
      return tk.child?.unaccepted
    },
    accept: async () => {
      await wait()
      await childMerged({ sc } as never, id, '已验收', { quiet: true })
      await wait()
    },
    note: () => noteUnaccepted(sc as never, id),
    recount: () => recountUnaccepted(sc as never, id),
    /** 撤回到最前面，没有勾「同时撤销文件」 */
    rewind: () => {
      const before = tk.messages.splice(0)
      keepCutTurns(tk, before, dir, [])
    },
  }
}

for (const git of [true, false]) {
  const kind = git ? 'git 项目' : '不是 git 的项目'
  test(`${kind}：改了没请验收算没收下；收下以后不算，又只用命令改了的重新算，改回去的不算`, async () => {
    const x = rig(git)
    await x.begin()
    await x.edit('a.ts', '2\n')
    assert.equal(await x.end(), 1)
    assert.equal(childReport(x.tk).why, '未完成：改了文件，还没请你验收')

    await x.accept()
    assert.equal(x.tk.child?.unaccepted, undefined, '父对话收下就清掉')
    await x.begin()
    assert.equal(await x.end(), undefined, '收下以后只回答了几句话')

    await x.begin()
    await x.sh('sed -i s/2/3/ a.ts')
    assert.equal(await x.end(), 1, '以前只认改文件的工具，命令改的凭上次验收标完成')
    assert.equal(childReport(x.tk).why, '未完成：收下以后又改了文件，还没再请你验收')

    await x.begin()
    await x.sh('sed -i s/3/2/ a.ts')
    assert.equal(await x.end(), undefined, '改回收下时的样子')
    assert.equal(childReport(x.tk).state, 'done')
  })

  test(`${kind}：一轮中间被父对话收下，之前改的不算，之后命令改的算；父对话接着改同一个文件不算到它头上`, async () => {
    const x = rig(git)
    await x.begin()
    await x.edit('a.ts', '2\n')
    await x.accept()
    await x.dadEdit('a.ts', '父对话接着改\n')
    assert.equal(await x.end(), undefined)

    const y = rig(git)
    await y.begin()
    await y.edit('a.ts', '2\n')
    await y.accept()
    await y.sh('sed -i s/1/2/ b.ts')
    assert.equal(await y.end(), 1)
  })

  test(`${kind}：已经完成的又被叫起来，只回答了几句话的还是已完成，又改了的才算`, async () => {
    const x = rig(git)
    await x.begin()
    await x.edit('a.ts', '2\n')
    await x.end()
    // 用户点了「解决」：不再是未完成
    x.tk.resolved = true
    assert.equal(convState(childFacts(x.tk)), 'done')
    reopenChild(x.tk)
    await x.begin()
    assert.equal(await x.end(), undefined)
    await x.begin()
    await x.edit('b.ts', '2\n')
    assert.equal(await x.end(), 1)
  })

  test(`${kind}：撤回到前面、没撤文件：留下的照样算没收下，又说了几句话也还在；收下以后不算`, async () => {
    const x = rig(git)
    await x.begin()
    await x.edit('a.ts', '2\n')
    // 同一个目录里用户也在改：不能因为消息截掉了就算到它头上
    x.write('b.ts', '用户改的\n')
    assert.equal(await x.end(), 1)
    x.rewind()
    await x.recount()
    assert.equal(x.tk.child?.unaccepted, 1, '以前撤回以后变成 0，留下的文件没有任何地方提示')
    await x.begin()
    assert.equal(await x.end(), 1)
    if (git)
      assert.deepEqual(
        (await taskChanges(x.dir, x.tk))?.map((c) => c.path),
        ['a.ts'],
        '「更改」清单里还列着',
      )
    await x.accept()
    await x.begin()
    assert.equal(await x.end(), undefined)
    // 收下以后又改的也一样
    await x.begin()
    await x.edit('b.ts', '3\n')
    assert.equal(await x.end(), 1)
    x.rewind()
    await x.recount()
    assert.equal(x.tk.child?.unaccepted, 1)
  })
}

test('刚说完一轮、还在数的时候就撤掉了：等数完再重新数，不会一直停在未完成', async () => {
  const x = rig(true)
  await x.begin()
  await x.edit('a.ts', '2\n')
  await x.end()
  Object.assign(x.tk, { child: undefined })
  // 大仓库要数几秒：改了几个已经比出来、还没写回去的时候用户点了撤销
  const list = x.sc.store.list
  let go = () => {}
  const reached = new Promise<void>((seen) => {
    x.sc.store.list = async () => {
      seen()
      await new Promise<void>((r) => (go = r))
      return list()
    }
  })
  const first = x.note()
  await reached
  x.sc.store.list = list
  x.write('a.ts', '1\n')
  const last = x.tk.messages.at(-1)!
  last.turnChanges = { ...last.turnChanges!, revertedAt: new Date().toISOString() }
  const again = x.recount()
  go()
  await Promise.all([first, again])
  assert.equal(x.tk.child?.unaccepted, undefined)
})

test('开工时父对话就改过、还没提交的文件：它又改了同一行，增删行数没变也认得出来', async () => {
  const x = rig(true)
  x.write('a.ts', '父对话改的\n')
  x.tk.baseline = { 'a.ts': '1/1' }
  await x.begin()
  await x.edit('a.ts', '它改的\n')
  assert.equal(await x.end(), 1)
  assert.equal(childReport(x.tk).state, 'unfinished')

  await x.begin()
  await x.edit('a.ts', '父对话改的\n')
  assert.equal(await x.end(), undefined, '改回开工时那样的不算')
})

test('只读过、搜过的子对话：同一个目录里别人用命令改的文件不算它的；父对话不在了的不挂着等验收', async () => {
  const x = rig(true)
  await x.begin()
  await x.sh('git status --short')
  x.write('a.ts', '用户改的\n')
  assert.equal(await x.end(), undefined)

  for (const dad of [null, { archived: true }, { deletedAt: new Date().toISOString() }]) {
    const y = rig(true, dad)
    await y.begin()
    await y.edit('a.ts', '2\n')
    assert.equal(await y.end(), undefined)
  }
})
