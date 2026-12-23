/**
 * 独立分支在面板上点「合并」以后，父对话的子对话列表马上按合并后的说，不再拿合并之前查的那份 git 结果写「未完成」。
 * 运行：npx tsx --test server/tasks/branch-merged.test.ts
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import type { ChildRow } from '../../shared/children/row.ts'

for (const k of Object.keys(process.env)) if (k.startsWith('GIT_')) delete process.env[k]
const dir = mkdtempSync(path.join(tmpdir(), 'branch-merged-'))
process.env.AGENT_PANEL_DATA = path.join(dir, 'data')

const { createTaskStore } = await import('./store.ts')
const { tasksApi } = await import('./index.ts')
const { newTask } = await import('../../shared/task.ts')
const { setLang } = await import('../../shared/i18n.ts')
const { createWorktree } = await import('../exec/worktree.ts')
setLang('zh')

const repo = path.join(dir, 'repo')
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' }).trim()
mkdirSync(repo)
git(repo, 'init', '-q', '-b', 'dev')
git(repo, 'config', 'user.name', 't')
git(repo, 'config', 'user.email', 't@t')
git(repo, 'commit', '-q', '--allow-empty', '-m', 'init')

const at = '2026-10-01T00:00:00.000Z'
const store = createTaskStore()
const add = (id: string, more: object) =>
  store.create({
    ...newTask({ projectId: 'p', mode: 'chat', prompt: id } as never, undefined, '', id),
    id,
    title: id,
    status: 'done',
    ...more,
  })
const from = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, waitMs: 0 }
const turn = (status: string) => ({
  ...from,
  id: 't1',
  title: '改',
  agentId: '',
  status,
  startedAt: at,
  endedAt: at,
  from,
})
/** 一个在独立分支里提交过一个文件的子对话，说完了这一轮、还没合回 */
async function kid(id: string, more: object = {}) {
  const worktree = await createWorktree(repo, id, id)
  writeFileSync(path.join(worktree.path, `${id}.txt`), id)
  git(worktree.path, 'add', '.')
  git(worktree.path, 'commit', '-qm', id)
  await add(id, { parentTaskId: 'parent', worktree, turns: [turn('done')], ...more })
  return worktree
}
await add('parent', {})
await kid('kid')
await store.flushAll()

const api = tasksApi({
  agents: { list: async () => [], get: async () => null },
  workflows: { list: async () => [], get: async () => null },
  projectCategories: { list: async () => [], get: async () => null },
  projects: { list: async () => [], get: async () => ({ id: 'p', name: '项目', path: repo }) },
} as never)
await api.ready()

const post = (url: string) => api.routes.request(url, { method: 'POST', body: '{}' })
const row = async (id: string) =>
  ((await (await api.routes.request('/parent/children')).json()) as ChildRow[]).find((x) => x.id === id)!
/** 后台那次 git 查完以后的一行 */
async function checked(id: string) {
  for (let i = 0; i < 100; i++) {
    const r = await row(id)
    if (r.worktreeChecked) return r
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error('一直没查到分支状态')
}
test('合并以后父对话的子对话列表马上跟上：不拿合并之前刚查的那份 git 结果说「没合回」', async () => {
  const id = 'kid'
  assert.equal((await checked(id)).unmerged, true)
  assert.equal((await post(`/${id}/worktree/merge`)).status, 200)
  assert.notEqual((await row(id)).unmerged, true)
  assert.equal((await checked(id)).unmerged, false)
})
