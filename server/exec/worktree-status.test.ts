import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import type { TaskWorktree } from '../../shared/schema.ts'
import {
  branchAlive,
  commitWorktree,
  createWorktree,
  ensureWorktree,
  git,
  project,
  releaseWorktree,
  removeWorktree,
  sweepWorktrees,
  tid,
  tmp,
  worktreeStatus,
} from './worktree-test-kit.ts'

/**
 * git 没读出来时不许当成「已经合回」（worktree-status.ts 开头）：以前索引坏了、core.worktree 写坏、git 超时
 * 都算成 ahead=0 / dirty=0，收尾时连目录带分支一起删。每种都是「目录里有没交出去的活」，查完、收完都得还在。
 */

/** 目录里放一个没提交的文件 */
const work = (wt: TaskWorktree) => writeFileSync(path.join(wt.path, 'work.txt'), '一天的活\n')

/** 收尾被拦下来：说清是没查到，目录、文件、分支一样没少 */
async function keptWhole(repo: string, wt: TaskWorktree) {
  assert.match(await releaseWorktree(repo, wt, []), /查不出独立分支合没合回原分支/)
  assert.ok(existsSync(path.join(wt.path, 'work.txt')), '没交出去的文件还在')
}

test('索引写坏：状态报错，收尾、继续、清扫都不动目录', async () => {
  const repo = project()
  const id = tid()
  const wt = await createWorktree(repo, id, 'index')
  work(wt)
  const gitDir = git(wt.path, 'rev-parse', '--absolute-git-dir').toString().trim()
  writeFileSync(path.join(gitDir, 'index'), 'garbage')
  await assert.rejects(worktreeStatus(repo, wt), /^Error: git status：/)
  await keptWhole(repo, wt)
  assert.ok(branchAlive(repo, wt.branch))
  const swept = await sweepWorktrees({
    minAgeMs: 0,
    taskInfo: async () => ({
      done: true,
      working: false,
      projectPath: repo,
      branch: wt.branch,
      baseBranch: wt.baseBranch,
    }),
  })
  assert.match(swept.kept.find((x) => x.taskId === id)?.why ?? '', /读不出 git 状态.*git status：/)
  await removeWorktree(repo, wt, true)
})

test('主仓库的 core.worktree 写坏：照样数得出没合回的提交；合回去之后照常能收', async () => {
  const repo = project()
  const wt = await createWorktree(repo, tid(), 'core')
  work(wt)
  git(wt.path, 'add', '-A')
  git(wt.path, 'commit', '-qm', 'work')
  git(repo, 'config', 'core.worktree', '/mnt/f/nowhere')
  assert.deepEqual(await worktreeStatus(repo, wt), { exists: true, branch: true, ahead: 1, dirty: 0, merged: false })
  assert.match(await releaseWorktree(repo, wt, []), /还没合回原分支/)
  assert.ok(existsSync(path.join(wt.path, 'work.txt')))
  git(repo, '--work-tree', repo, 'merge', '-q', '--no-edit', wt.branch)
  assert.equal(await releaseWorktree(repo, wt, []), '')
  assert.equal(existsSync(wt.path), false)
})

