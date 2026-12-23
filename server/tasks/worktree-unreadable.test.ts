/**
 * 子对话独立分支的状态 git 没读出来时，接口怎么说（判定本身见 server/exec/worktree-status.test.ts）：
 * 分支列表照常返回、这一行带上原因；点「解决」被拦下并说清原因，目录不动；已经完成的不被改回未完成。
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

const dir = mkdtempSync(path.join(tmpdir(), 'agent-panel-unreadable-'))
process.env.AGENT_PANEL_DATA = path.join(dir, 'data')

const { createTaskStore } = await import('./store.ts')
const { tasksApi } = await import('./index.ts')
const { newTask } = await import('../../shared/task.ts')
const { setLang } = await import('../../shared/i18n.ts')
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

const app = tasksApi({
  agents: empty,
  workflows: empty,
  projectCategories: empty,
  projects: { list: async () => [], get: async () => ({ id: 'p1', name: '项目', path: repo }) },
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
