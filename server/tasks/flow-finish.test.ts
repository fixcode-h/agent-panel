/**
 * 父对话合回一次工作流运行（finish_workflow merge）时，改动没提交进运行的分支：接着合完会把目录一起删掉，
 * 所以要停在这里、把原因交回父对话。真 git 仓库 + 真的合并和删除，只把任务存取换成内存里的。
 */
import assert from 'node:assert/strict'
import { existsSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import type { Project, Task } from '../../shared/schema.ts'
import type { TasksScope } from './scope.ts'
import { createWorktree, git, project, removeWorktree, tid } from '../exec/worktree-test-kit.ts'

const { createFlowRuns } = await import('./flow-runs.ts')
const { integrateBranch } = await import('../exec/worktree-integrate.ts')
const { newTask } = await import('../../shared/task.ts')
const { FlowRun } = await import('../../shared/tasks/flow-schema.ts')

test('合回运行：目录停在分离 HEAD 时不合也不删，收进分支以后照常合回', async () => {
  const repo = project()
  const id = tid()
  const worktree = await createWorktree(repo, id, '运行')
  git(worktree.path, 'checkout', '-q', '--detach')
  writeFileSync(path.join(worktree.path, 'work.txt'), '一天的活\n')
  git(worktree.path, 'add', '-A')
  git(worktree.path, 'commit', '-qm', 'work')

  const at = '2026-01-01T00:00:00.000Z'
  const base = (x: string) => ({
    ...newTask({ projectId: 'p1', mode: 'workflow', prompt: x } as never, undefined, '', x),
    createdAt: at,
    updatedAt: at,
  })
  const owner: Task = { ...base('父对话'), id: 'owner' }
  const run: Task = { ...base('运行'), id, worktree, flowRun: FlowRun.parse({ owner: 'owner', phase: 'ready' }) }
  const tasks = new Map([owner, run].map((x) => [x.id, x]))
  const sc = {
    live: new Map(),
    store: {
      get: async (x: string) => tasks.get(x) ?? null,
      update: async (x: string, next: Task) => (tasks.set(x, next), next),
    },
    integrate: (tk: Task) => integrateBranch(repo, tk.worktree!, tk.title),
    dropWorktree: (tk: Task) => removeWorktree(repo, tk.worktree!, true),
  } as unknown as TasksScope
  const host = createFlowRuns(sc).hostFor(() => owner, { id: 'p1', path: repo } as Project)

  const refused = await host.finish(id, 'merge')
  assert.equal(refused.ok, false)
  assert.match(refused.info, /没有合回，目录和分支都留着：.*git switch/)
  assert.ok(existsSync(path.join(worktree.path, 'work.txt')))
  assert.equal(tasks.get(id)?.flowRun?.phase, 'ready')

  const sha = git(worktree.path, 'rev-parse', 'HEAD').toString().trim()
  git(worktree.path, 'switch', '-q', worktree.branch)
  git(worktree.path, 'merge', '-q', sha)
  assert.equal((await host.finish(id, 'merge')).ok, true)
  assert.ok(existsSync(path.join(repo, 'work.txt')), '改动合回了')
  assert.equal(existsSync(worktree.path), false)
})
