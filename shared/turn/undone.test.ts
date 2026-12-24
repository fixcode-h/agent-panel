/**
 * 「从没收下过、改动又撤光了」（./undone.ts）：不记合回、不收口、不放行后面的、父计划接着等，都问这一处。
 * 运行：npx tsx --test shared/turn/undone.test.ts
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import type { TurnChanges } from '../schema.ts'
import { childReport, newTask } from '../task.ts'
import { setLang } from '../i18n.ts'
import { needsRedo, redoing, undoneSince } from './undone.ts'

setLang('zh')
const [t1, t2, t3] = ['01', '02', '03'].map((d) => `2026-12-${d}T00:00:00.000Z`)
const changes = (more: Partial<TurnChanges> = {}): TurnChanges => ({
  spans: [],
  files: [{ path: 'a', add: 1, del: 0 }],
  ...more,
})
const turn = (more: Partial<TurnChanges> = {}, at = t1) => ({ id: at, at, turnChanges: changes(more) })
const gone = turn({ revertedAt: t2 })
const kid = (messages: object[], more: object = {}) => ({ parentTaskId: 'p', messages: messages as never, ...more })

test('整轮撤、一个个撤、撤回时连文件一起撤都算撤光；还剩一点、合回或收下过、置了完成的都不算', () => {
  const cut = (...cutTurns: object[]) => ({ child: { cutTurns } }) as object
  const cases: [string, string, Parameters<typeof undoneSince>[0]][] = [
    ['整轮撤的', t2, kid([gone])],
    ['一个个撤光的', t3, kid([gone, turn({ undone: ['a'], undoneAt: t3 })])],
    ['撤回时连文件一起撤的', t2, kid([], cut(gone))],
    // 记录里混着用户改的、它改了又改回去的：看着还剩别的，用户撤完那一刻面板对过
    ['面板对过什么都不剩', t2, kid([turn()], { child: { undoneAt: t2 } })],
    ['对过以后又改了的', '', kid([turn(), turn({}, t3)], { child: { undoneAt: t2 }, worktree: { state: 'active' } })],
    ['共用目录的，对过以后只有别人改了', t2, kid([turn(), turn({}, t3)], { child: { undoneAt: t2 } })],
    ['共用目录的，对过以后又改了', '', kid([turn(), turn({}, t3)], { child: { undoneAt: t2, unaccepted: 1 } })],
    ['以前一个个撤的没记时间', t1, kid([turn({ undone: ['a'] })])],
    ['只剩命令改的、没有留底的', t2, kid([gone, turn({ unkept: [{ path: 'a', why: 'command' }] })])],
    ['没改过文件', '', kid([{ id: 'm', at: t1 }])],
    ['没撤过、只有命令改的', '', kid([turn({ unkept: [{ path: 'a', why: 'command' }] })])],
    ['还剩一轮', '', kid([gone, turn()])],
    ['撤回时留下了文件', '', kid([gone], cut(turn()))],
    ['二进制的没有留底、没动', '', kid([turn({ revertedAt: t2, unkept: [{ path: 'a', why: 'binary' }] })])],
    ['合回过一轮', '', kid([gone, turn({ mergedAt: t1, revertedAt: t2 })])],
    ['合回的那一轮被撤回截掉了', '', kid([gone], cut(turn({ mergedAt: t1 })))],
    ['父对话收下过', '', kid([gone], { mergedAt: t1 })],
    ['完成以后又被叫起来的', '', kid([gone], { child: { settledAt: t1 } })],
    ['点了「解决」', '', kid([gone], { resolved: true })],
    ['顶层对话', '', kid([gone], { parentTaskId: '' })],
  ]
  for (const [what, want, tk] of cases) assert.equal(undoneSince(tk), want, what)
  const asked = (at: string) => kid([gone], { child: { wrapRequest: { state: 'requested', at } } }) as never
  assert.deepEqual([needsRedo(asked(t1)), needsRedo(asked(t3))], [t2, ''], '撤光以后它自己又请了收尾的照常收')
  const said = (at: string, turnDoneAt = '') => ({ ...kid([gone, { id: 'u', role: 'user', at }]), turnDoneAt })
  assert.deepEqual([redoing(said(t1)), redoing(said(t3)), redoing(said(t3, t3))], [false, true, false])
})

test('撤光了的报给父对话：那一步接着等并写明原因，撤的那一下不发信，之后又说过一轮才发', () => {
  const report = (more: object = {}, messages: object[] = [gone]) => {
    const tk = newTask({ projectId: 'p1', mode: 'chat', prompt: '改' } as never, undefined, '', 'kid')
    const tools = messages.map((m) => ({ role: 'agent', tools: [], text: '', step: '', agentId: '', ...m }))
    const r = childReport({ ...tk, status: 'done', parentTaskId: 'p', messages: tools, ...more } as never)
    return [r.state, r.settle, r.why, r.notify]
  }
  const REDO = '改动被撤掉了，等它重做'
  assert.deepEqual(report(), ['done', 'hold', REDO, false])
  assert.deepEqual(report({}, [gone, { id: 'm2', at: t3 }]), ['done', 'hold', REDO, true])
  assert.deepEqual(report({ status: 'stopped', stopReason: 'restart' }), ['stopped', 'hold', REDO, false])
  // 已经让它重做、做到一半停下的：写成「等它重做」的话，看不出它是停着的，用户单独停的也没有信
  const redo = [gone, { id: 'u2', role: 'user', at: t3 }]
  const [state, settle, why, notify] = report({ status: 'stopped', stopReason: 'user' }, redo)
  assert.deepEqual([state, settle, why === REDO, notify], ['stopped', 'hold', false, true])
  const wrapRequest = { state: 'requested', at: t1, info: '' }
  assert.deepEqual(report({ child: { wrapRequest } }), ['wrapup', 'hold', REDO, false])
  // 还有别的没做完、在等的：先说那个
  const step = { id: 's1', title: '接着改', status: 'pending', children: [], waits: [], note: '' }
  const plans = [{ id: 'p1', title: '', createdAt: t1, doneAt: '', steps: [step] }]
  assert.match(String(report({ plans })[2]), /计划还没做完/)
  assert.equal(report({ working: true, status: 'running' })[0], 'running')
  assert.deepEqual(report({ stopReason: 'archive', status: 'stopped' })[1], 'fail')
  assert.deepEqual(report({}, [turn()]).slice(0, 2), ['done', 'ok'])
})