// 替身是 sh 脚本，Windows 上起不来；判定和平台无关，在 Linux、macOS 上验就够
test('git 超时、被杀：不算干净也不算合回', { skip: process.platform === 'win32' }, async () => {
  const repo = project()
  const wt = await createWorktree(repo, tid(), 'slow')
  work(wt)
  // 排在 PATH 前面的 git 替身：只拦一条子命令（卡住或者被杀），其余原样交给真的 git
  const bin = path.join(tmp, 'slow-git')
  const PATH = process.env.PATH
  const shim = (what: string, cmd = 'status') =>
    writeFileSync(
      path.join(bin, 'git'),
      `#!/bin/sh\ncase " $* " in *" ${cmd} "*) ${what};; esac\nPATH='${PATH}' exec git "$@"\n`,
      { mode: 0o755 },
    )
  mkdirSync(bin)
  shim('sleep 20')
  process.env.PATH = `${bin}${path.delimiter}${PATH}`
  try {
    await assert.rejects(worktreeStatus(repo, wt, 1500), /git status：2 秒没有跑完/)
    // Windows 上超时是 taskkill 结束的，退出码是 1，和「没有这个分支」一样
    shim("trap 'exit 1' TERM; sleep 20 & wait", 'rev-parse')
    await assert.rejects(worktreeStatus(repo, wt, 1500), /git rev-parse：2 秒没有跑完/)
    shim('kill -9 $$')
    await keptWhole(repo, wt)
  } finally {
    process.env.PATH = PATH
  }
  await removeWorktree(repo, wt, true)
})

test('用户把 git 配成不列新文件：子对话新建的文件照样算没提交', async () => {
  const repo = project()
  const wt = await createWorktree(repo, tid(), 'untracked')
  git(repo, 'config', 'status.showUntrackedFiles', 'no')
  work(wt)
  assert.equal((await worktreeStatus(repo, wt)).dirty, 1)
  assert.match(await releaseWorktree(repo, wt, []), /还没合回原分支/)
  assert.ok(existsSync(path.join(wt.path, 'work.txt')))
  await removeWorktree(repo, wt, true)
})

test('主仓库读不了：分支不算没了，收尾和继续都不清目录', async () => {
  const repo = project()
  const id = tid()
  const wt = await createWorktree(repo, id, 'repo')
  work(wt)
  // 仓库配置写坏：git 的每条命令都报 128
  writeFileSync(path.join(repo, '.git', 'config'), '[core\n')
  await keptWhole(repo, wt)
  await assert.rejects(ensureWorktree(repo, wt, id, 'repo'))
  assert.ok(existsSync(path.join(wt.path, 'work.txt')), '继续对话时查不出分支，也不能先清目录')
})

test('上次删到一半的残留：分支和 .git 都没了，再标一次完成要收得掉', async () => {
  const repo = project()
  const wt = await createWorktree(repo, tid(), 'half')
  await removeWorktree(repo, wt, true)
  mkdirSync(path.join(wt.path, 'node_modules'), { recursive: true })
  writeFileSync(path.join(wt.path, 'node_modules', 'locked.exe'), 'x')
  assert.equal(await releaseWorktree(repo, wt, []), '')
  assert.equal(existsSync(wt.path), false)
})

test('变基停在冲突上：交活时只说清怎么回事，不碰暂存区，不把没解决的冲突标成已解决', async () => {
  const repo = project()
  const wt = await createWorktree(repo, tid(), 'rebase')
  for (const [dir, text] of [
    [repo, '原分支改的\n'],
    [wt.path, '子对话改的\n'],
  ]) {
    writeFileSync(path.join(dir, 'README.md'), text)
    git(dir, 'commit', '-qam', 'edit')
  }
  assert.throws(() => git(wt.path, 'rebase', '-q', wt.baseBranch))
  await assert.rejects(commitWorktree(wt, '交活'), /不在分支.*变基做到一半的先做完/)
  assert.equal(git(wt.path, 'diff', '--name-only', '--diff-filter=U').toString().trim(), 'README.md')
})

/** 清扫一遍，返回这个目录留着的原因（被清掉时是空串）。任务已经收口、没在跑 */
async function sweptWhy(id: string, repo: string, wt: TaskWorktree) {
  const { kept } = await sweepWorktrees({
    minAgeMs: 0,
    taskInfo: async (x) =>
      x === id
        ? { done: true, working: false, projectPath: repo, branch: wt.branch, baseBranch: wt.baseBranch }
        : { done: false, working: true, projectPath: '', branch: '', baseBranch: '' },
  })
  return kept.find((x) => x.taskId === id)?.why ?? ''
}

