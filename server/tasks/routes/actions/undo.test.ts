/**
 * 撤一个文件、一轮、整个对话三个接口：
 * - 现在能不能撤是同一份判断。以前撤一轮、撤整个对话只看「在不在回复、有没有步骤在跑」，停下等子任务、
 *   刚占住执行位还没改状态的时候也放行，会和它们抢着写同一批文件；
 * - git 项目里接连着用不互相挡（撤销规则本身见 server/turn/changes.test.ts，不是 git 的见 kept.test.ts）。
 * 运行：npx tsx --test server/tasks/routes/actions/undo.test.ts
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import type { Task, TurnChanges } from '../../../../shared/schema.ts'
import type { TasksScope } from '../../scope.ts'
import type { Live } from '../../types.ts'

for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete process.env[k]
process.env.AGENT_PANEL_DATA = mkdtempSync(path.join(tmpdir(), 'undo-'))
const { createTaskStore } = await import('../../store.ts')
const { createSlots } = await import('../../slot.ts')
const { revertRoutes } = await import('./revert.ts')
const { beginTurnChanges, endTurnChanges } = await import('../../../turn/changes.ts')
const { TaskData, TaskMessage } = await import('../../../../shared/schema.ts')
const { convChanges } = await import('../../../../shared/conv-changes.ts')
const { setLang } = await import('../../../../shared/i18n.ts')
setLang('zh')

const step = { id: 's1', name: '改代码', kind: 'agent', status: 'running' }
const done = { status: 'done' } as const
const resting = { status: 'running', working: false, awaitingUser: true } as const

/** 对话停在 facts 这个样子、占着执行位时，三个撤销入口各回什么状态码 */
async function ask(facts: object) {
  const store = createTaskStore()
  const live = new Map<string, Live>()
  const tk = await store.create(TaskData.parse({ projectId: '', title: '对话', mode: 'chat', status: 'done' }))
  const s = {
    live,
    store,
    ...createSlots(live, store),
    taskDir: async () => '',
    bad: (c: { json: (x: unknown, n: number) => Response }, error: string, n = 400) => c.json({ error }, n),
  } as unknown as TasksScope
  s.reserve(tk)
  Object.assign(tk as Task, facts)
  const app = revertRoutes(s)
  const post = async (url: string) => {
    const r = await app.request(`/${tk.id}/${url}`, {
      method: 'POST',
      body: JSON.stringify({ path: 'a.txt', msg: 'a1' }),
    })
    return r.status
  }
  return [await post('revert'), await post('turn-revert'), await post('conv-revert')]
}

test('正在执行、停下等子任务、派出的步骤还在跑：三个撤销都不放行', async () => {
  for (const [facts, what] of [
    [done, '刚占住执行位，状态还没改过来'],
    [{ status: 'running', working: true }, '正在回复'],
    [{ status: 'running', working: false, awaitingUser: false }, '停下等子任务'],
    [{ ...resting, steps: [step] }, '答完了，派出的步骤还在跑'],
  ] as const)
    assert.deepEqual(await ask(facts), [409, 409, 409], what)
})

test('答完停在等下一句、进程还留着：三个撤销都放行（这里没有改动可撤，按没有改动回）', async () => {
  assert.deepEqual(await ask(resting), [400, 404, 404])
})

/**
 * git 项目里的一个对话：每一轮 Agent 把两个文件改成 n；user 是这一轮开始之前用户自己把它们改成的样子，
 * undone 是这一轮里单独撤掉了的，others 是这一轮里别的对话改成 other 的（卡片上剔除了，快照里还带着）
 */
