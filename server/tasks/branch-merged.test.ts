/**
 * 独立分支在面板上点「合并」（或在别处合回去）以后，对话的状态跟不跟得上：
 * - 父对话的子对话列表马上按合并后的说，不再拿合并之前查的那份 git 结果写「未完成」；
 * - 做完了、只差合回时面板重启（或页面离开太久被回收）记成「已中断」的，合回以后按做完显示，和「已合并」的绿勾对得上；
 *   真的停在半路的、还没开始做的、又收到新要求的、用户自己暂停的照旧；
 * - 父对话计划里等它的那一步一起收口：它不会再被拉起来跑一轮，没有别的地方替它说「做完了」。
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
const { childState, newTask } = await import('../../shared/task.ts')
const { diagnoseTask } = await import('../../shared/tasks/diagnosis.ts')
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
  await add(id, { parentTaskId: 'parent', worktree, turns: [turn('done')], turnDoneAt: at, ...more })
  return worktree
}
const plan = (last: object) => ({
  id: 'p1',
  title: '',
  createdAt: at,
  doneAt: '',
  steps: [
    { id: 's1', title: '改代码', status: 'done' },
    { id: 's2', title: '合回父对话的分支', status: 'pending', ...last },
  ],
})
const waiting = (ref: string) => ({
  id: `w-${ref}`,
  title: `等 ${ref}`,
  status: 'waiting',
  note: '还在等它：未完成：只剩合回父对话的分支，还没请你收尾',
  waits: [{ kind: 'child', ref, title: ref, at, state: 'waiting' }],
})
await add('parent', {
  plans: [
    {
      id: 'p1',
      title: '',
      createdAt: at,
      doneAt: '',
      steps: [...['stopped', 'by-hand', 'half-turn'].map(waiting), { id: 'next', title: '汇总', status: 'pending' }],
    },
  ],
})
await kid('kid')
await kid('stopped', { plans: [plan({ wrapUp: 'merge' })] })
// 答完了、进程还留着等下一句时面板突然没了：这一轮还没记成结束
await kid('waiting', { status: 'running', awaitingUser: true, turnDoneAt: at, turns: [turn('running')] })
const byHand = await kid('by-hand')
await kid('half-turn', { status: 'running', working: true, turns: [turn('running')], turnDoneAt: '' })
// 分支刚开好、第一轮还没记上就重启了：没有任何改动，git 也说「合回了」
await add('fresh', {
  parentTaskId: 'parent',
  worktree: await createWorktree(repo, 'fresh', 'fresh'),
  status: 'running',
  turns: [],
})
// 上一轮做完以后用户又说了一句，还没交给它就重启了
await kid('asked-again', {
  status: 'running',
  messages: [
    { id: 'm1', role: 'user', agentId: '', step: '', text: '再改一处', tools: [], at: '2026-10-01T00:05:00.000Z' },
  ],
})
await kid('half-plan', { plans: [plan({})] })
await kid('paused', { status: 'stopped', stopReason: 'user' })
await store.flushAll()

// 面板重启：上面几个都没人接着做了，落成已停止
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
const status = async (id: string) => {
  const tk = (await api.get(id))!
  return [tk.status, tk.stopReason ?? '', diagnoseTask({ ...tk, branch: { baseBranch: 'dev', merged: true } }).headline]
}

test('合并以后父对话的子对话列表马上跟上：不拿合并之前刚查的那份 git 结果说「没合回」', async () => {
  const id = 'kid'
  assert.equal((await checked(id)).unmerged, true)
  assert.equal((await post(`/${id}/worktree/merge`)).status, 200)
  assert.notEqual((await row(id)).unmerged, true)
  assert.equal((await checked(id)).unmerged, false)
})

test('重启时停下、只剩合回的子对话：合并以后按做完显示，「已中断」的说明一起去掉', async () => {
  const notes = async (id: string) => (await api.get(id))!.messages.filter((m) => m.transient).length
  for (const id of ['stopped', 'waiting']) {
    assert.deepEqual([...(await status(id)).slice(0, 2), await notes(id)], ['stopped', 'restart', 1], id)
    assert.equal((await post(`/${id}/worktree/merge`)).status, 200)
    assert.deepEqual([...(await status(id)), await notes(id)], ['done', '', '这一轮答完了', 0], id)
    const kidRow = await checked(id)
    assert.equal(childState({ ...kidRow, stopReason: kidRow.stopReason || undefined }), 'done')
  }
})

test('不经面板合的（父对话自己 git merge）：查分支状态时认出来，同样按做完显示', async () => {
  git(repo, 'merge', '-q', '--no-edit', byHand.branch)
  const before = (await api.get('by-hand'))!.updatedAt
  await new Promise((r) => setTimeout(r, 5))
  await api.routes.request('/by-hand/worktrees')
  assert.deepEqual(await status('by-hand'), ['done', '', '这一轮答完了'])
  // 只是打开了页面，不是它有了新动静：列表里不跳到最前
  assert.equal((await api.get('by-hand'))!.updatedAt, before)
})

test('父对话计划里等它的那一步跟着收口，不会一直写「还没请你收尾」；还没做完的照旧等着', async () => {
  const steps = (await api.get('parent'))!.plans!.at(-1)!.steps.map((s) => [s.id, s.status])
  assert.deepEqual(steps, [
    ['w-stopped', 'done'],
    ['w-by-hand', 'done'],
    ['w-half-turn', 'waiting'],
    ['next', 'pending'],
  ])
})

test('停在半路的、还没开始的、又收到新要求的、计划没做完的、用户自己暂停的：分支合回了也还是已中断', async () => {
  await api.routes.request('/fresh/worktrees')
  assert.deepEqual((await status('fresh')).slice(0, 2), ['stopped', 'restart'])
  for (const [id, why] of [
    ['half-turn', 'restart'],
    ['asked-again', 'restart'],
    ['half-plan', 'restart'],
    ['paused', 'user'],
  ]) {
    assert.equal((await post(`/${id}/worktree/merge`)).status, 200, id)
    assert.deepEqual((await status(id)).slice(0, 2), ['stopped', why], id)
  }
})
