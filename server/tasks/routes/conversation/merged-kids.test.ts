/**
 * 父对话继续时，收口停着的时候已经合回的子对话（merged-kids.ts）：做完的收成完成、父计划那一步跟着完成、
 * 放行排在它后面的；请过收尾的、停在半路的、正在执行的、诊断没走完的和收不了口的都不动。只用最小的假 scope。
 * 运行：npx tsx --test server/tasks/routes/conversation/merged-kids.test.ts
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { Task } from '../../../../shared/schema.ts'
import { closeMergedKids } from './merged-kids.ts'

const at = '2026-10-01T00:00:00.000Z'
const worktree = { path: '/tmp/none', branch: 'b', baseBranch: 'dev', state: 'active', note: '' }
const task = (id: string, more: object = {}) =>
  Task.parse({ id, title: id, projectId: 'p', mode: 'chat', status: 'done', createdAt: at, updatedAt: at, ...more })
const kid = (id: string, more: object = {}) => task(id, { parentTaskId: 'P', worktree, ...more })

test('父对话继续时：已经合回的子对话直接收口，排在后面的跟着放行，别的都不动', async () => {
  const kids = [
    kid('merged'),
    kid('unmerged'),
    kid('requested', { child: { wrapRequest: { state: 'requested', at, info: '' } } }),
    kid('stopped', { status: 'stopped', stopReason: 'restart' }),
    kid('busy'),
    kid('solved', { resolved: true }),
    kid('shared', { worktree: undefined }),
  ]
  const asked: string[] = []
  const freed: string[] = []
  const s = {
    store: { childrenOf: async () => kids, get: async (id: string) => kids.find((k) => k.id === id) },
    live: new Map([['busy', {}]]),
    advanceChildTo: async (id: string, opts?: { quiet?: boolean }) => {
      asked.push(`${id}${opts?.quiet ? '' : '（发信）'}`)
      return { holds: id === 'unmerged' ? ['unmerged'] : [], info: '' }
    },
    releaseAfter: async (id: string) => void freed.push(id),
  } as unknown as Parameters<typeof closeMergedKids>[0]
  const wait = (ref: string) => ({
    id: ref,
    title: ref,
    status: 'waiting',
    waits: [{ kind: 'child', ref, title: ref, at, state: 'waiting' }],
  })
  const parent = task('P', {
    plans: [{ id: 'p1', title: '', createdAt: at, doneAt: '', steps: ['merged', 'unmerged'].map(wait) }],
  })
  const notes = await closeMergedKids(s, parent)
  assert.deepEqual(asked, ['merged', 'unmerged'])
  assert.deepEqual(freed, ['P'])
  assert.deepEqual(
    parent.plans![0].steps.map((x) => x.status),
    ['done', 'waiting'],
  )
  assert.equal(notes.length, 1)
  assert.match(notes[0], /「merged」（id merged）/)
  assert.doesNotMatch(notes[0], /unmerged/)

  // 没有收成的：不放行、续接说明里也不写
  freed.length = 0
  assert.deepEqual(
    await closeMergedKids({ ...s, store: { ...s.store, childrenOf: async () => [kids[1]] } } as never, parent),
    [],
  )
  assert.deepEqual(freed, [])
})