test('目录停在分离 HEAD：上面没进分支的提交算没合回，收尾、清扫、合并都不把它丢掉', async () => {
  const repo = project()
  const id = tid()
  const wt = await createWorktree(repo, id, 'detached')
  git(wt.path, 'checkout', '-q', '--detach')
  assert.deepEqual(await worktreeStatus(repo, wt), { exists: true, branch: true, ahead: 0, dirty: 0, merged: true })
  work(wt)
  // 直接提交会落在分离的 HEAD 上，接着合并的却是分支：不提交，说清怎么收回来
  await assert.rejects(commitWorktree(wt, '交活'), /不在分支.*git switch agent-panel\//)
  git(wt.path, 'add', '-A')
  git(wt.path, 'commit', '-qm', 'work')
  const sha = git(wt.path, 'rev-parse', 'HEAD').toString().trim()
  const st = await worktreeStatus(repo, wt)
  assert.deepEqual(st, { exists: true, branch: true, ahead: 1, dirty: 0, merged: false, loose: sha })
  assert.match(await releaseWorktree(repo, wt, []), new RegExp(`git merge ${sha.slice(0, 10)}`))
  assert.match(await sweptWhy(id, repo, wt), /还有 1 个没合回原分支的提交/)
  // 任务记录没了、分支也删了：没有名字可查，照样看得出目录里有提交
  git(repo, 'branch', '-D', wt.branch)
  assert.equal((await worktreeStatus(repo, wt)).merged, false)
  const { kept } = await sweepWorktrees({ minAgeMs: 0, taskInfo: async () => null })
  assert.match(kept.find((x) => x.taskId === id)?.why ?? '', /还有 1 个没合回原分支的提交/)
  assert.ok(existsSync(path.join(wt.path, 'work.txt')))
  // 照提示收进分支、合回去以后照常能收
  git(wt.path, 'switch', '-q', '-c', wt.branch)
  git(repo, 'merge', '-q', '--no-edit', wt.branch)
  assert.equal(await releaseWorktree(repo, wt, []), '')
  assert.equal(existsSync(wt.path), false)
})

test('主仓库挪走以后 .git 断了：里面有没提交的改动、没合回的提交，或者比不出来，清扫都不删', async () => {
  const old = project()
  const ids = [tid(), tid(), tid()]
  const [dirty, ahead, clean] = await Promise.all(ids.map((id) => createWorktree(old, id, id)))
  // 改过的文件、新建的文件各算一个；被忽略的依赖不算
  writeFileSync(path.join(dirty.path, 'README.md'), '# 改过\n')
  work(dirty)
  work(ahead)
  git(ahead.path, 'add', '-A')
  git(ahead.path, 'commit', '-qm', 'work')
  const repo = `${old}-moved`
  renameSync(old, repo)
  assert.match(await sweptWhy(ids[0], repo, dirty), /有 2 个文件和「agent-panel\/.*」里的不一样/)
  assert.match(await sweptWhy(ids[1], repo, ahead), /还有 1 个没合回原分支的提交/)
  // 项目还指着老地方，或者重新克隆过、仓库里没有它的分支和原分支：不知道有没有，就留着
  assert.match(await sweptWhy(ids[0], '', dirty), /找不到它原来的项目/)
  assert.match(await sweptWhy(ids[0], old, dirty), /分不清里面有没有没提交的改动/)
  const other = { ...dirty, branch: 'agent-panel/none', baseBranch: 'none' }
  assert.match(await sweptWhy(ids[0], repo, other), /仓库里没有它的分支/)
  assert.equal(readFileSync(path.join(dirty.path, 'work.txt'), 'utf8'), '一天的活\n')
  assert.ok(existsSync(path.join(ahead.path, 'work.txt')))
  // 内容和分支上的一样、分支也都合回了：确认没东西，当残留清
  assert.equal(await sweptWhy(ids[2], repo, clean), '')
  assert.equal(existsSync(clean.path), false)
})
