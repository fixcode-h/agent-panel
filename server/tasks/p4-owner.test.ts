/** 分 changelist 没写 files 时，打开着的文件是谁的。运行：npx tsx --test server/tasks/p4-owner.test.ts */
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import type { HookFacts } from '../../shared/hooks/index.ts'
import type { TasksScope } from './scope.ts'

process.env.AGENT_PANEL_DATA = mkdtempSync(path.join(tmpdir(), 'ap-p4-owner-'))
const { Task } = await import('../../shared/schema.ts')
const { createClaims } = await import('../claims.ts')
const { turnFilesHook } = await import('../hooks/turn-files.ts')
const { beginKeptTurn } = await import('../turn/keep/turn.ts')
const { p4Owner } = await import('./p4-owner.ts')

const dir = mkdtempSync(path.join(tmpdir(), 'ap-p4-owner-dir-'))
const at = (f: string) => path.join(dir, f)
const task = (id: string, files: string[], o: object = {}) =>
  Task.parse({
    ...{ id, title: id, projectId: 'p', mode: 'chat', status: 'done', createdAt: '', updatedAt: '2026-01-01' },
    changes: files.map((f) => ({ path: f, add: 1, del: 0 })),
    ...o,
  })

let calls = 0
/** 某个对话用 sed 改一个文件；was 是它动手之前这个文件在 P4 里的样子（open 是已经打开着） */
async function sed(id: string, file: string, was?: 'edit' | 'open') {
  writeFileSync(at(file), '1\n')
  await beginKeptTurn(id, dir, true)
  const p4 = { was: () => was, change: () => undefined } as unknown as NonNullable<
    Parameters<typeof turnFilesHook>[0]['p4']
  >
  const hook = turnFilesHook({ taskId: id, cwd: dir, commands: true, ...(was && { p4 }) })
  const input = { command: `sed -i 's/1/2/' ${file}` }
  const facts = {
    tool: { kind: 'shell', name: 'Bash', id: `c${++calls}`, input, path: '', paths: [] },
  } as unknown as HookFacts
  await hook.before(facts)
  writeFileSync(at(file), '2\n')
  await hook.after(facts)
}
const scope = (claims: unknown, tasks: unknown[], projects = [{ id: 'p', path: dir }]) =>
  ({
    claims,
    store: { list: async () => tasks },
    deps: { projects: { list: async () => projects } },
  }) as unknown as TasksScope

test('自己改过的、命令改的、认领的目录算自己的；别人的说得出是哪个对话，都没碰过的不知道', async () => {
  const claims = createClaims()
  const me = task('me', ['a.lua', 'both.lua'], { parentTaskId: 'root' })
  claims.claim('root', { taskId: 'me', title: '我' }, ['Script/ui'])
  const others = [
    task('做完的', ['b.lua', 'c.lua'], { resolved: true, updatedAt: '2026-02-01' }),
    task('在做的', ['b.lua', 'both.lua']),
    task('隔壁项目', ['x.lua'], { projectId: 'q' }),
  ]
  // 只用 sed 改的：不在更改清单里
  await sed('me', 'sed.lua')
  const projects = [
    { id: 'p', path: dir },
    { id: 'q', path: path.join(dir, 'sub') },
  ]
  const o = await p4Owner(scope(claims, [me, ...others], projects), me, dir)
  const mine = (f: string) => o.mine(at(f))
  assert.deepEqual(['a.lua', 'sed.lua', 'Script/ui/new.lua', 'both.lua'].map(mine), [true, true, true, true])
  assert.deepEqual(['b.lua', 'Script/ui2/x.lua', 'user.lua'].map(mine), [false, false, false])
  assert.equal(o.other(at('b.lua')), '在做的', '没做完的优先')
  assert.equal(o.other(at('c.lua')), '做完的')
  assert.equal(o.other(at('sub/x.lua')), '隔壁项目', '同一个工作区里别的项目的对话')
  assert.equal(o.other(at('user.lua')), undefined)
})

test('自己以前改过、后来是别的对话在改的不算自己的；动手之前别人就打开着的说得出是谁', async () => {
  const me = task('m2', ['old.lua', 'both.lua', 'solo.lua'])
  const other = task('在做的', ['old.lua', 'both.lua', 'solo.lua'], { id: 'o2' })
  await sed('m2', 'old.lua', 'edit')
  await sed('o2', 'old.lua')
  await sed('m2', 'both.lua', 'open')
  // 以前别的对话改过、早就提交了，这次是面板替自己重新签出的
  await sed('m2', 'solo.lua', 'edit')
  const o = await p4Owner(scope(createClaims(), [me, other]), me, dir)
  assert.deepEqual(
    ['old.lua', 'both.lua', 'solo.lua'].map((f) => o.mine(at(f))),
    [false, true, true],
  )
  assert.equal(o.other(at('old.lua')), '在做的')
  assert.deepEqual(
    ['both.lua', 'solo.lua'].map((f) => o.shared(at(f))),
    ['在做的', undefined],
  )
})
