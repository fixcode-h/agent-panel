/**
 * 查独立分支时面板正好把它回收了：等收口做完按「已经合回」算，不说成「查不出来」；真查不出来的照实抛。
 * 运行：npx tsx --test server/tasks/branch-status.test.ts
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import type { Task, TaskWorktree } from '../../shared/schema.ts'
import type { TasksScope } from './scope.ts'
import { branchStatus } from './branch-status.ts'

const dir = mkdtempSync(path.join(tmpdir(), 'branch-status-'))
test.after(() => rmSync(dir, { recursive: true, force: true }))

const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')))
const repo = path.join(dir, 'repo')
mkdirSync(repo)
const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: repo, env, stdio: 'ignore' })
git('init', '-q', '-b', 'dev')
writeFileSync(path.join(repo, 'a.txt'), '一\n')
git('add', '.')
git('commit', '-q', '-m', 'init')
git('branch', 'kid')
// 目录还在、里面的 .git 指向一个没了的登记：git status 一定报错，等于「读到一半被删」的那一刻
const broken = path.join(dir, 'kid')
mkdirSync(broken)
writeFileSync(path.join(broken, '.git'), `gitdir: ${path.join(dir, 'gone')}\n`)

const wt = { path: broken, branch: 'kid', baseBranch: 'dev', state: 'active', note: '' } as TaskWorktree

function scope(task: Partial<Task>, completing?: Promise<void>) {
  return {
    live: new Map(),
    store: { get: async () => task },
    completing: new Map(completing ? [['kid', completing]] : []),
  } as unknown as Pick<TasksScope, 'live' | 'store' | 'completing'>
}

test('查到一半被一轮结束的收口回收了：等它收完，按已经合回算', async () => {
  const task: Partial<Task> = { worktree: { ...wt } }
  const done = new Promise<void>((r) =>
    setTimeout(() => {
      task.worktree = { ...wt, state: 'merged' }
      r()
    }, 30),
  )
  assert.equal(await branchStatus(scope(task, done), 'kid', repo, wt), undefined)
})

test('没有收口在做、记录上也没合回：查不出来照实报错', async () => {
  await assert.rejects(branchStatus(scope({ worktree: { ...wt } }), 'kid', repo, wt), /git status/)
})

test('收口自己失败了、分支还留着：同样照实报错，不当成合回了', async () => {
  const failed = Promise.reject(new Error('删不掉'))
  failed.catch(() => {})
  await assert.rejects(branchStatus(scope({ worktree: { ...wt } }, failed), 'kid', repo, wt), /git status/)
})
