/** 上次评审之后这个对话改了哪些文件（server/exec/review-since.ts）：真仓库上比。运行：npx tsx --test server/exec/review-since.test.ts */
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
// 工具包先把数据目录指到临时目录、清掉外面的 GIT_DIR，再加载别的模块
import { git, project } from './worktree-test-kit.ts'
import type { Task as TaskT } from '../../shared/schema.ts'

const { Task } = await import('../../shared/schema.ts')
const { gitHead, gitSnapshot } = await import('./git.ts')
const { filesSinceReview, generatedFile, reviewScope } = await import('./review-since.ts')

const put = (dir: string, file: string, text: string) => {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
  writeFileSync(path.join(dir, file), text)
}
const mark = async (dir: string) => ({
  snapshot: await gitSnapshot(dir),
  snapshotHead: await gitHead(dir),
  startedAt: new Date().toISOString(),
})
const task = (over: Record<string, unknown> = {}): TaskT =>
  Task.parse({
    id: 't',
    title: 't',
    projectId: 'p',
    mode: 'chat',
    status: 'done',
    createdAt: '',
    updatedAt: '',
    ...over,
  })
/** 在自己的独立分支里：目录里的改动都算它的 */
const own = { worktree: { path: '/x', branch: 'b', baseBranch: 'main', state: 'active' } }
const edit = (file: string, at: string) => ({
  id: file + at,
  role: 'agent',
  text: '',
  at,
  tools: [{ name: 'Edit', kind: 'edit', label: file }],
})
const names = (r: { path: string }[] | null) => r?.map((f) => f.path).sort()

test('评审之后提交自己的改动不算又改了；合父分支带进来的不算，自己又改的算', async (t) => {
  const dir = project()
  put(dir, 'mine.ts', 'export const a = 1\n')
  const m = await mark(dir)
  // 收尾时面板把改动提交到分支：内容没变
  git(dir, 'add', '-A')
  git(dir, 'commit', '-qm', '子对话的改动')
  assert.deepEqual(await filesSinceReview(dir, task(own), m), [])
  // 父分支在别的目录里往前走了，合进来
  const up = `${dir}-up`
  git(dir, 'worktree', 'add', '-q', '-b', 'up', up, 'HEAD~1')
  t.after(() => git(dir, 'worktree', 'remove', '--force', up))
  put(up, 'theirs.ts', 'export const t = 1\n')
  git(up, 'add', '-A')
  git(up, 'commit', '-qm', '别人的提交')
  git(dir, 'merge', '-q', '--no-edit', 'up')
  assert.deepEqual(await filesSinceReview(dir, task(own), m), [], '别人的提交不用这个子对话再评')
  put(dir, 'mine.ts', 'export const a = 2\n')
  put(dir, '新文件.ts', 'export const n = 1\n')
  assert.deepEqual(names(await filesSinceReview(dir, task(own), m)), ['mine.ts', '新文件.ts'])
})

test('合父分支有冲突：亲手解的那个文件要再看，自动合上的不用；解完没提交也一样', async (t) => {
  const dir = project()
  const long = (head: string, tail: string) => `${head}\n${'x\n'.repeat(20)}${tail}\n`
  put(dir, 'mine.ts', 'export const a = 1\n')
  put(dir, 'both.ts', long('1', '1'))
  git(dir, 'add', '-A')
  git(dir, 'commit', '-qm', '起点')
  const up = `${dir}-up`
  git(dir, 'worktree', 'add', '-q', '-b', 'up', up)
  t.after(() => git(dir, 'worktree', 'remove', '--force', up))
  put(up, 'mine.ts', 'export const a = 3\n')
  put(up, 'both.ts', long('父', '1'))
  put(up, 'theirs.ts', 'export const t = 1\n')
  git(up, 'add', '-A')
  git(up, 'commit', '-qm', '别人的提交')
  // 评审之前自己提交过：评审那一刻工作区是干净的，只能从合并提交里认出它解了哪个文件
  put(dir, 'mine.ts', 'export const a = 2\n')
  put(dir, 'both.ts', long('1', '子'))
  git(dir, 'add', '-A')
  // reflog 的时间只到秒：这次提交往前放，免得和评审挤在同一秒里被当成评审之后的
  process.env.GIT_COMMITTER_DATE = '2026-01-01T00:00:00Z'
  git(dir, 'commit', '-qm', '子对话的改动')
  delete process.env.GIT_COMMITTER_DATE
  const m = await mark(dir)
  assert.throws(() => git(dir, 'merge', '-q', '--no-edit', 'up'), '有冲突')
  put(dir, 'mine.ts', 'export const a = 2 + 3\n')
  git(dir, 'add', '-A')
  const merging = names(await filesSinceReview(dir, task(own), m))
  assert.ok(merging?.includes('mine.ts') && !merging.includes('theirs.ts'), '还没提交：合进来的别人的文件不算')
  git(dir, 'commit', '-qm', '解冲突')
  assert.deepEqual(names(await filesSinceReview(dir, task(own), m)), ['mine.ts'])
})

test('共用目录只认这个对话碰过的；合回过之后只看合回以后碰过的；复看的差异按同一份清单取', async () => {
  const dir = project()
  put(dir, 'a.ts', '1\n')
  const m = await mark(dir)
  put(dir, 'a.ts', '2\n')
  put(dir, 'other.ts', '1\n')
  const later = new Date(Date.now() + 1000).toISOString()
  const mine = task({ messages: [edit('a.ts', later)] })
  assert.deepEqual(names(await filesSinceReview(dir, mine, m)), ['a.ts'], '别的对话改的 other.ts 不算')
  // 点名的文件一并带上，但不拿它缩小范围：漏在外面的下一次就当看过了
  const step = { ...m, id: 'r1', slot: 'sub', title: '评审', agentId: 'r', status: 'done' }
  const again = task({ messages: mine.messages, steps: [step] })
  assert.deepEqual(await reviewScope(dir, again, m.snapshot, ['c.ts']), ['a.ts', 'c.ts'])
  const merged = task({ ...own, messages: [edit('a.ts', m.startedAt)], mergedAt: later })
  assert.deepEqual(await filesSinceReview(dir, merged, m), [], '合回时已经验收过')
  const more = [...merged.messages, edit('other.ts', new Date(Date.now() + 5000).toISOString())]
  assert.deepEqual(names(await filesSinceReview(dir, task({ ...merged, messages: more }), m)), ['other.ts'])
})

test('没有快照（P4、旧记录）或快照被 git 清掉了：说不清，不当成没改过；锁文件这类生成的不用评', async () => {
  const dir = project()
  const m = await mark(dir)
  assert.equal(await filesSinceReview(dir, task(own), { ...m, snapshot: '' }), null)
  assert.equal(await filesSinceReview(dir, task(own), { ...m, snapshot: 'a'.repeat(40) }), null)
  assert.equal(await reviewScope(dir, task(own), 'a'.repeat(40)), undefined, '说不清时差异不限定范围')
  await assert.rejects(filesSinceReview(path.join(dir, 'gone'), task(own), m), '读不出来要报错，不能当成没改过')
  assert.ok(generatedFile('web/package-lock.json') && generatedFile('dist/x.min.js') && !generatedFile('src/map.ts'))
})
