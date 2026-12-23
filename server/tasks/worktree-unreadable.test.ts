/**
 * 子对话独立分支的状态 git 没读出来时，接口怎么说（判定本身见 server/exec/worktree-status.test.ts）：
 * 分支列表照常返回、这一行带上原因；点「解决」被拦下并说清原因，目录不动；已经完成的不被改回未完成。
 * 删除独立分支没删干净时也一样：说原因，不标成已删除。
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import type { Task } from '../../shared/schema.ts'

const dir = mkdtempSync(path.join(tmpdir(), 'agent-panel-unreadable-'))
process.env.AGENT_PANEL_DATA = path.join(dir, 'data')

const { createTaskStore } = await import('./store.ts')
const { tasksApi } = await import('./index.ts')
const { newTask } = await import('../../shared/task.ts')
const { setLang } = await import('../../shared/i18n.ts')
const { createWorktree } = await import('../exec/worktree.ts')
setLang('zh')

// 不是 git 仓库的项目目录：对它的每条 git 都报 128，和仓库坏了走同一条路
const repo = path.join(dir, 'project')
const wt = path.join(dir, 'wt')
mkdirSync(repo)
mkdirSync(wt)
writeFileSync(path.join(wt, 'work.txt'), '一天的活\n')

const empty = { list: async () => [], get: async () => null }
const store = createTaskStore()
const add = (id: string, more: object) =>
  store.create({
    ...newTask({ projectId: 'p1', mode: 'workflow', prompt: id } as never, undefined, '', id),
    id,
    status: 'done',
    title: id,
    ...more,
  })
await add('wt-parent', {})
const worktree = { path: wt, branch: 'agent-panel/x', baseBranch: 'dev', state: 'active', note: '' }
await add('wt-kid', { parentTaskId: 'wt-parent', worktree })
await add('wt-done', { parentTaskId: 'wt-parent', worktree, resolved: true })

// 真仓库的项目：删独立分支要真的跑 git
const real = path.join(dir, 'real')
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')))
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, env, encoding: 'utf8' }).trim()
mkdirSync(real)
git(real, 'init', '-q', '-b', 'dev')
git(real, 'commit', '-q', '--allow-empty', '-m', 'init')
const mine = await createWorktree(real, 'wt-drop', '要删的')
await add('wt-drop', { projectId: 'p2', worktree: mine })

const app = tasksApi({
  agents: empty,
  workflows: empty,
  projectCategories: empty,
  projects: {
    list: async () => [],
    get: async (id: string) => ({ id, name: '项目', path: id === 'p2' ? real : repo }),
  },
} as never)

test('独立分支查不出来：列表照常返回并带上原因，点解决被拦下、目录不动，已完成的不改回去', async () => {
  const list = await app.routes.request('/wt-parent/worktrees')
  assert.equal(list.status, 200)
  const { items } = (await list.json()) as { items: { taskId: string; merged: boolean; unreadable?: string }[] }
  const kid = items.find((x) => x.taskId === 'wt-kid')
  assert.equal(kid?.merged, false)
  assert.match(kid?.unreadable ?? '', /git rev-parse：.+/)

  const resolve = (id: string) =>
    app.routes.request(`/${id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ resolved: true }),
    })
  const r = await resolve('wt-kid')
  assert.equal(r.status, 409)
  assert.match(((await r.json()) as { error: string }).error, /查不出独立分支合没合回原分支（git rev-parse：/)
  assert.ok(existsSync(path.join(wt, 'work.txt')))
  assert.ok(!(await store.get('wt-kid'))?.resolved)

  assert.equal((await resolve('wt-done')).status, 409)
  assert.equal((await store.get('wt-done'))?.resolved, true, '一次没读出来不把已完成的打回未完成')
})

test('删除独立分支没删干净：说清原因、不标已删除，处理完再点一次才算删掉', async () => {
  writeFileSync(path.join(mine.path, 'work.txt'), '没合回的活\n')
  git(mine.path, 'add', '-A')
  git(mine.path, 'commit', '-qm', 'work')
  // 分支在别的目录里也检出着：git 删不掉它
  const other = path.join(dir, 'other')
  git(real, 'worktree', 'add', '-q', '--force', other, mine.branch)
  const kept = async () => (await (await app.routes.request('/wt-drop')).json()) as Task
  const drop = () => app.routes.request('/wt-drop/worktree/discard', { method: 'POST', body: '{}' })

  const r = await drop()
  assert.equal(r.status, 409)
  const { error } = (await r.json()) as { error: string }
  assert.match(error, /独立分支没删干净：.*agent-panel\//)
  assert.equal((await kept()).worktree?.state, 'active')

  // 用户自己把分支删了再点一次：分支已经不在，也不能把丢弃的说成「已合并」
  git(real, 'worktree', 'remove', '--force', other)
  git(real, 'branch', '-D', mine.branch)
  assert.equal((await drop()).status, 200)
  const after = (await kept()).worktree
  assert.deepEqual([after?.state, after?.note], ['discarded', ''])
  assert.equal(existsSync(mine.path), false)
})

test('子对话的新一轮刚占住执行位、还没标成执行中：合并、删除独立分支、点解决都先拦下，目录不动', async () => {
  const busy = await createWorktree(real, 'wt-busy', '马上开工的')
  await add('wt-busy', { mode: 'chat', parentTaskId: 'wt-parent', projectId: 'p2', worktree: busy })
  // 启动前要取一次角色列表：卡在这里，就是「消息已经记进对话、还没标成执行中」的那一段
  let asked = () => {}
  const starting = new Promise<void>((r) => (asked = r))
  let stop = (_: Error) => {}
  const gate = new Promise<never>((_, reject) => (stop = reject))
  gate.catch(() => {})
  const slow = tasksApi({
    agents: { ...empty, list: () => (asked(), gate) },
    workflows: empty,
    projectCategories: empty,
    projects: { list: async () => [], get: async () => ({ id: 'p2', name: '项目', path: real }) },
  } as never)
  const send = (method: string, path: string, body: object = {}) =>
    slow.routes.request(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const post = (what: string, body: object = {}) => send('POST', `/wt-busy/${what}`, body)
  const sent = post('messages', { text: '接着做' })
  await starting
  for (const what of ['merge', 'discard']) {
    const r = await post(`worktree/${what}`)
    assert.equal(r.status, 409, what)
    assert.match(((await r.json()) as { error: string }).error, /对话正在执行/)
  }
  assert.equal((await send('PATCH', '/wt-busy', { resolved: true })).status, 409)
  assert.ok(existsSync(busy.path))
  // 这一轮没开起来：执行位放掉，又能删了
  stop(new Error('测试到此为止'))
  await sent
  assert.equal((await post('worktree/discard')).status, 200)
  assert.equal(existsSync(busy.path), false)
})

test('项目里已经没有 git 仓库了：独立目录删掉就算删干净，不会永远删不掉', async () => {
  const r = await app.routes.request('/wt-done/worktree/discard', { method: 'POST', body: '{}' })
  assert.equal(r.status, 200)
  assert.equal(((await r.json()) as Task).worktree?.state, 'discarded')
  assert.equal(existsSync(wt), false)
})