async function gitConv(rounds: { n: number; user?: number; undone?: string; others?: string }[]) {
  const dir = mkdtempSync(path.join(tmpdir(), 'undo-repo-'))
  const git = (...a: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: dir, encoding: 'utf8' }).trim()
  const put = (n: number) => ['a.txt', 'b.txt'].forEach((f) => writeFileSync(path.join(dir, f), `${n}\n`))
  const now = () => ['a.txt', 'b.txt'].map((f) => readFileSync(path.join(dir, f), 'utf8').trim()).join()
  git('init', '-q')
  put(0)
  git('add', '.')
  git('commit', '-qm', 'init')
  const at = '2026-01-01T00:00:00.000Z'
  const messages = []
  for (const { n, user, undone, others } of rounds) {
    if (user !== undefined) put(user)
    let got: TurnChanges | undefined
    await beginTurnChanges(dir, dir, [], false)
    put(n)
    if (others) writeFileSync(path.join(dir, others), 'other\n')
    await endTurnChanges(dir, (c) => (got = c))
    if (undone) Object.assign(got!, { undone: [undone] })
    if (others) Object.assign(got!, { files: got!.files.filter((f) => f.path !== others), others: [others] })
    messages.push(TaskMessage.parse({ id: `u${n}`, role: 'user', text: `${n}`, at }))
    messages.push(TaskMessage.parse({ id: `a${n}`, role: 'agent', text: `${n}`, at, turnChanges: got }))
  }
  const store = createTaskStore()
  const live = new Map<string, Live>()
  const changes = ['a.txt', 'b.txt'].map((p) => ({ path: p, add: 1, del: 1 }))
  const tk = await store.create(
    TaskData.parse({
      projectId: '',
      title: 'x',
      mode: 'chat',
      status: 'done',
      baseRef: git('rev-parse', 'HEAD'),
      changes,
      messages,
    }),
  )
  const s = { live, store, taskDir: async () => dir } as unknown as TasksScope
  const post = async (url: string, body: object) =>
    (await (
      await revertRoutes(s).request(`/${tk.id}/${url}`, { method: 'POST', body: JSON.stringify(body) })
    ).json()) as {
      ok?: boolean
      files?: string[]
      task?: Task
    }
  return { dir, post, now }
}

test('git 项目：同一处改过两轮的文件先单独撤掉，再撤这一轮、撤整个对话都撤得了', async () => {
  const { post, now } = await gitConv([{ n: 1 }, { n: 2 }])
  const one = await post('revert', { path: 'a.txt' })
  assert.deepEqual([one.ok, now()], [true, '0,2'])
  const card = convChanges(one.task!.messages)
  assert.deepEqual([card.files.map((f) => f.path), card.turns], [['b.txt'], ['a1', 'a2']], '改动卡片上也不再列它')
  const round = await post('conv-revert', { scope: 'round' })
  assert.deepEqual([round.ok, round.files, now()], [true, ['b.txt'], '0,1'])
  assert.equal((await post('conv-revert', {})).ok, true)
  assert.equal(now(), '0,0')
})

test('git 项目：对话开始以后用户自己先改过、Agent 再改的文件，单独撤掉以后同样不挡着撤这一轮、撤整个对话', async () => {
  // 单独撤一个文件回到对话开始时（0），比 Agent 哪一轮改它之前都早（用户改成了 5）
  for (const body of [{ scope: 'round' }, {}, { msg: 'a1' }]) {
    const { post, now } = await gitConv([{ user: 5, n: 1 }])
    assert.equal((await post('revert', { path: 'a.txt' })).ok, true)
    assert.equal(now(), '0,1')
    const r = await post('msg' in body ? 'turn-revert' : 'conv-revert', body)
    // 另一个只撤 Agent 改的，用户的 5 留着
    assert.deepEqual([r.ok, r.files, now()], [true, ['b.txt'], '0,5'], JSON.stringify(body))
  }
})

test('git 项目：单独撤掉的文件别的对话又改了同一处、自己再改一轮，撤整个对话只撤后来改的，别人的留着', async () => {
  // 第一轮的 a.txt 撤掉以后，别的对话把它改成同样的 1，第二轮改成 2
  const { post, now } = await gitConv([{ n: 1, undone: 'a.txt' }, { n: 2 }])
  const r = await post('conv-revert', {})
  assert.deepEqual([r.ok, r.files?.sort(), now()], [true, ['a.txt', 'b.txt'], '1,0'])
})

test('git 项目：有一轮只有别的对话改了它，撤整个对话不动那一轮的', async () => {
  const { post, now } = await gitConv([{ n: 1 }, { n: 2, others: 'a.txt' }])
  assert.equal(now(), 'other,2')
  assert.equal((await post('conv-revert', {})).ok, false, '撤第一轮的会撞上，照实报冲突，不能把别人的一起撤掉')
  assert.equal(now(), 'other,2')
})

test('git 项目：撤销的时候同一个目录里别的对话还在做，撤销写的那几下不算到它头上', async () => {
  for (const [url, body] of [
    ['revert', { path: 'a.txt' }],
    ['turn-revert', { msg: 'a1' }],
    ['conv-revert', {}],
  ] as const) {
    const { dir, post } = await gitConv([{ n: 1 }])
    let got: TurnChanges | undefined
    await beginTurnChanges(`${dir}#2`, dir, [], false)
    writeFileSync(path.join(dir, 'c.txt'), 'c\n')
    assert.equal((await post(url, body)).ok, true)
    writeFileSync(path.join(dir, 'd.txt'), 'd\n')
    await endTurnChanges(`${dir}#2`, (c) => (got = c))
    assert.deepEqual(got?.files.map((f) => f.path).sort(), ['c.txt', 'd.txt'], url)
  }
})
